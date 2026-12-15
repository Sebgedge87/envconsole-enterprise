import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import type { Store } from "./store.js";
import type { DiscoverySnapshot } from "./cmdb.js";
import { nextStage, isAutomatic, releaseImpact, snapshotProducts, type ReleasePlanItem } from "./releaseplans.js";
import type { Message } from "./monthlymessage.js";
import type { McMessage } from "./messagecenter.js";

/**
 * The weekly digest: what Microsoft and the community published about Dynamics 365, Power Platform and
 * Business Central in the last seven days, by area, with what's coming in the release plans for each area,
 * a view for each role in the team, and a client version that keeps only what touches the Microsoft apps an
 * environment has, plus the planned changes that touch its own components.
 *
 * Items come from the public news feeds (RSS or Atom) of Microsoft's blogs, the security update guide and
 * community blogs. Only those public addresses are read (GET); nothing is read from client systems, and the
 * client version uses the latest discovery snapshot the console already keeps. The digest lists and sorts
 * what was published; it doesn't write commentary (the researched PDF digest does that).
 */

/** A news feed the digest reads. */
export interface DigestSource {
  name: string;
  url: string;
  /** Microsoft, community or Business Central (sets the source label; Business Central ones lean to that area). */
  kind: "microsoft" | "community" | "bc";
}

/** The feeds read by default. Settings can change the list. */
export const DEFAULT_DIGEST_SOURCES: DigestSource[] = [
  { name: "Microsoft Dynamics 365 Blog", url: "https://www.microsoft.com/en-us/dynamics-365/blog/feed/", kind: "microsoft" },
  { name: "Microsoft Power Platform Blog", url: "https://www.microsoft.com/en-us/power-platform/blog/feed/", kind: "microsoft" },
  { name: "Microsoft Copilot Studio Blog", url: "https://www.microsoft.com/en-us/microsoft-copilot/blog/copilot-studio/feed/", kind: "microsoft" },
  { name: "Microsoft Fabric Blog", url: "https://blog.fabric.microsoft.com/en-us/blog/feed/", kind: "microsoft" },
  { name: "Microsoft Security Update Guide", url: "https://api.msrc.microsoft.com/update-guide/rss", kind: "microsoft" },
  { name: "Dynamics 365 Business Central (AL news)", url: "https://github.com/microsoft/AL/commits/master/News.md.atom", kind: "bc" },
  { name: "Yun Zhu (Business Central)", url: "https://yzhums.com/feed/", kind: "bc" },
  { name: "Megan Walker", url: "https://meganvwalker.com/feed/", kind: "community" },
  { name: "Matthew Devaney", url: "https://www.matthewdevaney.com/feed/", kind: "community" },
  { name: "Linn Zaw Win", url: "https://linnzawwin.blogspot.com/feeds/posts/default", kind: "community" },
  { name: "Microsoft 365 & Power Platform Community Blog", url: "https://pnp.github.io/blog/index.xml", kind: "community" }
];

/** One article in the digest. */
export interface DigestItem {
  title: string;
  link: string;
  /** YYYY-MM-DD. */
  date: string;
  summary: string;
  source: string;
  kind: DigestSource["kind"];
  area: string;
  /** Security, licensing or deprecation, when the article is about one. */
  flags: ("security" | "licensing" | "deprecation")[];
}

/** A week's digest as kept: the articles and the feeds that couldn't be read. */
export interface WeeklyDigest {
  /** The Monday of the week, YYYY-MM-DD. */
  id: string;
  from: string;
  to: string;
  createdAt: string;
  items: DigestItem[];
  errors: { source: string; error: string }[];
}

