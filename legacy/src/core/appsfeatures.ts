import type { DataverseClient } from "./dataverse.js";
import { csvCell } from "./util.js";
import { compareVersions, isMicrosoftPublisher, listSolutions, type Solution } from "./solutions.js";

/**
 * Apps & features: which Microsoft (Dynamics 365 and Power Platform) apps are installed in an environment, with
 * their versions, the model-driven apps people can open, and which product features and settings are switched
 * on, so environments can be compared side by side. Reads only.
 *
 * Sources: installed solutions (Microsoft's apps are recognised by their anchor solutions), appmodules, the
 * organization row (every on/off column, labelled from its metadata) and the OrgDbOrgSettings it holds.
 *
 * Where it's used: GET /api/appsfeatures (routes/appsfeatures.ts) and the Apps & features page.
 */

/** A Microsoft app found in the environment, from the solution that installs it. */
export interface Product { name: string; version: string; solution: string; installedOn?: string }

/** One product feature or setting and its value in one environment. */
export interface Feature {
  /** organization column, or "orgdb:<Name>" for an OrgDbOrgSettings entry. */
  key: string;
  label: string;
  group: string;
  value: boolean | number | string | null;
  description?: string;
}

export interface AppsFeatures {
  env: string;
  url: string;
  products: Product[];
  /** Model-driven apps (appmodules). */
  apps: { name: string; uniqueName: string; managed: boolean; publishedOn?: string }[];
  /** How many Microsoft solutions are installed (the products are recognised from these). */
  microsoftSolutions: number;
  features: Feature[];
  errors: string[];
}

type Row = Record<string, unknown>;

/** Microsoft apps, recognised by the unique name of a solution they install. The newest matching version wins. */
export const PRODUCTS: { name: string; match: RegExp }[] = [
  { name: "Dynamics 365 Sales", match: /^(msdynce_Sales|Sales)$/i },
  { name: "Dynamics 365 Customer Service", match: /^(msdynce_Service|msdyn_CustomerService|CustomerService)$/i },
  { name: "Dynamics 365 Field Service", match: /^(FieldService|msdyn_FieldService)$/i },
  { name: "Dynamics 365 Project Operations", match: /^(ProjectOperations|msdyn_ProjectOperations\w*)$/i },
  { name: "Project Service Automation", match: /^(ProjectService|msdyn_ProjectService)$/i },
  { name: "Customer Insights - Journeys (Marketing)", match: /^(msdynmkt_\w+|msdyncrm_Marketing\w*|MarketingSolution)$/i },
  { name: "Customer Insights - Data", match: /^msdynci_\w+$/i },
  { name: "Omnichannel / Contact Center", match: /^(msdyn_Omnichannel\w*|Omnichannel\w*)$/i },
  { name: "Universal Resource Scheduling", match: /^(msdyn_UniversalResourceScheduling|Scheduling)$/i },
  { name: "Resource Scheduling Optimization", match: /^(msdyn_RSO\w*|ResourceSchedulingOptimization)$/i },
  { name: "Connected Field Service", match: /^(msdyn_IoT\w*|ConnectedFieldService\w*)$/i },
  { name: "Sales Insights", match: /^(msdyn_SalesInsights\w*|SalesInsights\w*)$/i },
  { name: "Customer Voice", match: /^(MicrosoftFormsPro\w*|msfp_\w+)$/i },
  { name: "Power Pages (portals)", match: /^(MicrosoftPortalBase|PowerPagesCore\w*|mspp_\w+)$/i },
  { name: "Copilot Studio", match: /^(msdyn_PowerVirtualAgents\w*|PowerVirtualAgents\w*)$/i },
  { name: "Dual-write (Finance and Operations)", match: /^(Dynamics365DualWrite\w*|msdyn_DualWrite\w*|DualWrite\w*)$/i },
  { name: "Microsoft Teams integration", match: /^msdyn_Teams\w*$/i },
  { name: "Guides / Remote Assist", match: /^(msmrw_\w+|msdyn_Guides\w*)$/i },
  { name: "CoE Starter Kit", match: /^CenterofExcellence\w*$/i }
];

