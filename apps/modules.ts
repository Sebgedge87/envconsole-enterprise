import { traceRunner } from "../modules/dataverse/runs/tracing.js";
import { SERVICE_HEALTH,SERVICE_HANDLERS,SERVICE_JOBS,ACCESS_CHECK,ACCESS_HANDLERS } from "../modules/tenant/servicehealth/index.js";
import { point } from "../modules/dataverse/health/value.js";
import { AZURE_MANIFEST, AZURE_HANDLERS } from "../modules/azure/index.js";
import { REGISTRATIONS_HANDLERS, REGISTRATIONS_MANIFEST } from "../modules/tenant/registrations/index.js";
import { GOVERNANCE_HANDLERS, GOVERNANCE_MANIFEST } from "../modules/tenant/governance/index.js";
import { BC_MANIFEST, BC_HANDLERS } from "../modules/business-central/index.js";
import { SP_MANIFEST, SP_HANDLERS, SP_RUNNER } from "../modules/sharepoint/index.js";
import { ASSISTANT_MANIFEST, ASSISTANT_HANDLERS } from "../modules/shared/assistant/index.js";
import { VULNERABILITIES_MANIFEST, VULNERABILITIES_HANDLERS } from "../modules/shared/vulnerabilities/index.js";
import { DELIVERY_HANDLERS, DELIVERY_JOBS, DELIVERY_MANIFEST } from "../modules/shared/delivery/index.js";
/**
 * The modules every server loads (beyond the admin module), in menu order. Modules sit under their
 * platform folder (modules/dataverse, modules/tenant, later business-central, sharepoint, azure and
 * shared), and the menu groups by platform (docs/design/06-function-review.md).
 */
