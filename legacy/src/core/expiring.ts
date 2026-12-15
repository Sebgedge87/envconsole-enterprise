import type { Store } from "./store.js";
import type { EnvConfig } from "./config.js";
import type { DataverseClient } from "./dataverse.js";
import type { GraphRead } from "./graphread.js";
import type { TokenSource } from "./auth.js";
import type { Alert } from "./alerts.js";
import { armGet, azureGet, type AzureDeps } from "./azure.js";
import { listTenantEnvironments, type TenantEnvironment } from "./governance.js";
import { listConnections } from "./connectionhandover.js";
import { trimChar } from "./util.js";

/**
 * What's expiring or broken across the tenant, each with where to fix it: app registration secrets and
 * certificates (with the environments whose application users sign in with them), Key Vault secrets and
 * certificates (their dates only, never values), trial environments ending, connections that have
 * stopped working in the console's environments, and Azure Monitor alerts that are firing.
 *
 * Everything is read (GET only): Microsoft Graph, Dataverse, the Power Platform admin APIs and Azure.
 * A source that can't be read is listed with the reason; the rest still shows.
 */

/** One thing that expires (or has stopped working), and where to fix it. */
export interface ExpiringItem {
  /** Stable key, for reminders. */
  key: string;
  kind: "App secret" | "App certificate" | "Key Vault secret" | "Key Vault certificate" | "Trial environment" | "Connection" | "Azure alert";
  name: string;
  /** What it belongs to: the app registration, key vault, environment or Azure resource. */
  owner: string;
  /** When it expires (or, for an Azure alert, when it fired). YYYY-MM-DD or ISO. */
  date?: string;
  /** Days left (negative once past); none for broken connections and alerts. */
  days?: number;
  status: "expired" | "soon" | "later" | "never" | "broken" | "firing";
  /** The console's environments that use it (application users signing in with the app). */
  usedBy: string[];
  detail?: string;
  fix: { label: string; url: string };
}

/** The tenant's expiring items, as kept after each check. */
export interface ExpiringReport {
  checkedAt: string;
  items: ExpiringItem[];
  /** Sources that couldn't be read, and why. */
  errors: { source: string; error: string }[];
}

/** Within this many days an item counts as expiring soon. */
export const SOON_DAYS = 30;
/** Days before an expiry when a reminder is posted (and once it's past). */
export const REMINDER_DAYS = [60, 30, 14, 7, 1] as const;

const DAY = 86_400_000;
const daysLeft = (date: string, now: Date) => Math.floor((Date.parse(date) - now.getTime()) / DAY);
const statusOf = (days: number): ExpiringItem["status"] => (days < 0 ? "expired" : days <= SOON_DAYS ? "soon" : "later");
const PORTAL = "https://portal.azure.com";

// ------------------------------------------------------------------ app registrations

type Cred = { keyId?: string; displayName?: string | null; endDateTime?: string | null };
type App = { id: string; appId: string; displayName: string; passwordCredentials?: Cred[]; keyCredentials?: Cred[] };

/** Every app registration's secrets and certificates, from Microsoft Graph (following its pages). */
export async function appCredentials(graph: GraphRead, now: Date, usedBy: Map<string, string[]> = new Map()): Promise<ExpiringItem[]> {
  const out: ExpiringItem[] = [];
  let path: string | undefined = "/v1.0/applications?$select=id,appId,displayName,passwordCredentials,keyCredentials&$top=999";
  for (let page = 0; path && page < 20; page++) {
    const r: { value: App[]; "@odata.nextLink"?: string } = await graph(path);
    for (const app of r.value ?? []) {
      const creds = [...(app.passwordCredentials ?? []).map((c) => ({ c, kind: "App secret" as const })), ...(app.keyCredentials ?? []).map((c) => ({ c, kind: "App certificate" as const }))];
      for (const { c, kind } of creds) {
        if (!c.endDateTime) continue;
        const days = daysLeft(c.endDateTime, now);
        out.push({
          key: `app:${app.appId}:${c.keyId ?? c.displayName ?? c.endDateTime}`, kind, name: c.displayName || (kind === "App secret" ? "Client secret" : "Certificate"), owner: app.displayName,
          date: c.endDateTime, days, status: statusOf(days), usedBy: usedBy.get(app.appId.toLowerCase()) ?? [],
          fix: { label: "Certificates & secrets", url: `${PORTAL}/#view/Microsoft_AAD_RegisteredApps/ApplicationMenuBlade/~/Credentials/appId/${app.appId}` }
        });
      }
    }
    const next: string | undefined = r["@odata.nextLink"];
    path = next ? next.replace(/^https:\/\/graph\.microsoft\.com/i, "") : undefined;
  }
  return out;
}

