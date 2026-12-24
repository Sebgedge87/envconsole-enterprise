/**
 * Solution compare (function 11) and Deployment readiness (function 12).
 *
 * Solution compare: one solution in two Dataverse environments, component by component — what is
 * missing, what differs (forms, views, scripts… line by line), and what was changed directly in a
 * managed environment. Deployment readiness: a read-only preflight of one environment (connections,
 * environment variables, unmanaged layers, unmanaged solutions), optionally against a solution in a
 * source environment (its version, the solutions it needs, its new variables and connections).
 *
 * The logic is the original console's legacy/src/core/compare.ts, deploymentreadiness.ts and
 * sourcereadiness.ts, unchanged, through the bridge. Read only: removing an unmanaged layer is a change
 * and is not offered here until it goes through the change route.
 */
import { compareSolution, diffComponent, type CompareResult } from "../../../legacy/src/core/compare.js";
import { isGuid } from "../../../legacy/src/core/dataverse.js";
import { deploymentReadiness, type ReadinessReport } from "../../../legacy/src/core/deploymentreadiness.js";
import { isMicrosoftPublisher, listSolutions } from "../../../legacy/src/core/solutions.js";
import { legacyClient } from "../../../platform/legacy/bridge.js";
import type { RouteCall, RouteHandler } from "../../../platform/http/server.js";
import { HttpError } from "../../../platform/http/server.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";
import { DATAVERSE } from "../../../connectors/dataverse/index.js";

const CMP = "solutioncompare";
const RDY = "readiness";
const UNIQUE = /^\w{1,100}$/;

/** The Solution compare module's manifest. */
export const SOLUTIONCOMPARE_MANIFEST: ModuleManifest = {
  id: "solutioncompare",
  version: "1.0.0",
  name: "Solution compare",
  dependsOn: [],
  permissions: [{ id: "solutioncompare.read", name: "Compare solutions", description: "Compare one solution's components between two environments, and see what differs line by line." }],
  features: [{ id: CMP, name: "Solution compare", plan: "essentials", useCases: ["compare"] }],
  routes: [
    { method: "GET", path: "/api/solutioncompare/solutions", permission: "solutioncompare.read", feature: CMP },
    { method: "GET", path: "/api/solutioncompare/run", permission: "solutioncompare.read", feature: CMP },
    { method: "GET", path: "/api/solutioncompare/diff", permission: "solutioncompare.read", feature: CMP },
    { method: "GET", path: "/api/solutioncompare/csv", permission: "solutioncompare.read", feature: CMP }
  ],
  pages: [{ route: "#/solutioncompare", title: "Solution compare", group: "Change & release", permission: "solutioncompare.read", feature: CMP }],
  jobs: [],
  reports: [{ id: "solutioncompare.csv", name: "Solution compare", audience: "internal", formats: ["csv"], feature: CMP, description: "One solution's components compared between two environments. Choose them on the page.", page: "#/solutioncompare" }],
  mcpTools: [],
  useCases: ["compare"]
};

/** The Deployment readiness module's manifest. */
export const READINESS_MANIFEST: ModuleManifest = {
  id: "readiness",
  version: "1.0.0",
  name: "Deployment readiness",
  dependsOn: [],
  permissions: [{ id: "readiness.read", name: "Check deployment readiness", description: "Check an environment for what would stop or spoil a deployment, without changing it." }],
  features: [{ id: RDY, name: "Deployment readiness", plan: "essentials", useCases: ["readiness"] }],
  routes: [
    { method: "GET", path: "/api/readiness/solutions", permission: "readiness.read", feature: RDY },
    { method: "GET", path: "/api/readiness/check", permission: "readiness.read", feature: RDY }
  ],
  pages: [{ route: "#/readiness", title: "Deployment readiness", group: "Change & release", permission: "readiness.read", feature: RDY }],
  jobs: [],
  reports: [],
  mcpTools: [],
  useCases: ["readiness"]
};

/** One solution in the pickers. */
export interface SolutionChoice { uniqueName: string; friendlyName: string; version: string; isManaged: boolean; microsoft: boolean }

async function dataverse(c: RouteCall, id: string | null | undefined) {
  const e = await c.environment(id);
  if (e.kind !== "dataverse") throw new HttpError(400, `${e.name} isn't a Dataverse environment.`);
  return e;
}

/** The visible solutions in the environments in the query (env, or a and b together), for the pickers. */
export async function solutionChoices(c: RouteCall): Promise<{ solutions: SolutionChoice[] }> {
  const ids = [c.query.get("env"), c.query.get("a"), c.query.get("b")].filter((x): x is string => !!x);
  if (!ids.length) throw new HttpError(400, "Choose an environment.");
  const hub = await c.systems();
  const seen = new Map<string, SolutionChoice>();
  for (const id of [...new Set(ids)]) {
    const e = await dataverse(c, id);
    for (const s of await listSolutions(legacyClient(e, { hub, connector: DATAVERSE }))) {
      if (!seen.has(s.uniqueName)) seen.set(s.uniqueName, { uniqueName: s.uniqueName, friendlyName: s.friendlyName, version: s.version, isManaged: s.isManaged, microsoft: isMicrosoftPublisher(s.publisher) });
    }
  }
  return { solutions: [...seen.values()].sort((x, y) => x.friendlyName.localeCompare(y.friendlyName)) };
}

