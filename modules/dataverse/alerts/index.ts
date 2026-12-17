/**
 * Alerts centre: what needs attention now in each Dataverse environment (can't reach it, failed flows,
 * plug-in errors, failed or stuck background jobs, variables without a value, connection references
 * without a connection, tracing or auditing off). Ported from the original's alerts.ts. The check reads
 * only; the alert list kept is a summary. People can acknowledge an alert (kept in the console, audited),
 * and new alerts can be posted to a Teams channel the client admin chooses.
 */
import { evaluateAlerts, postToTeams, validateWebhook, type Alert } from "../../../legacy/src/core/alerts.js";
import type { Workspace } from "../../../legacy/src/core/environments.js";
import type { EnvConfig } from "../../../legacy/src/core/config.js";
import { DATAVERSE } from "../../../connectors/dataverse/index.js";
import { writeAudit } from "../../../platform/audit/audit.js";
import type { ConnectorHub } from "../../../platform/connect/hub.js";
import type { Environment } from "../../../platform/directory/directory.js";
import { HttpError, type RouteHandler } from "../../../platform/http/server.js";
import type { JobWork } from "../../../platform/jobs/schedules.js";
import type { TileWork } from "../../../platform/kernel/tiles.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";
import { legacyClient, legacyEnv } from "../../../platform/legacy/bridge.js";
import type { OrgStore } from "../../../platform/storage/store.js";
import type { TenantContext } from "../../../platform/tenancy/context.js";

const F = "alerts";

export const ALERTS_MANIFEST: ModuleManifest = {
  id: "alerts",
  version: "1.0.0",
  name: "Alerts",
  dependsOn: [],
  permissions: [
    { id: "alerts.read", name: "See alerts", description: "See what needs attention in each environment." },
    { id: "alerts.run", name: "Check and acknowledge alerts", description: "Check now (reads only) and acknowledge an alert. Kept in the console and audited." },
    { id: "alerts.manage", name: "Set where alerts are posted", description: "Choose the Teams channel new alerts are posted to." }
  ],
  features: [{ id: F, name: "Alerts centre", plan: "essentials", useCases: ["alerts", "monitoring"] }],
  routes: [
    { method: "GET", path: "/api/alerts/list", permission: "alerts.read", feature: F },
    { method: "POST", path: "/api/alerts/check", permission: "alerts.run", feature: F, changesClientSystem: false },
    { method: "POST", path: "/api/alerts/ack", permission: "alerts.run", feature: F, changesClientSystem: false },
    { method: "PUT", path: "/api/alerts/settings", permission: "alerts.manage", feature: F, changesClientSystem: false }
  ],
  pages: [{ route: "#/alerts", title: "Alerts", group: "Health & monitoring", permission: "alerts.read", feature: F }],
  jobs: [{ id: "alerts.check", schedule: "hourly", name: "Alerts: check every environment", description: "Every hour, looks for failed flows, plug-in errors, stuck jobs and broken connections, and posts new ones to Teams if a channel is set. Reads only.", permission: "alerts.read", feature: F }],
  reports: [],
  tiles: [{ id: "open", name: "Alerts", route: "#/alerts", permission: "alerts.read", feature: F }],
  mcpTools: [],
  useCases: ["alerts", "monitoring"]
};

/** The kept result of the last check. */
export interface AlertCheck { checkedAt: string; since: string; alerts: Alert[]; environments: string[] }
/** Someone saying they've seen an alert, kept until the alert clears. */
export interface AlertAck { id: string; by: string; at: string; note?: string }
interface Settings { webhook?: string; posted?: Record<string, string> }

const key = (clientId: string, what: string) => `client/${clientId}/alerts/${what}`;
const read = async <T>(store: OrgStore, k: string): Promise<T | undefined> => { const v = await store.getState(k); return v ? (JSON.parse(v) as T) : undefined; };

async function externalAlerts(store: OrgStore, clientId: string): Promise<Alert[]> {
  const rows = await store.listRecords<Alert[]>(key(clientId, "external"), 200);
  return rows.flatMap((r) => (Array.isArray(r.data) ? r.data : []));
}

