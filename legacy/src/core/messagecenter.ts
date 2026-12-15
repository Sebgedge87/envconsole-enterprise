import type { Store } from "./store.js";
import type { GraphRead } from "./graphread.js";
import type { Alert } from "./alerts.js";
import type { EnvConfig } from "./config.js";
import type { ReleasePlanItem } from "./releaseplans.js";
import { classify, DIGEST_ROLES, mcLine, type DigestItem, type WeeklyDigest } from "./digest.js";
import type { Message } from "./monthlymessage.js";

/**
 * Microsoft 365 Message Center: the posts Microsoft writes to the tenant about each change, with its fixed
 * tags (Admin impact, User impact, New feature, Feature update, Retirement, Major change…), an act-by date,
 * the services it's about and a category. Read from Microsoft Graph (GET only; needs ServiceMessage.Read.All),
 * kept once a day, classified with the weekly digest's own areas and flags, and split by department (the
 * groups of the digest's roles). Only Dynamics 365, Power Platform, Business Central and Power BI posts are kept.
 */

/** One Message Center post, as kept. */
export interface McMessage {
  /** For example MC123456. */
  id: string;
  title: string;
  services: string[];
  tags: string[];
  /** planForChange, preventOrFixIssue or stayInformed. */
  category: string;
  isMajorChange: boolean;
  /** YYYY-MM-DD. */
  start?: string;
  /** YYYY-MM-DD: the date to act by, when Microsoft gives one. */
  actBy?: string;
  /** YYYY-MM-DD: last changed. */
  updated: string;
  summary: string;
  link: string;
  area: string;
  flags: DigestItem["flags"];
  /** Release plan features it announces (their ids). */
  plans?: string[];
}

/** The latest read. */
export interface McReport { checkedAt: string; messages: McMessage[]; error?: string }

const KEY = "messagecenter:latest";
/** Services and words that mark a post as about the products the console covers. */
const RELEVANT = /dynamics 365|power (apps|automate|platform|bi|pages)|dataverse|copilot studio|business central|microsoft fabric|\bfabric\b/i;
const day = (s?: string | null) => (s ? s.slice(0, 10) : undefined);
const text = (html: string) => html.replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, " ").trim();

/** A post as Graph returns it (the fields used). */
interface GraphMessage {
  id: string; title?: string; services?: string[]; tags?: string[]; category?: string; isMajorChange?: boolean;
  startDateTime?: string; actionRequiredByDateTime?: string | null; lastModifiedDateTime?: string; body?: { content?: string };
}

/** A post from Graph, classified, or undefined when it isn't about the products covered. Pure. */
export function toMessage(m: GraphMessage, all = false): McMessage | undefined {
  const services = m.services ?? [];
  const title = m.title ?? m.id;
  if (!all && !services.some((s) => RELEVANT.test(s)) && !RELEVANT.test(title)) return undefined;
  const summary = text(m.body?.content ?? "").slice(0, 600);
  const c = classify(`${title} ${services.join(" ")}`, summary, services.some((s) => /business central/i.test(s)) ? "bc" : "microsoft");
  const tags = m.tags ?? [];
  const flags = new Set(c.flags);
  if (tags.some((t) => /retire/i.test(t))) flags.add("deprecation");
  if (tags.some((t) => /privacy|security/i.test(t))) flags.add("security");
  return {
    id: m.id, title, services, tags, category: m.category ?? "", isMajorChange: !!m.isMajorChange || tags.some((t) => /major/i.test(t)),
    start: day(m.startDateTime), actBy: day(m.actionRequiredByDateTime), updated: day(m.lastModifiedDateTime) ?? "",
    summary, link: `https://admin.microsoft.com/#/MessageCenter/:/messages/${encodeURIComponent(m.id)}`, area: c.area, flags: [...flags]
  };
}

/**
 * Reads the posts changed in the last `days` days (90 by default), following Graph's pages. GET only.
 * A 403 is turned into a plain message about the missing permission.
 */
