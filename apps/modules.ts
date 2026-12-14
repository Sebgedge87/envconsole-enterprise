/** The modules every server loads (beyond the admin module), in menu order. */
import { CAPACITY_HANDLERS, CAPACITY_MANIFEST } from "../modules/capacity/index.js";
import { COMPONENTS_HANDLERS, COMPONENTS_MANIFEST } from "../modules/components/index.js";
import { LICENCES_HANDLERS, LICENCES_MANIFEST } from "../modules/licences/index.js";
import { ROLES_HANDLERS, ROLES_MANIFEST } from "../modules/roles/index.js";
import { VARIABLES_HANDLERS, VARIABLES_MANIFEST } from "../modules/variables/index.js";
import type { RouteHandler } from "../platform/http/server.js";
import type { ModuleManifest } from "../platform/kernel/manifest.js";

/** The core functions from pack 2. */
export const CORE_MODULES: { manifest: ModuleManifest; handlers: Record<string, RouteHandler> }[] = [
  { manifest: CAPACITY_MANIFEST, handlers: CAPACITY_HANDLERS },
  { manifest: LICENCES_MANIFEST, handlers: LICENCES_HANDLERS },
  { manifest: COMPONENTS_MANIFEST, handlers: COMPONENTS_HANDLERS },
  { manifest: VARIABLES_MANIFEST, handlers: VARIABLES_HANDLERS },
  { manifest: ROLES_MANIFEST, handlers: ROLES_HANDLERS }
];
