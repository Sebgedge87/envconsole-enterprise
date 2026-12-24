import { integrations } from "./integrations.js";
import { azureSubscriptionId } from "../../platform/kernel/address.js";
import { clientReport } from "../../platform/legacy/clientReport.js";
import { AZURE, resourceGraph } from "../../connectors/azure/index.js";
import { ConnectorError } from "../../platform/connect/contract.js";
import { DATAVERSE } from "../../connectors/dataverse/index.js";
import { ARM, AzureReadError, armGet, azureReport, type AzureDeps, type AzureFinding } from "../../legacy/src/core/azure.js";
import { keyVaultItems } from "../../legacy/src/core/expiring.js";
import { buildXlsx } from "../../platform/documents/xlsx.js";
import { legacyClient } from "../../platform/legacy/bridge.js";
import type { ModuleManifest } from "../../platform/kernel/manifest.js";
import { HttpError, type RouteCall, type RouteHandler } from "../../platform/http/server.js";

const access = {permission:"azure.read",feature:"review"};
const useCases = ["azure","expiring"];
export const AZURE_MANIFEST:ModuleManifest = {
  id:"azure", name:"Azure", version:"1.0.0", dependsOn:[],
  permissions:[{id:access.permission,name:"Read Azure health",description:"Read subscription health, resource inventory, Application Insights telemetry and Key Vault expiry metadata."}],
  features:[{id:access.feature,name:"Subscription review",plan:"essentials",useCases}],
  pages:[{route:"#/azure",title:"Health and expiry",group:"Azure",...access}],
  routes:["health","inventory","insights","integrations","expiry","client","workbook","estate"].map(op=>({method:"GET" as const,path:"/api/azure/"+op,...access})),
  jobs:[],reports: [
    {id:"azure.client",name:"Azure client health summary",description:"Select the scope on the review page and download a Word summary.",page:"#/azure",formats:["docx"],audience:"client",feature:access.feature},
    {id:"azure.review",name:"Azure subscription review",description:"Export subscription health findings, resource inventory and Key Vault expiry metadata to Excel.",page:"#/azure",formats:["xlsx"],audience:"internal",feature:access.feature}
  ],mcpTools:[],useCases
};

/** One Azure resource returned from ARM subscription resource listing. */
export interface AzureResourceRow {
  id: string;
  name: string;
  type: string;
  location: string;
  resourceGroup: string;
  kind?: string;
  sku?: string;
}

/** 24-hour Application Insights telemetry summary for one component. */
export interface AzureInsightsRow {
  name: string;
  resourceGroup: string;
  appId: string;
  exceptions24h?: number;
  requests24h?: number;
  failedRequests24h?: number;
  p95Ms?: number;
  error?: string;
}

/** Computes a 0–100 health score from Azure findings (null when incomplete). */
function azureScore(findings: AzureFinding[], incomplete: boolean): { value: number | null; label: string } {
  if (incomplete) return { value: null, label: "Incomplete" };
  const reds = findings.filter((f) => f.rag === "red").length;
  const ambers = findings.filter((f) => f.rag === "amber").length;
  const value = Math.max(0, 100 - reds * 15 - ambers * 5);
  let label;
  if (value >= 85) label = "Good";
  else if (value >= 65) label = "Needs attention";
  else label = "Action required";
  return { value, label };
}

function resourceGroupOf(id: string): string {
  const m = /\/resourceGroups\/([^/]+)/i.exec(id);
  return m?.[1] ?? "";
}

const APP_INSIGHTS_ORIGIN = "https://api.applicationinsights.io";

