import type { Store } from "./store.js";
import type { UserActivity } from "./useractivity.js";
import { azureGet, type AzureDeps } from "./azure.js";
import { tablesWorkbook, type CsvTable } from "./sheetexport.js";
import { csvCell } from "./util.js";

/**
 * Usage and performance: people signing in each month (from user activity) and how long pages take to
 * load, from Application Insights: a Dataverse environment's model-driven apps (by app and by table),
 * a Business Central environment's pages and sign-ins, and a Power Pages site's pages and failed requests. Application
 * Insights is read through its query API with read-only queries; finished months are kept, so the trend
 * outlasts Application Insights' own retention.
 */

/** Sign-ins in one month. */
export interface SignInMonth { month: string; activeUsers: number; signIns: number; daysActive: number }

/** Each month's people who signed in, sign-ins and person-days active, oldest first. Pure. */
export function loginSummary(a: Pick<UserActivity, "months" | "people">): SignInMonth[] {
  return a.months.map((month, i) => {
    const people = a.people.map((p) => p.months[i] ?? { days: 0, signIns: 0 });
    return { month, activeUsers: people.filter((m) => m.days > 0).length, signIns: people.reduce((n, m) => n + m.signIns, 0), daysActive: people.reduce((n, m) => n + m.days, 0) };
  });
}

/** One page (a form or view of a table) and how long it took to load. */
export interface SlowPage { page: string; table: string; views: number; avgMs: number; p95Ms: number }

/** Where page loads come from: a Dataverse environment's model-driven apps, a Business Central environment, or a Power Pages site. */
export type PerfKind = "dataverse" | "bc" | "site";
/** One source of page loads: its kind and its ID (an environment's address, a Business Central environment's name, or a site's name). */
export interface PerfSource { kind: PerfKind; id: string }

/** A model-driven app's page loads in a month. */
export interface AppPerf { app: string; views: number; users: number; avgMs: number; p95Ms: number }
/** A table's forms or views in a month (Contact forms, Contact views…). */
export interface TablePerf { table: string; kind: "form" | "view" | "other"; views: number; users: number; avgMs: number; p95Ms: number }

/** Page loads in one month. */
export interface PerfMonth {
  month: string;
  views: number;
  users: number;
  avgMs: number;
  /** 95% of pages loaded in this time or less. */
  p95Ms: number;
  /** The slowest pages (opened at least five times), slowest first. */
  slowest?: SlowPage[];
  /** The most opened pages, busiest first. */
  busiest?: SlowPage[];
  /** Dataverse: page loads by model-driven app. */
  byApp?: AppPerf[];
  /** Dataverse: page loads by table, forms and views apart. */
  byTable?: TablePerf[];
  /** Business Central: sessions that opened a company (sign-ins), and the people. */
  signIns?: number;
  signInUsers?: number;
  /** Power Pages: requests that failed, of all requests. */
  failed?: number;
  requests?: number;
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const slug = (id: string) => id.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, "-").slice(0, 100);
/** The state key for a source's Application ID. Dataverse keeps its original key. */
function appKeyOf(s: PerfSource): string {
  return s.kind === "dataverse" ? `appinsights:${new URL(s.id).origin.toLowerCase()}` : `appinsights:${s.kind}:${slug(s.id)}`;
}
/** Where a source's finished months are kept. Dataverse keeps its original collection. */
function perfCollectionOf(s: PerfSource): string {
  return s.kind === "dataverse" ? `perf|${new URL(s.id).host.toLowerCase()}` : `perf|${s.kind}|${slug(s.id)}`;
}
const appKey = (url: string) => appKeyOf({ kind: "dataverse", id: url });
const perfCollection = (url: string) => perfCollectionOf({ kind: "dataverse", id: url });
const day = (d: Date) => d.toISOString().slice(0, 10);

/** The Application Insights an environment sends its telemetry to (its Application ID), if set. */
export async function getAppInsights(store: Store, url: string): Promise<string | undefined> {
  return (await store.getState(appKey(url))) || undefined;
}

/**
 * Sets (or with "" clears) the Application Insights an environment sends its telemetry to: the
 * Application ID from API Access in the Azure portal.
 * @throws Error when it isn't an Application ID.
 */