/** The app IDs of an environment's application users (the apps that sign in to it). */
export async function appUserIds(client: DataverseClient): Promise<string[]> {
  const rows = await client.getAll<{ applicationid?: string | null }>("systemusers?$select=applicationid&$filter=applicationid ne null");
  return rows.map((r) => String(r.applicationid ?? "").toLowerCase()).filter(Boolean);
}

// ------------------------------------------------------------------ Key Vault

/** Every Key Vault secret's and certificate's expiry date in the subscriptions the account can read. */
export async function keyVaultItems(deps: AzureDeps, now: Date): Promise<{ items: ExpiringItem[]; errors: string[] }> {
  const items: ExpiringItem[] = [];
  const errors: string[] = [];
  const subs = await armGet<{ subscriptionId: string }>("/subscriptions?api-version=2022-12-01", deps);
  for (const s of subs.slice(0, 10)) {
    const vaults = await armGet<{ id: string; name: string; properties?: { vaultUri?: string } }>(`/subscriptions/${s.subscriptionId}/providers/Microsoft.KeyVault/vaults?api-version=2023-07-01`, deps).catch((e: Error) => { errors.push(e.message); return []; });
    for (const v of vaults.slice(0, 50)) {
      const uri = trimChar(String(v.properties?.vaultUri ?? `https://${v.name}.vault.azure.net/`), "/");
      for (const what of ["secrets", "certificates"] as const) {
        try {
          const list = await azureGet<{ id: string; attributes?: { enabled?: boolean; exp?: number } }>(`${uri}/${what}?api-version=7.4`, deps);
          for (const x of list) {
            if (x.attributes?.enabled === false) continue;
            const name = x.id.split("/").pop() ?? x.id;
            const kind = what === "secrets" ? "Key Vault secret" as const : "Key Vault certificate" as const;
            const fix = { label: `Key Vault ${what}`, url: `${PORTAL}/#@/resource${v.id}/${what}` };
            if (!x.attributes?.exp) { items.push({ key: `kv:${v.name}:${what}:${name}`, kind, name, owner: v.name, status: "never", usedBy: [], fix }); continue; }
            const date = new Date(x.attributes.exp * 1000).toISOString();
            const days = daysLeft(date, now);
            items.push({ key: `kv:${v.name}:${what}:${name}`, kind, name, owner: v.name, date, days, status: statusOf(days), usedBy: [], fix });
          }
        } catch (e) {
          errors.push(`${v.name}: ${(e as Error).message}`);
          break;
        }
      }
    }
  }
  return { items, errors };
}

// ------------------------------------------------------------------ Power Platform

/** Trial environments and when each ends. */
export function trialItems(envs: TenantEnvironment[], now: Date): ExpiringItem[] {
  return envs.filter((e) => e.type === "Trial").map((e) => {
    const days = e.expiresAt ? daysLeft(e.expiresAt, now) : undefined;
    return {
      key: `trial:${e.id}`, kind: "Trial environment" as const, name: e.name, owner: e.region ? `Trial in ${e.region}` : "Trial", date: e.expiresAt, days,
      status: days === undefined ? (e.state === "Disabled" ? "expired" as const : "later" as const) : statusOf(days), usedBy: [],
      detail: "Convert it to a sandbox or production environment if it's still needed.",
      fix: { label: "Power Platform admin center", url: `https://admin.powerplatform.microsoft.com/manage/environments/environment/${e.id}/hub` }
    };
  });
}

