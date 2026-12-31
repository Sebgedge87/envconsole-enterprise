/**
 * Roadmap: a month-by-month timeline, for one client, of what Microsoft is changing that affects it.
 * - Features from the AI at Work roadmap (kept by Release wave impact) that touch each Dataverse
 *   environment, matched to its latest discovery snapshot (releaseImpact), one row per feature with
 *   the environments it affects;
 * - Retirements: Message Center posts about something being retired or deprecated, dated by their
 *   act-by date, and retired Microsoft products still installed (shown under "Now");
 * - Changes Microsoft plans (Message Center "plan for change" posts), dated by act-by or start date.
 * Reads only what the console has kept: no call to a client system.
 */
import { listDiscoveries } from "../../../legacy/src/core/cmdb.js";
import { loadMessageCenter, type McMessage } from "../../../legacy/src/core/messagecenter.js";
import { loadReleasePlans, releaseImpact, type ReleaseImpact } from "../../../legacy/src/core/releaseplans.js";
import { buildXlsx, type XCell } from "../../../platform/documents/xlsx.js";
import { HttpError, type RouteHandler } from "../../../platform/http/server.js";
import { legacyEnv, legacyStore } from "../../../platform/legacy/bridge.js";
import { retiredProducts } from "../health/deprecated.js";

/** One thing on the timeline. */
export interface RoadmapItem {
  id: string;
  /** "YYYY-MM", or "now" for something already retired and still installed. */
  month: string;
  date?: string;
  kind: "feature" | "retirement" | "change";
  product: string;
  title: string;
  /** Environments it affects (features and retired products). */
  envs: string[];
  detail?: string;
  /** Turns on by itself (features). */
  automatic?: boolean;
  /** In development, rolling out, launched; or a planner stage. */
  stage?: string;
  link?: string;
}

/** The Roadmap page's answer. */
export interface RoadmapAnswer {
  from: string;
  until: string;
  items: RoadmapItem[];
  sources: { roadmap?: { source: string; importedAt: string; count: number }; messageCenterAt?: string; snapshots: { env: string; at: string }[] };
  /** Dataverse environments with no discovery snapshot, so their features aren't matched. */
  missing: string[];
}

const RETIRE = /retir|deprecat|end of (support|life)|no longer (be )?(available|supported)|being removed/i;

/** Whether a Message Center post is about something being retired. Pure. */
export const isRetirement = (m: Pick<McMessage, "title" | "tags">) => m.tags.some((t) => /retire/i.test(t)) || RETIRE.test(m.title);

/** Features affecting each environment, one row per feature with all its environments. Pure. */
export function featureItems(per: { env: string; impacts: ReleaseImpact[] }[]): RoadmapItem[] {
  const by = new Map<string, RoadmapItem>();
  for (const { env, impacts } of per) {
    for (const i of impacts) {
      const date = i.next?.date;
      if (!date) continue;
      const old = by.get(i.item.id);
      if (old) { if (!old.envs.includes(env)) old.envs.push(env); continue; }
      // The roadmap mostly gives a month ("January CY2027"): then there's no day to show.
      const raw = { "Early access": i.item.earlyAccess, Preview: i.item.preview, "Generally available": i.item.ga }[i.next!.stage as "Preview"] ?? "";
      const exact = /\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{4}|^\d{5}$/.test(raw.trim());
      by.set(i.item.id, {
        id: `feature|${i.item.id}`, month: date.slice(0, 7), ...(exact ? { date } : {}), kind: "feature", product: i.item.product, title: i.item.feature, envs: [env],
        detail: i.because, automatic: i.automatic, stage: i.item.wave && !/wave/i.test(i.item.wave) ? i.item.wave : i.next?.stage
      });
    }
  }
  return [...by.values()];
}

/** Retirements and changes from Message Center (planned changes and posts with an act-by date), inside the period. Pure. */
export function messageItems(messages: McMessage[], from: string, until: string): RoadmapItem[] {
  const out: RoadmapItem[] = [];
  for (const m of messages) {
    const retire = isRetirement(m);
    // A change: Microsoft plans it, or gives a date to act by.
    if (!retire && m.category !== "planForChange" && !m.actBy) continue;
    const date = m.actBy ?? m.start;
    if (!date || date.slice(0, 7) < from.slice(0, 7) || date > until) continue;
    out.push({ id: `mc|${m.id}`, month: date.slice(0, 7), date, kind: retire ? "retirement" : "change", product: m.services.join(", ") || "Microsoft", title: m.title, envs: [],
      ...(m.summary ? { detail: m.summary.slice(0, 300) } : {}), stage: m.actBy ? "Act by" : "Starts", ...(m.link ? { link: m.link } : {}) });
  }
  return out;
}