export async function setAppInsights(store: Store, url: string, appId: string): Promise<void> {
  const id = appId.trim();
  if (id && !GUID.test(id)) throw new Error("That isn't an Application ID: it's a GUID, under API Access in the Application Insights resource.");
  await store.putState(appKey(url), id);
}

/** The Application ID a source sends its telemetry to, if set. */
export async function getSourceAppInsights(store: Store, src: PerfSource): Promise<string | undefined> {
  return (await store.getState(appKeyOf(src))) || undefined;
}

/**
 * Sets (or with "" clears) the Application ID for a source.
 * @throws Error when it isn't an Application ID.
 */
export async function setSourceAppInsights(store: Store, src: PerfSource, appId: string): Promise<void> {
  const id = appId.trim();
  if (id && !GUID.test(id)) throw new Error("That isn't an Application ID: it's a GUID, under API Access in the Application Insights resource.");
  await store.putState(appKeyOf(src), id);
}

const SITES_KEY = "appinsights:sites";
/** The Power Pages sites whose Application Insights is connected (their names), A to Z. */
export async function perfSites(store: Store): Promise<string[]> {
  try { return (JSON.parse((await store.getState(SITES_KEY)) || "[]") as string[]).sort((a, b) => a.localeCompare(b)); } catch { return []; }
}

/**
 * Connects (or with "" disconnects) a Power Pages site's Application Insights, by the site's name.
 * @throws Error when the name or Application ID isn't valid.
 */
export async function setSiteAppInsights(store: Store, name: string, appId: string): Promise<void> {
  const n = name.trim().slice(0, 100);
  if (!n) throw new Error("Give the site a name.");
  await setSourceAppInsights(store, { kind: "site", id: n }, appId);
  const sites = (await perfSites(store)).filter((x) => x.toLowerCase() !== n.toLowerCase());
  const clash = sites.find((x) => slug(x) === slug(n));
  if (clash && appId.trim()) throw new Error(`That name is too close to "${clash}": give the site a more different name.`);
  await store.putState(SITES_KEY, JSON.stringify(appId.trim() ? [...sites, n] : sites));
}

/** The query for each month's page loads from `from` (a date) on. Dataverse telemetry records form and view loads as page views. Pure. */
export function monthlyKql(from: string): string {
  return `pageViews | where timestamp >= datetime(${from}) | summarize views = count(), users = dcount(user_Id), avgMs = avg(duration), p95Ms = percentile(duration, 95) by month = startofmonth(timestamp) | order by month asc`;
}

/**
 * How each kind names a page and its second column. Telemetry field names differ: Dataverse sends the form
 * or view and its table; Business Central the page object (name and ID); Power Pages the address. Several
 * names are tried in turn, so a renamed field still finds something.
 */
const PAGE_EXPR: Record<PerfKind, string> = {
  dataverse: "page = coalesce(tostring(customDimensions.formName), tostring(customDimensions.viewName), name), tbl = tostring(customDimensions.entityName)",
  bc: "page = coalesce(tostring(customDimensions.alObjectName), tostring(customDimensions.pageName), name), tbl = coalesce(tostring(customDimensions.alObjectId), tostring(customDimensions.companyName))",
  site: "page = coalesce(tostring(parse_url(url).Path), name), tbl = tostring(parse_url(url).Host)"
};

const between = (from: string, to: string) => `timestamp >= datetime(${from}) and timestamp < datetime(${to})`;

/** The query for the slowest pages between two dates. Pure. */
export function slowestKql(from: string, to: string, kind: PerfKind = "dataverse"): string {
  return `pageViews | where ${between(from, to)} | extend ${PAGE_EXPR[kind]} | summarize views = count(), avgMs = avg(duration), p95Ms = percentile(duration, 95) by page, tbl | where views >= 5 | top 10 by p95Ms desc`;
}

/** The query for the most opened pages between two dates. Pure. */
export function busiestKql(from: string, to: string, kind: PerfKind = "dataverse"): string {
  return `pageViews | where ${between(from, to)} | extend ${PAGE_EXPR[kind]} | summarize views = count(), avgMs = avg(duration), p95Ms = percentile(duration, 95) by page, tbl | top 10 by views desc`;
}

