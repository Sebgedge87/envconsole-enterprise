import { improvementsReport } from "./improvements.js";
import type { DataverseClient } from "./dataverse.js";
import type { EnvConfig } from "./config.js";
import type { Store } from "./store.js";
import { compareDiscoveries, discover, listDiscoveries, saveDiscovery } from "./cmdb.js";
import { captureSnapshot, compareSnapshots, type DriftItem, type EnvironmentSnapshot } from "./baselines.js";
import { appsAndFeatures, type Feature } from "./appsfeatures.js";
import { csvCell } from "./util.js";
import { tablesWorkbook, type CsvTable } from "./sheetexport.js";
import { loadReleasePlans, releaseImpact } from "./releaseplans.js";
import { keptPageLoads } from "./usage.js";

/**
 * Change tracking: a daily record of what changed in an environment (solutions, components, data model,
 * settings and processes switched on or off), and a monthly roll-up for the full audit.
 *
 * Each day is one record in `changes|<host>|<YYYY-MM>` with id `YYYY-MM-DD`; what the next day compares
 * against (the settings) is kept in `changes-latest:<origin>`. The discovery snapshot and the baseline are
 * saved as before, so the Configuration discovery and Snapshots pages keep working.
 *
 * Reads only, in the environment. Writes only to the console's own store.
 */

/** One change seen in a day. */
export interface DayChange {
  area: "Solution" | "Component" | "Data model" | "Setting" | "Process" | "App";
  change: "Added" | "Removed" | "Changed";
  type: string;
  name: string;
  detail: string;
  before?: string;
  after?: string;
  solutions?: string;
  modifiedBy?: string;
  modifiedOn?: string;
}

/** A setting's value as kept between days. */
export interface SettingValue {
  label: string;
  group: string;
  value: string | number | boolean | null;
}

/** What one daily run found. */
export interface DayRecord {
  /** The day (YYYY-MM-DD, UTC). */
  id: string;
  env: { name: string; url: string };
  capturedAt: string;
  /** When the run it was compared with was taken; missing on the first run (nothing to compare). */
  since?: string;
  counts: { added: number; changed: number; removed: number; total: number };
  byArea: Record<string, number>;
  /** The changes (the first CHANGES_KEPT; `more` says how many weren't kept). */
  changes: DayChange[];
  more: number;
  /** Parts that couldn't be read (the rest is still compared). */
  errors: string[];
}

/** A month of daily records, rolled up. */
export interface MonthChanges {
  month: string;
  days: number;
  daysWithChanges: number;
  counts: DayRecord["counts"];
  byArea: Record<string, number>;
  /** Who changed most (from the components' "modified by"). */
  byPerson: { name: string; changes: number }[];
  bySolution: { name: string; changes: number }[];
  perDay: { day: string; total: number }[];
}

/** How many changes one day keeps in full (the counts always cover all of them). */
export const CHANGES_KEPT = 250;

const host = (url: string) => new URL(url).host.toLowerCase();
/** The collection holding one environment's days in one month. */
export const dayCollection = (url: string, month: string) => `changes|${host(url)}|${month}`;
const latestKey = (url: string) => `changes-latest:${new URL(url).origin.toLowerCase()}`;
/** The day (UTC) as YYYY-MM-DD. */
export const dayOf = (d: Date) => d.toISOString().slice(0, 10);

const shown = (v: SettingValue["value"] | undefined) => (v === undefined ? "(not there)" : v === true ? "On" : v === false ? "Off" : v === null ? "(empty)" : String(v));

/** Settings as kept between days, by key. */
export function settingsOf(features: Feature[], apps: { name: string; uniqueName: string }[] = []): Record<string, SettingValue> {
  const out: Record<string, SettingValue> = {};
  for (const f of features) out[f.key] = { label: f.label, group: f.group, value: f.value };
  for (const a of apps) out[`app:${a.uniqueName}`] = { label: a.name, group: "Model-driven apps", value: true };
  return out;
}