export async function readMessageCenter(graph: GraphRead, now = new Date(), o: { days?: number; all?: boolean } = {}): Promise<McMessage[]> {
  const since = new Date(now.getTime() - (o.days ?? 90) * 86_400_000).toISOString();
  const out: McMessage[] = [];
  let path: string | undefined = `/v1.0/admin/serviceAnnouncement/messages?$filter=${encodeURIComponent(`lastModifiedDateTime ge ${since}`)}&$top=100`;
  try {
    for (let page = 0; path && page < 30; page++) {
      const r: { value?: GraphMessage[]; "@odata.nextLink"?: string } = await graph(path);
      for (const m of r.value ?? []) { const x = toMessage(m, o.all); if (x) out.push(x); }
      const next: string | undefined = r["@odata.nextLink"];
      path = next ? next.replace(/^https:\/\/graph\.microsoft\.com/i, "") : undefined;
    }
  } catch (e) {
    const status = (e as { status?: number }).status;
    if (status === 401 || status === 403) throw new Error("Message Center couldn't be read: give the app registration the Microsoft Graph application permission ServiceMessage.Read.All (with admin consent).");
    throw e;
  }
  return out.sort((a, b) => b.updated.localeCompare(a.updated));
}

/** Links each post to the release plan features it announces: the feature's name in the post's title or text. Pure. */
export function linkPlans(messages: McMessage[], plans: ReleasePlanItem[]): McMessage[] {
  const named = plans.filter((p) => p.feature.length >= 12).map((p) => ({ id: p.id, name: p.feature.toLowerCase() }));
  return messages.map((m) => {
    const t = `${m.title} ${m.summary}`.toLowerCase();
    const hit = named.filter((p) => t.includes(p.name)).map((p) => p.id);
    return hit.length ? { ...m, plans: hit } : m;
  });
}

/** Keeps the latest read. */
export async function saveMessageCenter(store: Pick<Store, "putState">, r: McReport): Promise<void> {
  await store.putState(KEY, JSON.stringify(r));
}

/** The latest read, if there's been one. */
export async function loadMessageCenter(store: Pick<Store, "getState">): Promise<McReport | undefined> {
  const raw = await store.getState(KEY);
  try { return raw ? (JSON.parse(raw) as McReport) : undefined; } catch { return undefined; }
}

/** The departments: the groups of the weekly digest's roles, in their order. */
export const DEPARTMENTS: string[] = [...new Set(DIGEST_ROLES.map((r) => r.group))];

/** Whether a department wants a post: any of its roles covers the post's area or one of its flags. Pure. */
export function wantedBy(dept: string, m: Pick<McMessage, "area" | "flags">): boolean {
  return DIGEST_ROLES.some((r) => r.group === dept && (r.areas.includes(m.area) || m.flags.some((f) => r.flags?.includes(f))));
}

/** Act-by dates first (soonest), then major changes, then the newest. Pure. */
export function mcOrder(a: McMessage, b: McMessage): number {
  return (a.actBy ?? "9999").localeCompare(b.actBy ?? "9999") || Number(b.isMajorChange) - Number(a.isMajorChange) || b.updated.localeCompare(a.updated);
}

/** Each department's posts, in order. A post can be in several departments. Pure. */
export function byDepartment(messages: McMessage[]): { department: string; messages: McMessage[] }[] {
  return DEPARTMENTS.map((department) => ({ department, messages: messages.filter((m) => wantedBy(department, m)).sort(mcOrder) }));
}

/** Days from `now` to a YYYY-MM-DD date (negative once past). */
const daysTo = (d: string, now: Date) => Math.round((Date.parse(`${d}T00:00:00Z`) - Date.parse(`${now.toISOString().slice(0, 10)}T00:00:00Z`)) / 86_400_000);

/**
 * Alerts for the tenant (raised on the first environment only): an act-by date within 30, 14 or 7 days
 * (each step once), and each retirement once. Pure.
 */
