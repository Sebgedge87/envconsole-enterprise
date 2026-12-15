import type { DataverseClient } from "./dataverse.js";
import { azureToken } from "./azureidentity.js";
import { mapLimit, trimChar } from "./util.js";

/**
 * Azure checks: the Azure resources Dataverse solutions commonly depend on (Function and web apps
 * behind webhooks, Service Bus, Key Vault, storage, Logic Apps) read for common problems, plus Azure
 * Advisor's own recommendations. Resources a chosen Dataverse environment points to (service
 * endpoints, webhooks, environment variable values) are marked and listed first.
 *
 * Read-only by construction: every request goes through armGet, which only sends GET to Azure
 * Resource Manager (management.azure.com) and refuses anything else, so nothing in Azure can be
 * changed. The token is your Azure CLI sign-in on your own machine, or the hosted site's managed
 * identity (see azureidentity.ts); an account with only the Reader role is enough.
 * Not read: Key Vault secrets and app settings (they need data access or POST requests).
 * Where it's used: GET /api/azure (src/server/index.ts), the Azure page (public/azure.js),
 * `pcx azure` (src/cli/reviews.ts).
 */

export const ARM = "https://management.azure.com";

/** One finding about one Azure resource. */
export interface AzureFinding {
  rag: "red" | "amber" | "info";
  /** Function app, Key Vault, Storage account, Service Bus, Logic App or Azure Advisor. */
  kind: string;
  resource: string;
  /** The resource group and subscription it's in. */
  where: string;
  title: string;
  recommendation: string;
  /** A Dataverse environment points to this resource. */
  usedByDataverse: boolean;
}

/** Everything the Azure page shows. */
export interface AzureReport {
  subscriptions: { id: string; name: string }[];
  /** How many resources of each kind were read. */
  counts: Record<string, number>;
  findings: AzureFinding[];
  /** Host names Dataverse points to (when an environment was chosen). */
  dataverseHosts: string[];
  /** Parts that couldn't be read, and why. */
  errors: string[];
}

/** Thrown when Azure can't be read at all (no sign-in, no subscriptions). */
export class AzureReadError extends Error {}

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; signal?: AbortSignal }) => Promise<{ status: number; ok: boolean; text(): Promise<string> }>;
/** How Azure is reached: a token source (given the service's token audience) and a fetch (tests pass stand-ins). */
export interface AzureDeps {
  token?: (resource: string) => Promise<string>;
  fetchImpl?: FetchLike;
  now?: Date;
}

/** The most subscriptions, and resources of each kind per subscription, looked at in detail. */
export const LIMITS = { subscriptions: 10, perKind: 50 };

/**
 * The only services this module reads, by host, with the token audience each needs: Azure Resource
 * Manager, a Key Vault's own address (secret and certificate metadata, never values), and the
 * Application Insights query API (read-only queries).
 */
export function serviceFor(url: string): { resource: string; name: string } {
  const host = new URL(url).hostname.toLowerCase();
  if (`https://${host}` === ARM) return { resource: `${ARM}/`, name: "Azure Resource Manager" };
  if (/^[a-z0-9-]{3,24}\.vault\.azure\.net$/.test(host)) return { resource: "https://vault.azure.net", name: "Key Vault" };
  if (host === "api.applicationinsights.io") return { resource: "https://api.applicationinsights.io", name: "Application Insights" };
  throw new Error(`Refusing to read ${host}: only Azure Resource Manager, Key Vault and Application Insights are read`);
}

/**
 * GETs one Azure address (following nextLink pages on the same host). The only way this module talks
 * to Azure: only the services in serviceFor, and only ever GET.
 *
 * Called by: armGet, and the Key Vault and Application Insights checks.
 */
export async function azureGet<T>(url: string, deps: AzureDeps): Promise<T[]> {
  const service = serviceFor(url);
  const token = await (deps.token ?? ((r: string) => azureToken(r)))(service.resource);
  const f = deps.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  const origin = new URL(url).origin;
  const out: T[] = [];
  let next: string | undefined = url;
  for (let page = 0; next && page < 20; page++) {
    if (new URL(next).origin !== origin) throw new Error(`Refusing to read ${new URL(next).origin}: only ${origin} is read`);
    const res = await f(next, { method: "GET", headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }, signal: AbortSignal.timeout(30_000) });
    const text = await res.text();
    if (!res.ok) {
      const what = service.name === "Azure Resource Manager" ? new URL(next).pathname.split("/providers/").pop()?.split("?")[0] ?? "it" : service.name;
      if (res.status === 401 || res.status === 403)
        throw new AzureReadError(service.name === "Key Vault" ? "Key Vault didn't allow listing its secrets and certificates: the signed-in account needs the Key Vault Reader role (or List permission in its access policy)." : `Azure didn't allow reading ${what}: the signed-in account needs the Reader role.`);
      throw new AzureReadError(`${service.name} returned ${res.status}: ${text.slice(0, 160)}`);
    }
    const body = JSON.parse(text) as { value?: T[]; nextLink?: string } & T;
    if (Array.isArray(body.value)) out.push(...body.value);
    else out.push(body as T);
    next = body.nextLink ?? undefined;
  }
  return out;
}

