/**
 * A client's own health rules, applied when a run is scored: turn a check off, never rate it better than
 * amber or red, change the points it costs, or raise it when a count the check keeps goes over a number.
 * Rules change ratings and the score only; they never change what is read. Each changed finding keeps its
 * rating before the rule (`ruledFrom`) and says which rule changed it (`rule`), so a preview can score the
 * same run again with other rules.
 */
import { HttpError } from "../../../platform/http/server.js";
import { scoreChecks, type CheckResult, type HealthModel } from "../../../platform/health/score.js";
import type { OrgStore } from "../../../platform/storage/store.js";
import type { Finding } from "./deprecated.js";

type Bad = "amber" | "red";
/** One rule for one check (by check id). */
export type HealthRule =
  | { check: string; kind: "off" }
  | { check: string; kind: "at-least"; rating: Bad }
  | { check: string; kind: "points"; red: number; amber: number }
  | { check: string; kind: "count-over"; over: number; rating: Bad };

/** A finding as kept, with what a rule did to it. */
export type RuledFinding = Finding & { rule?: string; ruledFrom?: Finding["rating"] };

const key = (clientId: string) => `client/${clientId}/health/rules`;
const RANK: Record<string, number> = { green: 0, amber: 1, red: 2 };

/** Checks rules sent from the page against the checks that exist; throws a 400 with the reason. */
export function parseRules(v: unknown, known: Set<string>): HealthRule[] {
  if (!Array.isArray(v) || v.length > 200) throw new HttpError(400, "Send up to 200 rules.");
  return v.map((r: Record<string, unknown>) => {
    const check = typeof r?.check === "string" ? r.check : "";
    if (!known.has(check)) throw new HttpError(400, `There's no check called ${check || "(blank)"}.`);
    const bad = (x: unknown): Bad => { if (x !== "amber" && x !== "red") { throw new HttpError(400, "A rule's rating is amber or red."); } return x; };
    const num = (x: unknown, hi: number) => { if (typeof x !== "number" || !Number.isFinite(x) || x < 0 || x > hi) { throw new HttpError(400, `A number must be 0 to ${hi}.`); } return Math.round(x); };
    if (r.kind === "off") return { check, kind: "off" };
    if (r.kind === "at-least") return { check, kind: "at-least", rating: bad(r.rating) };
    if (r.kind === "points") return { check, kind: "points", red: num(r.red, 100), amber: num(r.amber, 100) };
    if (r.kind === "count-over") return { check, kind: "count-over", over: num(r.over, 1_000_000), rating: bad(r.rating) };
    throw new HttpError(400, "A rule turns a check off, sets its lowest rating, its points, or a count limit.");
  });
}

/** A client's rules (none when not set). */
export async function loadRules(store: OrgStore, clientId: string): Promise<HealthRule[]> {
  const raw = await store.getState(key(clientId));
  return raw ? (JSON.parse(raw) as HealthRule[]) : [];
}

/** Saves a client's rules. */
export async function saveRules(store: OrgStore, clientId: string, rules: HealthRule[]): Promise<void> {
  await store.putState(key(clientId), JSON.stringify(rules));
}

/** A rule in a few words, as findings and the page show it. */
export function ruleText(r: HealthRule): string {
  if (r.kind === "off") return "turned off";
  if (r.kind === "at-least") return `at least ${r.rating}`;
  if (r.kind === "points") return `costs ${r.red} points when red, ${r.amber} when amber`;
  return `${r.rating} when more than ${r.over.toLocaleString("en-GB")}`;
}

/** The findings as they were before any rule. */
export function unruled(findings: RuledFinding[]): RuledFinding[] {
  return findings.map(({ rule: _r, ruledFrom, ...f }) => ({ ...f, rating: ruledFrom ?? f.rating }));
}

/**
 * Applies rules to a run's findings (copies; the originals are left alone) and returns them with the checks
 * that are turned off and the model with any points rules. `sources` gives the finding ids behind a check.
 */
export function applyRules(findings: RuledFinding[], rules: HealthRule[], model: HealthModel, sources: (check: string) => string[]): { findings: RuledFinding[]; off: Set<string>; model: HealthModel } {
  const out = unruled(findings);
  const off = new Set<string>();
  const overrides = { ...(model.overrides ?? {}) };
  const note = (f: RuledFinding, r: HealthRule, rating: Finding["rating"]) => {
    if (f.rating === rating && r.kind !== "off") return;
    f.ruledFrom = f.ruledFrom ?? f.rating;
    f.rating = rating;
    f.rule = `Changed by rule: ${ruleText(r)}.`;
  };
  for (const r of rules) {
    const ids = new Set(sources(r.check));
    if (r.kind === "points") { overrides[r.check] = { red: r.red, amber: r.amber }; continue; }
    if (r.kind === "off") { off.add(r.check); for (const f of out) { if (ids.has(f.id)) { f.ruledFrom = f.ruledFrom ?? f.rating; f.rule = `Changed by rule: ${ruleText(r)}.`; } } continue; }
    for (const f of out) {
      if (!ids.has(f.id) || f.rating === "not-run") continue;
      const wanted = r.kind === "at-least" ? true : (f.support ?? []).reduce((n, s) => n + (s.count ?? 0), 0) > r.over;
      if (wanted && RANK[f.rating]! < RANK[r.rating]!) note(f, r, r.rating);
    }
  }
  return { findings: out, off, model: rules.some((r) => r.kind === "points") ? { ...model, overrides } : model };
}

/** The check results behind a score, from findings: a check is the worst of its findings, or not run. */
export function checkResults(findings: RuledFinding[], checks: { id: string; area: CheckResult["area"] }[], sources: (check: string) => string[], stopped = false): CheckResult[] {
  return checks.map(({ id, area }) => {
    const ratings = sources(id).map((k) => findings.find((f) => f.id === k)?.rating);
    let rating: CheckResult["rating"];
    if (stopped || ratings.some((x) => !x || x === "not-run")) rating = "not-run";
    else if (ratings.includes("red")) rating = "red";
    else if (ratings.includes("amber")) rating = "amber";
    else rating = "green";
    return { id, area, rating };
  });
}

/** Scores findings with rules: the checks turned off leave both the results and the total. */
export function scoreWithRules(p: { findings: RuledFinding[]; checks: { id: string; area: CheckResult["area"] }[]; total: number; model: HealthModel; rules: HealthRule[]; sources: (check: string) => string[]; stopped?: boolean }) {
  const ruled = applyRules(p.findings, p.rules, p.model, p.sources);
  const checks = p.checks.filter((c) => !ruled.off.has(c.id));
  const results = checkResults(ruled.findings, checks, p.sources, p.stopped);
  const offCount = p.checks.filter((c) => ruled.off.has(c.id)).length;
  return { findings: ruled.findings, results, model: ruled.model, coverage: scoreChecks(results, Math.max(results.length, p.total - offCount), ruled.model) };
}