// Both original readers enumerate subscriptions. Supply only the client's directory
// entry and constrain every subsequent request, including pagination.
async function scoped(c:RouteCall):Promise<AzureDeps & {subscription:string; envId:string; envName:string; graph:<T>(query:string)=>Promise<T[]>}> {
  const env = await c.environment(c.query.get("env"));
  // Older entries may hold a portal link; read the subscription ID from it.
  const subscription = azureSubscriptionId(env.address) ?? "";
  if (env.kind!=="azure" || !subscription)
    throw new HttpError(400,"Choose an Azure subscription with a valid subscription ID.");
  const reader = (await c.systems()).use(AZURE);
  const prefix = "/subscriptions/"+subscription+"/";
  const vaults = new Set<string>();
  const insightsApps = new Set<string>();
  return {
    subscription,
    envId: env.id,
    envName: env.name,
    graph:<T>(query:string)=>resourceGraph<T>(query,[subscription],reader),
    token:r=>reader.tokens.token(r),
    async fetchImpl(url,init) {
      const u = new URL(url);
      const path = u.pathname.toLowerCase();
      if (init.method!=="GET" || u.username || u.password) throw new Error("Only Azure reads are allowed.");
      if (u.origin===ARM && path==="/subscriptions")
        return Response.json({value:[{subscriptionId:subscription,displayName:env.name}]});
      const arm = u.origin===ARM && path.startsWith(prefix) && !/%2f|%5c|%25/i.test(path);
      const metadata = vaults.has(u.origin) && /^\/(secrets|certificates)$/.test(path);
      const aiMatch = u.origin===APP_INSIGHTS_ORIGIN ? /^\/v1\/apps\/([a-f0-9-]{36})\/query$/.exec(path) : null;
      const ai = !!aiMatch && insightsApps.has(aiMatch[1]!);
      if (!arm && !metadata && !ai) throw new Error("This read is outside the configured subscription or metadata scope.");
      reader.onRead?.("azure");
      const options = {...init,redirect:"error" as const};
      const response = await (reader.fetch ?? fetch)(url,options);
      if (!response.ok) return new Response("",{status:response.status});
      if (arm && path===prefix+"providers/microsoft.keyvault/vaults") {
        const body = await response.clone().json() as {value?:{name:string;id:string}[]};
        for (const v of body.value??[]) {
          if (/^[a-z0-9-]{3,24}$/i.test(v.name) && v.id?.toLowerCase().startsWith(prefix) &&
              v.id.toLowerCase().endsWith("/providers/microsoft.keyvault/vaults/"+v.name.toLowerCase()))
            vaults.add("https://"+v.name.toLowerCase()+".vault.azure.net");
        }
      }
      if (arm && path===prefix+"providers/microsoft.insights/components") {
        const body = await response.clone().json() as {value?:{properties?:{AppId?:string}}[]};
        for (const comp of body.value??[]) {
          const appId = String(comp.properties?.AppId ?? "").toLowerCase();
          if (/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(appId)) insightsApps.add(appId);
        }
      }
      return response;
    }
  };
}

async function optionalDataverse(c: RouteCall) {
  const dvId = c.query.get("dataverse")?.trim();
  if (!dvId) return undefined;
  const dvEnv = await c.environment(dvId);
  if (dvEnv.kind !== "dataverse") throw new HttpError(400, "Choose a Dataverse environment to check Azure links.");
  return legacyClient(dvEnv, { hub: await c.systems(), connector: DATAVERSE });
}

/** The Resource Graph query for an inventory: every resource with the columns the page shows. */
const INVENTORY_QUERY = "Resources | project id, name, type, location, resourceGroup, subscriptionId, kind, sku = tostring(sku.name) | order by resourceGroup asc, type asc, name asc";

/** Rows from a Resource Graph inventory query, as the page lists them. Pure. */
export function inventoryRows(raw: { id?: string; name?: string; type?: string; location?: string; resourceGroup?: string; kind?: string; sku?: string }[]): AzureResourceRow[] {
  return raw.map((r) => ({
    id: String(r.id ?? ""), name: String(r.name ?? ""), type: String(r.type ?? ""), location: String(r.location ?? ""),
    resourceGroup: String(r.resourceGroup ?? resourceGroupOf(String(r.id ?? ""))),
    ...(r.kind ? { kind: String(r.kind) } : {}), ...(r.sku ? { sku: String(r.sku) } : {})
  }));
}

/** Whether a Resource Graph failure should fall back to Resource Manager (refused or not available), rather than fail. */
const graphRefused = (e: unknown) => e instanceof ConnectorError && ["permission", "not-found", "bad-request", "refused", "consent"].includes(e.kind);

async function readInventory(deps: AzureDeps & { subscription: string; graph?: <T>(q: string) => Promise<T[]> }): Promise<AzureResourceRow[]> {
  if (deps.graph) {
    try {
      return inventoryRows(await deps.graph(INVENTORY_QUERY));
    } catch (e) {
      if (!graphRefused(e)) throw e;
    }
  }
  const raw = await armGet<{ id?: string; name?: string; type?: string; location?: string; kind?: string; sku?: { name?: string } }>(
    `/subscriptions/${deps.subscription}/resources?api-version=2021-04-01`,
    deps
  );
  return raw
    .map((r) => ({
      id: String(r.id ?? ""),
      name: String(r.name ?? ""),
      type: String(r.type ?? ""),
      location: String(r.location ?? ""),
      resourceGroup: resourceGroupOf(String(r.id ?? "")),
      ...(r.kind ? { kind: String(r.kind) } : {}),
      ...(r.sku?.name ? { sku: String(r.sku.name) } : {})
    }))
    .sort((a, b) => a.resourceGroup.localeCompare(b.resourceGroup) || a.type.localeCompare(b.type) || a.name.localeCompare(b.name));
}