// ------------------------------------------------------------------ Azure Monitor

type FiredAlert = { id: string; name: string; properties?: { essentials?: { severity?: string; monitorCondition?: string; alertState?: string; targetResource?: string; targetResourceName?: string; startDateTime?: string; lastModifiedDateTime?: string; description?: string } } };

/** Azure Monitor alerts firing now (fired and not closed), in the subscriptions the account can read. */
export async function firingAlerts(deps: AzureDeps): Promise<{ items: ExpiringItem[]; errors: string[] }> {
  const items: ExpiringItem[] = [];
  const errors: string[] = [];
  const subs = await armGet<{ subscriptionId: string }>("/subscriptions?api-version=2022-12-01", deps);
  for (const s of subs.slice(0, 10)) {
    try {
      const list = await armGet<FiredAlert>(`/subscriptions/${s.subscriptionId}/providers/Microsoft.AlertsManagement/alerts?api-version=2019-05-05-preview&monitorCondition=Fired&timeRange=30d`, deps);
      for (const a of list) {
        const e = a.properties?.essentials ?? {};
        if (e.alertState === "Closed") continue;
        items.push({
          key: `alert:${a.id.split("/").pop()}`, kind: "Azure alert", name: a.name, owner: e.targetResourceName ?? "Azure", date: e.startDateTime, status: "firing", usedBy: [],
          detail: [e.severity, e.description].filter(Boolean).join(": ").slice(0, 300) || undefined,
          fix: e.targetResource ? { label: "Open the resource", url: `${PORTAL}/#@/resource${e.targetResource}` } : { label: "Azure Monitor alerts", url: `${PORTAL}/#view/Microsoft_Azure_Monitoring/AzureMonitoringBrowseBlade/~/alertsV2` }
        });
      }
    } catch (e) {
      errors.push((e as Error).message);
    }
  }
  return { items, errors };
}

// ------------------------------------------------------------------ all of it

/** What collectExpiring reads with. Leave one out to skip that source. */
export interface ExpiringSources {
  graph?: GraphRead;
  /** The console's environments, each with a Dataverse client (for application users). */
  envs?: { env: EnvConfig; client: DataverseClient }[];
  azure?: AzureDeps;
  /** For the Power Platform admin APIs (trials, connections). */
  tokens?: TokenSource;
  fetchImpl?: typeof fetch;
}

const ORDER: Record<ExpiringItem["status"], number> = { firing: 0, expired: 1, broken: 2, soon: 3, later: 4, never: 5 };

/** Reads every source and lists what's expiring or broken: most urgent first. */
export async function collectExpiring(src: ExpiringSources, now = new Date()): Promise<ExpiringReport> {
  const items: ExpiringItem[] = [];
  const errors: ExpiringReport["errors"] = [];
  const note = (source: string, e: unknown) => errors.push({ source, error: ((e as Error)?.message ?? String(e)).split("\n")[0]!.slice(0, 300) });
  // Which environments each app signs in to.
  const usedBy = new Map<string, string[]>();
  for (const { env, client } of src.envs ?? []) {
    try {
      for (const id of await appUserIds(client)) usedBy.set(id, [...(usedBy.get(id) ?? []), env.label ?? env.name]);
    } catch (e) { note(`Application users in ${env.name}`, e); }
  }
  if (src.graph) {
    try { items.push(...await appCredentials(src.graph, now, usedBy)); } catch (e) { note("App registrations (Microsoft Graph)", e); }
  }
  if (src.azure) {
    try { const k = await keyVaultItems(src.azure, now); items.push(...k.items); for (const e of k.errors) note("Key Vault", e); } catch (e) { note("Key Vault", e); }
    try { const a = await firingAlerts(src.azure); items.push(...a.items); for (const e of a.errors) note("Azure Monitor alerts", e); } catch (e) { note("Azure Monitor alerts", e); }
  }
  if (src.tokens) {
    let tenantEnvs: TenantEnvironment[] = [];
    try {
      tenantEnvs = await listTenantEnvironments(src.tokens, src.fetchImpl as never);
      items.push(...trialItems(tenantEnvs, now));
    } catch (e) { note("Trial environments (Power Platform admin)", e); }
    const origin = (u: string) => { try { return new URL(u).origin.toLowerCase(); } catch { return u; } };
    for (const { env } of src.envs ?? []) {
      const pp = tenantEnvs.find((t) => t.url && origin(t.url) === origin(env.url));
      if (!pp) continue;
      try {
        for (const c of await listConnections(src.tokens, pp.id, src.fetchImpl as never)) {
          if (c.connected) continue;
          items.push({
            key: `conn:${pp.id}:${c.name}`, kind: "Connection", name: c.displayName, owner: env.label ?? env.name, status: "broken", usedBy: [env.label ?? env.name],
            detail: `${c.connectorName.replace(/^shared_/, "")}${c.createdByEmail ? `, made by ${c.createdByEmail}` : ""}: it needs signing in again.`,
            fix: { label: "Connections in Power Apps", url: `https://make.powerapps.com/environments/${pp.id}/connections` }
          });
        }
      } catch (e) { note(`Connections in ${env.name}`, e); }
    }
  }
  items.sort((a, b) => ORDER[a.status] - ORDER[b.status] || (a.days ?? 1e9) - (b.days ?? 1e9) || a.owner.localeCompare(b.owner) || a.name.localeCompare(b.name));
  return { checkedAt: now.toISOString(), items, errors };
}

