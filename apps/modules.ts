import { COMPARE_HANDLERS, COMPARE_MANIFEST } from "../modules/dataverse/envcompare/index.js";
import { activityRunner } from "../modules/dataverse/activityChanges.js";
import { RUNS_MANIFEST, RUNS_HANDLERS } from "../modules/dataverse/runs/index.js";
import { SOLUTIONS_MANIFEST, SOLUTIONS_HANDLERS } from "../modules/dataverse/solutions/index.js";
import { APPS_MANIFEST, APPS_HANDLERS } from "../modules/dataverse/appsfeatures/index.js";
/**
 * The modules every server loads (beyond the admin module), in menu order. Modules sit under their
 * platform folder (modules/dataverse, modules/tenant, later business-central, sharepoint, azure and
 * shared), and the menu groups by platform (docs/design/06-function-review.md).
 */
import { HEALTH_HANDLERS, HEALTH_MANIFEST } from "../modules/dataverse/health/index.js";
import { CAPACITY_HANDLERS, CAPACITY_MANIFEST } from "../modules/dataverse/capacity/index.js";
import { JOBS_HANDLERS, JOBS_MANIFEST } from "../modules/dataverse/jobs/index.js";
import { COMPONENTS_HANDLERS, COMPONENTS_MANIFEST, COMPONENTS_RUNNER } from "../modules/dataverse/components/index.js";
import { LICENCES_HANDLERS, LICENCES_MANIFEST } from "../modules/tenant/licences/index.js";
import { ROLES_HANDLERS, ROLES_MANIFEST, ROLES_RUNNER } from "../modules/dataverse/roles/index.js";
import { VARIABLES_HANDLERS, VARIABLES_MANIFEST, VARIABLES_RUNNER } from "../modules/dataverse/variables/index.js";
import type { ChangeRunner } from "../platform/changes/runners.js";
import type { RouteHandler } from "../platform/http/server.js";
import type { ModuleManifest } from "../platform/kernel/manifest.js";

/** A module as the server loads it: its manifest, route handlers and, for modules that change client systems, how approved changes are carried out (by change-kind prefix). */
export interface LoadedModule {
  manifest: ModuleManifest;
  handlers: Record<string, RouteHandler>;
  runners?: Record<string, ChangeRunner>;
}

/** Every loaded module's runners, merged for the server. */
export function runnersOf(modules: LoadedModule[]): Record<string, ChangeRunner> {
  return Object.assign({}, ...modules.map((m) => m.runners ?? {}));
}

/** The core functions from pack 2. */
export const CORE_MODULES: LoadedModule[] = [
  // Dataverse & Power Platform
  { manifest: HEALTH_MANIFEST, handlers: HEALTH_HANDLERS },
  { manifest: COMPONENTS_MANIFEST, handlers: COMPONENTS_HANDLERS, runners: { "components.": COMPONENTS_RUNNER } },
  { manifest: VARIABLES_MANIFEST, handlers: VARIABLES_HANDLERS, runners: { "variables.": VARIABLES_RUNNER } },
  { manifest: ROLES_MANIFEST, handlers: ROLES_HANDLERS, runners: { "roles.": ROLES_RUNNER } },
  { manifest: CAPACITY_MANIFEST, handlers: CAPACITY_HANDLERS },
  { manifest: COMPARE_MANIFEST, handlers: COMPARE_HANDLERS },
  { manifest: RUNS_MANIFEST, handlers: RUNS_HANDLERS, runners: { "runs.": activityRunner } },
  { manifest: SOLUTIONS_MANIFEST, handlers: SOLUTIONS_HANDLERS },
  { manifest: APPS_MANIFEST, handlers: APPS_HANDLERS },
  { manifest: JOBS_MANIFEST, handlers: JOBS_HANDLERS, runners: { "jobs.": activityRunner } },
  // Tenant (Microsoft 365 / Entra)
  { manifest: LICENCES_MANIFEST, handlers: LICENCES_HANDLERS }
];
