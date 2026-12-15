import type { Store } from "./store.js";
import type { DiscoverySnapshot, InvComponent } from "./cmdb.js";
import { productsFrom } from "./appsfeatures.js";
import { parseCsv, tablesWorkbook, type CsvTable } from "./sheetexport.js";
import { readXlsx } from "./xlsx.js";
import { csvCell } from "./util.js";

/**
 * Microsoft's release plans (the release planner at releaseplans.microsoft.com) and what in each
 * environment they affect: the Microsoft apps it has, and its own components on the tables or kinds of
 * component a planned feature changes. The plans are imported from the planner's download (Excel or CSV)
 * or fetched from Microsoft; matching only uses what the console already keeps (the latest discovery
 * snapshot), so nothing more is read from the environment.
 */

/** One planned feature. */
export interface ReleasePlanItem {
  id: string;
  product: string;
  feature: string;
  /** Investment area (the planner's grouping within a product). */
  area?: string;
  /** "Users, automatically", "Admins, makers, marketers, or analysts, automatically" or "Users by admins, makers, or analysts". */
  enabledFor: string;
  earlyAccess?: string;
  preview?: string;
  ga?: string;
  /** For example "2026 release wave 1". */
  wave?: string;
  details?: string;
}

/** Where the plans came from and when. */
export interface ReleasePlansMeta {
  importedAt: string;
  source: string;
  count: number;
}

/** Microsoft's release planner data (all release plans, as JSON). Only fetched when you ask. */
export const RELEASE_PLANNER_URL = "https://releaseplans.microsoft.com/en-US/allreleaseplans/";

const COLLECTION = "releaseplans|all";
const META = "releaseplans:meta";

/** A heading made comparable: lower case letters and digits only. */
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
/** The planner's column names (download and JSON alike), by what they hold. */
const COLUMNS: Record<keyof ReleasePlanItem, string[]> = {
  id: ["releaseplanid", "id", "featureid"],
  product: ["productname", "product"],
  feature: ["featurename", "feature", "title"],
  area: ["investmentarea", "area"],
  enabledFor: ["enabledfor"],
  earlyAccess: ["earlyaccessdate", "earlyaccess"],
  preview: ["publicpreviewdate", "previewdate", "publicpreview"],
  ga: ["gadate", "generalavailabilitydate", "generalavailability", "ga"],
  wave: ["gareleasewave", "releasewave", "wave", "publicpreviewreleasewave"],
  details: ["featuredetails", "businessvalue", "description", "details"]
};

const clean = (v: unknown) => String(v ?? "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
/** "TBD", "N/A" and the like are no date. */
const dateText = (v: unknown) => {
  const t = clean(v);
  return !t || /^(tbd|n\/?a|-|none|null)$/i.test(t) ? undefined : t;
};

/** Rows of named values to plan items: the columns are found by name, so their order doesn't matter. Pure. */
export function itemsFromRows(rows: Record<string, unknown>[]): ReleasePlanItem[] {
  const out: ReleasePlanItem[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const byNorm = new Map(Object.entries(row).map(([k, v]) => [norm(k), v]));
    const pick = (k: keyof ReleasePlanItem) => {
      for (const name of COLUMNS[k]) { const v = byNorm.get(norm(name)); if (v !== undefined && clean(v)) return v; }
      return undefined;
    };
    const product = clean(pick("product"));
    const feature = clean(pick("feature"));
    if (!product || !feature) continue;
    const id = clean(pick("id")) || `${norm(product)}|${norm(feature)}`.slice(0, 200);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      id, product, feature, area: clean(pick("area")) || undefined, enabledFor: clean(pick("enabledFor")),
      earlyAccess: dateText(pick("earlyAccess")), preview: dateText(pick("preview")), ga: dateText(pick("ga")),
      wave: clean(pick("wave")) || undefined, details: clean(pick("details")).slice(0, 600) || undefined
    });
  }
  return out;
}

/** A table (heading row first) to rows of named values. */
function rowsOf(table: string[][]): Record<string, unknown>[] {
  const head = table.findIndex((r) => r.some((c) => /feature/i.test(c)) && r.some((c) => /product/i.test(c)));
  if (head < 0) return [];
  const names = table[head]!;
  return table.slice(head + 1).map((r) => Object.fromEntries(names.map((n, i) => [n, r[i] ?? ""])));
}

/**
 * Reads release plans from the planner's download or data: an Excel workbook, a CSV file, or the
 * planner's JSON (`{results: [...]}` or a list). Pure.
 * @throws Error when nothing in it looks like a release plan.
 */
