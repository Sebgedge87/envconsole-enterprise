/**
 * Administration mode: whether each Dataverse environment is in administration mode (only System
 * Administrators and System Customizers can sign in) and whether background operations run; turning
 * it on (optionally stopping background operations) and off through the change route; and an alert
 * when an environment is left in it.
 *
 * Read and written on the Power Platform admin API, as Microsoft's Terraform provider does:
 * `properties.states.runtime.id` is "AdminMode" or "Enabled", and
 * `properties.linkedEnvironmentMetadata.backgroundOperationsState` is "Enabled" or "Disabled".
 */
import { POWER_AUTOMATE, adminReader } from "../../../connectors/power-automate/index.js";
import type { ChangeKind, Writer } from "../../../platform/changes/changes.js";
import type { ChangeRunner } from "../../../platform/changes/runners.js";
import type { ConnectorHub } from "../../../platform/connect/hub.js";
import type { Environment } from "../../../platform/directory/directory.js";
import { HttpError, type RouteHandler } from "../../../platform/http/server.js";
import { can } from "../../../platform/identity/permissions.js";
import type { JobWork } from "../../../platform/jobs/schedules.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";
import type { OrgStore } from "../../../platform/storage/store.js";
import { BAP_ADMIN } from "../lifecycle/index.js";

const F = "adminmode";
const API = "api-version=2021-04-01";
const PP_ID = /^(Default-)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Hours in administration mode after which the console raises an alert. */
export const LEFT_ON_HOURS = 4;

/** The module's manifest. */
export const ADMINMODE_MANIFEST: ModuleManifest = {
  id: "adminmode",
  version: "1.0.0",
  name: "Administration mode",
  dependsOn: [],
  permissions: [
    { id: "adminmode.read", name: "See administration mode", description: "See which environments are in administration mode and whether background operations run. Reads only." },
    { id: "adminmode.change", name: "Turn administration mode on and off", description: "Turn administration mode on (optionally stopping background operations) or off, through the change route." }
  ],
  features: [{ id: F, name: "Administration mode", plan: "essentials", useCases: ["adminmode"] }],
  routes: [
    { method: "GET", path: "/api/adminmode/status", permission: "adminmode.read", feature: F },
    { method: "POST", path: "/api/adminmode/status", permission: "adminmode.change", feature: F, changesClientSystem: true }
  ],
  pages: [{ route: "#/adminmode", title: "Administration mode", group: "Change & release", permission: "adminmode.read", feature: F }],
  jobs: [{ id: "adminmode.check", schedule: "hourly", name: "Administration mode: left on", description: `Every hour, checks which environments are in administration mode and raises an alert for any left in it for ${LEFT_ON_HOURS} hours or more. Reads only.`, permission: "adminmode.read", feature: F }],
  reports: [],
  mcpTools: [],
  useCases: ["adminmode"]
};

/** One environment's state. */
export interface ModeRow { id: string; name: string; production: boolean; ppId?: string; adminMode: boolean | null; background: boolean | null; since?: string }
/** One change: on (with or without background operations) or off. */
export interface ModeItem { ppId: string; environment: string; on: boolean; stopBackground: boolean }

/** Turning administration mode on or off. */
export function modeChange(on: boolean): ChangeKind<ModeItem> {
  return {
    id: on ? "adminmode.on" : "adminmode.off",
    name: on ? "Turn administration mode on" : "Turn administration mode off",
    risk: on ? "medium" : "low",
    permission: "adminmode.change",
    ...(on ? { alwaysReason: true } : {}),
    maxItems: 1,
    describe: (i) => (i.on ? `Administration mode on in ${i.environment}${i.stopBackground ? ", background operations stopped" : ""}` : `Administration mode off in ${i.environment}, background operations running`)
  };
}

/** The body Microsoft's admin API takes. Pure. */
export function modeBody(i: Pick<ModeItem, "on" | "stopBackground">): Record<string, unknown> {
  return { properties: { states: { runtime: { id: i.on ? "AdminMode" : "Enabled" } }, linkedEnvironmentMetadata: { backgroundOperationsState: i.on && i.stopBackground ? "Disabled" : "Enabled" } } };
}

/** The writer: one PATCH of the environment on the admin API. */
export function modeWriter(hub: ConnectorHub): Writer<ModeItem> {
  return async (i, _signal, ticket) => {
    if (!PP_ID.test(i.ppId)) throw new HttpError(400, "That isn't a Power Platform environment id.");
    await hub.writer(ticket, POWER_AUTOMATE, BAP_ADMIN).send("PATCH", `environments/${encodeURIComponent(i.ppId)}?${API}`, modeBody(i));
    return { before: { adminMode: !i.on }, after: { adminMode: i.on, background: !(i.on && i.stopBackground) } };
  };
}

interface PpEnv { name: string; properties?: { linkedEnvironmentMetadata?: { instanceUrl?: string; backgroundOperationsState?: string }; states?: { runtime?: { id?: string } } } }
const host = (u: string | undefined) => { try { return u ? new URL(u).host.toLowerCase() : ""; } catch { return ""; } };
const sinceKey = (clientId: string) => `client/${clientId}/adminmode/since`;