/** Settings changed, added or removed between two days. Apps appear as added or removed. Pure. */
export function compareSettings(before: Record<string, SettingValue>, after: Record<string, SettingValue>): DayChange[] {
  const out: DayChange[] = [];
  for (const [k, a] of Object.entries(after)) {
    const b = before[k];
    const app = k.startsWith("app:");
    if (!b) out.push({ area: app ? "App" : "Setting", change: "Added", type: a.group, name: a.label, detail: app ? "App added" : `New setting: ${shown(a.value)}`, after: shown(a.value) });
    else if (b.value !== a.value) out.push({ area: "Setting", change: "Changed", type: a.group, name: a.label, detail: `${shown(b.value)} → ${shown(a.value)}`, before: shown(b.value), after: shown(a.value) });
  }
  for (const [k, b] of Object.entries(before)) {
    if (k in after) continue;
    const app = k.startsWith("app:");
    out.push({ area: app ? "App" : "Setting", change: "Removed", type: b.group, name: b.label, detail: app ? "App removed" : `Setting no longer there (was ${shown(b.value)})`, before: shown(b.value) });
  }
  return out.sort((x, y) => x.type.localeCompare(y.type) || x.name.localeCompare(y.name));
}

/** Processes (flows, workflows, business rules, plug-in steps) added, removed or switched on or off. Pure. */
export function processChanges(drift: DriftItem[]): DayChange[] {
  const change = { added: "Added", removed: "Removed", changed: "Changed" } as const;
  const kinds: Record<string, string> = { flow: "Cloud flow", workflow: "Workflow", rule: "Business rule", plugin: "Plug-in step" };
  const word = (v?: string) => (v === "enabled" ? "On" : v === "disabled" ? "Off" : v ?? "");
  return drift
    .filter((d) => d.category === "component")
    .map((d) => {
      const kind = d.key.split(":")[0] ?? "";
      const detail = d.kind === "changed" ? (d.after === "enabled" ? "Turned on" : d.after === "disabled" ? "Turned off" : `${word(d.before)} → ${word(d.after)}`) : d.kind === "added" ? `Added (${word(d.after)})` : "Removed";
      return { area: "Process" as const, change: change[d.kind], type: kinds[kind] ?? "Process", name: d.name, detail, before: d.before && word(d.before), after: d.after && word(d.after) };
    });
}

/** Counts by kind and by area. Pure. */
export function countChanges(changes: DayChange[]): { counts: DayRecord["counts"]; byArea: Record<string, number> } {
  const counts = { added: 0, changed: 0, removed: 0, total: changes.length };
  const byArea: Record<string, number> = {};
  for (const c of changes) {
    counts[c.change === "Added" ? "added" : c.change === "Removed" ? "removed" : "changed"]++;
    byArea[c.area] = (byArea[c.area] ?? 0) + 1;
  }
  return { counts, byArea };
}

/**
 * Takes the day's snapshot of one environment and records what changed since the last run: solutions,
 * components and the data model (configuration discovery), settings and apps (the organization row and
 * OrgDbOrgSettings), and processes switched on or off (the baseline). A part that can't be read is noted;
 * the rest is still compared. Running again on the same day replaces that day's record.
 *
 * Called by: pcx changes daily, the scheduled monitor (monitoring.ts) and POST /api/changes/run.
 */