async function pair(c: RouteCall) {
  const a = await dataverse(c, c.query.get("a"));
  const b = await dataverse(c, c.query.get("b"));
  if (a.id === b.id) throw new HttpError(400, "Choose two different environments.");
  const hub = await c.systems();
  return { a, b, ca: legacyClient(a, { hub, connector: DATAVERSE }), cb: legacyClient(b, { hub, connector: DATAVERSE }) };
}

/** Compares the solution in the query between environments a and b. */
export async function runSolutionCompare(c: RouteCall): Promise<CompareResult & { ids: { a: string; b: string } }> {
  const solution = c.query.get("solution") ?? "";
  if (!UNIQUE.test(solution)) throw new HttpError(400, "Choose a solution.");
  const { a, b, ca, cb } = await pair(c);
  try {
    return { ...(await compareSolution(ca, cb, solution)), ids: { a: a.id, b: b.id } };
  } catch (e) {
    if (/is not installed in/.test((e as Error).message)) throw new HttpError(404, (e as Error).message);
    throw e;
  }
}

const STATUS_TEXT: Record<string, string> = { same: "Same", different: "Different", layer: "Unmanaged change", onlyA: "Only in A", onlyB: "Only in B", present: "In both, not compared" };
const cell = (v: unknown) => {
  const s = String(v ?? "");
  return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
};
const csvLine = (xs: unknown[]) => xs.map((x) => `"${cell(x).replace(/"/g, '""')}"`).join(",");

/** The comparison as CSV, one row per component. */
export function solutionCompareCsv(r: CompareResult): string {
  const head = ["Status", "Type", "Name", "Belongs to", `In ${r.a.env}`, `In ${r.b.env}`, `Unmanaged change in ${r.a.env}`, `Unmanaged change in ${r.b.env}`];
  const status = (s: string) => {
    if (s === "onlyA") return `Only in ${r.a.env}`;
    if (s === "onlyB") return `Only in ${r.b.env}`;
    return STATUS_TEXT[s] ?? s;
  };
  const yes = (v: boolean) => (v ? "Yes" : "No");
  return [csvLine(head), ...r.rows.map((x) => csvLine([status(x.status), x.typeName, x.name, x.parent ?? "", yes(x.inA), yes(x.inB), yes(x.layerA), yes(x.layerB)]))].join("\r\n") + "\r\n";
}

/** Checks the environment in the query, and with source and solution also compares that solution from the source. */
export async function runReadiness(c: RouteCall): Promise<ReadinessReport & { id: string }> {
  const e = await dataverse(c, c.query.get("env"));
  const hub = await c.systems();
  const source = c.query.get("source");
  const solution = c.query.get("solution") ?? "";
  let compare: { source: ReturnType<typeof legacyClient>; solution: string } | undefined;
  if (source || solution) {
    if (!source || !UNIQUE.test(solution)) throw new HttpError(400, "Choose both a source environment and one of its solutions.");
    const s = await dataverse(c, source);
    if (s.id === e.id) throw new HttpError(400, "The source must be a different environment.");
    compare = { source: legacyClient(s, { hub, connector: DATAVERSE }), solution };
  }
  // Approved exceptions for unmanaged layers come from Settings in a later step; none are assumed yet.
  return { ...(await deploymentReadiness(legacyClient(e, { hub, connector: DATAVERSE }), [], compare)), id: e.id };
}

/** The Solution compare module's route handlers. */
export const SOLUTIONCOMPARE_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/solutioncompare/solutions": (c) => solutionChoices(c),
  "GET /api/solutioncompare/run": (c) => runSolutionCompare(c),
  "GET /api/solutioncompare/diff": async (c) => {
    const type = Number(c.query.get("type"));
    const id = c.query.get("id") ?? "";
    const idB = c.query.get("idB") || id;
    if (!Number.isInteger(type) || !isGuid(id) || !isGuid(idB)) throw new HttpError(400, "Choose a component.");
    const { ca, cb } = await pair(c);
    return diffComponent(ca, cb, type, id, idB);
  },
  "GET /api/solutioncompare/csv": async (c) => {
    const r = await runSolutionCompare(c);
    return { file: solutionCompareCsv(r), type: "text/csv", name: `${r.solution}-${r.ids.a}-${r.ids.b}.csv` };
  }
};

/** The Deployment readiness module's route handlers. */
export const READINESS_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/readiness/solutions": (c) => solutionChoices(c),
  "GET /api/readiness/check": (c) => runReadiness(c)
};
