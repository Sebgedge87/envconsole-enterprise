/**
 * Dependency impact (function 9): what a solution needs from other solutions (which must be in an
 * environment before it's imported there), what outside it would stop it being removed, and, for one
 * of its components, what uses it and what it uses.
 *
 * The logic is the original console's legacy/src/core/dependencies.ts, unchanged, through the bridge.
 * Reads only, with Dataverse's dependency functions (GET); nothing in the environment is changed.
 */
import { componentDependencies, solutionDependencies, type DependencyLink, type SolutionDependencyReport } from "../../../legacy/src/core/dependencies.js";
import { legacyClient } from "../../../platform/legacy/bridge.js";
import type { RouteCall, RouteHandler } from "../../../platform/http/server.js";
import { HttpError } from "../../../platform/http/server.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";
import { DATAVERSE } from "../../../connectors/dataverse/index.js";
import { solutionChoices, type SolutionChoice } from "../solutioncompare/index.js";

const F = "dependencies";
const UNIQUE = /^[A-Za-z0-9_]{1,100}$/;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The Dependency impact module's manifest. */
export const DEPENDENCIES_MANIFEST: ModuleManifest = {
  id: "dependencies",
  version: "1.0.0",
  name: "Dependency impact",
  dependsOn: [],
  permissions: [{ id: "dependencies.read", name: "See dependency impact", description: "See what a solution needs, what stops it being removed, and what uses a component." }],
  features: [{ id: F, name: "Dependency impact", plan: "essentials", useCases: ["dependencies"] }],
  routes: [
    { method: "GET", path: "/api/dependencies/solutions", permission: "dependencies.read", feature: F },
    { method: "GET", path: "/api/dependencies/solution", permission: "dependencies.read", feature: F },
    { method: "GET", path: "/api/dependencies/component", permission: "dependencies.read", feature: F }
  ],
  pages: [{ route: "#/dependencies", title: "Dependency impact", group: "Dataverse & Power Platform", permission: "dependencies.read", feature: F }],
  jobs: [],
  reports: [],
  mcpTools: [],
  useCases: ["dependencies"]
};

async function client(c: RouteCall) {
  const e = await c.environment(c.query.get("env"));
  if (e.kind !== "dataverse") throw new HttpError(400, `${e.name} isn't a Dataverse environment.`);
  return legacyClient(e, { hub: await c.systems(), connector: DATAVERSE });
}

/** The environment's solutions, for the picker. */
export async function dependencySolutions(c: RouteCall): Promise<{ solutions: SolutionChoice[] }> {
  if (!c.query.get("env")) throw new HttpError(400, "Choose an environment.");
  return solutionChoices(c);
}

/** One solution's dependency impact: what it needs, and what would stop it being removed. */
export async function solutionImpact(c: RouteCall): Promise<SolutionDependencyReport> {
  const name = c.query.get("solution") ?? "";
  if (!UNIQUE.test(name)) throw new HttpError(400, "Choose a solution by its unique name.");
  const dv = await client(c);
  try {
    return await solutionDependencies(dv, name);
  } catch (err) {
    if (/no solution called/i.test((err as Error).message)) throw new HttpError(404, (err as Error).message);
    throw err;
  }
}

/** One component: what uses it and what it uses. */
export async function componentImpact(c: RouteCall): Promise<{ usedBy: DependencyLink[]; uses: DependencyLink[] }> {
  const id = c.query.get("id") ?? "";
  const type = Number(c.query.get("type"));
  if (!GUID.test(id) || !Number.isInteger(type) || type < 1 || type > 100000) throw new HttpError(400, "Choose a component: its ID and type number.");
  return componentDependencies(await client(c), id.toLowerCase(), type);
}

/** The Dependency impact module's route handlers. */
export const DEPENDENCIES_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/dependencies/solutions": (c) => dependencySolutions(c),
  "GET /api/dependencies/solution": (c) => solutionImpact(c),
  "GET /api/dependencies/component": (c) => componentImpact(c)
};