/** Dataverse: page loads by model-driven app between two dates. Pure. */
export function byAppKql(from: string, to: string): string {
  return `pageViews | where ${between(from, to)} | extend app = coalesce(tostring(customDimensions.appName), tostring(customDimensions.appModuleName), tostring(customDimensions.appModuleUniqueName), tostring(customDimensions.appId), "(no app)") | summarize views = count(), users = dcount(user_Id), avgMs = avg(duration), p95Ms = percentile(duration, 95) by app | top 25 by views desc`;
}

/** Dataverse: page loads by table, forms and views apart, between two dates. Pure. */
export function byTableKql(from: string, to: string): string {
  return `pageViews | where ${between(from, to)} | extend tbl = tostring(customDimensions.entityName), kind = case(isnotempty(tostring(customDimensions.formId)) or isnotempty(tostring(customDimensions.formName)), "form", isnotempty(tostring(customDimensions.viewId)) or isnotempty(tostring(customDimensions.viewName)), "view", "other") | where isnotempty(tbl) | summarize views = count(), users = dcount(user_Id), avgMs = avg(duration), p95Ms = percentile(duration, 95) by tbl, kind | top 80 by views desc`;
}

/** Business Central: sessions that opened a company (event RT0004) each month from `from` on. Pure. */
export function bcSignInKql(from: string): string {
  return `traces | where timestamp >= datetime(${from}) and tostring(customDimensions.eventId) == "RT0004" | summarize signIns = count(), signInUsers = dcount(user_Id) by month = startofmonth(timestamp) | order by month asc`;
}

/** Power Pages: requests and failed requests each month from `from` on. Pure. */
export function siteRequestsKql(from: string): string {
  return `requests | where timestamp >= datetime(${from}) | summarize requests = count(), failed = countif(success == false) by month = startofmonth(timestamp) | order by month asc`;
}

type QueryResult = { tables?: { columns?: { name: string }[]; rows?: unknown[][] }[] };
/** A query result's first table as rows of named values. */
function rowsOf(r: QueryResult | undefined): Record<string, unknown>[] {
  const t = r?.tables?.[0];
  const names = (t?.columns ?? []).map((c) => c.name);
  return (t?.rows ?? []).map((row) => Object.fromEntries(names.map((n, i) => [n, row[i]])));
}
const ms = (v: unknown) => Math.round(Number(v) || 0);

/**
 * Page loads by month for an environment's model-driven apps: the months still in Application Insights
 * (read now) and the finished months kept from before, oldest first. Only reads Application Insights.
 */
export async function pageLoads(store: Store, url: string, appId: string, deps: AzureDeps & { now?: Date; months?: number } = {}): Promise<PerfMonth[]> {
  return sourceLoads(store, { kind: "dataverse", id: url }, appId, deps);
}

const pageRow = (r: Record<string, unknown>): SlowPage => ({ page: String(r.page ?? ""), table: String(r.tbl ?? ""), views: Number(r.views) || 0, avgMs: ms(r.avgMs), p95Ms: ms(r.p95Ms) });

/**
 * Page loads by month for any source: the months still in Application Insights (read now) and the
 * finished months kept from before, oldest first. The latest month also gets the slowest and busiest
 * pages, and (Dataverse) its apps and tables; Business Central adds sign-ins, Power Pages failed requests.
 * Finished months read now are kept. Only reads Application Insights (GET).
 * @throws Error when the Application ID isn't valid or Application Insights can't be read.
 */
