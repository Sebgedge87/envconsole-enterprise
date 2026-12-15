import { bcAdminReader, BUSINESS_CENTRAL } from "../../connectors/business-central/index.js";
import { toEnvironment } from "../../legacy/src/core/businesscentral.js";
import type { ModuleManifest } from "../../platform/kernel/manifest.js";
import type { RouteHandler } from "../../platform/http/server.js";

const access = { permission: "bc.read", feature: "environments" };
export const BC_MANIFEST: ModuleManifest = {
  id: "business-central", version: "1.0.0", name: "Business Central", dependsOn: [],
  permissions: [{ id: access.permission, name: "Read Business Central", description: "List environments, versions and status." }],
  features: [{ id: access.feature, name: "Environments", plan: "essentials", addOn: "business-central", useCases: ["bc"] }],
  pages: [{ route: "#/bc", title: "Environments", group: "Business Central", ...access }],
  routes: [{ method: "GET", path: "/api/business-central/environments", ...access }],
  jobs: [], reports: [], mcpTools: [], useCases: ["bc"]
};

export const BC_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/business-central/environments": async c => {
    const reader = bcAdminReader((await c.systems()).use(BUSINESS_CENTRAL));
    const rows = await reader.all<Record<string, unknown>>("applications/BusinessCentral/environments");
    return rows.map(toEnvironment).map(({ name, type, status, version, country }) => ({ name, type, status, version, country }));
  }
};