/** The areas, in the order they're matched (the first that fits an article wins) and shown. */
export const DIGEST_AREAS: { name: string; re: RegExp; plan: RegExp }[] = [
  { name: "Business Central", re: /business central|\bBC ?\d\d\b|\bAL\b|navision|\bNAV\b/i, plan: /business central/i },
  { name: "Copilot Studio", re: /copilot studio|\bagents?\b/i, plan: /copilot studio/i },
  { name: "Power Pages", re: /power pages|\bportals?\b/i, plan: /power pages/i },
  { name: "Power Automate", re: /power automate|cloud flows?|desktop flows?|\bRPA\b/i, plan: /power automate/i },
  { name: "Power Apps", re: /power apps|canvas apps?|model-driven|power fx/i, plan: /power apps/i },
  { name: "Dataverse", re: /dataverse/i, plan: /dataverse/i },
  { name: "Power BI and Fabric", re: /power bi|\bfabric\b/i, plan: /power bi|fabric/i },
  { name: "Dynamics 365", re: /dynamics 365|\bD365\b|customer service|field service|contact cent|supply chain|finance and operations|commerce|project operations|customer insights/i, plan: /^dynamics 365|customer insights|contact center/i },
  { name: "Power Platform", re: /power platform|managed environments?|\bALM\b|pipelines?/i, plan: /power platform/i }
];
const OTHER = "Other";
const FLAGS: { flag: DigestItem["flags"][number]; re: RegExp }[] = [
  { flag: "security", re: /CVE-\d{4}-\d+|security update|vulnerabilit|patch tuesday|elevation of privilege|remote code execution/i },
  { flag: "licensing", re: /licen[cs]|pricing|\bprice\b|copilot credits|capacity add-?on/i },
  { flag: "deprecation", re: /deprecat|retire|end of support|no longer (be )?(available|supported)|removed|sunset/i }
];

/** The roles the digest has a view for, the areas each cares about, and what each looks for. */
export const DIGEST_ROLES: { name: string; group: string; areas: string[]; flags?: DigestItem["flags"]; lens: string }[] = [
  { name: "Support", group: "Support and operations", areas: ["Dynamics 365", "Power Apps", "Power Automate", "Dataverse", "Copilot Studio"], flags: ["security", "deprecation"], lens: "Fixes, security updates and changes that could cause tickets." },
  { name: "Operations", group: "Support and operations", areas: ["Power Platform", "Dataverse"], flags: ["deprecation", "security"], lens: "Environments, administration, deadlines and anything that needs scheduling." },
  { name: "Exec (CCO, CEO, CFO)", group: "Executive", areas: ["Dynamics 365", "Copilot Studio", "Business Central"], flags: ["licensing"], lens: "Direction of travel, new offers to sell, and cost and licensing changes." },
  { name: "Junior Consultant", group: "Consultancy", areas: ["Power Apps", "Power Automate", "Dataverse"], lens: "What's new in the tools used every day, and what's going away." },
  { name: "Consultant", group: "Consultancy", areas: ["Dynamics 365", "Power Apps", "Power Automate", "Copilot Studio"], lens: "Features to demo and to configure for clients." },
  { name: "Senior Consultant", group: "Consultancy", areas: ["Dynamics 365", "Copilot Studio", "Power Platform"], flags: ["deprecation"], lens: "What changes client designs and what to raise in workshops." },
  { name: "Solution Architect", group: "Architecture", areas: ["Dataverse", "Power Platform", "Copilot Studio", "Power Pages"], flags: ["deprecation", "security"], lens: "Platform changes that affect designs, integrations and security." },
  { name: "Enterprise Solution Architect", group: "Architecture", areas: ["Power Platform", "Dataverse", "Copilot Studio", "Power BI and Fabric"], flags: ["security", "licensing"], lens: "Governance, identity, data strategy and tenant-wide changes." },
  { name: "Practice Lead CE / Power Platform", group: "Practice leadership", areas: ["Dynamics 365", "Power Apps", "Power Automate", "Power Pages", "Dataverse", "Copilot Studio", "Power Platform"], flags: ["deprecation", "licensing"], lens: "What the practice needs to learn, offer and prepare clients for." },
  { name: "Business Central Support", group: "Business Central", areas: ["Business Central"], flags: ["security", "deprecation"], lens: "Updates, hotfixes, security fixes and update deadlines." },
  { name: "Business Central Consultant", group: "Business Central", areas: ["Business Central"], lens: "New features and agents to configure and demo." },
  { name: "Business Central Developer", group: "Business Central", areas: ["Business Central"], flags: ["deprecation"], lens: "AL changes, breaking changes and removed features." },
  { name: "Commercial", group: "Commercial", areas: ["Dynamics 365", "Copilot Studio", "Business Central"], flags: ["licensing"], lens: "New things to sell and price changes." },
  { name: "CSM", group: "Commercial", areas: ["Dynamics 365", "Power Apps", "Business Central", "Copilot Studio"], flags: ["deprecation", "security"], lens: "What to tell clients at the next check-in." },
  { name: "Marketing", group: "Commercial", areas: ["Dynamics 365", "Copilot Studio", "Power Platform"], lens: "Stories and announcements worth writing about." },
  { name: "Quality Assurance", group: "Delivery", areas: ["Power Apps", "Power Automate", "Copilot Studio", "Business Central"], flags: ["deprecation"], lens: "Changes that need regression testing." },
  { name: "Full Stack Developer", group: "Delivery", areas: ["Dataverse", "Power Pages", "Power Apps", "Power Platform"], flags: ["deprecation"], lens: "APIs, developer tools and code-level changes." },
  { name: "Delivery", group: "Delivery", areas: ["Dynamics 365", "Power Platform", "Business Central"], flags: ["deprecation"], lens: "Deadlines and changes that affect projects under way." },
  { name: "Project Manager", group: "Delivery", areas: ["Dynamics 365", "Power Platform", "Business Central"], flags: ["deprecation"], lens: "Risks and dates to add to project plans." },
  { name: "Data and Fabric", group: "Data", areas: ["Power BI and Fabric", "Dataverse"], lens: "Reporting, Fabric and data platform changes." },
  { name: "Data and AI", group: "Data", areas: ["Copilot Studio", "Power BI and Fabric", "Dataverse"], lens: "AI models, agents and how data feeds them." },
  { name: "Finance", group: "Finance", areas: ["Business Central"], flags: ["licensing"], lens: "Licensing, pricing and finance features." }
];