async function readInsights(deps: AzureDeps & { subscription: string }): Promise<AzureInsightsRow[]> {
  const comps = await armGet<{ id?: string; name?: string; properties?: { AppId?: string } }>(
    `/subscriptions/${deps.subscription}/providers/Microsoft.Insights/components?api-version=2020-02-02`,
    deps
  );
  const out: AzureInsightsRow[] = [];
  for (const c of comps.slice(0, 20)) {
    const appId = String(c.properties?.AppId ?? "");
    const name = String(c.name ?? "");
    const resourceGroup = resourceGroupOf(String(c.id ?? ""));
    if (!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(appId)) continue;
    const runKql = async (kql: string) => {
      const token = await deps.token?.(APP_INSIGHTS_ORIGIN);
      const r = await deps.fetchImpl!(`${APP_INSIGHTS_ORIGIN}/v1/apps/${appId}/query?query=${encodeURIComponent(kql)}`, {
        method: "GET",
        headers: { authorization: `Bearer ${token ?? ""}`, accept: "application/json" }
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const json = JSON.parse(await r.text()) as { tables?: { rows?: unknown[][] }[] };
      return json.tables?.[0]?.rows?.[0] ?? [];
    };
    try {
      const [excRow, reqRow] = await Promise.all([
        runKql("exceptions | where timestamp > ago(1d) | summarize count()"),
        runKql("requests | where timestamp > ago(1d) | summarize count(), countif(success == false), percentile(duration, 95)")
      ]);
      out.push({
        name,
        resourceGroup,
        appId,
        exceptions24h: Number(excRow[0] ?? 0),
        requests24h: Number(reqRow[0] ?? 0),
        failedRequests24h: Number(reqRow[1] ?? 0),
        p95Ms: Number.isFinite(Number(reqRow[2])) ? Math.round(Number(reqRow[2])) : undefined
      });
    } catch (e) {
      out.push({ name, resourceGroup, appId, error: (e as Error).message });
    }
  }
  return out;
}

async function readHealth(c: RouteCall) {
  const deps = await scoped(c);
  const client = await optionalDataverse(c);
  const r = await azureReport({ ...deps, ...(client ? { client } : {}) });
  const score = azureScore(r.findings, r.errors.length > 0);
  const scores = `client/${c.ctx.clientId}/azure-scores/${deps.envId}`;
  const today = new Date().toISOString().slice(0, 10);
  if (score.value !== null) await c.store.putRecord(scores, today, { at: today, v: score.value });
  const history = (await c.store.listRecords<{ at: string; v: number }>(scores, 1000)).map((x) => x.data).slice(-90);
  // Publish red/amber findings to the shared client alerts store (no cross-module import).
  const extAlerts = r.findings
    .filter((f) => f.rag === "red" || f.rag === "amber")
    .slice(0, 50)
    .map((f, i) => ({
      id: `azure:${deps.envId}:${f.kind}:${f.resource}:${i}`,
      env: deps.envName,
      severity: f.rag === "red" ? "critical" : "warning",
      category: `Azure · ${f.kind}`,
      title: `${f.resource}: ${f.title}`,
      detail: f.recommendation,
      at: new Date().toISOString()
    }));
  await c.store.putRecord(`client/${c.ctx.clientId}/alerts/external`, `azure-health-${deps.envId}`, extAlerts);
  return { ...r, score, history };
}

/**
 * Every resource across all of the client's Azure subscriptions, in one Resource Graph query: counts
 * by type and by subscription, and the resources. Reads only (a Resource Graph query).
 */
async function readEstate(c: RouteCall) {
  const id = c.ctx.clientId;
  if (!id) throw new HttpError(400, "Choose a client.");
  const subs = (await c.directory.environments(id)).filter((e) => e.kind === "azure").map((e) => ({ id: azureSubscriptionId(e.address) ?? "", name: e.name })).filter((s) => s.id);
  if (!subs.length) throw new HttpError(400, "This client has no Azure subscriptions with a valid subscription ID.");
  const hub = await c.systems();
  let rows: (AzureResourceRow & { subscriptionId?: string })[];
  try {
    rows = (await resourceGraph<{ id?: string; name?: string; type?: string; location?: string; resourceGroup?: string; kind?: string; sku?: string; subscriptionId?: string }>(INVENTORY_QUERY, subs.map((s) => s.id), hub.use(AZURE))).map((r) => ({ ...inventoryRows([r])[0]!, subscriptionId: String(r.subscriptionId ?? "").toLowerCase() }));
  } catch (e) {
    if (graphRefused(e)) throw new HttpError(502, `Resource Graph couldn't be read: ${(e as Error).message} Check the Reader role on the subscriptions.`);
    throw e;
  }
  const name = new Map(subs.map((s) => [s.id.toLowerCase(), s.name]));
  const resources = rows.map((r) => ({ ...r, subscription: name.get(r.subscriptionId ?? "") ?? r.subscriptionId ?? "" }));
  const tally = (key: (r: (typeof resources)[number]) => string) => Object.entries(resources.reduce<Record<string, number>>((m, r) => { const k = key(r); m[k] = (m[k] ?? 0) + 1; return m; }, {})).map(([k, n]) => ({ name: k, count: n })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  return { subscriptions: subs.map((s) => s.name), count: resources.length, byType: tally((r) => r.type), bySubscription: tally((r) => r.subscription), resources, readAt: new Date().toISOString() };
}

const ROUTES:Record<string,RouteHandler> = {
  "GET /api/azure/estate": readEstate,
  "GET /api/azure/client":async c=>{
    const r=await readHealth(c);
    return clientReport(c,"Azure",r.subscriptions[0]?.name??"Subscription",r.findings,!!r.errors.length,r.score.value);
  },
  "GET /api/azure/integrations":async c=>integrations(await scoped(c)),
  "GET /api/azure/health": readHealth,
  "GET /api/azure/inventory": async (c) => {
    const deps = await scoped(c);
    const resources = await readInventory(deps);
    return { subscription: deps.subscription, count: resources.length, resources };
  },
  "GET /api/azure/insights": async (c) => {
    const deps = await scoped(c);
    return { subscription: deps.subscription, components: await readInsights(deps) };
  },
  "GET /api/azure/expiry": async (c) => {
    const deps = await scoped(c);
    const res = await keyVaultItems(deps, new Date());
    const extAlerts = res.items
      .filter((i) => i.status === "expired" || i.status === "soon")
      .slice(0, 50)
      .map((i) => ({
        id: `azure-kv:${deps.envId}:${i.key}`,
        env: deps.envName,
        severity: i.status === "expired" ? "critical" : "warning",
        category: "Azure · Key Vault",
        title: `${i.owner ? (String(i.owner) + " / ") : ""}${i.name} (${i.kind}) ${i.status === "expired" ? "has expired" : "expires soon"}`,
        detail: i.date ? `Expiry date: ${i.date.slice(0, 10)}` : "Check Key Vault expiry.",
        at: new Date().toISOString()
      }));
    await c.store.putRecord(`client/${c.ctx.clientId}/alerts/external`, `azure-expiry-${deps.envId}`, extAlerts);
    return res;
  },
  "GET /api/azure/workbook": async (c) => {
    const deps = await scoped(c);
    const [health, inventory, expiry] = await Promise.all([
      readHealth(c),
      readInventory(deps).catch(() => [] as AzureResourceRow[]),
      keyVaultItems(deps, new Date()).catch(() => ({ items: [], errors: [] as string[] }))
    ]);
    const subName = health.subscriptions[0]?.name ?? deps.envName;
    return {
      file: buildXlsx([
        { name: "Summary", rows: [
          ["Subscription", subName],
          ["Subscription ID", deps.subscription],
          ["Health score", health.score.value ?? "Incomplete"],
          ["Status", health.score.label],
          ["Resources returned", inventory.length],
          ["Findings", health.findings.length],
          ["Dataverse hosts linked", health.dataverseHosts.join(", ") || "None"],
          ...health.errors.map((e) => ["Unavailable", e])
        ] },
        { name: "Findings", rows: [
          ["Rating", "Used by Dataverse", "Resource", "Type", "Location", "Finding", "Recommendation"],
          ...health.findings.map((f) => [f.rag, f.usedByDataverse ? "Yes" : "No", f.resource, f.kind, f.where, f.title, f.recommendation])
        ] },
        { name: "Resources", rows: [
          ["Resource group", "Name", "Type", "Location", "Kind", "SKU"],
          ...inventory.map((r) => [r.resourceGroup, r.name, r.type, r.location, r.kind ?? "", r.sku ?? ""])
        ] },
        { name: "Key Vault", rows: [
          ["Status", "Vault", "Item", "Type", "Expires", "Days left"],
          ...expiry.items.map((i) => [i.status, i.owner ?? "", i.name, i.kind, i.date?.slice(0, 10) ?? "No expiry", i.days ?? ""])
        ] }
      ], { title: `Azure · ${subName}`, brand: (await c.directory.branding()).textColour!.slice(1) }),
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      name: `azure-${deps.envId}.xlsx`
    };
  }
};

/** Turn a refused or failed Azure read into a plain message on the page instead of "Something went wrong". */
function readable(h: RouteHandler): RouteHandler {
  return async (c) => {
    try { return await h(c); }
    catch (e) {
      if (e instanceof AzureReadError) throw new HttpError(502, e.message + " Check the subscription ID on the Clients page and that your account (or the console's app) has the Reader role on it.");
      throw e;
    }
  };
}

/** The Azure module's route handlers, keyed by "METHOD path". */
export const AZURE_HANDLERS: Record<string, RouteHandler> = Object.fromEntries(Object.entries(ROUTES).map(([k, h]) => [k, readable(h)]));