/** The apps recognised in a list of installed solutions. Pure. */
export function productsFrom(solutions: Solution[]): Product[] {
  const out: Product[] = [];
  for (const p of PRODUCTS) {
    const hits = solutions.filter((s) => p.match.test(s.uniqueName)).sort((a, b) => compareVersions(b.version, a.version));
    const top = hits[0];
    if (top) out.push({ name: p.name, version: top.version, solution: top.uniqueName, installedOn: top.installedOn });
  }
  return out;
}

/** The group a setting belongs to, from its column name. */
export function groupOf(key: string): string {
  const k = key.toLowerCase();
  if (/audit|tracelog|plugintrace/.test(k)) return "Auditing and logging";
  if (/search|quickfind|relevance/.test(k)) return "Search";
  if (/session|inactivity|ipbased|firewall|cookie|tds|blockedattach|password|security|externalparty|guest/.test(k)) return "Security and sign-in";
  if (/copilot|aibuilder|insight|assist|predict|suggest|genai|naturallanguage|smartmatch|autocapture|aipromp/.test(k)) return "Copilot and AI";
  if (/email|mailbox|outlook|exchange|appointment|tracking|mail/.test(k)) return "Email and Outlook";
  if (/mobile|offline/.test(k)) return "Mobile and offline";
  if (/sharepoint|onedrive|teams|yammer|presence|onenote|document|collab/.test(k)) return "Collaboration";
  if (/duplicate|autosave|richtext|export|upload|bulk|import/.test(k)) return "Data and forms";
  return "Other";
}

/** Sorts groups by name, with "Other" and the advanced settings last. */
export function groupOrder(a: string, b: string): number {
  const rank = (g: string) => (g.startsWith("Advanced") ? 2 : g === "Other" ? 1 : 0);
  return rank(a) - rank(b) || a.localeCompare(b);
}

/** OrgDbOrgSettings entries, as name → value. */
export function parseOrgDb(xml: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of xml.matchAll(/<(\w+)>([^<]*)<\/\1>/g)) if (m[1] !== "OrgSettings") out[m[1]!] = m[2]!.trim();
  return out;
}

/** A few values (not on/off) worth showing alongside the switches. */
const VALUES: Record<string, string> = {
  auditretentionperiodv2: "Audit log kept for (days)",
  plugintracelogsetting: "Plug-in trace log",
  maxuploadfilesize: "Largest attachment (bytes)",
  maxrecordsforexporttoexcel: "Most rows exported to Excel",
  sessiontimeoutinmins: "Session time-out (minutes)",
  inactivitytimeoutinmins: "Inactivity time-out (minutes)"
};

const label = (m: Row | undefined, key: string) => {
  const d = (m?.DisplayName as { UserLocalizedLabel?: { Label?: string } } | undefined)?.UserLocalizedLabel?.Label;
  return d || key;
};

/** The organization row's on/off columns (labelled from metadata), a few values, and OrgDbOrgSettings. */
async function readFeatures(client: DataverseClient, errors: string[]): Promise<Feature[]> {
  const [orgRes, metaRes] = await Promise.allSettled([
    client.get<{ value: Row[] }>("organizations"),
    client.getAll<Row>("EntityDefinitions(LogicalName='organization')/Attributes/Microsoft.Dynamics.CRM.BooleanAttributeMetadata?$select=LogicalName,DisplayName,Description")
  ]);
  if (orgRes.status === "rejected") {
    errors.push(`Settings couldn't be read: ${String((orgRes.reason as Error).message).split("\n")[0]}`);
    return [];
  }
  const org = orgRes.value.value[0] ?? {};
  const meta = metaRes.status === "fulfilled" ? new Map(metaRes.value.map((m) => [String(m.LogicalName), m])) : new Map<string, Row>();
  const out: Feature[] = [];
  for (const [key, v] of Object.entries(org)) {
    if (typeof v !== "boolean" || key.includes("@")) continue;
    const m = meta.get(key);
    // Without metadata, keep only the columns that read like a feature switch.
    if (!m && !/^(is|enable|allow)/.test(key)) continue;
    const desc = (m?.Description as { UserLocalizedLabel?: { Label?: string } } | undefined)?.UserLocalizedLabel?.Label;
    out.push({ key, label: label(m, key), group: groupOf(key), value: v, description: desc || undefined });
  }
  for (const [key, name] of Object.entries(VALUES)) {
    if (!(key in org)) continue;
    const shown = org[`${key}@OData.Community.Display.V1.FormattedValue`] ?? org[key];
    out.push({ key, label: name, group: groupOf(key), value: shown === undefined || shown === null ? null : (shown as string | number) });
  }
  for (const [name, v] of Object.entries(parseOrgDb(String(org.orgdborgsettings ?? "")))) {
    const value = /^(true|false)$/i.test(v) ? v.toLowerCase() === "true" : v;
    out.push({ key: `orgdb:${name}`, label: name.replace(/([a-z])([A-Z])/g, "$1 $2"), group: "Advanced (OrgDBOrgSettings)", value });
  }
  return out.sort((a, b) => groupOrder(a.group, b.group) || a.label.localeCompare(b.label));
}