/** Reads each Dataverse environment's state, and remembers when each was first seen in administration mode. Reads only from Microsoft. */
export async function readModes(hub: ConnectorHub, store: OrgStore, clientId: string, envs: Environment[], now = new Date()): Promise<ModeRow[]> {
  const list = (await adminReader(hub.use(POWER_AUTOMATE)).get<{ value?: PpEnv[] }>(`environments?${API}`)).value ?? [];
  const saved = JSON.parse((await store.getState(sinceKey(clientId))) ?? "{}") as Record<string, string>;
  // Start from what was saved, so reading some environments keeps the others' times.
  const since: Record<string, string> = { ...saved };
  const rows = envs.filter((e) => e.kind === "dataverse").map((e): ModeRow => {
    const m = list.find((p) => host(p.properties?.linkedEnvironmentMetadata?.instanceUrl) === host(e.address));
    if (!m) return { id: e.id, name: e.name, production: e.production, adminMode: null, background: null };
    const adminMode = m.properties?.states?.runtime?.id === "AdminMode";
    const bg = m.properties?.linkedEnvironmentMetadata?.backgroundOperationsState;
    if (adminMode) since[e.id] = saved[e.id] ?? now.toISOString();
    else delete since[e.id];
    return { id: e.id, name: e.name, production: e.production, ppId: m.name, adminMode, background: bg ? bg !== "Disabled" : null, ...(adminMode ? { since: since[e.id]! } : {}) };
  });
  await store.putState(sinceKey(clientId), JSON.stringify(since));
  return rows;
}

/** Alerts for environments left in administration mode. Pure. */
export function leftOnAlerts(rows: ModeRow[], now: Date): { id: string; env: string; severity: "warning" | "critical"; kind: "configuration"; title: string; detail: string; route: string }[] {
  return rows.filter((r) => r.adminMode && r.since && now.getTime() - Date.parse(r.since) >= LEFT_ON_HOURS * 3_600_000).map((r) => {
    const hours = Math.floor((now.getTime() - Date.parse(r.since!)) / 3_600_000);
    return {
      id: `adminmode-${r.id}-${r.since!.slice(0, 13)}`, env: r.name, severity: r.production ? "critical" : "warning", kind: "configuration",
      title: "Left in administration mode", detail: `In administration mode for about ${hours} hours${r.background === false ? ", with background operations stopped" : ""}. Only administrators and customisers can sign in.`, route: "#/adminmode"
    };
  });
}

async function keepAlerts(store: OrgStore, clientId: string, rows: ModeRow[], now: Date): Promise<number> {
  const alerts = leftOnAlerts(rows, now);
  await store.putRecord(`client/${clientId}/alerts/external`, "adminmode", alerts);
  return alerts.length;
}

/** The hourly check. */
export const ADMINMODE_JOBS: Record<string, JobWork> = {
  "adminmode.check": async ({ ctx, store, environments, systems, now }) => {
    if (!environments.some((e) => e.kind === "dataverse")) return "No Dataverse environments.";
    const rows = await readModes(await systems(), store, ctx.clientId!, environments, now);
    const left = await keepAlerts(store, ctx.clientId!, rows, now);
    const on = rows.filter((r) => r.adminMode).length;
    return `${on} in administration mode${left ? `, ${left} left on` : ""}`;
  }
};

/** The module's route handlers. */
export const ADMINMODE_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/adminmode/status": async (c) => {
    const clientId = c.ctx.clientId;
    if (!clientId) throw new HttpError(400, "Choose a client first.");
    const now = new Date();
    const rows = await readModes(await c.systems(), c.store, clientId, await c.directory.environments(clientId), now);
    await keepAlerts(c.store, clientId, rows, now);
    return { environments: rows, leftOnHours: LEFT_ON_HOURS, canChange: can(c.ctx, c.access, "adminmode.change") };
  },
  "POST /api/adminmode/status": async (c) => {
    const b = (c.body ?? {}) as Record<string, unknown>;
    const env = await c.environment(typeof b.environment === "string" ? b.environment : null);
    if (env.kind !== "dataverse") throw new HttpError(400, "Administration mode is for Dataverse environments.");
    if (typeof b.on !== "boolean") throw new HttpError(400, '"on" must be true or false.');
    const hub = await c.systems();
    const row = (await readModes(hub, c.store, c.ctx.clientId!, [env])).at(0);
    if (!row?.ppId) throw new HttpError(404, `${env.name} wasn't found in the Power Platform admin centre for this tenant.`);
    const item: ModeItem = { ppId: row.ppId, environment: env.name, on: b.on, stopBackground: b.on && b.stopBackground === true };
    const reason = typeof b.reason === "string" && b.reason.trim() ? { reason: b.reason.trim().slice(0, 500) } : {};
    return c.change(modeChange(b.on), { environmentId: env.id, items: [item], ...reason }, modeWriter(hub));
  }
};

/** Carries out an approved change once, as asked. */
export const ADMINMODE_RUNNER: ChangeRunner = async (call, kindId, raw) => {
  if (kindId !== "adminmode.on" && kindId !== "adminmode.off") throw new HttpError(400, `Unknown administration mode change "${kindId}".`);
  const i = (raw[0] ?? {}) as Partial<ModeItem>;
  if (raw.length !== 1 || typeof i.ppId !== "string" || !PP_ID.test(i.ppId)) throw new HttpError(400, "The stored request isn't valid.");
  const on = kindId === "adminmode.on";
  const item: ModeItem = { ppId: i.ppId, environment: call.environment.name, on, stopBackground: on && i.stopBackground === true };
  return { kind: modeChange(on) as ChangeKind<unknown>, items: [item], writer: modeWriter(await call.systems()) as Writer<unknown> };
};