export function parseReleasePlans(file: Buffer, name = ""): ReleasePlanItem[] {
  let rows: Record<string, unknown>[] = [];
  const text = () => file.toString("utf8").replace(/^﻿/, "");
  if (file.subarray(0, 2).toString() === "PK" || /\.xlsx$/i.test(name)) {
    for (const s of readXlsx(file)) { rows = rowsOf(s.rows); if (rows.length) break; }
  } else if (/^\s*[[{]/.test(text())) {
    const j = JSON.parse(text()) as unknown;
    const list = Array.isArray(j) ? j : ((j as { results?: unknown[]; value?: unknown[] }).results ?? (j as { value?: unknown[] }).value ?? []);
    rows = list.filter((r): r is Record<string, unknown> => !!r && typeof r === "object");
  } else {
    rows = rowsOf(parseCsv(text()));
  }
  const items = itemsFromRows(rows);
  if (!items.length) throw new Error("No release plans found in that file. Download them from the release planner (releaseplans.microsoft.com) as Excel or CSV, with the Product name and Feature name columns.");
  return items;
}

/**
 * Fetches every release plan from Microsoft's release planner. Only reads; used on your own machine
 * when you choose Fetch from Microsoft.
 * @throws Error when the planner can't be reached or doesn't answer with release plans.
 */
export async function fetchReleasePlans(fetchImpl: typeof fetch = fetch): Promise<ReleasePlanItem[]> {
  let r: Response;
  try {
    r = await fetchImpl(RELEASE_PLANNER_URL, { method: "GET", headers: { Accept: "application/json" }, signal: AbortSignal.timeout(60_000) });
  } catch (e) {
    throw new Error(`Couldn't reach Microsoft's release planner (${(e as Error).message}). Download the plans as Excel from releaseplans.microsoft.com and import the file instead.`);
  }
  if (!r.ok) throw new Error(`Microsoft's release planner answered ${r.status}. Download the plans as Excel from releaseplans.microsoft.com and import the file instead.`);
  try {
    return parseReleasePlans(Buffer.from(await r.text(), "utf8"), "plans.json");
  } catch {
    throw new Error("Microsoft's release planner didn't answer with release plans. Download them as Excel from releaseplans.microsoft.com and import the file instead.");
  }
}

/** Keeps the plans (replacing the ones before). Each plan is its own record, so none grows too big. */
export async function saveReleasePlans(store: Store, items: ReleasePlanItem[], source: string, now = new Date()): Promise<ReleasePlansMeta> {
  const meta: ReleasePlansMeta = { importedAt: now.toISOString(), source, count: items.length };
  for (const it of items) await store.putRecord(COLLECTION, it.id.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 200), { ...it, importedAt: meta.importedAt });
  await store.putState(META, JSON.stringify(meta));
  return meta;
}

/** The plans kept, and where they came from (none until they're imported). */
export async function loadReleasePlans(store: Store): Promise<{ meta?: ReleasePlansMeta; items: ReleasePlanItem[] }> {
  const raw = await store.getState(META);
  if (!raw) return { items: [] };
  const meta = JSON.parse(raw) as ReleasePlansMeta;
  // Records from an earlier import that aren't in this one are left out.
  const items = (await store.listRecords<ReleasePlanItem & { importedAt: string }>(COLLECTION, 50_000)).map((r) => r.data).filter((d) => d.importedAt === meta.importedAt).map(({ importedAt: _, ...it }) => it);
  return { meta, items };
}

// ------------------------------------------------------------------ dates

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** A planner date ("10/1/2026", "2026-10-01", "Oct 2026", "October 2026") as YYYY-MM-DD; undefined when it isn't one. Pure. */
export function planDate(s?: string): string | undefined {
  if (!s) return undefined;
  const t = s.trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(t);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(t); // the planner is US English: month first
  if (m) return `${m[3]}-${m[1]!.padStart(2, "0")}-${m[2]!.padStart(2, "0")}`;
  m = /^([A-Za-z]{3,})\.?\s+(\d{4})$/.exec(t);
  if (m) { const i = MONTHS.indexOf(m[1]!.slice(0, 3).toLowerCase()); if (i >= 0) return `${m[2]}-${String(i + 1).padStart(2, "0")}-01`; }
  if (/^\d{5}$/.test(t)) return new Date(Date.UTC(1899, 11, 30) + Number(t) * 86_400_000).toISOString().slice(0, 10); // an Excel serial date
  return undefined;
}

/** The next stage of a plan from `today` (early access, preview, then general availability), or its last one. Pure. */
export function nextStage(it: ReleasePlanItem, today: string): { stage: "Early access" | "Preview" | "Generally available"; date: string } | undefined {
  const stages = ([["Early access", it.earlyAccess], ["Preview", it.preview], ["Generally available", it.ga]] as const)
    .map(([stage, d]) => ({ stage, date: planDate(d) })).filter((x): x is { stage: (typeof x)["stage"]; date: string } => !!x.date);
  return stages.find((s) => s.date >= today) ?? stages.at(-1);
}

/** Whether a plan turns on by itself (for users or for admins), without anyone choosing to. */
export const isAutomatic = (it: ReleasePlanItem) => /automatically/i.test(it.enabledFor);

// ------------------------------------------------------------------ matching to an environment

/** The planner's product names for each Microsoft app the console recognises (appsfeatures.ts). */
const PRODUCT_NAMES: Record<string, RegExp> = {
  "Dynamics 365 Sales": /^Dynamics 365 Sales\b|Sales Insights/i,
  "Dynamics 365 Customer Service": /^Dynamics 365 Customer Service\b/i,
  "Dynamics 365 Field Service": /^Dynamics 365 Field Service\b/i,
  "Dynamics 365 Project Operations": /^Dynamics 365 Project Operations\b/i,
  "Project Service Automation": /Project Service Automation|Project Operations/i,
  "Customer Insights - Journeys (Marketing)": /Customer Insights\s*-?\s*Journeys|Dynamics 365 Marketing/i,
  "Customer Insights - Data": /Customer Insights\s*-?\s*Data/i,
  "Omnichannel / Contact Center": /Contact Center|Omnichannel/i,
  "Universal Resource Scheduling": /Universal Resource Scheduling|Field Service/i,
  "Sales Insights": /Sales Insights|Dynamics 365 Sales\b/i,
  "Customer Voice": /Customer Voice/i,
  "Power Pages (portals)": /^(Microsoft )?Power Pages\b/i,
  "Copilot Studio": /Copilot Studio/i
};
/** Products every Dataverse environment uses. */
const PLATFORM = /^(Microsoft )?(Power Apps|Power Automate|Dataverse|Microsoft Dataverse|Power Platform)\b|Power Platform governance|Power Platform administration/i;

/** Microsoft tables people talk about by name, and the words that name them in a plan. */
const TABLE_WORDS: Record<string, string[]> = {
  account: ["account", "accounts"], contact: ["contact", "contacts"], lead: ["lead", "leads"], opportunity: ["opportunity", "opportunities"],
  incident: ["case", "cases"], quote: ["quote", "quotes"], salesorder: ["order", "orders"], invoice: ["invoice", "invoices"],
  msdyn_workorder: ["work order", "work orders"], bookableresourcebooking: ["booking", "bookings"], bookableresource: ["resource", "resources"],
  knowledgearticle: ["knowledge article", "knowledge articles", "knowledge base"], queue: ["queue", "queues"], entitlement: ["entitlement", "entitlements"],
  product: ["product catalog", "products"], email: ["email", "emails"], appointment: ["appointment", "appointments"], activitypointer: ["activity", "activities", "timeline"],
  msdyn_project: ["project", "projects"], msdyn_customerasset: ["customer asset", "customer assets", "asset", "assets"], msdyn_agreement: ["agreement", "agreements"],
  pricelevel: ["price list", "price lists"], competitor: ["competitor", "competitors"], goal: ["goal", "goals"]
};
/** Kinds of component, by type number, and the words that name them in a plan. */
const TYPE_WORDS: { types: number[]; words: RegExp }[] = [
  { types: [60], words: /\bforms?\b|main form|quick (view|create)/i },
  { types: [26], words: /\bviews?\b|\bgrids?\b/i },
  { types: [29], words: /\b(cloud )?flows?\b|workflows?|business process flows?/i },
  { types: [92, 90, 91], words: /plug-?ins?\b/i },
  { types: [80], words: /model-driven apps?|app designer/i },
  { types: [61, 66], words: /web resources?|\bjavascript\b|\bpcf\b|code components?/i },
  { types: [59], words: /\bcharts?\b|\bdashboards?\b/i },
  { types: [300], words: /canvas apps?/i }
];

const hasWord = (text: string, w: string) => new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(text);

/** The Microsoft apps a discovery snapshot shows installed (by the names appsfeatures.ts uses). Pure. */
export function snapshotProducts(snap: Pick<DiscoverySnapshot, "solutions">): string[] {
  return productsFrom(snap.solutions.map((s) => ({ id: s.id, uniqueName: s.uniqueName, friendlyName: s.name, version: s.version, isManaged: s.managed, publisher: { uniqueName: s.publisher, friendlyName: s.publisherName, prefix: "" } }))).map((p) => p.name);
}

/** One planned feature that affects an environment, and why. */
export interface ReleaseImpact {
  item: ReleasePlanItem;
  /** Why it's listed: the product it's in, and what of yours it touches. */
  because: string;
  automatic: boolean;
  next?: { stage: string; date: string };
  /** Your components on the tables or of the kinds the feature changes (up to 10). */
  components: { type: string; name: string; table?: string; solutions: string }[];
  more: number;
}

/**
 * The planned features that affect an environment: in a product it has (a Microsoft app recognised in its
 * solutions, or the platform every environment uses), from `today` on, with its own components on the
 * tables (or of the kinds) each feature names. Automatic ones first, then soonest. Pure.
 */
export function releaseImpact(items: ReleasePlanItem[], snap: Pick<DiscoverySnapshot, "solutions" | "components" | "dataModel">, today: string, o: { products?: string[]; horizonDays?: number } = {}): ReleaseImpact[] {
  const products = o.products ?? snapshotProducts(snap);
  const productRes = products.map((p) => ({ name: p, re: PRODUCT_NAMES[p] ?? new RegExp(`^${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i") }));
  const until = new Date(Date.parse(`${today}T00:00:00Z`) + (o.horizonDays ?? 365) * 86_400_000).toISOString().slice(0, 10);
  // Table words: Microsoft's tables people name, and the custom tables by their display names.
  const tableWords = new Map<string, string[]>(Object.entries(TABLE_WORDS));
  for (const t of snap.dataModel?.tables ?? []) if (t.name && t.name.length > 3 && !tableWords.has(t.table)) tableWords.set(t.table, [t.name.toLowerCase()]);
  const mine = snap.components.filter((c) => !c.solutions.every((s) => /^msdyn|^msdynce|^mscrm/i.test(s)));
  const out: ReleaseImpact[] = [];
  for (const it of items) {
    const product = productRes.find((p) => p.re.test(it.product))?.name ?? (PLATFORM.test(it.product) ? "the platform" : undefined);
    if (!product) continue;
    const next = nextStage(it, today);
    if (next && (next.date < today || next.date > until)) continue;
    const text = `${it.feature} ${it.area ?? ""}`;
    const tables = [...tableWords].filter(([, words]) => words.some((w) => hasWord(text, w))).map(([t]) => t);
    const kinds = TYPE_WORDS.filter((k) => k.words.test(text)).flatMap((k) => k.types);
    let hits: InvComponent[] = [];
    if (tables.length) hits = mine.filter((c) => c.table && tables.includes(c.table) && (!kinds.length || kinds.includes(c.type)));
    else if (kinds.length) hits = mine.filter((c) => kinds.includes(c.type));
    const because = [product === "the platform" ? `${it.product} (every environment)` : `${product} is installed`,
      hits.length ? `${hits.length} of your components ${tables.length ? `on ${tables.join(", ")}` : "of this kind"}` : ""].filter(Boolean).join("; ");
    out.push({
      item: it, because, automatic: isAutomatic(it), next,
      components: hits.slice(0, 10).map((c) => ({ type: c.typeName, name: c.name, table: c.table, solutions: c.solutions.join(", ") })),
      more: Math.max(0, hits.length - 10)
    });
  }
  const rank = (x: ReleaseImpact) => (x.automatic ? 0 : 1) * 2 + (x.components.length ? 0 : 1);
  return out.sort((a, b) => rank(a) - rank(b) || (a.next?.date ?? "9999").localeCompare(b.next?.date ?? "9999") || a.item.product.localeCompare(b.item.product));
}

const csv = (rows: unknown[][]) => rows.map((r) => r.map((v) => csvCell(v === undefined || v === null ? "" : String(v))).join(",")).join("\r\n");

/** Each environment's affecting plans as tables, for Excel. Pure. */
export function impactTables(per: { env: string; impacts: ReleaseImpact[] }[]): CsvTable[] {
  return per.map((p) => ({
    title: p.env.slice(0, 31), subtitle: "Coming in Microsoft's release plans that affects this environment",
    csv: csv([["Product", "Feature", "Turns on", "Next", "Date", "Wave", "Why it's listed", "Your components"],
      ...p.impacts.map((i) => [i.item.product, i.item.feature, i.automatic ? "Automatically" : "When someone turns it on", i.next?.stage, i.next?.date, i.item.wave, i.because,
        i.components.map((c) => `${c.type}: ${c.name}`).join("; ") + (i.more ? `; and ${i.more} more` : "")])])
  }));
}

/** Each environment's affecting plans as an Excel workbook. */
export function impactWorkbook(per: { env: string; impacts: ReleaseImpact[] }[]): Buffer {
  return tablesWorkbook(impactTables(per), "Release wave impact");
}
