import type { AreaId, EnvHealthCheck, Rag } from "./health.js";
import { SCORE_WEIGHTS, healthScore } from "./healthscore.js";
import { newestFirstId, type Store } from "./store.js";

/**
 * Historical health trends: a short summary of every health check run is kept per environment, so the
 * Health trends page can show how the red and amber findings, and each area's rating, change over time,
 * and what got better or worse since the run before.
 *
 * Only the ratings are kept: no evidence, people's names or record details, so a summary is safe to
 * keep for as long as the trend is wanted. Writes the Store only (never the environment).
 * Where it's used: GET /api/health/run saves each run, GET /api/health/trend reads them back
 * (src/server/index.ts); `pcx health` saves and `pcx health trend` reads (src/cli).
 */

/** One health check run, summarised for the trend. */
export interface HealthTrendPoint {
  /** When the check ran (ISO date-time). */
  ranAt: string;
  overall: Rag;
  /** The days of history the run looked at (flow runs, jobs and so on). */
  days: number;
  /** Only some checks were chosen, so this run isn't directly comparable with a full one. */
  partial: boolean;
  checksRun?: number;
  checksTotal?: number;
  red: number;
  amber: number;
  green: number;
  /** The health score (0–100), worked out from the areas when an older saved run doesn't have it. */
  score?: number | null;
  areas: { id: AreaId; name: string; rag: Rag; red: number; amber: number; green: number; notRun?: boolean; score?: number }[];
  /** Checks turned off in the score model this run used (their findings are left out of the score). */
  turnedOff?: string[];
  /** Every check's result, without its evidence. `error` means it couldn't run (not counted as a pass or fail). */
  findings: { id: string; area: AreaId; title: string; rag: Rag; error?: boolean }[];
}

/** One check whose rating changed between two runs. */
export interface TrendChange {
  id: string;
  area: AreaId;
  title: string;
  /** The rating in the earlier run, or undefined when it wasn't checked then. */
  from?: Rag;
  to: Rag;
}

/** What changed between the latest run and the one before it. */
export interface TrendChanges {
  /** When the earlier run was. */
  since: string;
  /** Rated worse than before (for example amber → red, or green → amber). */
  worse: TrendChange[];
  /** Rated better than before (for example red → green). */
  better: TrendChange[];
  /** Red or amber now, but not checked in the earlier run (a new check, or one not chosen then). */
  notCheckedBefore: TrendChange[];
}

/** A health check run compared with the environment's run before it. */
export interface PreviousRun {
  /** When the earlier run was. */
  ranAt: string;
  /** The earlier run's score (0–100). */
  score: number | null;
  overall: Rag;
  /** The earlier run only had some checks chosen. */
  partial: boolean;
  /** Check by check: what's worse, what's better, and what wasn't checked then. */
  changes: TrendChanges;
}

/** What the Health trends page shows for one environment. */
export interface HealthTrendReport {
  env: string;
  url: string;
  /** Oldest first. */
  points: HealthTrendPoint[];
  /** Undefined until there are two runs. */
  changes?: TrendChanges;
}

const collection = (url: string) => `healthtrend|${new URL(url).hostname.toLowerCase()}`;
/** Worse ratings have higher numbers; info isn't a pass or a fail. */
const RANK: Record<Rag, number> = { info: -1, green: 0, amber: 1, red: 2 };

/**
 * The summary of one health check run that the trend keeps (ratings only, no evidence). Pure.
 *
 * Called by: saveHealthPoint, and the tests.
 */
export function trendPointOf(check: EnvHealthCheck): HealthTrendPoint {
  const counted = check.findings.filter((f) => !f.error);
  // The score as the run was scored (with the model it used); worked out again only for older runs without one.
  const sc = check.score ?? healthScore(check.areas, check.scoreModel, check.findings);
  return {
    ranAt: check.ranAt,
    overall: check.overall,
    days: check.days,
    partial: check.checksRun !== undefined && check.checksTotal !== undefined && check.checksRun < check.checksTotal,
    checksRun: check.checksRun,
    checksTotal: check.checksTotal,
    red: counted.filter((f) => f.rag === "red").length,
    amber: counted.filter((f) => f.rag === "amber").length,
    green: counted.filter((f) => f.rag === "green").length,
    score: sc.value,
    areas: check.areas.map((a) => {
      const s = sc.areas.find((x) => x.id === a.id)?.score;
      return { id: a.id, name: a.name, rag: a.rag, red: a.red, amber: a.amber, green: a.green, ...(a.notRun ? { notRun: true } : {}), ...(s !== undefined ? { score: s } : {}) };
    }),
    ...(sc.turnedOff?.length ? { turnedOff: sc.turnedOff } : {}),
    findings: check.findings.map((f) => ({ id: f.id, area: f.area, title: f.title, rag: f.rag, ...(f.error ? { error: true } : {}) }))
  };
}