/** Checks every Dataverse environment now (GET requests only) and keeps the alert list, merged with saved external platform alerts. */
export async function checkAlerts(hub: ConnectorHub, store: OrgStore, clientId: string, envs: Environment[], hours = 24, now = new Date()): Promise<AlertCheck> {
  const dv = envs.filter((e) => e.kind === "dataverse");
  const byName = new Map<string, Environment>(dv.map((e) => [legacyEnv(e).name, e]));
  const ws = { client: (c: EnvConfig) => legacyClient(byName.get(c.name)!, { hub, connector: DATAVERSE }) } as unknown as Workspace;
  const since = new Date(now.getTime() - hours * 3_600_000);
  const dvAlerts = await evaluateAlerts(ws, dv.map(legacyEnv), since, now);
  const ext = await externalAlerts(store, clientId);
  const alerts = [...dvAlerts, ...ext];
  const check: AlertCheck = { checkedAt: now.toISOString(), since: since.toISOString(), alerts, environments: [...new Set([...dv.map((e) => e.name), ...ext.map((a) => a.env)])] };
  await store.putState(key(clientId, "latest"), JSON.stringify(check));
  return check;
}

/** Alerts not acknowledged and not posted to Teams in the last 14 days. */
function toPost(check: AlertCheck, acks: Set<string>, posted: Record<string, string>, now: Date): Alert[] {
  return check.alerts.filter((a) => !acks.has(a.id) && (!posted[a.id] || now.getTime() - Date.parse(posted[a.id]!) > 14 * 86_400_000));
}

async function acked(store: OrgStore, clientId: string): Promise<AlertAck[]> {
  return (await store.listRecords<AlertAck>(key(clientId, "ack"))).map((r) => r.data);
}

/** Posts new alerts to the client's Teams channel, if one is set, and remembers what was posted. */
async function postNew(store: OrgStore, ctx: TenantContext, clientId: string, check: AlertCheck, now: Date): Promise<number> {
  const s = (await read<Settings>(store, key(clientId, "settings"))) ?? {};
  if (!s.webhook) return 0;
  const fresh = toPost(check, new Set((await acked(store, clientId)).map((a) => a.id)), s.posted ?? {}, now);
  if (!fresh.length) return 0;
  await postToTeams(s.webhook, fresh);
  const posted = Object.fromEntries(Object.entries(s.posted ?? {}).filter(([, at]) => now.getTime() - Date.parse(at) < 30 * 86_400_000));
  for (const a of fresh) posted[a.id] = now.toISOString();
  await store.putState(key(clientId, "settings"), JSON.stringify({ ...s, posted }));
  await writeAudit(store, ctx, { what: "alerts.posted", clientId, result: "ok", detail: { count: fresh.length } });
  return fresh.length;
}

/** The hourly job: check, then post anything new to Teams. */
export const ALERTS_JOBS: Record<string, JobWork> = {
  "alerts.check": async ({ ctx, store, environments, systems, now }) => {
    if (!environments.some((e) => e.kind === "dataverse")) return "No Dataverse environments.";
    const check = await checkAlerts(await systems(), store, ctx.clientId!, environments, 24, now);
    let posted = 0;
    try { posted = await postNew(store, ctx, ctx.clientId!, check, now); } catch (e) { return `${check.alerts.length} alerts; couldn't post to Teams (${(e as Error).message.split("\n")[0]})`; }
    return `${check.alerts.length} alert${check.alerts.length === 1 ? "" : "s"}${posted ? (", " + posted + " posted to Teams") : ""}`;
  }
};

async function mergedCheck(store: OrgStore, clientId: string): Promise<AlertCheck | null> {
  const latest = await read<AlertCheck>(store, key(clientId, "latest"));
  const ext = await externalAlerts(store, clientId);
  if (!latest && !ext.length) return null;
  if (!latest) {
    const now = new Date().toISOString();
    return { checkedAt: now, since: now, alerts: ext, environments: [...new Set(ext.map((a) => a.env))] };
  }
  const seen = new Set(latest.alerts.map((a) => a.id));
  const extra = ext.filter((a) => !seen.has(a.id));
  return extra.length ? { ...latest, alerts: [...latest.alerts, ...extra], environments: [...new Set([...latest.environments, ...extra.map((a) => a.env)])] } : latest;
}

