/**
 * Solutions (function 9) and Apps & features (function 10), side by side for every Dataverse
 * environment of the client. The logic is the original console's legacy/src/core/solutions.ts and
 * appsfeatures.ts, unchanged, read through the bridge. Read only.
 *
 * Added from the function review: each solution shows when it was installed or last updated in each
 * environment, and whether it is managed there.
 */
import { appsAndFeatures, appsFeaturesCsv, type AppsFeatures } from "../../../legacy/src/core/appsfeatures.js";
import { buildMatrix, listSolutions, publisherCounts, type MatrixRow, type PublisherCount, type Solution } from "../../../legacy/src/core/solutions.js";
import { csvCell } from "../../../legacy/src/core/util.js";
import type { RouteCall, RouteHandler } from "../../../platform/http/server.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";
import { everyDataverse, type EnvHead } from "../shared/every.js";
import { legacyEnv } from "../../../platform/legacy/bridge.js";

const SOL = "solutions";
const APPS = "appsfeatures";

/** The Solutions module's manifest. */
export const SOLUTIONS_MANIFEST: ModuleManifest = {
  id: "solutions",
  version: "1.0.0",
  name: "Solutions",
  dependsOn: [],
  permissions: [{ id: "solutions.read", name: "Read solutions", description: "See the solutions and versions installed in each environment." }],
  features: [{ id: SOL, name: "Solutions", plan: "essentials", useCases: ["solutions"] }],
  routes: [
    { method: "GET", path: "/api/solutions/all", permission: "solutions.read", feature: SOL },
    { method: "GET", path: "/api/solutions/csv", permission: "solutions.read", feature: SOL }
  ],
  pages: [{ route: "#/solutions", title: "Solutions", group: "Change & release", permission: "solutions.read", feature: SOL }],
  jobs: [],
  reports: [{ id: "solutions.csv", name: "Solutions", audience: "internal", formats: ["csv"], feature: SOL, description: "Every solution in every environment, with its version, publisher and whether it is managed.", page: "#/solutions", route: "/api/solutions/csv" }],
  mcpTools: [],
  useCases: ["solutions"]
};

/** The Apps & features module's manifest. */
export const APPS_MANIFEST: ModuleManifest = {
  id: "appsfeatures",
  version: "1.0.0",
  name: "Apps & features",
  dependsOn: [],
  permissions: [{ id: "appsfeatures.read", name: "Read apps and features", description: "See the Microsoft apps installed and the product features turned on in each environment." }],
  features: [{ id: APPS, name: "Apps & features", plan: "essentials", useCases: ["appsfeatures"] }],
  routes: [
    { method: "GET", path: "/api/appsfeatures/all", permission: "appsfeatures.read", feature: APPS },
    { method: "GET", path: "/api/appsfeatures/csv", permission: "appsfeatures.read", feature: APPS }
  ],
  pages: [{ route: "#/appsfeatures", title: "Apps & features", group: "Apps & automation", permission: "appsfeatures.read", feature: APPS }],
  jobs: [],
  reports: [{ id: "appsfeatures.csv", name: "Apps & features", audience: "both", formats: ["csv"], feature: APPS, description: "Microsoft apps installed and product features turned on, per environment.", page: "#/appsfeatures", route: "/api/appsfeatures/csv" }],
  mcpTools: [],
  useCases: ["appsfeatures"]
};

/** A solution row with its version, managed or not, and install date in each environment (null = not installed there). */
export interface SolutionRow extends Omit<MatrixRow, "versions"> {
  versions: Record<string, { version: string; isManaged: boolean; installedOn?: string } | null>;
}

/** Every solution in every Dataverse environment of the client, lined up by environment id. */
export async function readSolutions(c: RouteCall): Promise<{ environments: EnvHead[]; rows: SolutionRow[]; publishers: PublisherCount[]; errors: Record<string, string> }> {
  const all = await everyDataverse<Solution[]>(c, (client) => listSolutions(client));
  const ids = all.environments.map((e) => e.id);
  const rows: SolutionRow[] = buildMatrix(ids, all.results).map((r) => ({
    ...r,
    versions: Object.fromEntries(Object.entries(r.versions).map(([id, v]) => {
      const installedOn = v ? all.results[id]?.find((s) => s.uniqueName === r.uniqueName)?.installedOn : undefined;
      const valueFor = () => {
        if (v) return { ...v, ...(installedOn ? { installedOn } : {}) };
        return null;
      };
      return [id, valueFor()];
    }))
  }));
  return { environments: all.environments, rows, publishers: publisherCounts(rows as unknown as MatrixRow[]), errors: all.errors };
}

/** The solutions side by side as CSV: version (M or U) per environment. */
export function solutionsCsv(envs: EnvHead[], rows: SolutionRow[]): string {
  const head = ["Solution", "Unique name", "Publisher", ...envs.map((e) => e.name)];
  const body = rows.map((r) => [r.friendlyName, r.uniqueName, r.publisher.friendlyName, ...envs.map((e) => {
    if (!Object.hasOwn(r.versions, e.id)) return "Not read";
    const v = r.versions[e.id];
    if (!v) return "";
    return `${v.version} (${v.isManaged ? "managed" : "unmanaged"})`;
  })]);
  return [head, ...body].map((r) => r.map((x) => csvCell(x)).join(",")).join("\r\n");
}

/** The Solutions module's route handlers. */
export const SOLUTIONS_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/solutions/all": (c) => readSolutions(c),
  "GET /api/solutions/csv": async (c) => {
    const r = await readSolutions(c);
    return { file: solutionsCsv(r.environments, r.rows), type: "text/csv", name: "solutions.csv" };
  }
};

/** Apps and features for every Dataverse environment of the client. */
export function readAppsFeatures(c: RouteCall) {
  return everyDataverse<AppsFeatures>(c, (client, env) => appsAndFeatures(client, { name: env.name, url: legacyEnv(env).url }));
}

/** The Apps & features module's route handlers. */
export const APPS_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/appsfeatures/all": (c) => readAppsFeatures(c),
  "GET /api/appsfeatures/csv": async (c) => {
    const r = await readAppsFeatures(c);
    return { file: appsFeaturesCsv(r.environments.filter((e) => r.results[e.id]).map((e) => r.results[e.id]!)), type: "text/csv", name: "apps-and-features.csv" };
  }
};
