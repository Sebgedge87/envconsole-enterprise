import { pageTestHandlers } from "./pageTest.js";
/**
 * Usage & performance (function 15): people signing in each month (from the audit log, as User
 * activity), page load times from the environment's Application Insights (by month, slowest and
 * busiest pages, by app and by table), and the environment's Power Pages sites. Reads only.
 *
 * Application Insights is queried through its connector with read-only KQL sent in the address (GET).
 * Finished months are kept in the console's own storage, so the trend outlasts Application Insights'
 * retention. Business Central usage moves to the Business Central area. The original's page-open test
 * opens Edge on the person's own PC, so it isn't part of the hosted console (see docs/HANDOFF.md).
 */
import { busiestKql, byAppKql, byTableKql, monthlyKql, slowestKql, loginSummary, usageWorkbook, type PerfMonth, type SignInMonth, type SlowPage, type TablePerf } from "../../../legacy/src/core/usage.js";
import { activityBetween, monthSpan, userActivity } from "../../../legacy/src/core/useractivity.js";
import { compareSites, powerPagesReport, powerPagesView } from "../../../legacy/src/core/powerpages.js";
import { APP_INSIGHTS, appInsightsReader, kql } from "../../../connectors/app-insights/index.js";
import { DATAVERSE } from "../../../connectors/dataverse/index.js";
import { writeAudit } from "../../../platform/audit/audit.js";
import type { ConnectorHub } from "../../../platform/connect/hub.js";
import type { Environment } from "../../../platform/directory/directory.js";
import { can } from "../../../platform/identity/permissions.js";
import { legacyClient, legacyEnv, legacyStore } from "../../../platform/legacy/bridge.js";
import type { RouteCall, RouteHandler } from "../../../platform/http/server.js";
import { HttpError } from "../../../platform/http/server.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";
import type { TileWork } from "../../../platform/kernel/tiles.js";
import type { OrgStore } from "../../../platform/storage/store.js";
import { everyDataverse } from "../shared/every.js";

const F = "usage";
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The usage module's manifest. */
export const USAGE_MANIFEST: ModuleManifest = {
  id: "usage",
  version: "1.0.0",
  name: "Usage & performance",
  dependsOn: [],
  permissions: [{ id: "usage.run", name: "Run local page tests", description: "Time pages in Microsoft Edge on this PC." }, { id: "usage.read", name: "See usage and performance", description: "See sign-ins, page load times and Power Pages sites in each environment." }],
  features: [{ id: F, name: "Usage & performance", plan: "essentials", useCases: ["usage", "powerpages", "pagetest"] }],
  routes: [
    { method: "GET", path: "/api/usage/tests", permission: "usage.read", feature: F },
    { method: "POST", path: "/api/usage/test", permission: "usage.run", feature: F, changesClientSystem: false },
    { method: "GET", path: "/api/usage/summary", permission: "usage.read", feature: F },
    { method: "PUT", path: "/api/usage/appinsights", permission: "client.manage", feature: F, changesClientSystem: false },
    { method: "GET", path: "/api/usage/powerpages", permission: "usage.read", feature: F },
    { method: "GET", path: "/api/usage/powerpages/compare", permission: "usage.read", feature: F }
  ],
  pages: [{ route: "#/usage", title: "Usage & performance", group: "Health & monitoring", permission: "usage.read", feature: F },
    { route: "#/powerpages", title: "Power Pages", group: "Apps & automation", permission: "usage.read", feature: F }],
  tiles: [{ id: "pageload", name: "Page load", route: "#/usage", permission: "usage.read", feature: F }],
  jobs: [],
  reports: [{ id: "usage.workbook", name: "Usage & performance", audience: "both", formats: ["xlsx"], feature: F,
    description: "Sign-ins and page load times for an environment over the last 12 months.",
    page: "#/usage", route: "/api/usage/summary", ask: { environment: "environment" } }],
  mcpTools: [],
  useCases: ["usage", "powerpages", "pagetest"]
};