/** GETs an Azure Resource Manager address (a path such as /subscriptions?api-version=…). See azureGet. */
export async function armGet<T>(path: string, deps: AzureDeps): Promise<T[]> {
  return azureGet<T>(path.startsWith("http") ? path : `${ARM}${path}`, deps);
}

/**
 * The host names a Dataverse environment points to: service endpoint and webhook addresses, and
 * environment variable values that are web addresses. Reads only.
 *
 * Called by: azureReport, when an environment is chosen.
 */
export async function dataverseAzureHosts(client: DataverseClient): Promise<string[]> {
  const hosts = new Set<string>();
  const add = (s: unknown) => {
    for (const m of String(s ?? "").matchAll(/(?<![a-z0-9-])([a-z0-9-]+\.(?:azurewebsites\.net|servicebus\.windows\.net|vault\.azure\.net|blob\.core\.windows\.net|logic\.azure\.com|azure-api\.net))/gi)) hosts.add(m[1]!.toLowerCase());
  };
  const [eps, vars] = await Promise.all([
    client.getAll<{ url?: string | null; namespaceaddress?: string | null }>("serviceendpoints?$select=url,namespaceaddress").catch(() => []),
    client.getAll<{ defaultvalue?: string | null; environmentvariabledefinition_environmentvariablevalue?: { value?: string | null }[] }>("environmentvariabledefinitions?$select=defaultvalue&$expand=environmentvariabledefinition_environmentvariablevalue($select=value)").catch(() => [])
  ]);
  for (const e of eps) { add(e.url); add(e.namespaceaddress); }
  for (const v of vars) { add(v.defaultvalue); for (const x of v.environmentvariabledefinition_environmentvariablevalue ?? []) add(x.value); }
  return [...hosts].sort((a, b) => a.localeCompare(b));
}

interface Resource { id: string; name: string; kind?: string; properties?: Record<string, unknown>; identity?: { type?: string; principalId?: string } }

/** Azure roles that can change (or grant access to) everything in their scope. */
const BROAD_ROLES: Record<string, string> = {
  "8e3af657-a8ff-443c-a75c-2fe8c4bcb635": "Owner",
  "b24988ac-6180-42a0-ab88-20f7382dd24c": "Contributor",
  "18d7d88d-d35e-4fb5-a5c3-7773c20a72d9": "User Access Administrator"
};
/** Secrets and certificates expiring within this many days are flagged. */
export const EXPIRY_WARNING_DAYS = 30;
const groupOf = (id: string) => /\/resourceGroups\/([^/]+)/i.exec(id)?.[1] ?? "";

/** Runtimes that are out of Microsoft's support (by the version text Azure shows). */
const OLD_RUNTIMES = [/DOTNET(-ISOLATED)?\|[1-6]\.0/i, /^v[1-6]\.0$/i, /NODE\|1[0-6]/i, /PYTHON\|3\.[0-8]$/i, /JAVA\|8/i];

/**
 * The checks for one subscription: each kind of resource listed with GET, a few read in detail
 * (bounded by LIMITS), and the problems found. A kind that can't be read becomes an error line,
 * not a failure of the whole report.
 */
