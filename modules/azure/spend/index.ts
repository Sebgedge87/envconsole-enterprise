/**
 * Azure cost and security: monthly actual cost by resource group for each of the client's
 * subscriptions, with integration resources (Functions, Logic Apps, Service Bus, API Management,
 * Data Factory, Event Grid) shown separately, and the Defender for Cloud secure score with its
 * weakest controls. Cost is read through the Cost Management query (a POST that only reads, one of
 * the two agreed exceptions); everything else is GET. Reads only.
 */
import { AZURE, azureReader, costByResourceGroup } from "../../../connectors/azure/index.js";
import type { ConnectorHub } from "../../../platform/connect/hub.js";
import { tablesWorkbook } from "../../../platform/documents/tableexport.js";
import { HttpError, type RouteHandler } from "../../../platform/http/server.js";
import { azureSubscriptionId } from "../../../platform/kernel/address.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";

const F = "azurespend";

/** The module's manifest. */
export const AZURESPEND_MANIFEST: ModuleManifest = {
  id: "azurespend",
  version: "1.0.0",
  name: "Cost and secure score",
  dependsOn: [],
  permissions: [{ id: "azurespend.read", name: "See Azure cost and secure score", description: "See monthly Azure cost by resource group and the Defender for Cloud secure score. Reads only." }],
  features: [{ id: F, name: "Cost and secure score", plan: "professional", useCases: ["azurespend"] }],
  routes: [{ method: "GET", path: "/api/azurespend/report", permission: "azurespend.read", feature: F }],
  pages: [{ route: "#/azurespend", title: "Cost and secure score", group: "Azure", permission: "azurespend.read", feature: F }],
  jobs: [],
  reports: [{ id: "azurespend.report", name: "Azure cost and secure score", audience: "client", formats: ["xlsx"], feature: F, description: "Monthly Azure cost by resource group, integration resources separately, and the secure score.", page: "#/azurespend", route: "/api/azurespend/report" }],
  mcpTools: [],
  useCases: ["azurespend"]
};

/** Resource types counted as integration, by prefix. */
export const INTEGRATION = [/^microsoft\.web\/sites/, /^microsoft\.logic\//, /^microsoft\.servicebus\//, /^microsoft\.apimanagement\//, /^microsoft\.datafactory\//, /^microsoft\.eventgrid\//, /^microsoft\.eventhub\//, /^microsoft\.relay\//];
const isIntegration = (type: string) => INTEGRATION.some((r) => r.test(type));

/** The first and last day of the window: the last `months` whole months and this month so far. Pure. */
export function window(now: Date, months: number): { from: string; to: string; months: string[] } {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - months, 1));
  const list: string[] = [];
  for (let i = 0; i <= months; i++) list.push(new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + i, 1)).toISOString().slice(0, 7));
  return { from: start.toISOString().slice(0, 10), to: now.toISOString().slice(0, 10), months: list };
}

type CostRow = Awaited<ReturnType<typeof costByResourceGroup>>[number];

/** Cost rows summed by month, by resource group (last whole month against the one before) and integration share. Pure. */
export function summarise(rows: CostRow[], months: string[]) {
  const byMonth = months.map((m) => {
    const of = rows.filter((r) => r.month === m);
    return { month: m, total: of.reduce((t, r) => t + r.cost, 0), integration: of.filter((r) => isIntegration(r.resourceType)).reduce((t, r) => t + r.cost, 0) };
  });
  const last = months[months.length - 2], before = months[months.length - 3];
  const groups = new Map<string, { resourceGroup: string; last: number; before: number; integration: number; types: Map<string, number> }>();
  for (const r of rows) {
    const g = groups.get(r.resourceGroup) ?? { resourceGroup: r.resourceGroup, last: 0, before: 0, integration: 0, types: new Map<string, number>() };
    if (r.month === last) { g.last += r.cost; if (isIntegration(r.resourceType)) g.integration += r.cost; g.types.set(r.resourceType, (g.types.get(r.resourceType) ?? 0) + r.cost); }
    if (r.month === before) g.before += r.cost;
    groups.set(r.resourceGroup, g);
  }
  const resourceGroups = [...groups.values()].map((g) => ({
    resourceGroup: g.resourceGroup || "(none)", last: g.last, before: g.before, change: g.before ? (g.last - g.before) / g.before : null, integration: g.integration,
    top: [...g.types.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([type, cost]) => ({ type, cost }))
  })).filter((g) => g.last || g.before).sort((a, b) => b.last - a.last);
  return { byMonth, resourceGroups, lastMonth: last ?? "", currency: rows.find((r) => r.currency)?.currency ?? "" };
}

