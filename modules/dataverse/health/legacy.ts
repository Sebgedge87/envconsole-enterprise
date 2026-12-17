/**
 * The health checks not yet rewritten for this platform, run with the original console's code
 * through the bridge: read-only Dataverse (and, where a check needs it, read-only Microsoft Graph).
 * Each original finding becomes this platform's finding for the same catalogue entry, keeping its
 * summary and advice only (no records or evidence are kept, as for every check). Nothing is sent
 * but GET requests.
 */
import { runHealthCheck, type EnvHealthCheck, type Finding as LegacyFinding } from "../../../legacy/src/core/health.js";
import type { GraphRead } from "../../../legacy/src/core/graphread.js";
import { DATAVERSE } from "../../../connectors/dataverse/index.js";
import { GRAPH, graphReader } from "../../../connectors/graph/index.js";
import type { ConnectorHub } from "../../../platform/connect/hub.js";
import type { Environment } from "../../../platform/directory/directory.js";
import { legacyClient, legacyEnv } from "../../../platform/legacy/bridge.js";
import { catalogue } from "./catalogue.js";
import type { Finding } from "./deprecated.js";

/** Catalogue checks run with the original code: every check no rewritten source covers yet. */
export function legacyChecks(covered: Set<string>): typeof catalogue[number][] {
  return catalogue.filter((c) => !covered.has(c.id) && c.legacy.length === 1 && /^c\d+$/.test(c.legacy[0]!));
}

/** One original finding list (for one check) as this platform's finding. Pure. */
export function fromLegacy(id: string, title: string, list: LegacyFinding[]): Finding {
  const errors = list.filter((f) => f.error);
  if (!list.length || errors.length === list.length) return { id, title, rating: "not-run", detail: "This check couldn't run. Check read access and try again." };
  const ok = list.filter((f) => !f.error);
  let rating: "red" | "amber" | "green";
  if (ok.some((f) => f.rag === "red")) rating = "red";
  else if (ok.some((f) => f.rag === "amber")) rating = "amber";
  else rating = "green";
  const worst = ok.filter((f) => f.rag === rating);
  const lines = (rating === "green" ? ok : worst).map((f) => [f.summary, rating !== "green" ? f.recommendation : undefined,
    rating !== "green" && f.effort ? `Estimated effort: ${({ S: "small", M: "medium", L: "large" })[f.effort]}.` : undefined,
    rating !== "green" && f.quickWin ? "Quick win." : undefined].filter(Boolean).join(" "));
  // Keep each rule's aggregate result, including lower-rated issues hidden by the headline.
  // Evidence labels, raw errors and individual record values stay out of saved history.
  const support = ok.map(f => ({
    observation: f.summary, rule: f.criteria, count: f.evidence.length,
    source: f.title + " (" + f.rag + ")",
    ...(f.recommendation ? { advice: f.recommendation } : {}),
    ...(f.effort ? { effort: ({ S: "Small", M: "Medium", L: "Large" })[f.effort] + (f.quickWin ? " · quick win" : "") } : {})
  }));
  for (let i = 0; i < errors.length; i++) support.push({ observation: "A related rule could not run.", rule: "", source: title, count: 0 });
  return { id, title, rating, detail: lines.join(" ").slice(0, 2000), support };
}

/** A read-only Graph reader for the original code, or undefined where Graph isn't connected. */
function graphFor(hub: ConnectorHub): GraphRead | undefined {
  try {
    const r = graphReader(hub.use(GRAPH));
    return async <T>(path: string) => r.get<T>(path.replace(/^\/v1\.0\//, ""));
  } catch {
    return undefined;
  }
}

/**
 * Runs the chosen original checks against one environment and returns one finding per catalogue
 * entry. A check that fails comes back as "not run" with the reason.
 */
export async function legacyFindings(hub: ConnectorHub, env: Environment, ids: string[]): Promise<Finding[]> {
  const chosen = catalogue.filter((c) => ids.includes(c.id));
  if (!chosen.length) return [];
  const graph = graphFor(hub);
  const r = await runHealthCheck(legacyClient(env, { hub, connector: DATAVERSE }), legacyEnv(env), { quick: true, only: chosen.map((c) => c.legacy[0]!), ...(graph ? { graph } : {}) });
  return chosen.map((c) => fromLegacy(c.id, c.name, r.findings.filter((f) => f.check === c.legacy[0])));
}

/**
 * Runs the original console's full health check against one environment now, for a report download.
 * The result (evidence included) is used for that download only and is never stored. Reads only.
 */
export async function liveFullCheck(hub: ConnectorHub, env: Environment): Promise<EnvHealthCheck> {
  const graph = graphFor(hub);
  return runHealthCheck(legacyClient(env, { hub, connector: DATAVERSE }), legacyEnv(env), graph ? { graph } : {});
}