const KEY = "expiring:latest";

/** Keeps the latest check (in state, which holds large values). */
export async function saveExpiring(store: Pick<Store, "putState">, r: ExpiringReport): Promise<void> {
  await store.putState(KEY, JSON.stringify(r));
}

/** The latest check, if there's been one. */
export async function loadExpiring(store: Pick<Store, "getState">): Promise<ExpiringReport | undefined> {
  const raw = await store.getState(KEY);
  try { return raw ? (JSON.parse(raw) as ExpiringReport) : undefined; } catch { return undefined; }
}

/** The reminder step an item is at: the smallest reminder day it's within, 0 once past, none before 60 days. */
export function reminderStep(days: number | undefined): number | undefined {
  if (days === undefined) return undefined;
  if (days < 0) return 0;
  return [...REMINDER_DAYS].reverse().find((d) => days <= d);
}

/**
 * Reminders for one environment: items it uses (or, for the first environment, items no environment
 * claims), at 60, 30, 14, 7 and 1 days and once past; connections not working; Azure alerts firing.
 * Each step has its own alert id, so each reminder is posted once. Pure.
 */
export function expiryAlerts(r: ExpiringReport | undefined, env: EnvConfig, first: boolean, now = new Date()): Alert[] {
  if (!r) return [];
  const me = env.label ?? env.name;
  const out: Alert[] = [];
  for (const it of r.items) {
    if (!(it.usedBy.includes(me) || (first && !it.usedBy.length))) continue;
    const days = it.date && it.days !== undefined ? daysLeft(it.date, now) : it.days;
    if (it.status === "firing" || it.status === "broken") {
      out.push({ id: `${env.name}|expiry|${it.key}|${it.status}`, env: env.name, severity: "warning", kind: "expiry",
        title: it.status === "firing" ? `Azure alert firing: ${it.name} (${it.owner})` : `Connection not working: ${it.name}`,
        detail: `${it.detail ?? ""} Fix: ${it.fix.url}`.trim(), route: "#/expiring" });
      continue;
    }
    const step = reminderStep(days);
    if (step === undefined) continue;
    const when = days! < 0 ? `expired ${-days!} day${days === -1 ? "" : "s"} ago` : days === 0 ? "expires today" : `expires in ${days} day${days === 1 ? "" : "s"}`;
    out.push({
      id: `${env.name}|expiry|${it.key}|${step}`, env: env.name, severity: step <= 7 ? "critical" : "warning", kind: "expiry",
      title: `${it.kind} ${it.name} (${it.owner}) ${when}`, detail: `Fix: ${it.fix.label}, ${it.fix.url}`, route: "#/expiring"
    });
  }
  return out;
}
