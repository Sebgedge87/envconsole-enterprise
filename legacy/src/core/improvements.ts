import type { Store } from "./store.js";
import type { EnvConfig } from "./config.js";
import type { DataverseClient } from "./dataverse.js";
import type { AreaId } from "./health.js";
import type { ReclaimReport } from "./licencereclaim.js";
import { healthTrend, type HealthTrendPoint } from "./healthtrend.js";
import { healthScore } from "./healthscore.js";
import { keptPageLoads, type PerfMonth } from "./usage.js";
import { dailySeries, listFlowRuns, listPluginLogs } from "./runs.js";
import { bcMonthlyAudits, type BcMonthlyAudit } from "./bcmonthly.js";

/**
 * Improvement stats over a period, from what the console already keeps: the health trend (score, red and
 * amber findings, checks fixed by area), licences (a monthly snapshot of licences to reclaim, times a cost
 * per licence), page loads (Application Insights, kept monthly), process completion (flow and plug-in runs,
 * recorded once a day by the scheduled monitor) and time saved (an estimate per fixed check, by area, set
 * in Settings and labelled as an estimate everywhere it's shown).
 *
 * Nothing here reads an environment except recordProcessDay (GET only, called by the monitor).
 */

/** What an admin sets for the estimates. */
export interface ImprovementSettings {
  /** Cost of one licence a month (in `currency`), for the saving from licences freed. 0 leaves it out. */
  licenceCost: number;
  currency: string;
  /** What an hour of a person's time costs (in `currency`), to put time saved in money. 0 leaves it out. */
  hourlyRate: number;
  /** Minutes a week saved by each check fixed, by area (an estimate). */
  minutesPerFix: Partial<Record<AreaId, number>>;
}

/** The estimates the console starts with. */
export const DEFAULT_IMPROVEMENT_SETTINGS: ImprovementSettings = {
  licenceCost: 0, currency: "GBP", hourlyRate: 0,
  minutesPerFix: { processes: 30, design: 15, integration: 15, security: 10, alm: 10, data: 10, code: 5, powerpages: 10 }
};

const SETTINGS_KEY = "improvements:settings";

/** The estimates in use (the defaults with what an admin changed). */
export async function improvementSettings(store: Pick<Store, "getState">): Promise<ImprovementSettings> {
  const raw = await store.getState(SETTINGS_KEY);
  try { return raw ? checkSettings(JSON.parse(raw)) : DEFAULT_IMPROVEMENT_SETTINGS; } catch { return DEFAULT_IMPROVEMENT_SETTINGS; }
}

/** Checks submitted estimates, filling gaps from the defaults. Throws a plain message when a value is out of range. */
export function checkSettings(input: unknown): ImprovementSettings {
  if (!input || typeof input !== "object") throw new Error("The settings must be an object");
  const m = input as Record<string, unknown>;
  const num = (v: unknown, max: number, what: string) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0 || n > max) throw new Error(`${what} must be a number from 0 to ${max}`);
    return Math.round(n * 100) / 100;
  };
  const minutes: Partial<Record<AreaId, number>> = { ...DEFAULT_IMPROVEMENT_SETTINGS.minutesPerFix };
  if (m.minutesPerFix !== undefined) {
    if (!m.minutesPerFix || typeof m.minutesPerFix !== "object") throw new Error("minutesPerFix must be an object of area: minutes");
    for (const [k, v] of Object.entries(m.minutesPerFix as Record<string, unknown>)) {
      if (!(k in DEFAULT_IMPROVEMENT_SETTINGS.minutesPerFix)) throw new Error(`"${k}" isn't an area`);
      minutes[k as AreaId] = num(v, 2400, `Minutes for ${k}`);
    }
  }
  const currency = m.currency === undefined ? DEFAULT_IMPROVEMENT_SETTINGS.currency : String(m.currency).toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error("The currency must be a three-letter code, such as GBP");
  return { licenceCost: m.licenceCost === undefined ? 0 : num(m.licenceCost, 10_000, "The licence cost"), currency,
    hourlyRate: m.hourlyRate === undefined ? 0 : num(m.hourlyRate, 10_000, "The hourly rate"), minutesPerFix: minutes };
}

/** Saves the estimates (Admin). */
export async function setImprovementSettings(store: Pick<Store, "putState">, input: unknown): Promise<ImprovementSettings> {
  const s = checkSettings(input);
  await store.putState(SETTINGS_KEY, JSON.stringify(s));
  return s;
}

// ------------------------------------------------------------------ kept monthly and daily

/** Licences to reclaim, as kept for a month (totals only, no names). */
export interface LicenceMonth { month: string; holders: number; reclaim: number; check: number; light: number; at: string }

