/**
 * The health score: one number from 0 to 100 for a health check run, with a band (Good, Fair, Needs attention,
 * Poor) and a score per area, so runs and environments can be compared at a glance. Pure: works from the area
 * counts only, so it can be worked out for saved trend points as well as new runs.
 *
 * The model:
 * - each area starts at 100 and loses 15 for each red finding and 5 for each amber one (never below 0);
 * - the overall score is the weighted average of the areas that ran, with the weights below (scaled up when
 *   some areas didn't run);
 * - a red security finding caps the overall score at 69 ("Needs attention"), whatever the rest;
 * - bands: Good 85 and over, Fair 70–84, Needs attention 50–69, Poor under 50.
 *
 * An Admin can change the weights, the points lost per finding and the security cap (Settings › Health score,
 * saved as `healthScore` in the console's config); the defaults are below. Each check can also have its own
 * points for a red and an amber finding, or be turned off (left out of the score, and shown as "Turned off").
 * A changed model applies to new runs; each run keeps the model it was scored with, so saved runs keep the
 * score they had.
 *
 * Where it's used: runHealthCheck (health.ts) sets `score` on each run; the trend, the Health check page and
 * the reports show it.
 */

/** How much each area counts towards the overall score. Areas not listed (Microsoft's rule sets) don't count. */
export const SCORE_WEIGHTS: Record<string, number> = { security: 25, processes: 20, alm: 15, integration: 15, design: 10, data: 10, powerpages: 10, code: 5 };
/** Points lost per red and amber finding in an area. */
export const RED_COST = 15, AMBER_COST = 5;
/** The highest overall score while security has a red finding. */
export const SECURITY_CAP = 69;

/** How the score is worked out. */
export interface ScoreModel {
  /** Weight per area id (0 leaves an area out). */
  weights: Record<string, number>;
  /** Points lost per red finding. */
  red: number;
  /** Points lost per amber finding. */
  amber: number;
  /** The highest score while security has a red finding; null for no cap. */
  securityCap: number | null;
  /** Per check (`c0`, `c1`… as healthCheckList gives them): its own points per red and amber finding, or off. */
  checks: Record<string, CheckScore>;
}

/** One check's own scoring: points per red and amber finding (instead of the model's), or turned off. */
export interface CheckScore {
  red?: number;
  amber?: number;
  /** Left out of the score; its findings still show, marked "Turned off". */
  off?: boolean;
}

/** The model the console starts with. */
export const DEFAULT_MODEL: ScoreModel = { weights: SCORE_WEIGHTS, red: RED_COST, amber: AMBER_COST, securityCap: SECURITY_CAP, checks: {} };

const whole = (v: unknown, min: number, max: number, what: string): number => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${what} must be a whole number from ${min} to ${max}`);
  return n;
};

/**
 * Checks a saved or submitted model and fills anything missing from the defaults. Throws a plain message
 * when a value is out of range.
 * @param input Partial model, e.g. from config.json; undefined gives the defaults.
 */
export function scoreModel(input?: unknown): ScoreModel {
  if (input === undefined || input === null) return DEFAULT_MODEL;
  if (typeof input !== "object") throw new Error("The health score settings must be an object");
  const m = input as Record<string, unknown>;
  const weights: Record<string, number> = { ...SCORE_WEIGHTS };
  if (m.weights !== undefined) {
    if (typeof m.weights !== "object" || m.weights === null) throw new Error("weights must be an object of area: weight");
    for (const [id, v] of Object.entries(m.weights as Record<string, unknown>)) {
      if (!(id in SCORE_WEIGHTS)) throw new Error(`"${id}" isn't an area the score uses`);
      weights[id] = whole(v, 0, 100, `The weight for ${id}`);
    }
    if (!Object.values(weights).some((w) => w > 0)) throw new Error("At least one area needs a weight above 0");
  }
  const checks: Record<string, CheckScore> = {};
  if (m.checks !== undefined) {
    if (typeof m.checks !== "object" || m.checks === null) throw new Error("checks must be an object of check: settings");
    for (const [id, v] of Object.entries(m.checks as Record<string, unknown>)) {
      if (!/^c\d{1,3}$/.test(id)) throw new Error(`"${id}" isn't a check`);
      if (typeof v !== "object" || v === null) throw new Error(`The settings for ${id} must be an object`);
      const c = v as Record<string, unknown>;
      const one: CheckScore = {};
      if (c.red !== undefined && c.red !== null && c.red !== "") one.red = whole(c.red, 0, 100, `Points per red finding for ${id}`);
      if (c.amber !== undefined && c.amber !== null && c.amber !== "") one.amber = whole(c.amber, 0, 100, `Points per amber finding for ${id}`);
      if (c.off === true) one.off = true;
      if (Object.keys(one).length) checks[id] = one;
    }
  }
  return {
    weights,
    checks,
    red: m.red === undefined ? RED_COST : whole(m.red, 0, 100, "Points per red finding"),
    amber: m.amber === undefined ? AMBER_COST : whole(m.amber, 0, 100, "Points per amber finding"),
    securityCap: m.securityCap === undefined ? SECURITY_CAP : m.securityCap === null ? null : whole(m.securityCap, 0, 100, "The security cap")
  };
}