export async function dailyChanges(client: DataverseClient, env: EnvConfig, store: Store, o: { now?: Date } = {}): Promise<DayRecord> {
  const now = o.now ?? new Date();
  const errors: string[] = [];
  const first = (e: unknown) => String((e as Error).message).split("\n")[0]!;
  const changes: DayChange[] = [];
  let since: string | undefined;

  // Solutions, components and data model: compared with the last discovery snapshot.
  try {
    const [previous] = await listDiscoveries(store, env.url, 1);
    const snap = await discover(client, env, { now, days: 1 });
    await saveDiscovery(store, snap);
    for (const [k, v] of Object.entries(snap.errors)) errors.push(`${k}: ${v}`);
    if (previous) {
      since = previous.capturedAt;
      for (const c of compareDiscoveries(previous, snap)) changes.push({ area: c.area, change: c.change, type: c.type, name: c.name, detail: c.detail, solutions: c.solutions, modifiedBy: c.modifiedBy, modifiedOn: c.modifiedOn });
    }
  } catch (e) {
    errors.push(`Solutions and components couldn't be read: ${first(e)}`);
  }

  // Processes on or off, and settings and apps: compared with what was kept from the last daily run.
  // (Kept here, not in the hourly baselines, so a day's changes are a day's.)
  const raw = await store.getState(latestKey(env.url)).catch(() => undefined);
  const before = raw ? (JSON.parse(raw) as { capturedAt: string; settings?: Record<string, SettingValue>; processes?: EnvironmentSnapshot }) : undefined;
  const keep: { capturedAt: string; settings?: Record<string, SettingValue>; processes?: EnvironmentSnapshot } = { capturedAt: now.toISOString(), settings: before?.settings, processes: before?.processes };
  try {
    const snap = await captureSnapshot(client, now);
    snap.environmentUrl = env.url;
    if (before?.processes) changes.push(...processChanges(compareSnapshots(before.processes, snap)));
    keep.processes = snap;
  } catch (e) {
    errors.push(`Processes couldn't be read: ${first(e)}`);
  }
  try {
    const af = await appsAndFeatures(client, env);
    errors.push(...af.errors);
    // Only compared and kept when the settings were read, so a failed read doesn't look like every setting removed.
    if (af.features.length) {
      const settings = settingsOf(af.features, af.apps);
      if (before?.settings && Object.keys(before.settings).length) changes.push(...compareSettings(before.settings, settings));
      keep.settings = settings;
    }
  } catch (e) {
    errors.push(`Settings couldn't be read: ${first(e)}`);
  }
  if (before) since ??= before.capturedAt;
  await store.putState(latestKey(env.url), JSON.stringify(keep));

  const { counts, byArea } = countChanges(changes);
  const record: DayRecord = {
    id: dayOf(now), env: { name: env.label || env.name, url: env.url }, capturedAt: now.toISOString(), since,
    counts, byArea, changes: changes.slice(0, CHANGES_KEPT).map((c) => ({ ...c, detail: c.detail.slice(0, 300) })), more: Math.max(0, changes.length - CHANGES_KEPT), errors
  };
  await store.putRecord(dayCollection(env.url, record.id.slice(0, 7)), record.id, record);
  return record;
}

/** One environment's daily records in a month (YYYY-MM), oldest first. */
export async function monthDays(store: Store, url: string, month: string): Promise<DayRecord[]> {
  return (await store.listRecords<DayRecord>(dayCollection(url, month), 40)).map((r) => r.data).sort((a, b) => a.id.localeCompare(b.id));
}

/** Whether today's run has been done for an environment (so a schedule runs it once a day). */
export async function ranToday(store: Store, url: string, now = new Date()): Promise<boolean> {
  return !!(await store.getRecord(dayCollection(url, dayOf(now).slice(0, 7)), dayOf(now)));
}

/** A month of daily records rolled up: totals, by area, who and which solutions changed most, and per day. Pure. */
export function monthChanges(month: string, days: DayRecord[]): MonthChanges {
  const counts = { added: 0, changed: 0, removed: 0, total: 0 };
  const byArea: Record<string, number> = {};
  const people = new Map<string, number>();
  const sols = new Map<string, number>();
  for (const d of days) {
    for (const k of ["added", "changed", "removed", "total"] as const) counts[k] += d.counts[k];
    for (const [a, n] of Object.entries(d.byArea)) byArea[a] = (byArea[a] ?? 0) + n;
    for (const c of d.changes) {
      if (c.modifiedBy) people.set(c.modifiedBy, (people.get(c.modifiedBy) ?? 0) + 1);
      if (c.area === "Component" && c.solutions) for (const s of c.solutions.split(", ")) sols.set(s, (sols.get(s) ?? 0) + 1);
      else if (c.area === "Solution") sols.set(c.name, (sols.get(c.name) ?? 0) + 1);
    }
  }
  const top = (m: Map<string, number>) => [...m].map(([name, changes]) => ({ name, changes })).sort((a, b) => b.changes - a.changes || a.name.localeCompare(b.name)).slice(0, 10);
  return {
    month, days: days.length, daysWithChanges: days.filter((d) => d.counts.total > 0).length, counts, byArea,
    byPerson: top(people), bySolution: top(sols), perDay: days.map((d) => ({ day: d.id, total: d.counts.total }))
  };
}

