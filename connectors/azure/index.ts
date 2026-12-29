/** Azure Resource Manager, read only, for one subscription chosen per client, and Resource Graph queries across a client's subscriptions. */
import { ConnectorError, createReader, errorFor, type ConnectorManifest, type FetchLike, type Reader, type ReaderOptions } from "../../platform/connect/contract.js";

/** The connector's manifest. */
export const AZURE: ConnectorManifest = {
  id: "azure",
  name: "Azure",
  hosts: [/^management\.azure\.com$/i],
  tenantPermissions: ["Reader on the subscription (or the resource groups to check)"],
  resource: () => "https://management.azure.com/"
};

/** A reader for one subscription. */
export function azureReader(subscriptionId: string, o: Omit<ReaderOptions, "base">): Reader {
  if (!/^[0-9a-f-]{36}$/i.test(subscriptionId)) throw new Error("Not a valid subscription id.");
  return createReader(AZURE, { ...o, base: `https://management.azure.com/subscriptions/${subscriptionId}/` });
}

/** Where Resource Graph queries go. A query is sent by POST but only reads (see HANDOFF, staged item 3). */
export const RESOURCE_GRAPH_URL = "https://management.azure.com/providers/Microsoft.ResourceGraph/resources?api-version=2022-10-01";
const QUERY_MAX = 5000;

/**
 * Runs one Azure Resource Graph query across the given subscriptions and returns every row (paged
 * with `$skipToken`, up to `max`). Read only: Resource Graph has no way to change a resource, and
 * this function can only POST to the one fixed query address. The only exception to the GET-only
 * rule for Azure, recorded in HANDOFF and allowed by name in test/connectors.test.ts.
 */
export async function resourceGraph<T>(query: string, subscriptions: string[], o: Omit<ReaderOptions, "base">, max = QUERY_MAX): Promise<T[]> {
  const subs = [...new Set(subscriptions.map((s) => s.toLowerCase()))];
  if (!subs.length || subs.some((s) => !/^[0-9a-f-]{36}$/.test(s))) throw new ConnectorError("refused", "Resource Graph needs valid subscription ids.", AZURE.id);
  if (query.length > 8000) throw new ConnectorError("refused", "That Resource Graph query is too long.", AZURE.id);
  const f = o.fetch ?? (globalThis.fetch as FetchLike);
  const rows: T[] = [];
  let skipToken: string | undefined;
  do {
    const body = JSON.stringify({ subscriptions: subs, query, options: { resultFormat: "objectArray", $top: 1000, ...(skipToken ? { $skipToken: skipToken } : {}) } });
    const token = await o.tokens.token(AZURE.resource(RESOURCE_GRAPH_URL));
    const init = { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json" }, body };
    const r = await (f as (u: string, i: typeof init) => Promise<Response>)(RESOURCE_GRAPH_URL, init);
    o.onRead?.(AZURE.id);
    const text = await r.text();
    if (!r.ok) throw errorFor(AZURE, r.status, text);
    const page = JSON.parse(text) as { data?: T[]; $skipToken?: string };
    rows.push(...(page.data ?? []));
    skipToken = page.$skipToken;
  } while (skipToken && rows.length < max);
  return rows.slice(0, max);
}

/** The Cost Management query address for one subscription. A query is sent by POST but only reads (see HANDOFF, staged item 12). */
export const costQueryUrl = (subscriptionId: string) => `https://management.azure.com/subscriptions/${subscriptionId}/providers/Microsoft.CostManagement/query?api-version=2023-11-01`;

/**
 * Actual cost for one subscription between two dates, by month, resource group and resource type.
 * Read only: Cost Management queries change nothing, and this function can only POST to the one
 * fixed query address. The second exception to the GET-only rule for Azure, recorded in HANDOFF and
 * allowed by name in test/connectors.test.ts. Needs Cost Management Reader (or Reader) on the subscription.
 */
export async function costByResourceGroup(subscriptionId: string, from: string, to: string, o: Omit<ReaderOptions, "base">): Promise<{ month: string; resourceGroup: string; resourceType: string; cost: number; currency: string }[]> {
  if (!/^[0-9a-f-]{36}$/i.test(subscriptionId)) throw new ConnectorError("refused", "Not a valid subscription id.", AZURE.id);
  if (![from, to].every((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))) throw new ConnectorError("refused", "Cost dates must be yyyy-mm-dd.", AZURE.id);
  const f = o.fetch ?? (globalThis.fetch as FetchLike);
  const COST_URL = costQueryUrl(subscriptionId);
  const body = JSON.stringify({ type: "ActualCost", timeframe: "Custom", timePeriod: { from: `${from}T00:00:00Z`, to: `${to}T23:59:59Z` }, dataset: { granularity: "Monthly", aggregation: { totalCost: { name: "Cost", function: "Sum" } }, grouping: [{ type: "Dimension", name: "ResourceGroupName" }, { type: "Dimension", name: "ResourceType" }] } });
  const token = await o.tokens.token(AZURE.resource(COST_URL));
  const init = { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json" }, body };
  // Later pages repeat the same query with Microsoft's skip token; only the token is taken from nextLink, never its address.
  const all: unknown[][] = [];
  let cols: string[] = [];
  let skip = "";
  for (let n = 0; n < 50; n++) {
    const r = await (f as (u: string, i: typeof init) => Promise<Response>)(COST_URL + skip, init);
    o.onRead?.(AZURE.id);
    const text = await r.text();
    if (!r.ok) throw errorFor(AZURE, r.status, text);
    const page = JSON.parse(text) as { properties?: { columns?: { name: string }[]; rows?: unknown[][]; nextLink?: string | null } };
    if (!cols.length) cols = (page.properties?.columns ?? []).map((c) => c.name.toLowerCase());
    all.push(...(page.properties?.rows ?? []));
    const token = page.properties?.nextLink ? new URL(page.properties.nextLink).searchParams.get("$skiptoken") : null;
    if (!token) break;
    skip = `&$skiptoken=${encodeURIComponent(token)}`;
  }
  const at = (row: unknown[], name: string) => row[cols.indexOf(name)];
  return all.map((row) => ({
    month: String(at(row, "billingmonth") ?? at(row, "usagedate") ?? "").slice(0, 7),
    resourceGroup: String(at(row, "resourcegroupname") ?? "").toLowerCase(),
    resourceType: String(at(row, "resourcetype") ?? "").toLowerCase(),
    cost: Number(at(row, "cost") ?? 0),
    currency: String(at(row, "currency") ?? "")
  }));
}