const LICENCES = "licences|all";
const monthOf = (iso: string) => iso.slice(0, 7);

/** Keeps this month's licence totals from a licences-to-reclaim report (the latest of the month wins). */
export async function saveLicenceMonth(store: Pick<Store, "putRecord">, r: ReclaimReport): Promise<LicenceMonth> {
  const rec: LicenceMonth = { month: monthOf(r.ranAt), holders: r.totals.holders, reclaim: r.totals.reclaim, check: r.totals.check, light: r.totals.light, at: r.ranAt };
  await store.putRecord(LICENCES, rec.month, rec);
  return rec;
}

/** Every month's licence totals kept, oldest first. */
export async function licenceMonths(store: Pick<Store, "listRecords">): Promise<LicenceMonth[]> {
  return (await store.listRecords<LicenceMonth>(LICENCES, 100)).map((r) => r.data).sort((a, b) => a.month.localeCompare(b.month));
}

/** One day's flow and plug-in runs, kept for process completion. */
export interface ProcessDay { day: string; flowSucceeded: number; flowFailed: number; pluginSucceeded: number; pluginFailed: number }

const processCollection = (url: string) => `process|${new URL(url).host.toLowerCase()}`;

/**
 * Records yesterday's (UTC) flow runs and plug-in trace logs for an environment, once. Reads only.
 *
 * Called by: the scheduled monitor's daily step.
 */
export async function recordProcessDay(client: DataverseClient, store: Store, env: EnvConfig, now = new Date()): Promise<ProcessDay> {
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const start = new Date(end.getTime() - 86_400_000);
  const day = start.toISOString().slice(0, 10);
  const kept = await store.getRecord<ProcessDay>(processCollection(env.url), day);
  if (kept) return kept;
  const [flows, logs] = await Promise.all([
    listFlowRuns(client, start, { max: 5000 }).then((r) => r.runs.filter((x) => x.start < end.toISOString())),
    listPluginLogs(client, start, { max: 5000 }).then((l) => l.filter((x) => x.at < end.toISOString()), () => [])
  ]);
  const p = dailySeries(flows, logs, start, start).find((d) => d.day === day);
  const rec: ProcessDay = { day, flowSucceeded: p?.flowSucceeded ?? 0, flowFailed: p?.flowFailed ?? 0, pluginSucceeded: p?.pluginSucceeded ?? 0, pluginFailed: p?.pluginFailed ?? 0 };
  await store.putRecord(processCollection(env.url), day, rec);
  return rec;
}

/** The days of process completion kept for an environment, oldest first. */
export async function processDays(store: Pick<Store, "listRecords">, url: string): Promise<ProcessDay[]> {
  return (await store.listRecords<ProcessDay>(processCollection(url), 800)).map((r) => r.data).sort((a, b) => a.day.localeCompare(b.day));
}

// ------------------------------------------------------------------ the report

/** A month's process completion: runs and the share that succeeded. */
export interface ProcessMonth { month: string; flowRuns: number; flowRate: number | null; pluginRuns: number; pluginFailed: number; days: number }

/** One check that was red or amber at the start of the period and passes at the end. */
export interface FixedCheck { id: string; area: AreaId; title: string; from: "red" | "amber" }

/** One environment's improvements over the period. */
export interface EnvImprovements {
  env: string;
  url: string;
  health?: {
    from: { at: string; score: number | null; red: number; amber: number };
    to: { at: string; score: number | null; red: number; amber: number };
    fixed: FixedCheck[];
    /** Checks that got worse (passing or amber at the start, red or amber at the end). */
    worse: number;
    byMonth: { month: string; score: number | null; red: number; amber: number }[];
  };
  pageLoad?: { from: PerfMonth; to: PerfMonth; byMonth: { month: string; avgMs: number; p95Ms: number }[] };
  process: ProcessMonth[];
  /** Estimated minutes a week saved by the checks fixed (an estimate, from Settings). */
  minutesPerWeek: number;
}

/** Improvements across environments over a span of months. */
export interface ImprovementsReport {
  from: string;
  to: string;
  envs: EnvImprovements[];
  licences?: { from: LicenceMonth; to: LicenceMonth; byMonth: LicenceMonth[]; freed: number; savingPerMonth: number };
  settings: ImprovementSettings;
  /** Business Central environments, from their monthly audits (when any are chosen and audited). */
  bc?: BcImprovements[];
  /** Estimated hours a month saved across environments. */
  hoursPerMonth: number;
}

/** One Business Central environment's improvements over the period, from its monthly audits. */
export interface BcImprovements {
  env: string;
  from: { month: string; score: number | null; red: number; amber: number };
  to: { month: string; score: number | null; red: number; amber: number };
  /** Checks fixed in the months after the start (their titles). */
  fixed: string[];
  byMonth: { month: string; score: number | null; red: number; amber: number }[];
}