export async function sourceLoads(store: Store, src: PerfSource, appId: string, deps: AzureDeps & { now?: Date; months?: number } = {}): Promise<PerfMonth[]> {
  if (!GUID.test(appId)) throw new Error("The Application ID isn't set or isn't valid.");
  const now = deps.now ?? new Date();
  const months = Math.min(Math.max(deps.months ?? 12, 1), 24);
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - months + 1, 1));
  const current = now.toISOString().slice(0, 7);
  const q = (kql: string) => azureGet<QueryResult>(`https://api.applicationinsights.io/v1/apps/${appId}/query?query=${encodeURIComponent(kql)}`, deps).then((r) => rowsOf(r[0]));
  const read = (await q(monthlyKql(day(start)))).map((r): PerfMonth => ({ month: String(r.month).slice(0, 7), views: Number(r.views) || 0, users: Number(r.users) || 0, avgMs: ms(r.avgMs), p95Ms: ms(r.p95Ms) }));
  const byMonthRead = new Map(read.map((m) => [m.month, m]));
  const extra = async (kql: string, apply: (m: PerfMonth, r: Record<string, unknown>) => void) => {
    // Extra figures are optional: a query that fails (a table that isn't there) leaves them out.
    for (const r of await q(kql).catch(() => [] as Record<string, unknown>[])) {
      const month = String(r.month).slice(0, 7);
      const m = byMonthRead.get(month) ?? { month, views: 0, users: 0, avgMs: 0, p95Ms: 0 };
      if (!byMonthRead.has(month)) { byMonthRead.set(month, m); read.push(m); }
      apply(m, r);
    }
  };
  if (src.kind === "bc") await extra(bcSignInKql(day(start)), (m, r) => { m.signIns = Number(r.signIns) || 0; m.signInUsers = Number(r.signInUsers) || 0; });
  if (src.kind === "site") await extra(siteRequestsKql(day(start)), (m, r) => { m.requests = Number(r.requests) || 0; m.failed = Number(r.failed) || 0; });
  read.sort((a, b) => a.month.localeCompare(b.month));
  const latest = read.filter((m) => m.views).at(-1);
  if (latest) {
    const from = `${latest.month}-01`;
    const [y, m] = latest.month.split("-").map(Number) as [number, number];
    const to = day(new Date(Date.UTC(y, m, 1)));
    latest.slowest = (await q(slowestKql(from, to, src.kind))).map(pageRow);
    latest.busiest = (await q(busiestKql(from, to, src.kind)).catch(() => [])).map(pageRow);
    if (src.kind === "dataverse") {
      latest.byApp = (await q(byAppKql(from, to)).catch(() => [])).filter((r) => r.app !== undefined).map((r) => ({ app: String(r.app || "(no app)"), views: Number(r.views) || 0, users: Number(r.users) || 0, avgMs: ms(r.avgMs), p95Ms: ms(r.p95Ms) }));
      latest.byTable = (await q(byTableKql(from, to)).catch(() => [])).filter((r) => r.kind !== undefined).map((r) => ({ table: String(r.tbl ?? ""), kind: (["form", "view"].includes(String(r.kind)) ? r.kind : "other") as TablePerf["kind"], views: Number(r.views) || 0, users: Number(r.users) || 0, avgMs: ms(r.avgMs), p95Ms: ms(r.p95Ms) }));
    }
  }
  const coll = perfCollectionOf(src);
  const kept = new Map((await store.listRecords<PerfMonth>(coll, 100)).map((r) => [r.id, r.data]));
  for (const p of read) {
    if (p.month === current) continue;
    // Keep a finished month, with the details it had already when this read has none.
    const before = kept.get(p.month);
    const keep: PerfMonth = { ...before, ...Object.fromEntries(Object.entries(p).filter(([, v]) => v !== undefined)) } as PerfMonth;
    await store.putRecord(coll, p.month, keep);
    kept.set(p.month, keep);
  }
  const byMonth = new Map([...kept].filter(([m]) => m >= start.toISOString().slice(0, 7)));
  for (const p of read) if (p.month === current) byMonth.set(p.month, p);
  return [...byMonth.values()].sort((a, b) => a.month.localeCompare(b.month));
}

/**
 * Reads every connected Business Central environment and Power Pages site (the last 3 months), so finished
 * months are kept even if nobody opens the page. Returns what couldn't be read, one line each.
 */
export async function keepOtherSources(store: Store, bcEnvironments: string[], deps: AzureDeps & { now?: Date } = {}): Promise<string[]> {
  const errors: string[] = [];
  const all: PerfSource[] = [...bcEnvironments.map((id) => ({ kind: "bc" as const, id })), ...(await perfSites(store)).map((id) => ({ kind: "site" as const, id }))];
  for (const src of all) {
    const appId = await getSourceAppInsights(store, src).catch(() => undefined);
    if (!appId) continue;
    await sourceLoads(store, src, appId, { ...deps, months: 3 }).catch((e: Error) => errors.push(`${src.kind === "bc" ? "Business Central " : ""}${src.id}: ${e.message.split("\n")[0]}`));
  }
  return errors;
}