/** Retired Microsoft products still installed, by environment. Pure. */
export function retiredItems(per: { env: string; solutions: { uniquename: string; friendlyname?: string }[] }[]): RoadmapItem[] {
  const by = new Map<string, RoadmapItem>();
  for (const { env, solutions } of per) {
    for (const p of retiredProducts(solutions)) {
      const old = by.get(p);
      if (old) old.envs.push(env);
      else by.set(p, { id: `retired|${p}`, month: "now", kind: "retirement", product: p.replace(/\s*\(.*$/, ""), title: p, envs: [env], detail: "Still installed. Plan the move before Microsoft removes it." });
    }
  }
  return [...by.values()];
}

const ORDER = { retirement: 0, change: 1, feature: 2 };

/** The whole timeline: now first, then month by month; within a month by date, retirements first. Pure. */
export function timeline(items: RoadmapItem[]): RoadmapItem[] {
  const key = (i: RoadmapItem) => (i.month === "now" ? "0000" : i.month);
  return [...items].sort((a, b) => key(a).localeCompare(key(b)) || (a.date ?? "").localeCompare(b.date ?? "") || ORDER[a.kind] - ORDER[b.kind] || a.title.localeCompare(b.title));
}

const KIND = { feature: "Feature", retirement: "Retirement", change: "Change" };
const monthName = (m: string) => (m === "now" ? "Now" : new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }));

/** The timeline as a report section: one row per item, month by month, as on the Roadmap page. Pure. */
export function timelineSection(items: RoadmapItem[]): { heading: string; text: string[]; table?: { header: string[]; rows: string[][] } } {
  const rows = timeline(items).map((i) => [
    monthName(i.month), i.date && i.month !== "now" ? new Date(`${i.date.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }) : "",
    KIND[i.kind] + (i.automatic ? " (turns on by itself)" : ""), i.product, i.title, i.stage ?? ""
  ]);
  if (!rows.length) return { heading: "Timeline", text: ["Nothing is planned in this period."] };
  return {
    heading: "Timeline",
    text: ["Everything in this report and Microsoft's planned changes and retirements from Message Center, month by month. The same timeline is on the Roadmap page."],
    table: { header: ["Month", "Day", "Kind", "Product", "What", "Stage"], rows }
  };
}

/** The timeline as a workbook. */
export function roadmapWorkbook(a: RoadmapAnswer): Buffer {
  const H = (s: string): XCell => ({ v: s, s: "head" });
  return buildXlsx([{
    name: "Roadmap", freezeRow: 1, widths: [16, 12, 12, 26, 60, 26, 16, 60],
    rows: [["Month", "Date", "Kind", "Product", "What", "Environments", "Stage", "Detail"].map(H),
      ...a.items.map((i) => [monthName(i.month), i.date ?? "", KIND[i.kind], i.product, i.title, i.envs.join(", "), [i.stage, i.automatic ? "turns on automatically" : ""].filter(Boolean).join(", "), i.detail ?? ""])]
  }], { title: "Roadmap" });
}

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** The Roadmap route. */
export const roadmap: Record<string, RouteHandler> = {
  "GET /api/supportview/updates/roadmap": async (c) => {
    if (!c.ctx.clientId) throw new HttpError(400, "Choose a client.");
    const months = Number(c.query.get("months") ?? 12);
    if (!Number.isInteger(months) || months < 1 || months > 24) throw new HttpError(400, "Choose 1 to 24 months.");
    const store = legacyStore(c.store, c.ctx);
    const now = new Date();
    const from = now.toISOString().slice(0, 10);
    const until = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + months, 0)).toISOString().slice(0, 10);
    const [{ items: plans, meta }, mc, kept] = await Promise.all([loadReleasePlans(store), loadMessageCenter(store), c.store.getState(`client/${c.ctx.clientId}/updates/latest`)]);
    // Message Center: the kept read, plus what Updates & hotfixes read last (newer when it ran later).
    const fromUpdates = kept ? ((JSON.parse(kept) as { messages?: McMessage[] }).messages ?? []) : [];
    const messages = [...new Map([...(mc?.messages ?? []), ...fromUpdates].map((m) => [m.id, m])).values()];
    const per: { env: string; impacts: ReleaseImpact[] }[] = [];
    const installed: { env: string; solutions: { uniquename: string; friendlyname?: string }[] }[] = [];
    const snapshots: RoadmapAnswer["sources"]["snapshots"] = [];
    const missing: string[] = [];
    for (const env of await c.directory.environments(c.ctx.clientId)) {
      if (env.kind !== "dataverse") continue;
      const [snap] = await listDiscoveries(store, legacyEnv(env).url, 1);
      if (!snap) { missing.push(env.name); continue; }
      snapshots.push({ env: env.name, at: snap.capturedAt });
      per.push({ env: env.name, impacts: releaseImpact(plans, snap, from, { horizonDays: months * 31 }).filter((i) => !i.next || i.next.date <= until) });
      installed.push({ env: env.name, solutions: snap.solutions.map((s) => ({ uniquename: s.uniqueName, friendlyname: s.name })) });
    }
    const answer: RoadmapAnswer = {
      from, until, items: timeline([...retiredItems(installed), ...messageItems(messages, from, until), ...featureItems(per)]),
      sources: { ...(meta ? { roadmap: meta } : {}), ...(mc?.checkedAt ? { messageCenterAt: mc.checkedAt } : {}), snapshots }, missing
    };
    if (c.query.get("format") === "xlsx") return { file: roadmapWorkbook(answer), type: XLSX, name: "roadmap.xlsx" };
    if (c.query.get("format")) throw new HttpError(400, "Choose Excel.");
    return answer;
  }
};