const inSpan = (month: string, from: string, to: string) => month >= from && month <= to;

/** Business Central improvements from the audits kept (newest first, as bcMonthlyAudits gives them). Pure. */
export function bcImprovements(env: string, audits: BcMonthlyAudit[], from: string, to: string): BcImprovements | undefined {
  const old = [...audits].sort((a, b) => a.id.localeCompare(b.id));
  const inside = old.filter((a) => inSpan(a.id, from, to));
  const start = old.filter((a) => a.id < from).at(-1) ?? inside[0];
  const end = inside.at(-1);
  if (!start || !end) return undefined;
  const pick = (a: BcMonthlyAudit) => ({ month: a.id, score: a.score, red: a.red, amber: a.amber });
  return { env, from: pick(start), to: pick(end), fixed: [...new Set(inside.filter((a) => a.id > start.id).flatMap((a) => a.fixed))], byMonth: inside.map(pick) };
}
const findingCounts = (p: HealthTrendPoint) => ({ at: p.ranAt, score: p.score ?? healthScore(p.areas).value, red: p.red, amber: p.amber });

/** Checks fixed between two runs (red or amber, then green), and how many got worse. Pure. */
export function fixedBetween(a: HealthTrendPoint, b: HealthTrendPoint): { fixed: FixedCheck[]; worse: number } {
  const after = new Map(b.findings.filter((f) => !f.error).map((f) => [f.id, f]));
  const fixed: FixedCheck[] = [];
  let worse = 0;
  for (const f of a.findings) {
    if (f.error) continue;
    const now = after.get(f.id);
    if ((f.rag === "red" || f.rag === "amber") && now?.rag === "green") fixed.push({ id: f.id, area: f.area, title: f.title, from: f.rag });
    if (now && !now.error && (now.rag === "red" || now.rag === "amber") && (f.rag === "green" || (f.rag === "amber" && now.rag === "red"))) worse++;
  }
  return { fixed: fixed.sort((x, y) => x.area.localeCompare(y.area) || x.title.localeCompare(y.title)), worse };
}

/** Process completion by month from the days kept. Pure. */
export function processByMonth(days: ProcessDay[]): ProcessMonth[] {
  const by = new Map<string, ProcessMonth & { ok: number }>();
  for (const d of days) {
    const m = by.get(d.day.slice(0, 7)) ?? { month: d.day.slice(0, 7), flowRuns: 0, flowRate: null, pluginRuns: 0, pluginFailed: 0, days: 0, ok: 0 };
    m.flowRuns += d.flowSucceeded + d.flowFailed;
    m.ok += d.flowSucceeded;
    m.pluginRuns += d.pluginSucceeded + d.pluginFailed;
    m.pluginFailed += d.pluginFailed;
    m.days++;
    by.set(m.month, m);
  }
  return [...by.values()].sort((a, b) => a.month.localeCompare(b.month))
    .map(({ ok, ...m }) => ({ ...m, flowRate: m.flowRuns ? Math.round((ok / m.flowRuns) * 1000) / 10 : null }));
}

/**
 * Improvements for each environment, and the tenant's licences, from `from` to `to` (YYYY-MM, both
 * included). The start of the period is the last health run before it (or its first run inside it).
 * Reads the Store only.
 */