const csv = (rows: unknown[][]) => rows.map((r) => r.map((v) => csvCell(v === undefined || v === null ? "" : String(v))).join(",")).join("\r\n");

/** Days' changes as tables: a summary per day and every change. */
export function changesTables(envName: string, days: DayRecord[]): CsvTable[] {
  const sub = envName;
  return [
    { title: "Changes by day", subtitle: sub, csv: csv([["Day", "Compared with", "Added", "Changed", "Removed", "Total", "Not shown", "Couldn't read"], ...days.map((d) => [d.id, d.since ?? "First run", d.counts.added, d.counts.changed, d.counts.removed, d.counts.total, d.more || "", d.errors.join("; ")])]) },
    { title: "Changes", subtitle: sub, csv: csv([["Day", "Area", "Change", "Type", "Name", "Detail", "Before", "After", "Solutions or publisher", "Modified by", "Modified on"],
      ...days.flatMap((d) => d.changes.map((c) => [d.id, c.area, c.change, c.type, c.name, c.detail, c.before, c.after, c.solutions, c.modifiedBy, c.modifiedOn]))]) }
  ];
}

/** Days' changes as a branded Excel workbook. */
export function changesWorkbook(envName: string, days: DayRecord[]): Buffer {
  return tablesWorkbook(changesTables(envName, days), `Changes: ${envName}`);
}

// ------------------------------------------------------------------ the monthly full audit

/** One environment's monthly audit: the health check, the month's changes, sign-ins and storage. */
export interface MonthlyAudit {
  /** The month audited (YYYY-MM). */
  id: string;
  env: { name: string; url: string };
  ranAt: string;
  health?: { score: number | null; label: string; red: number; amber: number; previousScore?: number | null; worse: number; better: number };
  changes: MonthChanges;
  signIns?: { activeUsers: number; signIns: number; accessLogged: boolean };
  /** Storage at the end of the month, in megabytes. */
  storage?: { date: string; databaseMb: number; fileMb: number; logMb: number };
  /** Page loads in the month, from Application Insights (when it's connected and the month was read). */
  pageLoad?: { avgMs: number; p95Ms: number; views: number };
  /** Microsoft's release plans coming in the next 90 days that affect it (when the plans are imported). */
  releases?: { coming: number; automatic: number; touchYours: number; top: { product: string; feature: string; date?: string; automatic: boolean }[] };
  /** Checks fixed in the month (red or amber at the last check before it, green at its last check), and time saved (an estimate). */
  improvements?: { fixed: number; worse: number; titles: string[]; minutesPerWeek: number };
  /** Power Pages sites in the environment (when it has any): findings and changes in the month. */
  powerPages?: { sites: number; red: number; amber: number; changes: number };
  /** Reports written for it (on your own machine). */
  files: string[];
  errors: string[];
}

const monthlyCollection = (url: string) => `monthly|${host(url)}`;

/** The month before `now` (YYYY-MM): the 1st's audit covers the month just finished. */
export function previousMonth(now: Date): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  return d.toISOString().slice(0, 7);
}