export function mcAlerts(r: McReport | undefined, env: EnvConfig, first: boolean, now = new Date()): Alert[] {
  if (!r || !first) return [];
  const out: Alert[] = [];
  for (const m of r.messages) {
    if (m.actBy) {
      const d = daysTo(m.actBy, now);
      const step = d < 0 ? undefined : [7, 14, 30].find((s) => d <= s);
      if (step !== undefined) out.push({ id: `${env.name}|mc|${m.id}|${step}`, env: env.name, severity: step <= 7 ? "critical" : "warning", kind: "mc",
        title: `${m.id}: act by ${m.actBy} (${d === 0 ? "today" : `${d} day${d === 1 ? "" : "s"}`}): ${m.title}`, detail: `${m.tags.join(", ")} ${m.link}`.trim(), route: "#/digest" });
    }
    if (m.flags.includes("deprecation") && m.updated >= new Date(now.getTime() - 14 * 86_400_000).toISOString().slice(0, 10)) {
      out.push({ id: `${env.name}|mc|${m.id}|retirement`, env: env.name, severity: "warning", kind: "mc", title: `${m.id}: retirement: ${m.title}`, detail: m.link, route: "#/digest" });
    }
  }
  return out;
}

const longDay = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

/**
 * One department's digest for the week to `to`: Message Center posts it covers (what to act on by date,
 * retirements, new features, other changes this week), then the week's news articles for its roles, then
 * what each of its roles looks for. Pure.
 */
export function departmentDigest(dept: string, messages: McMessage[], o: { from: string; to: string; digest?: WeeklyDigest }): Message {
  if (!DEPARTMENTS.includes(dept)) throw new Error(`Unknown department. Departments: ${DEPARTMENTS.join(", ")}`);
  const mine = messages.filter((m) => wantedBy(dept, m)).sort(mcOrder);
  const week = mine.filter((m) => m.updated >= o.from && m.updated <= o.to);
  const act = mine.filter((m) => m.actBy && m.actBy >= o.from);
  const retire = week.filter((m) => m.flags.includes("deprecation") && !act.includes(m));
  const isNew = (m: McMessage) => m.tags.some((t) => /new feature/i.test(t));
  const fresh = week.filter((m) => isNew(m) && !act.includes(m) && !retire.includes(m));
  const other = week.filter((m) => !act.includes(m) && !retire.includes(m) && !fresh.includes(m));
  const roles = DIGEST_ROLES.filter((r) => r.group === dept);
  const news = (o.digest?.items ?? []).filter((i) => wantedBy(dept, i));
  const none = "Nothing this week.";
  const sections: Message["sections"] = [
    { heading: "This week", lines: [
      `${week.length} Message Center post${week.length === 1 ? "" : "s"} for ${dept} this week, ${act.length} with a date to act by.`,
      ...(o.digest ? [`${news.length} news article${news.length === 1 ? "" : "s"} for ${dept}.`] : [])] },
    { heading: "Act by", lines: act.length ? act.map(mcLine) : ["Nothing with a date to act by."] },
    { heading: "Retirements", lines: retire.length ? retire.map(mcLine) : [none] },
    { heading: "New features", lines: fresh.length ? fresh.map(mcLine) : [none] },
    { heading: "Other changes", lines: other.length ? other.map(mcLine) : [none] }
  ];
  if (o.digest) sections.push({ heading: "In the news", lines: news.length ? news.slice(0, 20).map((i) => `${i.title} (${i.source}). ${i.link}`) : [none] });
  sections.push({ heading: "Who it's for", lines: roles.map((r) => `${r.name}: ${r.lens}`) });
  return {
    kind: "weekly-department",
    title: `${dept}: Microsoft updates for ${longDay(o.from)} to ${longDay(o.to)}`,
    intro: `What Microsoft told the tenant in Message Center${o.digest ? " and the week's news" : ""} that matters to ${dept}, with the dates to act by first.`,
    sections
  };
}