/** The overview tile: open alerts, worst first. */
export const ALERTS_TILES: Record<string, TileWork> = {
  open: async ({ ctx, store }) => {
    const c = await mergedCheck(store, ctx.clientId!);
    if (!c) return undefined;
    const ack = new Set((await acked(store, ctx.clientId)).map((a) => a.id));
    const open = c.alerts.filter((a) => !ack.has(a.id));
    const crit = open.filter((a) => a.severity === "critical").length, warn = open.filter((a) => a.severity === "warning").length;
    const envs = [...new Set(open.map((a) => a.env))];
    const toneValue = () => {
      if (crit) return "bad";
      if (warn) return "warn";
      return "good";
    };
    return {
      value: open.length,
      sub: open.length ? [crit && `${crit} critical`, warn && `${warn} warning`].filter(Boolean).join(", ") || "Information only" : "Nothing needs attention",
      tone: toneValue(),
      parts: envs.flatMap((env) => [{ name: env, group: "Critical", v: open.filter((a) => a.env === env && a.severity === "critical").length, tone: "bad" as const }, { name: env, group: "Warning", v: open.filter((a) => a.env === env && a.severity === "warning").length, tone: "warn" as const }]),
      partsLabel: "Open alerts by environment"
    };
  }
};

const need = (id: string | null | undefined) => { if (!id) { throw new HttpError(400, "Choose a client first."); } return id; };

/** The module's route handlers. */
export const ALERTS_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/alerts/list": async ({ ctx, store }) => {
    const clientId = need(ctx.clientId);
    const s = (await read<Settings>(store, key(clientId, "settings"))) ?? {};
    return { check: await mergedCheck(store, clientId), acks: await acked(store, clientId), teams: !!s.webhook };
  },
  "POST /api/alerts/check": async (c) => {
    const clientId = need(c.ctx.clientId);
    const b = (c.body ?? {}) as { hours?: unknown };
    const hours = typeof b.hours === "number" && b.hours >= 1 && b.hours <= 24 * 14 ? b.hours : 24;
    const check = await checkAlerts(await c.systems(), c.store, clientId, await c.directory.environments(clientId), hours);
    await writeAudit(c.store, c.ctx, { what: "alerts.check", clientId, result: "ok", detail: { hours, alerts: check.alerts.length } });
    return check;
  },
  "POST /api/alerts/ack": async ({ ctx, store, body }) => {
    const clientId = need(ctx.clientId);
    const b = (body ?? {}) as { id?: unknown; note?: unknown; undo?: unknown };
    if (typeof b.id !== "string" || !b.id || b.id.length > 400) throw new HttpError(400, "Which alert?");
    const rid = Buffer.from(b.id).toString("base64url").slice(0, 200);
    if (b.undo === true) await store.deleteRecord(key(clientId, "ack"), rid);
    else await store.putRecord(key(clientId, "ack"), rid, { id: b.id, by: ctx.principal.name ?? ctx.principal.id, at: new Date().toISOString(), ...(typeof b.note === "string" && b.note.trim() ? { note: b.note.trim().slice(0, 500) } : {}) } satisfies AlertAck);
    await writeAudit(store, ctx, { what: b.undo === true ? "alerts.unacknowledged" : "alerts.acknowledged", clientId, result: "ok", detail: { id: b.id } });
    return { ok: true };
  },
  "PUT /api/alerts/settings": async ({ ctx, store, body }) => {
    const clientId = need(ctx.clientId);
    const b = (body ?? {}) as { webhook?: unknown };
    const s = (await read<Settings>(store, key(clientId, "settings"))) ?? {};
    let webhook: string | undefined;
    if (typeof b.webhook === "string" && b.webhook.trim()) {
      try { webhook = validateWebhook(b.webhook.trim()); } catch (e) { throw new HttpError(400, (e as Error).message + "."); }
    }
    const next: Settings = { ...s };
    if (webhook) next.webhook = webhook; else delete next.webhook;
    await store.putState(key(clientId, "settings"), JSON.stringify(next));
    await writeAudit(store, ctx, { what: "alerts.teams", clientId, result: "ok", detail: { set: !!webhook } });
    return { teams: !!webhook };
  }
};
