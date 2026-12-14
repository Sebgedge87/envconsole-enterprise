/**
 * The modules every server loads (beyond the admin module), in menu order. Modules sit under their
 * platform folder (modules/dataverse, modules/tenant, later business-central, sharepoint, azure and
 * shared), and the menu groups by platform (docs/design/06-function-review.md).
 */
import { CAPACITY_HANDLERS, CAPACITY_MANIFEST } from "../modules/dataverse/capacity/index.js";
import { COMPONENTS_HANDLERS, COMPONENTS_MANIFEST } from "../modules/dataverse/components/index.js";
import { LICENCES_HANDLERS, LICENCES_MANIFEST } from "../modules/tenant/licences/index.js";
import { ROLES_HANDLERS, ROLES_MANIFEST } from "../modules/dataverse/roles/index.js";
import { VARIABLES_HANDLERS, VARIABLES_MANIFEST } from "../modules/dataverse/variables/index.js";
import type { RouteHandler } from "../platform/http/server.js";
import type { ModuleManifest } from "../platform/kernel/manifest.js";

/** The core functions from pack 2. */
export const CORE_MODULES: { manifest: ModuleManifest; handlers: Record<string, RouteHandler> }[] = [
  // Dataverse & Power Platform
  { manifest: COMPONENTS_MANIFEST, handlers: COMPONENTS_HANDLERS },
  { manifest: VARIABLES_MANIFEST, handlers: VARIABLES_HANDLERS },
  { manifest: ROLES_MANIFEST, handlers: ROLES_HANDLERS },
  { manifest: CAPACITY_MANIFEST, handlers: CAPACITY_HANDLERS },
  // Tenant (Microsoft 365 / Entra)
  { manifest: LICENCES_MANIFEST, handlers: LICENCES_HANDLERS }
];