// ------------------------------------------------------------------ reading feeds

const decode = (s: string) => s
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;|&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d))).replace(/&#x([0-9a-f]+);/gi, (_, x) => String.fromCodePoint(parseInt(x, 16)))
  .replace(/&amp;/g, "&");
const text = (s: string) => decode(decode(s).replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
const tag = (xml: string, name: string) => xml.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, "i"))?.[1];
const day = (s?: string) => {
  const t = s ? Date.parse(text(s)) : NaN;
  return Number.isNaN(t) ? undefined : new Date(t).toISOString().slice(0, 10);
};
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).replace(/\s+\S*$/, "")}…` : s);

/** The articles in an RSS or Atom feed: title, link, date and a short summary. Pure. */
export function parseFeed(xml: string): { title: string; link: string; date?: string; summary: string }[] {
  const out: { title: string; link: string; date?: string; summary: string }[] = [];
  for (const m of xml.matchAll(/<(item|entry)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/gi)) {
    const e = m[2]!;
    const title = text(tag(e, "title") ?? "");
    const link = text(tag(e, "link") ?? "") || e.match(/<link[^>]*rel=["']alternate["'][^>]*href=["']([^"']+)/i)?.[1] || e.match(/<link[^>]*href=["']([^"']+)/i)?.[1] || "";
    const date = day(tag(e, "pubDate") ?? tag(e, "published") ?? tag(e, "updated") ?? tag(e, "dc:date"));
    const summary = clip(text(tag(e, "description") ?? tag(e, "summary") ?? tag(e, "content") ?? ""), 280);
    if (title && /^https?:\/\//i.test(decode(link))) out.push({ title, link: decode(link), date, summary });
  }
  return out;
}

/** The area an article belongs to, and whether it's about security, licensing or a deprecation. Pure. */
export function classify(title: string, summary: string, kind: DigestSource["kind"]): Pick<DigestItem, "area" | "flags"> {
  const t = `${title} ${summary}`;
  const area = kind === "bc" ? "Business Central" : (DIGEST_AREAS.find((a) => a.re.test(title))?.name ?? DIGEST_AREAS.find((a) => a.re.test(t))?.name ?? OTHER);
  return { area, flags: FLAGS.filter((f) => f.re.test(t)).map((f) => f.flag) };
}

/** Whether a security update guide article is about the products the digest covers. */
const relevantSecurity = (t: string) => /dynamics|business central|power (apps|automate|platform|bi|pages)|dataverse|copilot studio|\bnav\b/i.test(t);

/** The most a feed may be (5 MB); a bigger one is refused. */
export const FEED_MAX_BYTES = 5_000_000;

/** True for an address the console must never fetch a feed from: this machine, private networks, link-local (cloud metadata) and similar. */
export function privateAddress(ip: string): boolean {
  const v = ip.replace(/^\[|\]$/g, "").toLowerCase();
  if (isIP(v) === 4) {
    const [a, b] = v.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  if (isIP(v) === 6) {
    if (v === "::" || v === "::1") return true;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v);
    if (mapped) return privateAddress(mapped[1]);
    return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(v);
  }
  return false;
}

/** Refuses a feed address that isn't https or points inside a private network (by name, or once looked up when `resolve` is on). */
export async function checkFeedUrl(raw: string, resolve = true): Promise<URL> {
  const u = new URL(raw);
  if (u.protocol !== "https:") throw new Error("Feeds must use https");
  const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") || privateAddress(host)) throw new Error("That feed address is on a private network");
  if (resolve && !isIP(host)) {
    const found = await lookup(host, { all: true });
    if (found.some((a) => privateAddress(a.address))) throw new Error("That feed address is on a private network");
  }
  return u;
}

/** Reads a feed with GET: checked addresses only, redirects followed by hand (3 at most, each checked), and 5 MB at most. */
export async function fetchFeed(url: string, f: typeof fetch, resolve: boolean): Promise<string> {
  let at = (await checkFeedUrl(url, resolve)).toString();
  for (let hop = 0; hop <= 3; hop++) {
    const res = await f(at, { method: "GET", redirect: "manual", headers: { Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml" }, signal: AbortSignal.timeout(20_000) });
    const next = res.status >= 300 && res.status < 400 ? res.headers?.get("location") : null;
    if (next) {
      at = (await checkFeedUrl(new URL(next, at).toString(), resolve)).toString();
      continue;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    if (Number(res.headers?.get("content-length") ?? 0) > FEED_MAX_BYTES) throw new Error("The feed is larger than 5 MB");
    if (!res.body) {
      const t = await res.text();
      if (t.length > FEED_MAX_BYTES) throw new Error("The feed is larger than 5 MB");
      return t;
    }
    const reader = res.body.getReader();
    const parts: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > FEED_MAX_BYTES) { await reader.cancel(); throw new Error("The feed is larger than 5 MB"); }
      parts.push(value);
    }
    return Buffer.concat(parts).toString("utf8");
  }
  throw new Error("The feed redirected too many times");
}

/** The Monday of the week a date is in, YYYY-MM-DD. Pure. */
export function weekOf(d: Date): string {
  const t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  return new Date(t - ((new Date(t).getUTCDay() + 6) % 7) * 86_400_000).toISOString().slice(0, 10);
}

/**
 * Reads every feed and keeps the articles published in the `days` days up to `now` (no repeats, newest
 * first, at most 80). GET only, to the public feed addresses. A feed that can't be read is listed, not fatal.
 */
export async function collectDigest(sources: DigestSource[], o: { now?: Date; days?: number; fetchImpl?: typeof fetch } = {}): Promise<WeeklyDigest> {
  const now = o.now ?? new Date();
  const f = o.fetchImpl ?? fetch;
  const to = now.toISOString().slice(0, 10);
  const from = new Date(now.getTime() - ((o.days ?? 7) - 1) * 86_400_000).toISOString().slice(0, 10);
  const items: DigestItem[] = [];
  const errors: WeeklyDigest["errors"] = [];
  const seen = new Set<string>();
  await Promise.all(sources.map(async (s) => {
    try {
      for (const a of parseFeed(await fetchFeed(s.url, f, !o.fetchImpl))) {
        if (!a.date || a.date < from || a.date > to) continue;
        if (/msrc|security update guide/i.test(s.name) && !relevantSecurity(`${a.title} ${a.summary}`)) continue;
        const key = a.link.replace(/[?#].*$/, "").replace(/\/$/, "").toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        items.push({ ...a, date: a.date, source: s.name, kind: s.kind, ...classify(a.title, a.summary, s.kind) });
      }
    } catch (e) {
      errors.push({ source: s.name, error: (e as Error).message });
    }
  }));
  items.sort((a, b) => b.date.localeCompare(a.date) || a.title.localeCompare(b.title));
  return { id: weekOf(now), from, to, createdAt: now.toISOString(), items: items.slice(0, 80), errors };
}

// ------------------------------------------------------------------ keeping

const SOURCES_KEY = "digest:sources";

/** The feeds the digest reads (Settings' list, or the defaults). */
export async function digestSources(store: Pick<Store, "getState">): Promise<DigestSource[]> {
  const raw = await store.getState(SOURCES_KEY);
  try { return raw ? (JSON.parse(raw) as DigestSource[]) : DEFAULT_DIGEST_SOURCES; } catch { return DEFAULT_DIGEST_SOURCES; }
}

/** Saves the feeds to read: https addresses only, up to 40. An empty list goes back to the defaults. */
export async function setDigestSources(store: Pick<Store, "putState">, list: unknown): Promise<DigestSource[]> {
  if (!Array.isArray(list)) throw new Error("Send a list of feeds");
  const out = list.slice(0, 40).map((s: Record<string, unknown>) => {
    const name = String(s.name ?? "").trim().slice(0, 100);
    const url = String(s.url ?? "").trim();
    if (!name) throw new Error("Each feed needs a name");
    if (!/^https:\/\/[^\s]+$/i.test(url)) throw new Error(`${name}: the address must start with https://`);
    const kind = (["microsoft", "community", "bc"] as const).find((k) => k === s.kind) ?? "community";
    return { name, url, kind };
  });
  await store.putState(SOURCES_KEY, JSON.stringify(out.length ? out : DEFAULT_DIGEST_SOURCES));
  return out.length ? out : DEFAULT_DIGEST_SOURCES;
}