/**
 * One environment's apps and features. Each part is read on its own, so one failing (for example, no access
 * to appmodules) leaves the others and adds a line to `errors`. Reads only.
 *
 * Called by: GET /api/appsfeatures.
 */
export async function appsAndFeatures(client: DataverseClient, env: { name: string; url: string }): Promise<AppsFeatures> {
  const out: AppsFeatures = { env: env.name, url: env.url, products: [], apps: [], microsoftSolutions: 0, features: [], errors: [] };
  const first = (e: unknown) => String((e as Error).message).split("\n")[0];
  const [sols, apps, features] = await Promise.allSettled([
    listSolutions(client),
    client.getAll<Row>("appmodules?$select=name,uniquename,ismanaged,publishedon&$orderby=name"),
    readFeatures(client, out.errors)
  ]);
  if (sols.status === "fulfilled") {
    const ms = sols.value.filter((s) => isMicrosoftPublisher(s.publisher));
    out.microsoftSolutions = ms.length;
    out.products = productsFrom(ms.length ? ms : sols.value);
  } else out.errors.push(`Solutions couldn't be read: ${first(sols.reason)}`);
  if (apps.status === "fulfilled") {
    out.apps = apps.value.map((a) => ({ name: String(a.name ?? a.uniquename), uniqueName: String(a.uniquename ?? ""), managed: a.ismanaged === true, publishedOn: a.publishedon ? String(a.publishedon) : undefined }));
  } else out.errors.push(`Model-driven apps couldn't be read: ${first(apps.reason)}`);
  if (features.status === "fulfilled") out.features = features.value;
  else out.errors.push(`Settings couldn't be read: ${first(features.reason)}`);
  return out;
}

const show = (v: Feature["value"] | undefined) => (v === undefined ? "" : v === true ? "On" : v === false ? "Off" : v === null ? "" : String(v));

/** Apps and features across environments as CSV: one row per app or setting, one column per environment. */
export function appsFeaturesCsv(reports: AppsFeatures[]): string {
  const head = ["Section", "Group", "Name", "Setting", ...reports.map((r) => r.env)];
  const rows: string[][] = [];
  const productNames = [...new Set(reports.flatMap((r) => r.products.map((p) => p.name)))].sort();
  for (const n of productNames) rows.push(["Microsoft apps", "", n, "", ...reports.map((r) => r.products.find((p) => p.name === n)?.version ?? "Not installed")]);
  const appNames = [...new Set(reports.flatMap((r) => r.apps.map((a) => a.uniqueName)))].sort();
  for (const u of appNames) {
    const any = reports.flatMap((r) => r.apps).find((a) => a.uniqueName === u)!;
    rows.push(["Model-driven apps", "", any.name, u, ...reports.map((r) => (r.apps.some((a) => a.uniqueName === u) ? "Yes" : "No"))]);
  }
  const keys = new Map<string, Feature>();
  for (const r of reports) for (const f of r.features) if (!keys.has(f.key)) keys.set(f.key, f);
  for (const f of [...keys.values()].sort((a, b) => groupOrder(a.group, b.group) || a.label.localeCompare(b.label))) {
    rows.push(["Features and settings", f.group, f.label, f.key, ...reports.map((r) => show(r.features.find((x) => x.key === f.key)?.value))]);
  }
  return [head, ...rows].map((r) => r.map((c) => csvCell(c)).join(",")).join("\r\n");
}