export async function improvementsReport(store: Store, envs: EnvConfig[], from: string, to: string, bcNames: string[] = []): Promise<ImprovementsReport> {
  const settings = await improvementSettings(store);
  const out: EnvImprovements[] = [];
  for (const env of envs) {
    const e: EnvImprovements = { env: env.label ?? env.name, url: env.url, process: [], minutesPerWeek: 0 };
    const points = await healthTrend(store, env.url).catch(() => [] as HealthTrendPoint[]);
    const full = points.filter((p) => !p.partial);
    const inside = full.filter((p) => inSpan(monthOf(p.ranAt), from, to));
    const before = full.filter((p) => monthOf(p.ranAt) < from).at(-1);
    const start = before ?? inside[0];
    const end = inside.at(-1);
    if (start && end && start !== end) {
      const { fixed, worse } = fixedBetween(start, end);
      const byMonth = new Map<string, HealthTrendPoint>();
      for (const p of inside) byMonth.set(monthOf(p.ranAt), p);
      e.health = { from: findingCounts(start), to: findingCounts(end), fixed, worse, byMonth: [...byMonth].map(([month, p]) => ({ month, score: findingCounts(p).score, red: p.red, amber: p.amber })) };
      e.minutesPerWeek = fixed.reduce((n, f) => n + (settings.minutesPerFix[f.area] ?? 0), 0);
    }
    const loads = (await keptPageLoads(store, env.url).catch(() => [] as PerfMonth[])).filter((m) => inSpan(m.month, from, to)).sort((a, b) => a.month.localeCompare(b.month));
    if (loads.length >= 2) e.pageLoad = { from: loads[0]!, to: loads.at(-1)!, byMonth: loads.map((m) => ({ month: m.month, avgMs: m.avgMs, p95Ms: m.p95Ms })) };
    e.process = processByMonth((await processDays(store, env.url).catch(() => [])).filter((d) => inSpan(d.day.slice(0, 7), from, to)));
    out.push(e);
  }
  const lm = (await licenceMonths(store).catch(() => [])).filter((m) => inSpan(m.month, from, to));
  let licences: ImprovementsReport["licences"];
  if (lm.length >= 2) {
    const freed = Math.max(0, lm[0]!.holders - lm.at(-1)!.holders);
    licences = { from: lm[0]!, to: lm.at(-1)!, byMonth: lm, freed, savingPerMonth: Math.round(freed * settings.licenceCost * 100) / 100 };
  }
  const minutes = out.reduce((n, e) => n + e.minutesPerWeek, 0);
  const bc: BcImprovements[] = [];
  for (const name of bcNames) {
    const b = bcImprovements(name, await bcMonthlyAudits(store, name).catch(() => []), from, to);
    if (b) bc.push(b);
  }
  return { from, to, envs: out, licences, settings, ...(bc.length ? { bc } : {}), hoursPerMonth: Math.round(((minutes * 52) / 12 / 60) * 10) / 10 };
}

/** The report as rows for Excel: one table per part. */
export function improvementsCsv(r: ImprovementsReport): string {
  const cell = (v: unknown) => { const s = String(v ?? ""); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const rows: unknown[][] = [["Environment", "Measure", "From", "To", "Change"]];
  for (const e of r.envs) {
    if (e.health) {
      rows.push([e.env, "Health score", e.health.from.score, e.health.to.score, (e.health.to.score ?? 0) - (e.health.from.score ?? 0)]);
      rows.push([e.env, "Red findings", e.health.from.red, e.health.to.red, e.health.to.red - e.health.from.red]);
      rows.push([e.env, "Amber findings", e.health.from.amber, e.health.to.amber, e.health.to.amber - e.health.from.amber]);
      rows.push([e.env, "Checks fixed", "", e.health.fixed.length, ""]);
      rows.push([e.env, "Time saved, minutes a week (estimate)", "", e.minutesPerWeek, ""]);
    }
    if (e.pageLoad) {
      rows.push([e.env, "Average page load (ms)", e.pageLoad.from.avgMs, e.pageLoad.to.avgMs, e.pageLoad.to.avgMs - e.pageLoad.from.avgMs]);
      rows.push([e.env, "95% page load (ms)", e.pageLoad.from.p95Ms, e.pageLoad.to.p95Ms, e.pageLoad.to.p95Ms - e.pageLoad.from.p95Ms]);
    }
    const [p0, p1] = [e.process.find((m) => m.flowRate !== null), [...e.process].reverse().find((m) => m.flowRate !== null)];
    if (p0 && p1 && p0 !== p1) rows.push([e.env, "Flow runs that succeeded (%)", p0.flowRate, p1.flowRate, Math.round(((p1.flowRate ?? 0) - (p0.flowRate ?? 0)) * 10) / 10]);
    for (const f of e.health?.fixed ?? []) rows.push([e.env, `Fixed (${f.area})`, f.from, "green", f.title]);
  }
  for (const b of r.bc ?? []) {
    const name = `Business Central ${b.env}`;
    rows.push([name, "Health score", b.from.score, b.to.score, (b.to.score ?? 0) - (b.from.score ?? 0)]);
    rows.push([name, "Red findings", b.from.red, b.to.red, b.to.red - b.from.red]);
    rows.push([name, "Amber findings", b.from.amber, b.to.amber, b.to.amber - b.from.amber]);
    for (const t of b.fixed) rows.push([name, "Fixed", "", "green", t]);
  }
  if (r.licences) {
    rows.push(["Tenant", "Licence holders", r.licences.from.holders, r.licences.to.holders, r.licences.to.holders - r.licences.from.holders]);
    rows.push(["Tenant", "Licences to reclaim", r.licences.from.reclaim, r.licences.to.reclaim, r.licences.to.reclaim - r.licences.from.reclaim]);
    if (r.licences.savingPerMonth) rows.push(["Tenant", `Saving a month (${r.settings.currency}, estimate)`, "", r.licences.savingPerMonth, ""]);
  }
  return rows.map((row) => row.map(cell).join(",")).join("\r\n");
}