interface Score { name: string; properties?: { displayName?: string; score?: { max?: number; current?: number; percentage?: number }; healthyResourceCount?: number; unhealthyResourceCount?: number } }

/** One subscription's cost and secure score. Reads only. */
async function subscription(hub: ConnectorHub, sub: string, now: Date, months: number) {
  const w = window(now, months);
  const arm = azureReader(sub, hub.use(AZURE));
  const [cost, score, controls] = await Promise.all([
    costByResourceGroup(sub, w.from, w.to, hub.use(AZURE)).then((rows) => ({ rows })).catch((e: Error) => ({ error: `Cost couldn't be read (needs Cost Management Reader): ${e.message.slice(0, 140)}` })),
    arm.all<Score>("providers/Microsoft.Security/secureScores?api-version=2020-01-01", 10).catch((e: Error) => e),
    arm.all<Score>("providers/Microsoft.Security/secureScoreControls?api-version=2020-01-01", 200).catch(() => [] as Score[])
  ]);
  const asc = Array.isArray(score) ? score.find((s) => s.name === "ascScore") ?? score[0] : undefined;
  return {
    subscription: sub,
    cost: "rows" in cost ? summarise(cost.rows, w.months) : null,
    costError: "error" in cost ? cost.error : undefined,
    secureScore: asc?.properties?.score ? { percentage: Math.round((asc.properties.score.percentage ?? 0) * 100), current: asc.properties.score.current ?? 0, max: asc.properties.score.max ?? 0 } : null,
    scoreError: Array.isArray(score) ? (asc ? undefined : "No secure score: Defender for Cloud may not be on for this subscription.") : `Secure score couldn't be read: ${(score as Error).message.slice(0, 140)}`,
    controls: controls.filter((c) => (c.properties?.unhealthyResourceCount ?? 0) > 0).map((c) => ({
      control: c.properties?.displayName ?? c.name, percentage: Math.round((c.properties?.score?.percentage ?? 0) * 100), gain: Math.max(0, (c.properties?.score?.max ?? 0) - (c.properties?.score?.current ?? 0)), unhealthy: c.properties?.unhealthyResourceCount ?? 0
    })).sort((a, b) => b.gain - a.gain).slice(0, 10)
  };
}

/** The module's route handlers. */
export const AZURESPEND_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/azurespend/report": async (c) => {
    if (!c.ctx.clientId) throw new HttpError(400, "Choose a client.");
    const subs = (await c.directory.environments(c.ctx.clientId)).filter((e) => e.kind === "azure").map((e) => ({ name: e.name, id: azureSubscriptionId(e.address) ?? "" })).filter((s) => s.id).slice(0, 10);
    if (!subs.length) throw new HttpError(400, "This client has no Azure subscriptions. Add one under Clients.");
    const months = Math.min(12, Math.max(1, Number(c.query.get("months")) || 3));
    const hub = await c.systems();
    const now = new Date();
    const rows = await Promise.all(subs.map(async (s) => ({ name: s.name, ...await subscription(hub, s.id, now, months) })));
    if (c.query.get("format") === "xlsx") {
      const file = tablesWorkbook("Azure cost and secure score", [
        { sheet: "By month", title: "Cost by month", columns: ["Subscription", "Month", "Cost", "Integration", "Currency"], rows: rows.flatMap((r) => (r.cost?.byMonth ?? []).map((m) => [r.name, m.month, Math.round(m.total * 100) / 100, Math.round(m.integration * 100) / 100, r.cost?.currency ?? ""])) },
        { sheet: "Resource groups", title: "Cost by resource group, last whole month", columns: ["Subscription", "Resource group", "Last month", "Month before", "Change", "Integration", "Largest types"], rows: rows.flatMap((r) => (r.cost?.resourceGroups ?? []).map((g) => [r.name, g.resourceGroup, Math.round(g.last * 100) / 100, Math.round(g.before * 100) / 100, g.change === null ? "" : `${Math.round(g.change * 100)}%`, Math.round(g.integration * 100) / 100, g.top.map((t) => t.type).join(", ")])) },
        { sheet: "Secure score", title: "Secure score and weakest controls", columns: ["Subscription", "Control", "Score", "Points to gain", "Unhealthy resources"], rows: rows.flatMap((r) => [[r.name, "Overall", r.secureScore ? `${r.secureScore.percentage}%` : r.scoreError ?? "", "", ""], ...r.controls.map((k) => [r.name, k.control, `${k.percentage}%`, k.gain, k.unhealthy])]) }
      ]);
      return { file, type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", name: "azure-cost-and-secure-score.xlsx" };
    }
    return { months, subscriptions: rows };
  }
};