/** Where an environment's Application Insights app ID is kept. */
const appKey = (env: Pick<Environment, "clientId" | "id">) => `client/${env.clientId}/usage/appinsights/${env.id}`;
/** Where an environment's finished months of page loads are kept. */
const perfCollection = (env: Pick<Environment, "clientId" | "id">) => `client/${env.clientId}/usage-perf/${env.id}`;

const ms = (v: unknown) => Math.round(Number(v) || 0);
const day = (d: Date) => d.toISOString().slice(0, 10);
const pageRow = (r: Record<string, unknown>): SlowPage => ({ page: String(r.page ?? ""), table: String(r.tbl ?? ""), views: Number(r.views) || 0, avgMs: ms(r.avgMs), p95Ms: ms(r.p95Ms) });

/**
 * Page loads by month: the months still in Application Insights (read now, GET only) and the finished
 * months kept from before, oldest first. The latest month also gets its slowest and busiest pages, and
 * use by app and by table. Finished months read now are kept. The same figures as the original's sourceLoads.
 */
export async function pageLoads(hub: ConnectorHub, store: OrgStore, env: Environment, appId: string, months: number, now = new Date()): Promise<PerfMonth[]> {
  if (!GUID.test(appId)) throw new Error("The Application Insights app ID isn't valid.");
  const r = appInsightsReader(appId, hub.use(APP_INSIGHTS));
  const q = (query: string) => kql(r, query, "P2Y");
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - months + 1, 1));
  const current = now.toISOString().slice(0, 7);
  const read = (await q(monthlyKql(day(start)))).map((x): PerfMonth => ({ month: String(x.month).slice(0, 7), views: Number(x.views) || 0, users: Number(x.users) || 0, avgMs: ms(x.avgMs), p95Ms: ms(x.p95Ms) }));
  const latest = read.filter((m) => m.views).at(-1);
  if (latest) {
    const from = `${latest.month}-01`;
    const [y, m] = latest.month.split("-").map(Number) as [number, number];
    const to = day(new Date(Date.UTC(y, m, 1)));
    // The extra figures are optional: a query that fails leaves them out.
    const opt = (query: string) => q(query).catch(() => [] as Record<string, unknown>[]);
    latest.slowest = (await opt(slowestKql(from, to))).map(pageRow);
    latest.busiest = (await opt(busiestKql(from, to))).map(pageRow);
    latest.byApp = (await opt(byAppKql(from, to))).filter((x) => x.app !== undefined).map((x) => ({ app: String(x.app || "(no app)"), views: Number(x.views) || 0, users: Number(x.users) || 0, avgMs: ms(x.avgMs), p95Ms: ms(x.p95Ms) }));
    latest.byTable = (await opt(byTableKql(from, to))).filter((x) => x.kind !== undefined).map((x) => ({ table: String(x.tbl ?? ""), kind: (["form", "view"].includes(String(x.kind)) ? x.kind : "other") as TablePerf["kind"], views: Number(x.views) || 0, users: Number(x.users) || 0, avgMs: ms(x.avgMs), p95Ms: ms(x.p95Ms) }));
  }
  const col = perfCollection(env);
  const kept = new Map((await store.listRecords<PerfMonth>(col, 100)).map((x) => [x.id, x.data]));
  for (const p of read) {
    if (p.month === current) continue;
    const keep = { ...kept.get(p.month), ...Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined)) } as PerfMonth;
    await store.putRecord(col, p.month, keep);
    kept.set(p.month, keep);
  }
  const byMonth = new Map([...kept].filter(([mo]) => mo >= start.toISOString().slice(0, 7)));
  for (const p of read) if (p.month === current) byMonth.set(p.month, p);
  return [...byMonth.values()].sort((a, b) => a.month.localeCompare(b.month));
}

