/**
 * Environment compare (function 8): two Dataverse environments side by side on everything the
 * console reads — settings, Microsoft and model-driven apps, solutions, processes on or off, the data
 * model column by column (what the original called data model drift), security roles and their
 * privileges, environment variables, connection references and Power Pages sites.
 *
 * The logic is the original console's legacy/src/core/envcompare.ts, unchanged, through the bridge.
 * Read only.
 */
import { compareEnvironments, envCompareCsv, SECTIONS, type EnvComparison } from "../../../legacy/src/core/envcompare.js";
import { legacyClient } from "../../../platform/legacy/bridge.js";
import type { RouteCall, RouteHandler } from "../../../platform/http/server.js";
import { HttpError } from "../../../platform/http/server.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";
import { DATAVERSE } from "../../../connectors/dataverse/index.js";

const F = "envcompare";

/** The Environment compare module's manifest. */
export const ENVCOMPARE_MANIFEST: ModuleManifest = {
  id: "envcompare",
  version: "1.0.0",
  name: "Environment compare",
  dependsOn: [],
  permissions: [{ id: "envcompare.read", name: "Compare environments", description: "Compare two environments' settings, apps, solutions, data model, roles and configuration." }],
  features: [{ id: F, name: "Environment compare", plan: "essentials", useCases: ["envcompare", "drift"] }],
  routes: [
    { method: "GET", path: "/api/envcompare/sections", permission: "envcompare.read", feature: F },
    { method: "GET", path: "/api/envcompare/run", permission: "envcompare.read", feature: F },
    { method: "GET", path: "/api/envcompare/csv", permission: "envcompare.read", feature: F }
  ],
  pages: [{ route: "#/envcompare", title: "Environment compare", group: "Change & release", permission: "envcompare.read", feature: F }],
  jobs: [],
  reports: [{ id: "envcompare.csv", name: "Environment compare", audience: "internal", formats: ["csv"], feature: F, description: "What differs between two environments. Choose the two on the page.", page: "#/envcompare" }],
  mcpTools: [],
  useCases: ["envcompare", "drift"]
};

/** Compares the two environments in the query (a, b), limited to the sections asked for (all by default). */
export async function runCompare(c: RouteCall): Promise<EnvComparison & { ids: { a: string; b: string } }> {
  const a = await c.environment(c.query.get("a"));
  const b = await c.environment(c.query.get("b"));
  if (a.kind !== "dataverse" || b.kind !== "dataverse") throw new HttpError(400, "Environment compare is for Dataverse environments.");
  if (a.id === b.id) throw new HttpError(400, "Choose two different environments.");
  const asked = (c.query.get("sections") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const unknown = asked.filter((s) => !SECTIONS.some((x) => x.id === s));
  if (unknown.length) throw new HttpError(400, `Unknown section: ${unknown.join(", ")}.`);
  const hub = await c.systems();
  const r = await compareEnvironments(legacyClient(a, { hub, connector: DATAVERSE }), legacyClient(b, { hub, connector: DATAVERSE }), asked.length ? { only: asked } : {});
  return { ...r, a: a.name, b: b.name, ids: { a: a.id, b: b.id } };
}

/** The Environment compare module's route handlers. */
export const ENVCOMPARE_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/envcompare/sections": async () => ({ sections: SECTIONS }),
  "GET /api/envcompare/run": (c) => runCompare(c),
  "GET /api/envcompare/csv": async (c) => {
    const r = await runCompare(c);
    return { file: envCompareCsv(r), type: "text/csv", name: `compare-${r.ids.a}-${r.ids.b}.csv` };
  }
};