/** What the monthly audit is given: the parts that need more than the environment (made by the caller). */
export interface MonthlyParts {
  /** The health check result (already run and saved by the caller), or an error. */
  health?: { score?: { value: number | null; label: string } | null; areas: { red: number; amber: number }[]; previous?: { score?: number | null; changes: { worse: unknown[]; better: unknown[] } } } | { error: string };
  /** One person per entry: days active in the month and sign-ins (from user activity), or an error. */
  signIns?: { people: { days: number; signIns: number }[]; accessLogged: boolean } | { error: string };
  storage?: { date: string; databaseMb: number; fileMb: number; logMb: number }[];
  /** The environment's Power Pages sites, already summed up by the caller (none when it has no sites). */
  powerPages?: { sites: number; red: number; amber: number; changes: number } | { error: string };
}

/**
 * Builds and keeps one environment's monthly audit from the month's daily records and the parts given.
 * Running it again for the same month replaces it.
 *
 * Called by: pcx audit monthly, the scheduled monitor and POST /api/changes/monthly.
 */
export async function monthlyAudit(store: Store, env: EnvConfig, month: string, parts: MonthlyParts, o: { now?: Date; files?: string[] } = {}): Promise<MonthlyAudit> {
  const errors: string[] = [];
  const days = await monthDays(store, env.url, month);
  const out: MonthlyAudit = { id: month, env: { name: env.label || env.name, url: env.url }, ranAt: (o.now ?? new Date()).toISOString(), changes: monthChanges(month, days), files: o.files ?? [], errors };
  if (!days.length) errors.push("No daily change records for this month: run pcx changes daily each day (pcx schedule install sets that up).");
  const h = parts.health;
  if (h && "error" in h) errors.push(`Health check: ${h.error}`);
  else if (h) {
    out.health = {
      score: h.score?.value ?? null, label: h.score?.label ?? "", red: h.areas.reduce((n, a) => n + a.red, 0), amber: h.areas.reduce((n, a) => n + a.amber, 0),
      previousScore: h.previous?.score, worse: h.previous?.changes.worse.length ?? 0, better: h.previous?.changes.better.length ?? 0
    };
  }
  const s = parts.signIns;
  if (s && "error" in s) errors.push(`Sign-ins: ${s.error}`);
  else if (s) out.signIns = { activeUsers: s.people.filter((p) => p.days > 0).length, signIns: s.people.reduce((n, p) => n + p.signIns, 0), accessLogged: s.accessLogged };
  const inMonth = (parts.storage ?? []).filter((r) => r.date.startsWith(month)).sort((a, b) => a.date.localeCompare(b.date));
  const last = inMonth.at(-1);
  if (last) out.storage = { date: last.date, databaseMb: last.databaseMb, fileMb: last.fileMb, logMb: last.logMb };
  const pp = parts.powerPages;
  if (pp && "error" in pp) errors.push(`Power Pages: ${pp.error}`);
  else if (pp) out.powerPages = pp;
  // Checks fixed in the month, from the health trend (the same sums as the Improvements page).
  try {
    const [imp] = (await improvementsReport(store, [env], month, month)).envs;
    if (imp?.health) out.improvements = { fixed: imp.health.fixed.length, worse: imp.health.worse, titles: imp.health.fixed.slice(0, 20).map((f) => f.title), minutesPerWeek: imp.minutesPerWeek };
  } catch {
    // No trend yet: nothing to say about fixes.
  }
  const perf = (await keptPageLoads(store, env.url).catch(() => [])).find((p) => p.month === month);
  if (perf) out.pageLoad = { avgMs: perf.avgMs, p95Ms: perf.p95Ms, views: perf.views };
  // What's coming in Microsoft's release plans (from the latest discovery snapshot; nothing more is read).
  try {
    const { items } = await loadReleasePlans(store);
    const [snap] = items.length ? await listDiscoveries(store, env.url, 1) : [];
    if (snap) {
      const r = releaseImpact(items, snap, (o.now ?? new Date()).toISOString().slice(0, 10), { horizonDays: 90 });
      out.releases = { coming: r.length, automatic: r.filter((i) => i.automatic).length, touchYours: r.filter((i) => i.components.length).length,
        top: r.filter((i) => i.automatic || i.components.length).slice(0, 10).map((i) => ({ product: i.item.product, feature: i.item.feature, date: i.next?.date, automatic: i.automatic })) };
    }
  } catch (e) {
    errors.push(`Release plans: ${(e as Error).message}`);
  }
  await store.putRecord(monthlyCollection(env.url), month, out);
  return out;
}