import { HEALTH_TILES, HEALTH_HANDLERS, HEALTH_MANIFEST, HEALTH_RUNNER } from "../modules/dataverse/health/index.js";
import { CAPACITY_TILES, CAPACITY_HANDLERS, CAPACITY_JOBS, CAPACITY_MANIFEST } from "../modules/dataverse/capacity/index.js";
import { JOBS_HANDLERS, JOBS_MANIFEST, JOBS_RUNNER, JOBS_TILES } from "../modules/dataverse/jobs/index.js";
import { APPS_HANDLERS, APPS_MANIFEST, SOLUTIONS_HANDLERS, SOLUTIONS_MANIFEST } from "../modules/dataverse/solutions/index.js";
import { RUNS_HANDLERS, RUNS_MANIFEST, RUNS_TILES } from "../modules/dataverse/runs/index.js";
import { ENVCOMPARE_HANDLERS, ENVCOMPARE_MANIFEST } from "../modules/dataverse/envcompare/index.js";
import { QUOTAS_HANDLERS, QUOTAS_JOBS, QUOTAS_MANIFEST, QUOTAS_TILES } from "../modules/dataverse/quotas/index.js";
import { VERSIONS_HANDLERS, VERSIONS_MANIFEST } from "../modules/dataverse/versions/index.js";
import { UPDATES_HANDLERS, UPDATES_JOBS } from "../modules/dataverse/versions/updates.js";
import { JOURNEYS_HANDLERS, JOURNEYS_JOBS, JOURNEYS_MANIFEST, JOURNEYS_TILES } from "../modules/dataverse/journeys/index.js";
import { DEPENDENCIES_HANDLERS, DEPENDENCIES_MANIFEST } from "../modules/dataverse/dependencies/index.js";
import { DATAMODEL_HANDLERS, DATAMODEL_MANIFEST } from "../modules/dataverse/datamodel/index.js";
import { CASCADE_HANDLERS, CASCADE_MANIFEST } from "../modules/dataverse/cascade/index.js";
import { USAGE_TILES, USAGE_HANDLERS, USAGE_MANIFEST } from "../modules/dataverse/usage/index.js";
import { EXPIRING_TILES, EXPIRING_HANDLERS, EXPIRING_JOBS, EXPIRING_MANIFEST } from "../modules/dataverse/expiring/index.js";
import { AUDITEXPLORER_HANDLERS, AUDITEXPLORER_MANIFEST, AUDITEXPLORER_RUNNER } from "../modules/dataverse/auditexplorer/index.js";
import { USERSETTINGS_HANDLERS, USERSETTINGS_MANIFEST, USERSETTINGS_RUNNER } from "../modules/dataverse/usersettings/index.js";
import { SECURITY_HANDLERS, SECURITY_MANIFEST, SECURITY_RUNNER } from "../modules/dataverse/security/index.js";
import { HANDOVER_HANDLERS, HANDOVER_MANIFEST, HANDOVER_RUNNER } from "../modules/dataverse/handover/index.js";
import { SUPPORTVIEW_HANDLERS, SUPPORTVIEW_JOBS, SUPPORTVIEW_MANIFEST } from "../modules/dataverse/supportview/index.js";
import { ALERTS_HANDLERS, ALERTS_JOBS, ALERTS_MANIFEST, ALERTS_TILES } from "../modules/dataverse/alerts/index.js";
import { RISKS_HANDLERS, RISKS_MANIFEST, RISKS_TILES } from "../modules/dataverse/risks/index.js";
import { INVESTIGATE_HANDLERS, INVESTIGATE_MANIFEST } from "../modules/dataverse/investigate/index.js";
import { MONTHLY_HANDLERS, MONTHLY_JOBS, MONTHLY_MANIFEST } from "../modules/dataverse/monthly/index.js";
import { WHATCHANGED_TILES, WHATCHANGED_HANDLERS, WHATCHANGED_JOBS, WHATCHANGED_MANIFEST } from "../modules/dataverse/whatchanged/index.js";
import { READINESS_HANDLERS, READINESS_MANIFEST, SOLUTIONCOMPARE_HANDLERS, SOLUTIONCOMPARE_MANIFEST } from "../modules/dataverse/solutioncompare/index.js";
import { COMPONENTS_TILES, COMPONENTS_HANDLERS, COMPONENTS_MANIFEST, COMPONENTS_RUNNER } from "../modules/dataverse/components/index.js";
import { LICENCES_HANDLERS, LICENCES_MANIFEST } from "../modules/tenant/licences/index.js";
import { ROLES_HANDLERS, ROLES_MANIFEST, ROLES_RUNNER } from "../modules/dataverse/roles/index.js";
import { VARIABLES_HANDLERS, VARIABLES_MANIFEST, VARIABLES_RUNNER } from "../modules/dataverse/variables/index.js";
import { FORGET_HANDLERS, FORGET_MANIFEST, FORGET_RUNNER } from "../modules/dataverse/forget/index.js";
import { RECORDS_HANDLERS, RECORDS_MANIFEST } from "../modules/dataverse/records/index.js";
import { MERGE_RUNNER } from "../modules/dataverse/records/merge.js";
import { STORAGE_HANDLERS, STORAGE_MANIFEST, STORAGE_RUNNER } from "../modules/dataverse/storage/index.js";
import { ADMINMODE_HANDLERS, ADMINMODE_JOBS, ADMINMODE_MANIFEST, ADMINMODE_RUNNER } from "../modules/dataverse/adminmode/index.js";
import { MAILBOXES_HANDLERS, MAILBOXES_MANIFEST } from "../modules/dataverse/mailboxes/index.js";
import { PIPELINES_HANDLERS, PIPELINES_MANIFEST, PIPELINES_RUNNER } from "../modules/dataverse/pipelines/index.js";
import { CLIENTSCRIPT_HANDLERS, CLIENTSCRIPT_MANIFEST } from "../modules/dataverse/clientscript/index.js";
import { COLSECURITY_HANDLERS, COLSECURITY_MANIFEST } from "../modules/dataverse/colsecurity/index.js";
import { AIUSAGE_HANDLERS, AIUSAGE_MANIFEST } from "../modules/dataverse/aiusage/index.js";
import { MANAGEDENV_HANDLERS, MANAGEDENV_MANIFEST } from "../modules/dataverse/managedenv/index.js";
import { CODEREVIEW_HANDLERS, CODEREVIEW_MANIFEST } from "../modules/dataverse/codereview/index.js";
import { ADMINSECURITY_HANDLERS, ADMINSECURITY_MANIFEST } from "../modules/tenant/adminsecurity/index.js";
import { DOCLOCATIONS_HANDLERS, DOCLOCATIONS_MANIFEST } from "../modules/dataverse/doclocations/index.js";
import { AZURESPEND_HANDLERS, AZURESPEND_MANIFEST } from "../modules/azure/spend/index.js";
import { LIFECYCLE_HANDLERS, LIFECYCLE_MANIFEST, LIFECYCLE_RUNNER } from "../modules/dataverse/lifecycle/index.js";
import { DATACHECK_HANDLERS, DATACHECK_MANIFEST } from "../modules/dataverse/datacheck/index.js";
import type { ChangeRunner } from "../platform/changes/runners.js";
import type { RouteHandler } from "../platform/http/server.js";
import type { ModuleManifest } from "../platform/kernel/manifest.js";

/** A module as the server loads it: its manifest, route handlers and, for modules that change client systems, how approved changes are carried out (by change-kind prefix). */
import type { JobWork } from "../platform/jobs/schedules.js";
import type { TileWork } from "../platform/kernel/tiles.js";

