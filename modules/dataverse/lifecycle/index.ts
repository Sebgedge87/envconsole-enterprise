/**
 * Environment lifecycle: an environment's backups (read), and through the change route a manual
 * backup, a restore from a backup, and a copy into a sandbox, through the Power Platform admin API
 * (api.bap.microsoft.com; these operations aren't on the newer Power Platform API yet).
 *
 * - Listing backups is a GET.
 * - A manual backup is a medium-risk change: approval in production, as the environment's policy says.
 * - Restoring overwrites the target environment with a source environment's backup: high risk, always
 *   approved, always with a reason, and over production it needs two approvers other than the person
 *   who asked (so a single-person install can't restore over production).
 * - Copying overwrites a sandbox with a copy of another environment: high risk, always approved, never
 *   into production (restoring is the way to overwrite production, with its two approvers).
 *
 * The console only asks Microsoft to start the operation; Microsoft carries it out and the admin
 * centre shows its progress. Nothing here deletes an environment.
 */
import { POWER_AUTOMATE, adminReader } from "../../../connectors/power-automate/index.js";
import type { ChangeKind, Writer } from "../../../platform/changes/changes.js";
import type { ChangeRunner } from "../../../platform/changes/runners.js";
import type { ConnectorHub } from "../../../platform/connect/hub.js";
import type { Environment } from "../../../platform/directory/directory.js";
import { HttpError, type RouteCall, type RouteHandler } from "../../../platform/http/server.js";
import { can } from "../../../platform/identity/permissions.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";

const F = "lifecycle";
const API = "api-version=2021-04-01";
/** The admin API, as the writer is given it. */
export const BAP_ADMIN = "https://api.bap.microsoft.com/providers/Microsoft.BusinessAppPlatform/scopes/admin/";
/** Power Platform environment ids are GUIDs, or "Default-" and the tenant's GUID. */
const PP_ID = /^(Default-)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The module's manifest. */
export const LIFECYCLE_MANIFEST: ModuleManifest = {
  id: "lifecycle",
  version: "1.0.0",
  name: "Environment lifecycle",
  dependsOn: [],
  permissions: [
    { id: "lifecycle.read", name: "See environment backups", description: "See each environment's system and manual backups. Reads only." },
    { id: "lifecycle.change", name: "Back up, restore and copy environments", description: "Ask for a manual backup, a restore or a copy into a sandbox, through the change route. Restores and copies always need approval; restoring over production needs two approvers." }
  ],
  features: [{ id: F, name: "Environment lifecycle", plan: "professional", useCases: ["lifecycle"] }],
  routes: [
    { method: "GET", path: "/api/lifecycle/backups", permission: "lifecycle.read", feature: F },
    { method: "POST", path: "/api/lifecycle/backup", permission: "lifecycle.change", feature: F, changesClientSystem: true },
    { method: "POST", path: "/api/lifecycle/restore", permission: "lifecycle.change", feature: F, changesClientSystem: true },
    { method: "POST", path: "/api/lifecycle/copy", permission: "lifecycle.change", feature: F, changesClientSystem: true }
  ],
  pages: [{ route: "#/lifecycle", title: "Backups & copies", group: "Change & release", permission: "lifecycle.read", feature: F }],
  jobs: [],
  reports: [],
  mcpTools: [],
  useCases: ["lifecycle"]
};

/** A manual backup to take. */
export interface BackupItem { ppId: string; environment: string; label: string; notes?: string }
/** A restore: the target is the change's environment; the source's backup at a point in time overwrites it. */
export interface RestoreItem { targetPpId: string; target: string; sourcePpId: string; source: string; restorePoint: string }
/** A copy into a sandbox: the target is the change's environment. */
export interface CopyItem { targetPpId: string; target: string; sourcePpId: string; source: string; copyType: "MinimalCopy" | "FullCopy" }