/**
 * Keeps a health check run's summary for the trend. Writes the Store only.
 *
 * Called by: GET /api/health/run (not for quick, single-area looks) and `pcx health`.
 */
export async function saveHealthPoint(store: Store, check: EnvHealthCheck): Promise<HealthTrendPoint> {
  const point = trendPointOf(check);
  const at = new Date(check.ranAt);
  await store.putRecord(collection(check.url), newestFirstId(Number.isNaN(at.getTime()) ? new Date() : at), point);
  return point;
}

/**
 * A run compared with the one before it in the same environment. Pure.
 *
 * Called by: saveAndCompare, and the tests.
 */
export function compareWithPrevious(before: HealthTrendPoint, check: EnvHealthCheck): PreviousRun {
  return {
    ranAt: before.ranAt,
    score: typeof before.score === "number" ? before.score : healthScore(before.areas).value,
    overall: before.overall,
    partial: before.partial,
    changes: trendChanges(before, trendPointOf(check))
  };
}

/**
 * Compares a run with the environment's last saved run, then keeps it for the trend. Undefined when it's
 * the environment's first run. Reads and writes the Store only; a failure leaves the check as it was.
 *
 * Called by: GET /api/health/run and `pcx health`.
 */
export async function saveAndCompare(store: Store, check: EnvHealthCheck): Promise<PreviousRun | undefined> {
  const last = (await healthTrend(store, check.url, 5).catch(() => [])).filter((p) => p.ranAt < check.ranAt).at(-1);
  await saveHealthPoint(store, check).catch(() => undefined);
  return last ? compareWithPrevious(last, check) : undefined;
}

/** The saved runs for an environment, oldest first (up to `limit` of the latest). Reads the Store only. */
export async function healthTrend(store: Store, envUrl: string, limit = 100): Promise<HealthTrendPoint[]> {
  return (await store.listRecords<HealthTrendPoint>(collection(envUrl), limit)).map((r) => r.data).sort((a, b) => a.ranAt.localeCompare(b.ranAt));
}

/**
 * What changed between two runs, check by check. A check that couldn't run in either run, or wasn't
 * run in the later one, is left out, so a run of only some checks doesn't make the others look fixed.
 * Pure.
 */
export function trendChanges(before: HealthTrendPoint, after: HealthTrendPoint): TrendChanges {
  const earlier = new Map(before.findings.filter((f) => !f.error).map((f) => [f.id, f]));
  const out: TrendChanges = { since: before.ranAt, worse: [], better: [], notCheckedBefore: [] };
  for (const f of after.findings) {
    if (f.error || f.rag === "info") continue;
    const was = earlier.get(f.id);
    const change: TrendChange = { id: f.id, area: f.area, title: f.title, from: was?.rag, to: f.rag };
    if (!was) {
      if (f.rag === "red" || f.rag === "amber") out.notCheckedBefore.push(change);
    } else if (was.rag !== "info" && RANK[f.rag] > RANK[was.rag]) out.worse.push(change);
    else if (was.rag !== "info" && RANK[f.rag] < RANK[was.rag]) out.better.push(change);
  }
  const worstFirst = (a: TrendChange, b: TrendChange) => RANK[b.to] - RANK[a.to] || a.title.localeCompare(b.title);
  out.worse.sort(worstFirst);
  out.notCheckedBefore.sort(worstFirst);
  out.better.sort((a, b) => RANK[b.from ?? "green"] - RANK[a.from ?? "green"] || a.title.localeCompare(b.title));
  return out;
}

/**
 * An environment's saved runs and what changed between the latest two. Reads the Store only.
 *
 * Called by: GET /api/health/trend and `pcx health trend`.
 */
export async function healthTrendReport(store: Store, env: { name: string; label?: string; url: string }): Promise<HealthTrendReport> {
  // Older points without a score, or without each area's score, get them worked out from their area counts.
  const points = (await healthTrend(store, env.url)).map((p) => {
    if (p.score !== undefined && p.areas.every((a) => a.notRun || a.score !== undefined || !(a.id in SCORE_WEIGHTS))) return p;
    const sc = healthScore(p.areas);
    return { ...p, score: p.score === undefined ? sc.value : p.score, areas: p.areas.map((a) => (a.score === undefined && sc.areas.some((x) => x.id === a.id) ? { ...a, score: sc.areas.find((x) => x.id === a.id)!.score } : a)) };
  });
  const latest = points.at(-1);
  const before = points.at(-2);
  return { env: env.label ?? env.name, url: env.url, points, changes: latest && before ? trendChanges(before, latest) : undefined };
}