/** A module as the apps load it: its manifest, route handlers, change runners and job work. */
export interface LoadedModule {
  manifest: ModuleManifest;
  handlers: Record<string, RouteHandler>;
  runners?: Record<string, ChangeRunner>;
  /** The work of each job the manifest declares, by job id. */
  jobs?: Record<string, JobWork>;
  /** The work of each overview tile the manifest declares, by tile id. */
  tiles?: Record<string, TileWork>;
}

/** Every loaded module's tile work, by `module/tile`, for the overview. */
export function tilesOf(modules: LoadedModule[]): Record<string, TileWork> {
  return Object.fromEntries(modules.flatMap((m) => Object.entries(m.tiles ?? {}).map(([id, w]) => [`${m.manifest.id}/${id}`, w])));
}

/** Every loaded module's job work, by `module/job`, for the schedules. */
export function jobsOf(modules: LoadedModule[]): Record<string, JobWork> {
  return Object.fromEntries(modules.flatMap((m) => Object.entries(m.jobs ?? {}).map(([id, w]) => [`${m.manifest.id}/${id}`, w])));
}

/** Every loaded module's runners, merged for the server. */
export function runnersOf(modules: LoadedModule[]): Record<string, ChangeRunner> {
  return Object.assign({}, ...modules.map((m) => m.runners ?? {}));
}