/** Only the parts of a model that differ from the defaults (what's saved in config). */
export function modelChanges(m: ScoreModel): Partial<ScoreModel> | undefined {
  const out: Partial<ScoreModel> = {};
  if (Object.entries(m.weights).some(([id, w]) => SCORE_WEIGHTS[id] !== w)) out.weights = m.weights;
  if (m.red !== RED_COST) out.red = m.red;
  if (m.amber !== AMBER_COST) out.amber = m.amber;
  if (m.securityCap !== SECURITY_CAP) out.securityCap = m.securityCap;
  if (Object.keys(m.checks ?? {}).length) out.checks = m.checks;
  return Object.keys(out).length ? out : undefined;
}

export type ScoreBand = "good" | "fair" | "attention" | "poor";

export interface HealthScore {
  /** 0–100, or null when no scored area ran. */
  value: number | null;
  band: ScoreBand | null;
  /** "Good", "Fair", "Needs attention", "Poor". */
  label: string;
  /** True when a red security finding held the score down to SECURITY_CAP. */
  capped: boolean;
  areas: { id: string; name: string; score: number; weight: number }[];
  /** Checks turned off that had red or amber findings in this run (left out of the score). */
  turnedOff?: string[];
}

/** The band for a score. */
export function bandOf(value: number): ScoreBand {
  return value >= 85 ? "good" : value >= 70 ? "fair" : value >= 50 ? "attention" : "poor";
}

/** What a band is called in the console and the reports. */
export const BAND_LABEL: Record<ScoreBand, string> = { good: "Good", fair: "Fair", attention: "Needs attention", poor: "Poor" };

/** A finding as the score sees it: its area, rating and the check it came from. */
export interface ScoredFinding { area: string; rag: string; check?: string; error?: string }

/**
 * The health score from a run's areas (red and amber counts, without findings that couldn't be checked).
 * With the run's findings (tagged with their check), each check's own points apply and checks turned off are
 * left out; without them (older saved runs and trend points), the area counts and the model's points are used.
 */
export function healthScore(areas: { id: string; name?: string; red: number; amber: number; notRun?: boolean }[], model: ScoreModel = DEFAULT_MODEL, all?: ScoredFinding[]): HealthScore {
  // Findings count only when they say which check they came from (runs before per-check scoring use the counts).
  const findings = all?.some((f) => f.check) ? all : undefined;
  const checks = model.checks ?? {};
  const lost = new Map<string, number>();
  const securityReds = new Set<string>();
  const turnedOff = new Set<string>();
  if (findings) {
    for (const f of findings) {
      if (f.error || (f.rag !== "red" && f.rag !== "amber")) continue;
      const c = f.check ? checks[f.check] : undefined;
      if (c?.off) { turnedOff.add(f.check!); continue; }
      const pts = f.rag === "red" ? (c?.red ?? model.red) : (c?.amber ?? model.amber);
      lost.set(f.area, (lost.get(f.area) ?? 0) + pts);
      if (f.area === "security" && f.rag === "red") securityReds.add(f.check ?? "");
    }
  }
  const scored = areas
    .filter((a) => !a.notRun && (model.weights[a.id] ?? 0) > 0)
    .map((a) => ({ id: a.id, name: a.name ?? a.id, score: Math.max(0, 100 - (findings ? lost.get(a.id) ?? 0 : model.red * a.red + model.amber * a.amber)), weight: model.weights[a.id]! }));
  const total = scored.reduce((n, a) => n + a.weight, 0);
  if (!total) return { value: null, band: null, label: "Not scored", capped: false, areas: [] };
  let value = Math.round(scored.reduce((n, a) => n + a.score * a.weight, 0) / total);
  const securityRed = areas.some((a) => a.id === "security" && !a.notRun && (findings ? securityReds.size > 0 : a.red > 0));
  const capped = securityRed && model.securityCap !== null && value > model.securityCap;
  if (capped) value = model.securityCap!;
  const band = bandOf(value);
  return { value, band, label: BAND_LABEL[band], capped, areas: scored, ...(turnedOff.size ? { turnedOff: [...turnedOff].sort() } : {}) };
}