/** Page loads kept for any source (finished months), oldest first: for reports without reading Azure. */
export async function keptSourceLoads(store: Store, src: PerfSource): Promise<PerfMonth[]> {
  return (await store.listRecords<PerfMonth>(perfCollectionOf(src), 100)).map((r) => r.data).sort((a, b) => a.month.localeCompare(b.month));
}

/** Page loads kept for an environment (finished months), oldest first: for reports without reading Azure. */
export async function keptPageLoads(store: Store, url: string): Promise<PerfMonth[]> {
  return (await store.listRecords<PerfMonth>(perfCollection(url), 100)).map((r) => r.data).sort((a, b) => a.month.localeCompare(b.month));
}

const csv = (rows: unknown[][]) => rows.map((r) => r.map((v) => csvCell(v === undefined || v === null ? "" : String(v))).join(",")).join("\r\n");

/** Usage and performance as tables: sign-ins and page loads by month, the slowest and busiest pages, and (Dataverse) apps and tables. Pure. */
export function usageTables(per: { env: string; signIns: SignInMonth[]; pages: PerfMonth[] }[]): CsvTable[] {
  const latest = (p: { pages: PerfMonth[] }, f: (m: PerfMonth) => unknown[] | undefined) => p.pages.filter((m) => f(m)?.length).at(-1);
  const pageRows = (k: "slowest" | "busiest") => per.flatMap((p) => { const l = latest(p, (m) => m[k]); return (l?.[k] ?? []).map((s) => [p.env, l!.month, s.page, s.table, s.views, s.avgMs, s.p95Ms]); });
  const tables: CsvTable[] = [
    { title: "Sign-ins by month", csv: csv([["Environment", "Month", "People who signed in", "Sign-ins", "Person-days active"], ...per.flatMap((p) => p.signIns.map((m) => [p.env, m.month, m.activeUsers, m.signIns, m.daysActive]))]) },
    { title: "Page load by month", csv: csv([["Environment", "Month", "Pages opened", "People", "Average (ms)", "95% within (ms)", "Sign-ins (Business Central)", "Failed requests (Power Pages)", "Requests (Power Pages)"], ...per.flatMap((p) => p.pages.map((m) => [p.env, m.month, m.views, m.users, m.avgMs, m.p95Ms, m.signIns, m.failed, m.requests]))]) },
    { title: "Slowest pages", csv: csv([["Environment", "Month", "Page", "Table", "Opened", "Average (ms)", "95% within (ms)"], ...pageRows("slowest")]) }
  ];
  const busy = pageRows("busiest");
  if (busy.length) tables.push({ title: "Busiest pages", csv: csv([["Environment", "Month", "Page", "Table", "Opened", "Average (ms)", "95% within (ms)"], ...busy]) });
  const apps = per.flatMap((p) => { const l = latest(p, (m) => m.byApp); return (l?.byApp ?? []).map((a) => [p.env, l!.month, a.app, a.views, a.users, a.avgMs, a.p95Ms]); });
  if (apps.length) tables.push({ title: "By app", csv: csv([["Environment", "Month", "App", "Pages opened", "People", "Average (ms)", "95% within (ms)"], ...apps]) });
  const tbls = per.flatMap((p) => { const l = latest(p, (m) => m.byTable); return (l?.byTable ?? []).map((t) => [p.env, l!.month, t.table, t.kind, t.views, t.users, t.avgMs, t.p95Ms]); });
  if (tbls.length) tables.push({ title: "By table", csv: csv([["Environment", "Month", "Table", "Form or view", "Opened", "People", "Average (ms)", "95% within (ms)"], ...tbls]) });
  return tables;
}

/** Usage and performance as an Excel workbook. */
export function usageWorkbook(per: { env: string; signIns: SignInMonth[]; pages: PerfMonth[] }[]): Buffer {
  return tablesWorkbook(usageTables(per), "Usage and performance");
}