/** The core functions from pack 2. */
export const CORE_MODULES: LoadedModule[] = [
  { manifest: BC_MANIFEST, handlers: BC_HANDLERS },
  { manifest: AZURE_MANIFEST, handlers: AZURE_HANDLERS },
  { manifest: SP_MANIFEST, handlers: SP_HANDLERS, runners: { "sharepoint.": SP_RUNNER } },
  { manifest: ASSISTANT_MANIFEST, handlers: ASSISTANT_HANDLERS(point) },
  { manifest: VULNERABILITIES_MANIFEST, handlers: VULNERABILITIES_HANDLERS },
  { manifest: DELIVERY_MANIFEST, handlers: DELIVERY_HANDLERS, jobs: DELIVERY_JOBS },
  // Dataverse & Power Platform
  { manifest: HEALTH_MANIFEST, handlers: HEALTH_HANDLERS, tiles: HEALTH_TILES, runners: { "health.": HEALTH_RUNNER } },
  { manifest: COMPONENTS_MANIFEST, handlers: COMPONENTS_HANDLERS, tiles: COMPONENTS_TILES, runners: { "components.": COMPONENTS_RUNNER } },
  { manifest: VARIABLES_MANIFEST, handlers: VARIABLES_HANDLERS, runners: { "variables.": VARIABLES_RUNNER } },
  { manifest: FORGET_MANIFEST, handlers: FORGET_HANDLERS, runners: { "forget.": FORGET_RUNNER } },
  { manifest: RECORDS_MANIFEST, handlers: RECORDS_HANDLERS, runners: { "records.": MERGE_RUNNER } },
  { manifest: STORAGE_MANIFEST, handlers: STORAGE_HANDLERS, runners: { "storage.": STORAGE_RUNNER } },
  { manifest: ADMINMODE_MANIFEST, handlers: ADMINMODE_HANDLERS, jobs: ADMINMODE_JOBS, runners: { "adminmode.": ADMINMODE_RUNNER } },
  { manifest: MAILBOXES_MANIFEST, handlers: MAILBOXES_HANDLERS },
  { manifest: PIPELINES_MANIFEST, handlers: PIPELINES_HANDLERS, runners: { "pipelines.": PIPELINES_RUNNER } },
  { manifest: CLIENTSCRIPT_MANIFEST, handlers: CLIENTSCRIPT_HANDLERS },
  { manifest: COLSECURITY_MANIFEST, handlers: COLSECURITY_HANDLERS },
  { manifest: AIUSAGE_MANIFEST, handlers: AIUSAGE_HANDLERS },
  { manifest: MANAGEDENV_MANIFEST, handlers: MANAGEDENV_HANDLERS },
  { manifest: CODEREVIEW_MANIFEST, handlers: CODEREVIEW_HANDLERS },
  { manifest: ADMINSECURITY_MANIFEST, handlers: ADMINSECURITY_HANDLERS },
  { manifest: DOCLOCATIONS_MANIFEST, handlers: DOCLOCATIONS_HANDLERS },
  { manifest: AZURESPEND_MANIFEST, handlers: AZURESPEND_HANDLERS },
  { manifest: LIFECYCLE_MANIFEST, handlers: LIFECYCLE_HANDLERS, runners: { "lifecycle.": LIFECYCLE_RUNNER } },
  { manifest: DATACHECK_MANIFEST, handlers: DATACHECK_HANDLERS },
  { manifest: ROLES_MANIFEST, handlers: ROLES_HANDLERS, runners: { "roles.": ROLES_RUNNER } },
  { manifest: CAPACITY_MANIFEST, handlers: CAPACITY_HANDLERS, tiles: CAPACITY_TILES, jobs: CAPACITY_JOBS },
  { manifest: JOBS_MANIFEST, handlers: JOBS_HANDLERS, tiles: JOBS_TILES, runners: { "jobs.": JOBS_RUNNER } },
  { manifest: RUNS_MANIFEST, handlers: RUNS_HANDLERS, tiles: RUNS_TILES, runners: {"runs.":traceRunner} },
  { manifest: SOLUTIONS_MANIFEST, handlers: SOLUTIONS_HANDLERS },
  { manifest: APPS_MANIFEST, handlers: APPS_HANDLERS },
  { manifest: ENVCOMPARE_MANIFEST, handlers: ENVCOMPARE_HANDLERS },
  { manifest: SOLUTIONCOMPARE_MANIFEST, handlers: SOLUTIONCOMPARE_HANDLERS },
  { manifest: READINESS_MANIFEST, handlers: READINESS_HANDLERS },
  { manifest: WHATCHANGED_MANIFEST, handlers: WHATCHANGED_HANDLERS, tiles: WHATCHANGED_TILES, jobs: WHATCHANGED_JOBS },
  { manifest: ALERTS_MANIFEST, handlers: ALERTS_HANDLERS, tiles: ALERTS_TILES, jobs: ALERTS_JOBS },
  { manifest: RISKS_MANIFEST, handlers: RISKS_HANDLERS, tiles: RISKS_TILES },
  { manifest: INVESTIGATE_MANIFEST, handlers: INVESTIGATE_HANDLERS },
  { manifest: MONTHLY_MANIFEST, handlers: MONTHLY_HANDLERS, jobs: MONTHLY_JOBS },
  { manifest: SUPPORTVIEW_MANIFEST, handlers: SUPPORTVIEW_HANDLERS, jobs: SUPPORTVIEW_JOBS },
  { manifest: DEPENDENCIES_MANIFEST, handlers: DEPENDENCIES_HANDLERS },
  { manifest: DATAMODEL_MANIFEST, handlers: DATAMODEL_HANDLERS },
  { manifest: CASCADE_MANIFEST, handlers: CASCADE_HANDLERS },
  { manifest: SECURITY_MANIFEST, handlers: SECURITY_HANDLERS, runners: { "security.": SECURITY_RUNNER } },
  { manifest: USERSETTINGS_MANIFEST, handlers: USERSETTINGS_HANDLERS, runners: { "usersettings.": USERSETTINGS_RUNNER } },
  { manifest: AUDITEXPLORER_MANIFEST, handlers: AUDITEXPLORER_HANDLERS, runners: { "auditexplorer.": AUDITEXPLORER_RUNNER } },
  { manifest: USAGE_MANIFEST, handlers: USAGE_HANDLERS, tiles: USAGE_TILES },
  { manifest: EXPIRING_MANIFEST, handlers: EXPIRING_HANDLERS, tiles: EXPIRING_TILES, jobs: EXPIRING_JOBS },
  { manifest: HANDOVER_MANIFEST, handlers: HANDOVER_HANDLERS, runners: { "handover.": HANDOVER_RUNNER } },
  { manifest: JOURNEYS_MANIFEST, handlers: JOURNEYS_HANDLERS, tiles: JOURNEYS_TILES, jobs: JOURNEYS_JOBS },
  { manifest: VERSIONS_MANIFEST, handlers: { ...VERSIONS_HANDLERS, ...UPDATES_HANDLERS }, jobs: UPDATES_JOBS },
  { manifest: QUOTAS_MANIFEST, handlers: QUOTAS_HANDLERS, tiles: QUOTAS_TILES, jobs: QUOTAS_JOBS },
  // Tenant (Microsoft 365 / Entra)
  { manifest:SERVICE_HEALTH,handlers:SERVICE_HANDLERS,jobs:SERVICE_JOBS },
  { manifest:ACCESS_CHECK,handlers:ACCESS_HANDLERS },
  { manifest: GOVERNANCE_MANIFEST, handlers: GOVERNANCE_HANDLERS },
  { manifest: REGISTRATIONS_MANIFEST, handlers: REGISTRATIONS_HANDLERS },
  { manifest: LICENCES_MANIFEST, handlers: LICENCES_HANDLERS }
];