/** Taking a manual backup. */
export const BACKUP_CHANGE: ChangeKind<BackupItem> = {
  id: "lifecycle.backup", name: "Take a manual backup", risk: "medium", permission: "lifecycle.change",
  describe: (i) => `Back up ${i.environment} as "${i.label}"`
};

/** Restoring an environment from a backup: two approvers over production. */
export const RESTORE_CHANGE: ChangeKind<RestoreItem> = {
  id: "lifecycle.restore", name: "Restore an environment from a backup", risk: "high", permission: "lifecycle.change",
  alwaysApproval: true, alwaysReason: true, maxItems: 1,
  approvers: (target) => (target.production ? 2 : 1),
  describe: (i) => `Overwrite ${i.target} with ${i.source} as it was at ${i.restorePoint}`
};

/** Copying an environment over a sandbox. */
export const COPY_CHANGE: ChangeKind<CopyItem> = {
  id: "lifecycle.copy", name: "Copy an environment into a sandbox", risk: "high", permission: "lifecycle.change",
  alwaysApproval: true, alwaysReason: true, maxItems: 1,
  describe: (i) => `Overwrite ${i.target} with a ${i.copyType === "FullCopy" ? "full" : "settings and customisations only"} copy of ${i.source}`
};

const ppPath = (id: string) => {
  if (!PP_ID.test(id)) throw new HttpError(400, "That isn't a Power Platform environment id.");
  return `environments/${encodeURIComponent(id)}`;
};
const sourceRef = (id: string) => `/providers/Microsoft.BusinessAppPlatform/environments/${id}`;

/** The writer for a manual backup. */
export function backupWriter(hub: ConnectorHub): Writer<BackupItem> {
  return async (i, _signal, ticket) => {
    const r = await hub.writer(ticket, POWER_AUTOMATE, BAP_ADMIN).send<{ id?: string; backupPointDateTime?: string }>("POST", `${ppPath(i.ppId)}/backups?${API}`, { label: i.label, ...(i.notes ? { notes: i.notes } : {}) });
    return { after: { label: i.label, ...(r?.backupPointDateTime ? { at: r.backupPointDateTime } : {}) } };
  };
}

/** The writer for a restore. */
export function restoreWriter(hub: ConnectorHub): Writer<RestoreItem> {
  return async (i, _signal, ticket) => {
    await hub.writer(ticket, POWER_AUTOMATE, BAP_ADMIN).send("POST", `${ppPath(i.targetPpId)}/restore?${API}`, {
      restorePointDateTime: i.restorePoint, skipAuditData: false,
      sourceEnvironment: { id: sourceRef(i.sourcePpId), name: i.sourcePpId, type: "Microsoft.BusinessAppPlatform/scopes/environments" }
    });
    return { before: { environment: i.target }, after: { restoredFrom: i.source, restorePoint: i.restorePoint, started: true } };
  };
}

/** The writer for a copy. */
export function copyWriter(hub: ConnectorHub): Writer<CopyItem> {
  return async (i, _signal, ticket) => {
    await hub.writer(ticket, POWER_AUTOMATE, BAP_ADMIN).send("POST", `${ppPath(i.targetPpId)}/copyEnvironment?${API}`, { sourceEnvironmentId: sourceRef(i.sourcePpId), copyType: i.copyType });
    return { before: { environment: i.target }, after: { copiedFrom: i.source, copyType: i.copyType, started: true } };
  };
}

interface PpEnvironment { name: string; properties?: { displayName?: string; environmentSku?: string; linkedEnvironmentMetadata?: { instanceUrl?: string } } }
const host = (u: string | undefined) => { try { return u ? new URL(u).host.toLowerCase() : ""; } catch { return ""; } };