/** Kept page loads for one environment, oldest month first, without reading Application Insights. */
export async function keptLoads(store: OrgStore, env: Environment): Promise<PerfMonth[]> {
  return (await store.listRecords<PerfMonth>(perfCollection(env), 100)).map((x) => x.data).sort((a, b) => a.month.localeCompare(b.month));
}

/** What a source is missing, in plain words, for the page's banner. Pure. */
export function missingSources(o: { appId?: string; pageError?: string; signInError?: string; accessLogged: boolean }): string[] {
  const out: string[] = [];
  if (!o.appId) out.push("Application Insights isn't connected for this environment, so there are no page load times. Ask an admin to add its app ID below (Application Insights > API Access > Application ID), and turn on telemetry export in the Power Platform admin centre.");
  else if (o.pageError) out.push(`Application Insights couldn't be read (${o.pageError}). Showing the months kept from before. The connection needs Reader on the Application Insights resource.`);
  if (o.signInError) out.push(`Sign-ins couldn't be read (${o.signInError}).`);
  else if (!o.accessLogged) out.push("Sign-in auditing (Log access) is off in this environment, so sign-ins are counted only from what was recorded before it was turned off.");
  return out;
}

const dataverseEnv = async (c: RouteCall, id: unknown) => {
  const env = await c.environment(typeof id === "string" ? id : null);
  if (env.kind !== "dataverse") throw new HttpError(400, "Usage & performance is for Dataverse environments.");
  return env;
};

