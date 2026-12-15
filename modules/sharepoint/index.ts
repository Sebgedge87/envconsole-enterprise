import { GRAPH, graphReader } from "../../connectors/graph/index.js";
import { spSites } from "../../legacy/src/core/sharepoint.js";
import type { ModuleManifest } from "../../platform/kernel/manifest.js";
import type { RouteHandler } from "../../platform/http/server.js";

const access = { permission: "sharepoint.read", feature: "sites" };
export const SP_MANIFEST: ModuleManifest = {
  id: "sharepoint", version: "1.0.0", name: "SharePoint", dependsOn: [],
  permissions: [{ id: access.permission, name: "Read SharePoint sites", description: "List sites visible to the client connection." }],
  features: [{ id: access.feature, name: "Sites", plan: "essentials", addOn: "sharepoint", useCases: ["sites"] }],
  pages: [{ route: "#/sharepoint", title: "Sites", group: "SharePoint", ...access }],
  routes: [{ method: "GET", path: "/api/sharepoint/sites", ...access }],
  jobs: [], reports: [], mcpTools: [], useCases: ["sites"]
};

export const SP_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/sharepoint/sites": async c => {
    const graph = graphReader((await c.systems()).use(GRAPH));
    const unsupported = async (): Promise<never> => { throw new Error("Only the Graph site list is available."); };
    return spSites({
      graphAll: path => graph.all(path.replace(/^\/v1\.0\//, "")),
      graph: unsupported, rest: unsupported, restAll: unsupported, graphText: unsupported
    });
  }
};