/** The Power Platform id of each of these console environments, matched by their Dataverse address. */
export async function powerPlatformIds(hub: ConnectorHub, envs: Environment[]): Promise<Map<string, { ppId: string; sku?: string }>> {
  const list = (await adminReader(hub.use(POWER_AUTOMATE)).get<{ value?: PpEnvironment[] }>(`environments?${API}`)).value ?? [];
  const out = new Map<string, { ppId: string; sku?: string }>();
  for (const e of envs) {
    const m = list.find((p) => host(p.properties?.linkedEnvironmentMetadata?.instanceUrl) === host(e.address));
    if (m && PP_ID.test(m.name)) out.set(e.id, { ppId: m.name, ...(m.properties?.environmentSku ? { sku: m.properties.environmentSku } : {}) });
  }
  return out;
}

/** One backup as the page lists it. */
export interface Backup { label: string; at: string; expires?: string; notes?: string; by?: string; manual: boolean }

/** Backups from the admin API, newest first. Pure. */
export function toBackups(value: Record<string, unknown>[]): Backup[] {
  return value.map((b) => {
    const by = (b.createdBy as { displayName?: string } | undefined)?.displayName;
    return {
      label: String(b.label ?? b.backupLabel ?? "System backup"), at: String(b.backupPointDateTime ?? b.createdDateTime ?? ""),
      ...(b.backupExpiryDateTime ? { expires: String(b.backupExpiryDateTime) } : {}),
      ...(b.notes ? { notes: String(b.notes) } : {}), ...(by ? { by } : {}),
      manual: !!(b.label ?? b.backupLabel)
    };
  }).filter((b) => b.at).sort((a, b) => b.at.localeCompare(a.at));
}

async function dataverseEnv(c: RouteCall, id: unknown): Promise<Environment> {
  const e = await c.environment(typeof id === "string" ? id : null);
  if (e.kind !== "dataverse") throw new HttpError(400, "Backups, restores and copies are for Dataverse environments.");
  return e;
}

async function idsFor(hub: ConnectorHub, envs: Environment[]): Promise<string[]> {
  const ids = await powerPlatformIds(hub, envs);
  return envs.map((e) => {
    const id = ids.get(e.id)?.ppId;
    if (!id) throw new HttpError(404, `${e.name} wasn't found in the Power Platform admin centre for this tenant.`);
    return id;
  });
}

/** Refuses a copy into an environment Power Platform says is Production, even if the console isn't told it is. */
async function refuseProductionSku(hub: ConnectorHub, env: Environment): Promise<void> {
  const sku = (await powerPlatformIds(hub, [env])).get(env.id)?.sku;
  if (sku?.toLowerCase() === "production") throw new HttpError(400, `${env.name} is a Production environment in Power Platform. Copies only go into a sandbox; mark it as production in the console too.`);
}

const reasonOf = (b: Record<string, unknown>) => (typeof b.reason === "string" && b.reason.trim() ? { reason: b.reason.trim().slice(0, 500) } : {});