/** Saves a monthly audit again (for example with the reports written for it). */
export async function saveMonthlyAudit(store: Store, audit: MonthlyAudit): Promise<void> {
  await store.putRecord(monthlyCollection(audit.env.url), audit.id, audit);
}

/** One environment's monthly audits, newest first. */
export async function monthlyAudits(store: Store, url: string, limit = 36): Promise<MonthlyAudit[]> {
  return (await store.listRecords<MonthlyAudit>(monthlyCollection(url), 200)).map((r) => r.data).sort((a, b) => b.id.localeCompare(a.id)).slice(0, limit);
}

/** Whether a month's audit has been done for an environment. */
export async function auditedMonth(store: Store, url: string, month: string): Promise<boolean> {
  return !!(await store.getRecord(monthlyCollection(url), month));
}

/** Monthly audits as tables: a summary per environment, then each one's changes by area. */
export function monthlyTables(audits: MonthlyAudit[], days: Map<string, DayRecord[]>): CsvTable[] {
  const month = audits[0]?.id ?? "";
  const areas = [...new Set(audits.flatMap((a) => Object.keys(a.changes.byArea)))].sort();
  return [
    { title: "Monthly audit", subtitle: month, csv: csv([["Environment", "Month", "Health score", "Rating", "Score last time", "Red", "Amber", "Worse since last", "Better since last", "Changes", "Days with changes", "Days recorded", "People who signed in", "Sign-ins", "Database (MB)", "File (MB)", "Log (MB)", "Page load average (ms)", "Page load 95% (ms)", "Release plans coming (90 days)", "Automatic", "Touch your components", "Notes"],
      ...audits.map((a) => [a.env.name, a.id, a.health?.score, a.health?.label, a.health?.previousScore, a.health?.red, a.health?.amber, a.health?.worse, a.health?.better, a.changes.counts.total, a.changes.daysWithChanges, a.changes.days,
        a.signIns?.activeUsers, a.signIns?.signIns, a.storage?.databaseMb, a.storage?.fileMb, a.storage?.logMb, a.pageLoad?.avgMs, a.pageLoad?.p95Ms, a.releases?.coming, a.releases?.automatic, a.releases?.touchYours, a.errors.join("; ")])]) },
    { title: "Coming from Microsoft", subtitle: `${month}: next 90 days, automatic or touching your components`, csv: csv([["Environment", "Product", "Feature", "Date", "Turns on"], ...audits.flatMap((a) => (a.releases?.top ?? []).map((r) => [a.env.name, r.product, r.feature, r.date, r.automatic ? "Automatically" : "When turned on"]))]) },
    { title: "Changes by area", subtitle: month, csv: csv([["Environment", ...areas, "Total"], ...audits.map((a) => [a.env.name, ...areas.map((k) => a.changes.byArea[k] ?? 0), a.changes.counts.total])]) },
    { title: "Who changed most", subtitle: month, csv: csv([["Environment", "Person", "Changes"], ...audits.flatMap((a) => a.changes.byPerson.map((p) => [a.env.name, p.name, p.changes]))]) },
    ...audits.flatMap((a) => changesTables(a.env.name, days.get(a.env.url) ?? []).slice(1).map((t) => ({ ...t, title: `Changes ${a.env.name}`.slice(0, 31) })))
  ];
}

/** The monthly audit as a branded Excel workbook. */
export function monthlyWorkbook(audits: MonthlyAudit[], days: Map<string, DayRecord[]>): Buffer {
  return tablesWorkbook(monthlyTables(audits, days), `Monthly audit ${audits[0]?.id ?? ""}`);
}