/** Keeps a week's digest (one record a week; running again in the week replaces it). */
export async function saveDigest(store: Pick<Store, "putRecord">, d: WeeklyDigest): Promise<void> {
  await store.putRecord("digest|all", d.id, d);
}

/** The digests kept, newest first. */
export async function listDigests(store: Pick<Store, "listRecords">, limit = 26): Promise<WeeklyDigest[]> {
  return (await store.listRecords<WeeklyDigest>("digest|all", 1000)).map((r) => r.data).sort((a, b) => b.id.localeCompare(a.id)).slice(0, limit);
}

// ------------------------------------------------------------------ writing it up

const fmtDay = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const line = (i: DigestItem) => `${i.title} (${i.source}, ${fmtDay(i.date)}). ${i.summary ? `${i.summary} ` : ""}${i.link}`;
const NONE = "No significant updates identified during the reporting period.";

/** The release plan features in an area with a preview or general availability date in the next `days` days. Pure. */
export function areaPlans(plans: ReleasePlanItem[], area: string, today: string, days = 90): { item: ReleasePlanItem; stage: string; date: string }[] {
  const a = DIGEST_AREAS.find((x) => x.name === area);
  if (!a) return [];
  const until = new Date(Date.parse(`${today}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
  return plans.filter((p) => a.plan.test(p.product))
    .map((p) => ({ item: p, n: nextStage(p, today) }))
    .filter((x): x is { item: ReleasePlanItem; n: { stage: "Early access" | "Preview" | "Generally available"; date: string } } => !!x.n && x.n.date >= today && x.n.date <= until)
    .map((x) => ({ item: x.item, stage: x.n.stage, date: x.n.date }))
    .sort((x, y) => x.date.localeCompare(y.date));
}

function waveLine(plans: ReleasePlanItem[], area: string, today: string): string | undefined {
  if (!plans.length) return undefined;
  const coming = areaPlans(plans, area, today);
  if (!coming.length) return "Release plans: nothing with a date in the next 90 days.";
  const auto = coming.filter((c) => isAutomatic(c.item)).length;
  const top = coming.slice(0, 3).map((c) => `${c.item.feature} (${c.stage.toLowerCase()} ${fmtDay(c.date)})`).join("; ");
  return `Release plans: ${coming.length} feature${coming.length === 1 ? "" : "s"} due in the next 90 days${auto ? `, ${auto} turning on automatically` : ""}. Soonest: ${top}.`;
}

/** A Message Center post as a digest line: its id, title, tags, act-by date and link. Pure. */
export function mcLine(m: McMessage): string {
  return `${m.id}: ${m.title}${m.tags.length ? ` [${m.tags.join(", ")}]` : ""}${m.actBy ? `. Act by ${fmtDay(m.actBy)}` : ""}${m.isMajorChange && !m.tags.some((t) => /major/i.test(t)) ? ". Major change" : ""}. ${m.link}`;
}

/**
 * The team's digest: a summary, then each area with its articles and what's coming in the release plans,
 * then security, licensing and deprecations, and (when a role is given) only what that role looks for. Pure.
 */
export function digestMessage(d: WeeklyDigest, plans: ReleasePlanItem[], o: { role?: string; mc?: McMessage[] } = {}): Message {
  const role = o.role ? DIGEST_ROLES.find((r) => r.name === o.role) : undefined;
  const wanted = (i: Pick<DigestItem, "area" | "flags">) => !role || role.areas.includes(i.area) || i.flags.some((f) => role.flags?.includes(f));
  const items = d.items.filter(wanted);
  // Message Center: posts changed this week, and act-by dates from the week on (soonest first).
  const mc = (o.mc ?? []).filter(wanted);
  const mcWeek = mc.filter((m) => m.updated >= d.from && m.updated <= d.to);
  const actBy = mc.filter((m) => m.actBy && m.actBy >= d.from).sort((a, b) => a.actBy!.localeCompare(b.actBy!));
  const areas = [...DIGEST_AREAS.map((a) => a.name), OTHER].filter((a) => !role || role.areas.includes(a));
  const sections: Message["sections"] = [];
  const byFlag = (f: DigestItem["flags"][number]) => items.filter((i) => i.flags.includes(f));
  sections.push({
    heading: "This week",
    lines: items.length
      ? [`${items.length} article${items.length === 1 ? "" : "s"} from ${new Set(items.map((i) => i.source)).size} sources.`,
        ...areas.map((a) => [a, items.filter((i) => i.area === a).length] as const).filter(([, n]) => n).map(([a, n]) => `${a}: ${n}`),
        ...(byFlag("security").length ? [`Security: ${byFlag("security").length} to check.`] : []),
        ...(byFlag("deprecation").length ? [`Deprecations and retirements: ${byFlag("deprecation").length}.`] : []),
        ...(mcWeek.length ? [`Message Center: ${mcWeek.length} post${mcWeek.length === 1 ? "" : "s"} from Microsoft this week.`] : [])]
      : [NONE]
  });
  if (actBy.length) sections.push({ heading: "Act by (Message Center)", lines: actBy.slice(0, 25).map(mcLine) });
  for (const a of areas) {
    const list = items.filter((i) => i.area === a);
    if (a === OTHER && !list.length) continue;
    const posts = mcWeek.filter((m) => m.area === a).map((m) => `Message Center: ${mcLine(m)}`);
    sections.push({ heading: a, lines: [...(list.length ? list.map(line) : posts.length ? [] : [NONE]), ...posts, ...(a === OTHER ? [] : [waveLine(plans, a, d.to)].filter((x): x is string => !!x))] });
  }
  for (const [f, heading] of [["security", "Security"], ["licensing", "Licensing and pricing"], ["deprecation", "Deprecations and retirements"]] as const) {
    sections.push({ heading, lines: byFlag(f).length ? byFlag(f).map((i) => `${i.title} (${fmtDay(i.date)}). ${i.link}`) : [NONE] });
  }
  if (!plans.length) sections.push({ heading: "Release plans", lines: ["Not imported yet: import them on Release wave impact to see what's coming in each area."] });
  if (d.errors.length) sections.push({ heading: "Feeds not read", lines: d.errors.map((e) => `${e.source}: ${e.error}`) });
  return {
    kind: "weekly",
    title: role ? `Weekly digest for ${role.name}: ${fmtDay(d.from)} to ${fmtDay(d.to)}` : `Weekly Microsoft Business Applications digest: ${fmtDay(d.from)} to ${fmtDay(d.to)}`,
    intro: role ? `${role.lens} From Microsoft's blogs, the security update guide and community blogs, published from ${fmtDay(d.from)} to ${fmtDay(d.to)}.` : `What Microsoft and the community published about Dynamics 365, Power Platform and Business Central from ${fmtDay(d.from)} to ${fmtDay(d.to)}, by area, with what's coming in the release plans.`,
    sections
  };
}

/** Matches an article to a Microsoft app name the console recognises (for the client version). */
const appWords = (product: string) => new RegExp(product.replace(/^Dynamics 365 /, "").replace(/\s*\(.*\)$/, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ - /g, ".{0,3}"), "i");

/**
 * The client's version: only the articles about what the environment has (the platform every Dataverse
 * environment uses, and the Microsoft apps its latest discovery snapshot shows), security items for those,
 * and the planned features coming in the next 90 days that touch it, its own components named. Pure.
 */
export function clientDigestMessage(d: WeeklyDigest, plans: ReleasePlanItem[], snap: Pick<DiscoverySnapshot, "solutions" | "components" | "dataModel">, client: string): Message {
  const products = snapshotProducts(snap);
  const platform = new Set(["Power Apps", "Power Automate", "Dataverse", "Power Platform"]);
  if (products.includes("Power Pages (portals)")) platform.add("Power Pages");
  if (products.includes("Copilot Studio")) platform.add("Copilot Studio");
  const fits = (i: DigestItem) => platform.has(i.area) || (i.area === "Dynamics 365" && products.some((p) => appWords(p).test(`${i.title} ${i.summary}`)));
  const items = d.items.filter(fits);
  const impacts = releaseImpact(plans, snap, d.to, { horizonDays: 90 }).filter((i) => i.automatic || i.components.length).slice(0, 15);
  const sections: Message["sections"] = [];
  sections.push({ heading: "News that affects you", lines: items.length ? items.map((i) => `${i.title} (${fmtDay(i.date)}). ${i.summary ? `${i.summary} ` : ""}${i.link}`) : ["Nothing published this week affects the Microsoft apps you use."] });
  const sec = items.filter((i) => i.flags.includes("security") || i.flags.includes("deprecation"));
  if (sec.length) sections.push({ heading: "Things to act on", lines: sec.map((i) => `${i.title}: we'll check this for you. ${i.link}`) });
  sections.push({
    heading: "Coming in the next 90 days",
    lines: !plans.length ? ["We'll add Microsoft's planned changes once the release plans are imported."]
      : impacts.length ? impacts.map((i) => `${i.item.feature} (${i.item.product}${i.next ? `, ${i.next.stage.toLowerCase()} ${fmtDay(i.next.date)}` : ""})${i.automatic ? ": turns on automatically" : ""}${i.components.length ? `; touches ${i.components.length + i.more} of your components, for example ${i.components.slice(0, 3).map((c) => c.name).join(", ")}` : ""}.`)
        : ["Nothing planned in the next 90 days touches your system or turns on automatically."]
  });
  sections.push({ heading: "What you have", lines: [products.length ? `Microsoft apps: ${products.join(", ")}.` : "The Power Platform (no Dynamics 365 apps found)."] });
  return {
    kind: "weekly-client",
    title: `${client}: Microsoft updates for ${fmtDay(d.from)} to ${fmtDay(d.to)}`,
    intro: `This week's Microsoft news and planned changes, picked for the apps ${client} uses.`,
    sections
  };
}