async function checkSubscription(sub: { id: string; name: string }, hosts: Set<string>, deps: AzureDeps, report: AzureReport): Promise<void> {
  const where = (id: string) => `${groupOf(id)} · ${sub.name}`;
  const used = (name: string, suffix: string) => hosts.has(`${name.toLowerCase()}.${suffix}`);
  /** Records a finding; `id` (the resource's Azure ID) gives its resource group. */
  const add = ({ id, ...f }: Omit<AzureFinding, "where"> & { id: string }) => report.findings.push({ ...f, where: where(id) });
  const list = async (kind: string, provider: string, version: string) => {
    try {
      const rows = await armGet<Resource>(`/subscriptions/${sub.id}/providers/${provider}?api-version=${version}`, deps);
      report.counts[kind] = (report.counts[kind] ?? 0) + rows.length;
      return rows;
    } catch (e) {
      report.errors.push(`${kind} in ${sub.name}: ${(e as Error).message}`);
      return [];
    }
  };

  // Function and web apps: HTTPS only, TLS, FTP, stopped, and runtimes out of support.
  const sites = await list("App Service", "Microsoft.Web/sites", "2022-03-01");
  await mapLimit(sites.slice(0, LIMITS.perKind), 4, async (s) => {
    const p = s.properties ?? {};
    const u = used(s.name, "azurewebsites.net");
    const kind = /functionapp/i.test(s.kind ?? "") ? "Function app" : "Web app";
    if (p.httpsOnly === false) add({ rag: "red", kind, resource: s.name, id: s.id, usedByDataverse: u, title: "Accepts plain HTTP", recommendation: "Turn on HTTPS only, so Dataverse's calls (and keys in them) are never sent unencrypted." });
    if (String(p.state ?? "").toLowerCase() === "stopped") add({ rag: u ? "red" : "info", kind, resource: s.name, id: s.id, usedByDataverse: u, title: "Stopped", recommendation: u ? "Dataverse calls this app: webhooks and plugins that use it will fail until it's started." : "Check whether it's still needed." });
    try {
      const [cfg] = await armGet<{ properties?: { minTlsVersion?: string; ftpsState?: string; linuxFxVersion?: string; netFrameworkVersion?: string } }>(`${s.id}/config/web?api-version=2022-03-01`, deps);
      const c = cfg?.properties ?? {};
      if (c.minTlsVersion && Number(c.minTlsVersion) < 1.2) add({ rag: "amber", kind, resource: s.name, id: s.id, usedByDataverse: u, title: `Allows TLS ${c.minTlsVersion}`, recommendation: "Set the minimum TLS version to 1.2." });
      if (c.ftpsState === "AllAllowed") add({ rag: "amber", kind, resource: s.name, id: s.id, usedByDataverse: u, title: "Allows plain FTP", recommendation: "Set FTP to FTPS only, or turn it off." });
      const runtime = c.linuxFxVersion || c.netFrameworkVersion || "";
      if (OLD_RUNTIMES.some((re) => re.test(runtime))) add({ rag: "amber", kind, resource: s.name, id: s.id, usedByDataverse: u, title: `Runtime ${runtime} is out of support`, recommendation: "Move it to a supported runtime version, so it keeps getting security fixes." });
    } catch (e) {
      report.errors.push(`${s.name} settings: ${(e as Error).message}`);
    }
  });

  // Managed identities: apps Dataverse calls without one (they keep keys or secrets instead), and
  // identities that can change everything in a whole subscription or resource group.
  for (const s of sites.slice(0, LIMITS.perKind)) {
    const kind = /functionapp/i.test(s.kind ?? "") ? "Function app" : "Web app";
    const u = used(s.name, "azurewebsites.net");
    const principal = s.identity?.principalId;
    if (!principal) {
      if (u) add({ rag: "info", kind, resource: s.name, id: s.id, usedByDataverse: u, title: "No managed identity", recommendation: "It reaches other services with keys or secrets in its settings. A managed identity avoids storing them." });
      continue;
    }
    try {
      const assignments = await armGet<{ properties?: { roleDefinitionId?: string; scope?: string } }>(`/subscriptions/${sub.id}/providers/Microsoft.Authorization/roleAssignments?api-version=2022-04-01&$filter=${encodeURIComponent(`principalId eq '${principal}'`)}`, deps);
      for (const a of assignments) {
        const role = BROAD_ROLES[(a.properties?.roleDefinitionId ?? "").split("/").pop()!.toLowerCase()];
        const scope = a.properties?.scope ?? "";
        const wide = /^\/subscriptions\/[^/]+$/i.test(scope) ? "the whole subscription" : /^\/subscriptions\/[^/]+\/resourceGroups\/[^/]+$/i.test(scope) ? `resource group ${groupOf(scope)}` : "";
        if (role && wide) add({ rag: "amber", kind: "Managed identity", resource: s.name, id: s.id, usedByDataverse: u, title: `Its identity is ${role} of ${wide}`, recommendation: "Give it only the roles it needs, on just the resources it uses (for example Key Vault Secrets User on one vault)." });
      }
    } catch (e) {
      report.errors.push(`${s.name} identity's roles: ${(e as Error).message}`);
    }
  }

  // Key Vault: soft delete and purge protection.
  const vaults = await list("Key Vault", "Microsoft.KeyVault/vaults", "2023-07-01");
  for (const v of vaults) {
    const p = v.properties ?? {};
    const u = used(v.name, "vault.azure.net");
    if (p.enableSoftDelete === false) add({ rag: "red", kind: "Key Vault", resource: v.name, id: v.id, usedByDataverse: u, title: "Soft delete is off", recommendation: "Turn on soft delete, so a deleted secret or key can be recovered." });
    if (p.enablePurgeProtection !== true) add({ rag: "amber", kind: "Key Vault", resource: v.name, id: v.id, usedByDataverse: u, title: "Purge protection is off", recommendation: "Turn on purge protection, so deleted secrets can't be permanently removed straight away." });
    if (p.enableRbacAuthorization !== true) add({ rag: "info", kind: "Key Vault", resource: v.name, id: v.id, usedByDataverse: u, title: "Uses access policies, not Azure roles", recommendation: "Consider Azure role-based access, which is easier to review alongside everything else." });
  }

  // Key Vault contents: secrets and certificates that have expired, expire soon, or never expire
  // (their dates only: values are never read). Needs Key Vault Reader on the vault.
  const now = (deps.now ?? new Date()).getTime();
  for (const v of vaults.slice(0, LIMITS.perKind)) {
    const vaultUri = trimChar(String(v.properties?.vaultUri ?? `https://${v.name}.vault.azure.net/`), "/");
    const u = used(v.name, "vault.azure.net");
    try {
      const items = (await Promise.all(["secrets", "certificates"].map(async (what) =>
        (await azureGet<{ id: string; attributes?: { enabled?: boolean; exp?: number } }>(`${vaultUri}/${what}?api-version=7.4`, deps)).map((x) => ({ what: what.slice(0, -1), name: x.id.split("/").pop()!, enabled: x.attributes?.enabled !== false, exp: x.attributes?.exp }))))).flat().filter((x) => x.enabled);
      const days = (exp: number) => Math.floor((exp * 1000 - now) / 86_400_000);
      const expired = items.filter((x) => x.exp !== undefined && days(x.exp) < 0);
      const soon = items.filter((x) => x.exp !== undefined && days(x.exp) >= 0 && days(x.exp) <= EXPIRY_WARNING_DAYS);
      const never = items.filter((x) => x.exp === undefined);
      const names = (list: typeof items) => list.slice(0, 8).map((x) => `${x.name} (${x.what}${x.exp !== undefined ? `, ${new Date(x.exp * 1000).toISOString().slice(0, 10)}` : ""})`).join(", ") + (list.length > 8 ? ` and ${list.length - 8} more` : "");
      if (expired.length) add({ rag: "red", kind: "Key Vault", resource: v.name, id: v.id, usedByDataverse: u, title: `Expired: ${names(expired)}`, recommendation: "Renew them (and update whatever uses them), or disable them if they're no longer used." });
      if (soon.length) add({ rag: "amber", kind: "Key Vault", resource: v.name, id: v.id, usedByDataverse: u, title: `Expiring within ${EXPIRY_WARNING_DAYS} days: ${names(soon)}`, recommendation: "Renew them before they expire, so the services that use them keep working." });
      if (never.length) add({ rag: "info", kind: "Key Vault", resource: v.name, id: v.id, usedByDataverse: u, title: `${never.length} secret(s) or certificate(s) never expire`, recommendation: "Give secrets an expiry date and rotate them, so a leaked one stops working." });
    } catch (e) {
      report.errors.push(`${v.name} contents: ${(e as Error).message}`);
    }
  }

  // Event Hubs (which Dataverse can post to): TLS and shared keys.
  for (const n of await list("Event Hubs", "Microsoft.EventHub/namespaces", "2021-11-01")) {
    const p = n.properties ?? {};
    const u = used(n.name, "servicebus.windows.net");
    if (p.minimumTlsVersion && Number(p.minimumTlsVersion) < 1.2) add({ rag: "amber", kind: "Event Hubs", resource: n.name, id: n.id, usedByDataverse: u, title: `Allows TLS ${p.minimumTlsVersion}`, recommendation: "Set the minimum TLS version to 1.2." });
    if (p.disableLocalAuth !== true) add({ rag: "info", kind: "Event Hubs", resource: n.name, id: n.id, usedByDataverse: u, title: "Shared access keys are allowed", recommendation: "Where nothing needs the keys, turn off local authentication and use Entra sign-in or a managed identity." });
  }

  // Application Insights: exceptions and failed requests in the last day, for the services plugins and
  // webhooks call (read-only queries through the Application Insights query API).
  for (const c of (await list("Application Insights", "Microsoft.Insights/components", "2020-02-02")).slice(0, LIMITS.perKind)) {
    const appId = String(c.properties?.AppId ?? "");
    if (!/^[0-9a-f-]{36}$/i.test(appId)) continue;
    const u = used(c.name, "azurewebsites.net");
    const query = async (kql: string) => {
      const [r] = await azureGet<{ tables?: { rows?: unknown[][] }[] }>(`https://api.applicationinsights.io/v1/apps/${appId}/query?query=${encodeURIComponent(kql)}`, deps);
      return (r?.tables?.[0]?.rows?.[0] ?? []).map(Number);
    };
    try {
      const [exceptions = 0] = await query("exceptions | where timestamp > ago(1d) | summarize count()");
      const [total = 0, failed = 0] = await query("requests | where timestamp > ago(1d) | summarize count(), countif(success == false)");
      if (exceptions) add({ rag: "amber", kind: "Application Insights", resource: c.name, id: c.id, usedByDataverse: u, title: `${exceptions.toLocaleString("en-GB")} exception(s) in the last day`, recommendation: "Open Failures in Application Insights to see which operations throw them." });
      if (failed >= 5 && failed / Math.max(total, 1) > 0.05) add({ rag: "amber", kind: "Application Insights", resource: c.name, id: c.id, usedByDataverse: u, title: `${failed.toLocaleString("en-GB")} of ${total.toLocaleString("en-GB")} requests failed in the last day (${Math.round((failed / total) * 100)}%)`, recommendation: "Check the failed requests: if Dataverse calls this service, its webhooks or plugins are failing too." });
    } catch (e) {
      report.errors.push(`${c.name} queries: ${(e as Error).message}`);
    }
  }

  // Storage: public blob access, secure transfer, TLS and shared keys.
  for (const a of await list("Storage account", "Microsoft.Storage/storageAccounts", "2023-01-01")) {
    const p = a.properties ?? {};
    const u = used(a.name, "blob.core.windows.net");
    if (p.supportsHttpsTrafficOnly === false) add({ rag: "red", kind: "Storage account", resource: a.name, id: a.id, usedByDataverse: u, title: "Secure transfer isn't required", recommendation: "Require secure transfer (HTTPS only)." });
    if (p.allowBlobPublicAccess === true) add({ rag: "amber", kind: "Storage account", resource: a.name, id: a.id, usedByDataverse: u, title: "Public blob access is allowed", recommendation: "Turn off public blob access unless a container really must be public." });
    if (p.minimumTlsVersion && p.minimumTlsVersion !== "TLS1_2" && p.minimumTlsVersion !== "TLS1_3") add({ rag: "amber", kind: "Storage account", resource: a.name, id: a.id, usedByDataverse: u, title: `Allows ${String(p.minimumTlsVersion).replace(/^TLS(\d)_(\d)$/, "TLS $1.$2")}`, recommendation: "Set the minimum TLS version to 1.2." });
    if (p.allowSharedKeyAccess !== false) add({ rag: "info", kind: "Storage account", resource: a.name, id: a.id, usedByDataverse: u, title: "Shared keys are allowed", recommendation: "Where nothing needs the account keys, turn shared key access off and use Entra sign-in." });
  }

  // Service Bus: messages that couldn't be delivered (dead letters), queue by queue.
  for (const n of (await list("Service Bus", "Microsoft.ServiceBus/namespaces", "2021-11-01")).slice(0, LIMITS.perKind)) {
    const u = used(n.name, "servicebus.windows.net");
    try {
      const queues = await armGet<{ name: string; properties?: { countDetails?: { deadLetterMessageCount?: number } } }>(`${n.id}/queues?api-version=2021-11-01`, deps);
      const dead = queues.filter((q) => (q.properties?.countDetails?.deadLetterMessageCount ?? 0) > 0);
      if (dead.length) add({ rag: "amber", kind: "Service Bus", resource: n.name, id: n.id, usedByDataverse: u, title: `Dead-lettered messages: ${dead.map((q) => `${q.name} (${q.properties!.countDetails!.deadLetterMessageCount})`).join(", ")}`, recommendation: "Messages Dataverse sent that couldn't be processed: find out why, then resubmit or clear them." });
    } catch (e) {
      report.errors.push(`${n.name} queues: ${(e as Error).message}`);
    }
  }

  // Logic Apps: failed runs in the last day.
  const since = new Date((deps.now ?? new Date()).getTime() - 86_400_000).toISOString();
  await mapLimit((await list("Logic App", "Microsoft.Logic/workflows", "2019-05-01")).slice(0, LIMITS.perKind), 4, async (w) => {
    const u = used(w.name, "logic.azure.com");
    if (String(w.properties?.state ?? "") === "Disabled") add({ rag: "info", kind: "Logic App", resource: w.name, id: w.id, usedByDataverse: u, title: "Turned off", recommendation: "Check whether it's still needed." });
    try {
      const failed = await armGet<{ name: string }>(`${w.id}/runs?api-version=2019-05-01&$filter=${encodeURIComponent(`status eq 'Failed' and startTime ge ${since}`)}`, deps);
      if (failed.length) add({ rag: "amber", kind: "Logic App", resource: w.name, id: w.id, usedByDataverse: u, title: `${failed.length} failed run(s) in the last day`, recommendation: "Open the run history in the Azure portal to see which step failed." });
    } catch (e) {
      report.errors.push(`${w.name} runs: ${(e as Error).message}`);
    }
  });

  // Azure Advisor: Microsoft's own recommendations (high impact ones as amber).
  try {
    const recs = await armGet<{ id: string; properties?: { category?: string; impact?: string; impactedValue?: string; shortDescription?: { problem?: string; solution?: string } } }>(`/subscriptions/${sub.id}/providers/Microsoft.Advisor/recommendations?api-version=2023-01-01`, deps);
    report.counts["Advisor recommendation"] = (report.counts["Advisor recommendation"] ?? 0) + recs.length;
    for (const r of recs) {
      const p = r.properties ?? {};
      const name = p.impactedValue ?? "";
      const u = [...hosts].some((h) => h.startsWith(`${name.toLowerCase()}.`));
      add({ rag: p.impact === "High" ? "amber" : "info", kind: `Azure Advisor (${p.category ?? "General"})`, resource: name, id: r.id, usedByDataverse: u, title: p.shortDescription?.problem ?? "Recommendation", recommendation: p.shortDescription?.solution ?? "" });
    }
  } catch (e) {
    report.errors.push(`Azure Advisor in ${sub.name}: ${(e as Error).message}`);
  }
}