/** The usage module's route handlers. */
export const USAGE_HANDLERS: Record<string, RouteHandler> = {
  ...pageTestHandlers(),
  // Sign-ins and page loads by month for one environment (months=12, or YYYY-MM..YYYY-MM); format=xlsx for Excel.
  "GET /api/usage/summary": async (c) => {
    const env = await dataverseEnv(c, c.query.get("environment"));
    let span: ReturnType<typeof monthSpan>;
    try {
      span = monthSpan(c.query.get("months") || "12");
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    const hub = await c.systems();
    let signIns: SignInMonth[] = [];
    let signInError: string | undefined;
    let accessLogged = false;
    try {
      const a = await userActivity(legacyClient(env, { hub, connector: DATAVERSE }), legacyEnv(env), { months: span.read, store: legacyStore(c.store, c.ctx) });
      signIns = loginSummary(activityBetween(a, span.from, span.to));
      accessLogged = a.accessLogged;
      signInError = a.error;
    } catch (e) {
      signInError = (e as Error).message.split("\n")[0];
    }
    const appId = (await c.store.getState(appKey(env))) || undefined;
    let pages: PerfMonth[] = [];
    let pageError: string | undefined;
    if (appId) {
      try {
        pages = await pageLoads(hub, c.store, env, appId, span.read);
      } catch (e) {
        pageError = (e as Error).message.split("\n")[0];
        pages = await keptLoads(c.store, env);
      }
    }
    pages = pages.filter((p) => p.month >= span.from && p.month <= span.to);
    if (c.query.get("format") === "xlsx") return { file: usageWorkbook([{ env: env.name, signIns, pages }]), type: XLSX, name: `usage-${env.name.replace(/[^A-Za-z0-9_-]+/g, "-")}-${new Date().toISOString().slice(0, 10)}.xlsx` };
    return {
      environment: { id: env.id, name: env.name, production: env.production },
      appInsights: !!appId, canConnect: can(c.ctx, c.access, "client.manage"), accessLogged,
      signIns, signInError, pages, pageError, missing: missingSources({ appId, pageError, signInError, accessLogged })
    };
  },
  // Which Application Insights an environment sends its telemetry to; "" removes it. Kept in the console's storage, audited.
  "PUT /api/usage/appinsights": async (c) => {
    const b = (c.body ?? {}) as Record<string, unknown>;
    const env = await dataverseEnv(c, b.environment);
    const appId = typeof b.appId === "string" ? b.appId.trim() : "";
    if (appId && !GUID.test(appId)) throw new HttpError(400, "The Application ID is a GUID: Application Insights > API Access > Application ID.");
    await c.store.putState(appKey(env), appId);
    await writeAudit(c.store, c.ctx, { what: "usage.appinsights", ...(c.ctx.clientId ? { clientId: c.ctx.clientId } : {}), environment: env.id, result: "ok", detail: { appId: appId || "removed" } });
    return { ok: true, appInsights: !!appId };
  },
  // Every environment's Power Pages sites: security findings, web roles, table permissions and recent changes (code text left out).
  "GET /api/usage/powerpages": async (c) => {
    const days = Number(c.query.get("days") || 30);
    if (!Number.isInteger(days) || days < 1 || days > 365) throw new HttpError(400, "days must be 1 to 365.");
    return everyDataverse(c, async (client, env) => powerPagesView(await powerPagesReport(client, { name: env.name, url: env.address }), days));
  },
  // One site compared between two environments.
  "GET /api/usage/powerpages/compare": async (c) => {
    const [ea, eb] = [await dataverseEnv(c, c.query.get("a")), await dataverseEnv(c, c.query.get("b"))];
    if (ea.id === eb.id) throw new HttpError(400, "Choose two different environments.");
    const hub = await c.systems();
    const [ra, rb] = await Promise.all([ea, eb].map((e) => powerPagesReport(legacyClient(e, { hub, connector: DATAVERSE }), { name: e.name, url: e.address })));
    const want = (c.query.get("site") ?? "").toLowerCase();
    const pick = (r: typeof ra) => {
      if (want) return r!.sites.find((s) => s.name.toLowerCase() === want);
      if (r!.sites.length === 1) return r!.sites[0];
      return undefined;
    };
    const [sa, sb] = [pick(ra), pick(rb)];
    const sites = { a: ra!.sites.map((s) => s.name), b: rb!.sites.map((s) => s.name) };
    if (!sa || !sb) return { a: ea.name, b: eb.name, sites, differences: null, missing: !sa ? ea.name : eb.name };
    return { a: ea.name, b: eb.name, sites, site: sa.name, models: { a: sa.model, b: sb.model }, differences: compareSites(sa, sb) };
  }
};

/** The overview tile: the slowest 95th-percentile page load in the latest month read, from the months kept. */
export const USAGE_TILES: Record<string, TileWork> = {
  pageload: async ({ store, environments }) => {
    const rows: { name: string; m: PerfMonth[] }[] = [];
    for (const env of environments.filter((e) => e.kind === "dataverse")) {
      const m = await keptLoads(store, env);
      if (m.length) rows.push({ name: env.name, m });
    }
    if (!rows.length) return undefined;
    const worst = [...rows].sort((a, b) => b.m.at(-1)!.p95Ms - a.m.at(-1)!.p95Ms)[0]!;
    const last = worst.m.at(-1)!;
    const s = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
    const toneValue = () => {
      if (last.p95Ms > 6000) return "bad";
      if (last.p95Ms > 3000) return "warn";
      return "good";
    };
    return {
      value: s(last.p95Ms), sub: `95% of pages in ${worst.name}, ${last.month}. ${last.views.toLocaleString("en-GB")} page views.`,
      tone: toneValue(),
      ...(worst.m.length > 1 ? { trend: worst.m.slice(-12).map((x) => ({ at: x.month, v: Math.round(x.p95Ms) })) } : {}),
      parts: rows.map((r) => ({ name: r.name, v: Math.round(r.m.at(-1)!.p95Ms) })), partsLabel: "Page load, 95% of pages (ms)",
      series: rows.filter((r) => r.m.length > 1).map((r) => ({ name: r.name, points: r.m.slice(-12).map((x) => ({ at: x.month, v: Math.round(x.p95Ms / 100) / 10 })) })),
      seriesLabel: "Page load by month, 95% of pages (seconds)"
    };
  }
};