/** The module's route handlers. */
export const LIFECYCLE_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/lifecycle/backups": async (c) => {
    const env = await dataverseEnv(c, c.query.get("environment"));
    const hub = await c.systems();
    const [ppId] = await idsFor(hub, [env]);
    const value = (await adminReader(hub.use(POWER_AUTOMATE)).get<{ value?: Record<string, unknown>[] }>(`${ppPath(ppId!)}/backups?${API}`)).value ?? [];
    return { environment: { id: env.id, name: env.name, production: env.production }, backups: toBackups(value), canChange: can(c.ctx, c.access, "lifecycle.change") };
  },
  "POST /api/lifecycle/backup": async (c) => {
    const b = (c.body ?? {}) as Record<string, unknown>;
    const env = await dataverseEnv(c, b.environment);
    const label = typeof b.label === "string" ? b.label.trim().slice(0, 100) : "";
    if (!label) throw new HttpError(400, "Give the backup a label, for example \"Before the December release\".");
    const notes = typeof b.notes === "string" && b.notes.trim() ? b.notes.trim().slice(0, 500) : undefined;
    const hub = await c.systems();
    const [ppId] = await idsFor(hub, [env]);
    return c.change(BACKUP_CHANGE, { environmentId: env.id, items: [{ ppId: ppId!, environment: env.name, label, ...(notes ? { notes } : {}) }], ...reasonOf(b) }, backupWriter(hub));
  },
  "POST /api/lifecycle/restore": async (c) => {
    const b = (c.body ?? {}) as Record<string, unknown>;
    const target = await dataverseEnv(c, b.environment);
    const source = await dataverseEnv(c, b.source ?? b.environment);
    const point = typeof b.restorePoint === "string" ? new Date(b.restorePoint) : new Date(NaN);
    if (Number.isNaN(point.getTime()) || point.getTime() > Date.now()) throw new HttpError(400, "Choose a backup, or a point in time in the past, to restore.");
    const hub = await c.systems();
    const [targetPpId, sourcePpId] = await idsFor(hub, [target, source]);
    return c.change(RESTORE_CHANGE, { environmentId: target.id, items: [{ targetPpId: targetPpId!, target: target.name, sourcePpId: sourcePpId!, source: source.name, restorePoint: point.toISOString() }], ...reasonOf(b) }, restoreWriter(hub));
  },
  "POST /api/lifecycle/copy": async (c) => {
    const b = (c.body ?? {}) as Record<string, unknown>;
    const target = await dataverseEnv(c, b.environment);
    const source = await dataverseEnv(c, b.source);
    if (target.production) throw new HttpError(400, "Copies only go into a sandbox. To overwrite production, restore it from a backup (two approvers).");
    if (target.id === source.id) throw new HttpError(400, "Choose a different environment to copy from.");
    const copyType = b.copyType === "FullCopy" ? "FullCopy" : "MinimalCopy";
    const hub = await c.systems();
    await refuseProductionSku(hub, target);
    const [targetPpId, sourcePpId] = await idsFor(hub, [target, source]);
    return c.change(COPY_CHANGE, { environmentId: target.id, items: [{ targetPpId: targetPpId!, target: target.name, sourcePpId: sourcePpId!, source: source.name, copyType }], ...reasonOf(b) }, copyWriter(hub));
  }
};

/** Checks stored items again before an approved change is carried out. */
function checkItems<I>(raw: unknown[], keys: (keyof I)[]): I[] {
  if (raw.length !== 1) throw new HttpError(400, "One environment at a time.");
  const i = (raw[0] ?? {}) as Record<string, unknown>;
  for (const k of keys) if (typeof i[k as string] !== "string" || !PP_ID.test(i[k as string] as string)) throw new HttpError(400, "The stored request isn't valid.");
  return [i as I];
}

/** Carries out an approved backup, restore or copy, once, exactly as asked. */
export const LIFECYCLE_RUNNER: ChangeRunner = async (call, kindId, raw) => {
  const hub = await call.systems();
  if (kindId === BACKUP_CHANGE.id) return { kind: BACKUP_CHANGE as ChangeKind<unknown>, items: checkItems<BackupItem>(raw, ["ppId"]), writer: backupWriter(hub) as Writer<unknown> };
  if (kindId === RESTORE_CHANGE.id) return { kind: RESTORE_CHANGE as ChangeKind<unknown>, items: checkItems<RestoreItem>(raw, ["targetPpId", "sourcePpId"]), writer: restoreWriter(hub) as Writer<unknown> };
  if (kindId === COPY_CHANGE.id) {
    if (call.environment.production) throw new HttpError(400, "Copies only go into a sandbox.");
    await refuseProductionSku(hub, call.environment);
    return { kind: COPY_CHANGE as ChangeKind<unknown>, items: checkItems<CopyItem>(raw, ["targetPpId", "sourcePpId"]), writer: copyWriter(hub) as Writer<unknown> };
  }
  throw new HttpError(400, `Unknown lifecycle change "${kindId}".`);
};