/**
 * Reads the subscriptions the signed-in account can see (up to LIMITS.subscriptions) and checks the
 * resources in each. With a Dataverse environment, marks the resources it points to and lists their
 * findings first. Reads only (GET to Azure Resource Manager, and Dataverse reads).
 *
 * Called by: GET /api/azure and `pcx azure`.
 * @param subscription Only this subscription (its ID), if given.
 * @throws AzureReadError when Azure can't be read at all.
 */
export async function azureReport(o: { client?: DataverseClient; subscription?: string } & AzureDeps = {}): Promise<AzureReport> {
  if (o.subscription && !/^[0-9a-f-]{36}$/i.test(o.subscription)) throw new AzureReadError("Not a subscription ID");
  let subs: { subscriptionId: string; displayName?: string; state?: string }[];
  try {
    subs = await armGet<{ subscriptionId: string; displayName?: string; state?: string }>("/subscriptions?api-version=2022-12-01", o);
  } catch (e) {
    throw e instanceof AzureReadError ? e : new AzureReadError((e as Error).message);
  }
  const chosen = subs.filter((s) => s.state !== "Disabled" && (!o.subscription || s.subscriptionId.toLowerCase() === o.subscription.toLowerCase())).slice(0, LIMITS.subscriptions);
  const hosts = o.client ? await dataverseAzureHosts(o.client) : [];
  const report: AzureReport = { subscriptions: chosen.map((s) => ({ id: s.subscriptionId, name: s.displayName ?? s.subscriptionId })), counts: {}, findings: [], dataverseHosts: hosts, errors: [] };
  if (!chosen.length) report.errors.push("The signed-in account can't see any (enabled) subscriptions.");
  for (const s of report.subscriptions) await checkSubscription(s, new Set(hosts), o, report);
  const rank = { red: 0, amber: 1, info: 2 };
  report.findings.sort((a, b) => Number(b.usedByDataverse) - Number(a.usedByDataverse) || rank[a.rag] - rank[b.rag] || a.kind.localeCompare(b.kind) || a.resource.localeCompare(b.resource));
  return report;
}
