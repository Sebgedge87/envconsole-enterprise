/**
 * Deprecated client script: every custom JavaScript web resource scanned for deprecated or removed
 * client API, listed by file and line with the replacement, and the forms that load each file.
 * Reads only. The health check reports the main ones (Xrm.Page, getServerUrl, the 2011 endpoints) as
 * findings; this page has the detail.
 */
import { MS_PREFIX } from "../../../legacy/src/core/firstparty.js";
import { DATAVERSE, dataverseReader } from "../../../connectors/dataverse/index.js";
import type { Reader } from "../../../platform/connect/contract.js";
import { tablesWorkbook } from "../../../platform/documents/tableexport.js";
import { HttpError, type RouteHandler } from "../../../platform/http/server.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";

const F = "clientscript";
/** Most custom scripts read. */
export const MAX_SCRIPTS = 400;

/** The module's manifest. */
export const CLIENTSCRIPT_MANIFEST: ModuleManifest = {
  id: "clientscript",
  version: "1.0.0",
  name: "Deprecated client script",
  dependsOn: [],
  permissions: [{ id: "clientscript.read", name: "Scan scripts for deprecated client API", description: "Read custom JavaScript web resources and form libraries to find deprecated client API. Reads only." }],
  features: [{ id: F, name: "Deprecated client script", plan: "essentials", useCases: ["clientscript"] }],
  routes: [{ method: "GET", path: "/api/clientscript/scan", permission: "clientscript.read", feature: F }],
  pages: [{ route: "#/clientscript", title: "Deprecated client script", group: "Apps & automation", permission: "clientscript.read", feature: F }],
  jobs: [],
  reports: [{ id: "clientscript.scan", name: "Deprecated client script", audience: "internal", formats: ["xlsx"], feature: F, description: "Deprecated client API in custom scripts, by file and line, with the replacement.", page: "#/clientscript", route: "/api/clientscript/scan", ask: { environment: "environment" } }],
  mcpTools: [],
  useCases: ["clientscript"]
};

/** One deprecated call and what replaces it. */
export interface DeprecatedApi { id: string; name: string; pattern: RegExp; replacement: string; removed?: boolean }

/** The deprecated client API looked for, from Microsoft's client API deprecation list. */
export const DEPRECATED: DeprecatedApi[] = [
  { id: "xrm-page", name: "Xrm.Page", pattern: /\bXrm\.Page\b/, replacement: "The form context: executionContext.getFormContext()." },
  { id: "parent-xrm", name: "parent.Xrm", pattern: /\b(?:parent|window\.parent|top)\.Xrm\b/, replacement: "Pass the form context to the web resource with getContentWindow(), or use Xrm from the page itself." },
  { id: "server-url", name: "getServerUrl", pattern: /\bgetServerUrl\s*\(/, replacement: "Xrm.Utility.getGlobalContext().getClientUrl().", removed: true },
  { id: "alert-dialog", name: "Xrm.Utility.alertDialog", pattern: /\bXrm\.Utility\.alertDialog\b/, replacement: "Xrm.Navigation.openAlertDialog." },
  { id: "confirm-dialog", name: "Xrm.Utility.confirmDialog", pattern: /\bXrm\.Utility\.confirmDialog\b/, replacement: "Xrm.Navigation.openConfirmDialog." },
  { id: "open-entity-form", name: "Xrm.Utility.openEntityForm", pattern: /\bXrm\.Utility\.openEntityForm\b/, replacement: "Xrm.Navigation.openForm." },
  { id: "open-quick-create", name: "Xrm.Utility.openQuickCreate", pattern: /\bXrm\.Utility\.openQuickCreate\b/, replacement: "Xrm.Navigation.openForm with useQuickCreateForm." },
  { id: "open-web-resource", name: "Xrm.Utility.openWebResource", pattern: /\bXrm\.Utility\.openWebResource\b/, replacement: "Xrm.Navigation.openWebResource." },
  { id: "is-activity-type", name: "Xrm.Utility.isActivityType", pattern: /\bXrm\.Utility\.isActivityType\b/, replacement: "Xrm.Utility.getEntityMetadata (IsActivity)." },
  { id: "mobile-offline", name: "Xrm.Mobile.offline", pattern: /\bXrm\.Mobile\.offline\b/, replacement: "Xrm.WebApi.offline." },
  { id: "user-roles", name: "getUserRoles", pattern: /\.getUserRoles\s*\(/, replacement: "Xrm.Utility.getGlobalContext().userSettings.roles." },
  { id: "user-id", name: "getUserId, getUserName, getUserLcid", pattern: /\.getUser(?:Id|Name|Lcid)\s*\(/, replacement: "Xrm.Utility.getGlobalContext().userSettings (userId, userName, languageId)." },
  { id: "org-settings", name: "getOrgLcid, getOrgUniqueName", pattern: /\.getOrg(?:Lcid|UniqueName)\s*\(/, replacement: "Xrm.Utility.getGlobalContext().organizationSettings (languageId, uniqueName)." },
  { id: "query-string", name: "getQueryStringParameters", pattern: /\.getQueryStringParameters\s*\(/, replacement: "Xrm.Utility.getPageContext(), or the form context." },
  { id: "time-zone", name: "getTimeZoneOffsetMinutes on the context", pattern: /context\(\)\.getTimeZoneOffsetMinutes|\.context\.getTimeZoneOffsetMinutes/, replacement: "userSettings.getTimeZoneOffsetMinutes()." },
  { id: "current-theme", name: "getCurrentTheme", pattern: /\.getCurrentTheme\s*\(/, replacement: "None: themes don't apply in Unified Interface. Remove the call." },
  { id: "key-press", name: "addOnKeyPress, removeOnKeyPress, fireOnKeyPress", pattern: /\.(?:add|remove|fire)OnKeyPress\s*\(/, replacement: "None. Use the control's OnChange event instead." },
  { id: "client-global-context", name: "ClientGlobalContext.js.aspx", pattern: /ClientGlobalContext\.js\.aspx/i, replacement: "Xrm.Utility.getGlobalContext(), or the parent form's Xrm passed with getContentWindow()." },
  { id: "odata-2011", name: "OrganizationData.svc (2011 OData endpoint)", pattern: /OrganizationData\.svc/i, replacement: "The Web API or Xrm.WebApi.", removed: true },
  { id: "soap-2011", name: "XRMServices/2011 (SOAP endpoint from script)", pattern: /XRMServices\/2011/i, replacement: "The Web API or Xrm.WebApi.", removed: true },
  { id: "crm-form", name: "crmForm (CRM 4.0)", pattern: /\bcrmForm\./, replacement: "The form context: executionContext.getFormContext().", removed: true },
  { id: "show-modal", name: "showModalDialog", pattern: /\bshowModalDialog\s*\(/, replacement: "Xrm.Navigation.navigateTo with target 2 (a dialog).", removed: true }
];

/** The code with comments blanked out, keeping line numbers. Strings are left as they are. Pure. */
export function blankComments(code: string): string {
  let out = "";
  let quote = "";
  for (let i = 0; i < code.length; i++) {
    const ch = code[i]!, next = code[i + 1];
    if (quote) {
      out += ch;
      if (ch === "\\") { out += next ?? ""; i++; } else if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") { quote = ch; out += ch; continue; }
    if (ch === "/" && next === "*") {
      const end = code.indexOf("*/", i + 2);
      const stop = end < 0 ? code.length : end + 2;
      out += code.slice(i, stop).replace(/[^\n]/g, " ");
      i = stop - 1;
      continue;
    }
    if (ch === "/" && next === "/") {
      const end = code.indexOf("\n", i);
      const stop = end < 0 ? code.length : end;
      out += " ".repeat(stop - i);
      i = stop - 1;
      continue;
    }
    out += ch;
  }
  return out;
}

/** One place a deprecated call is used. */
export interface Hit { file: string; line: number; api: string; replacement: string; removed: boolean; code: string }

/** Every deprecated call in one script, by line. Pure. */
export function scanScript(file: string, code: string): Hit[] {
  const lines = blankComments(code).split("\n");
  const raw = code.split("\n");
  const hits: Hit[] = [];
  lines.forEach((text, i) => {
    for (const d of DEPRECATED) if (d.pattern.test(text)) hits.push({ file, line: i + 1, api: d.name, replacement: d.replacement, removed: !!d.removed, code: (raw[i] ?? "").trim().slice(0, 200) });
  });
  return hits;
}

/** Which forms load each script, from the forms' libraries. Pure. */
export function formsByScript(forms: { name?: string; objecttypecode?: string; formxml?: string }[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const f of forms) {
    for (const m of (f.formxml ?? "").matchAll(/<Library\b[^>]*\bname="([^"]+)"/g)) {
      const list = out.get(m[1]!) ?? [];
      const label = `${f.objecttypecode ?? ""}: ${f.name ?? ""}`;
      if (!list.includes(label)) list.push(label);
      out.set(m[1]!, list);
    }
  }
  return out;
}

const mapLimit = async <T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> => {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]!); }
  }));
  return out;
};

/** Scans the environment's custom scripts. Reads only. */
export async function scanEnvironment(dv: Reader): Promise<{ scripts: number; scanned: number; files: { name: string; hits: number; removed: number; forms: string[] }[]; hits: Hit[]; unused: string[] }> {
  const all = await dv.all<{ webresourceid: string; name: string }>("webresourceset?$select=webresourceid,name&$filter=webresourcetype eq 3", 10000);
  const custom = all.filter((w) => !MS_PREFIX.test(w.name) && /^[a-z0-9]+_/i.test(w.name));
  const take = custom.slice(0, MAX_SCRIPTS);
  const [texts, forms] = await Promise.all([
    mapLimit(take, 6, async (w) => {
      const r = await dv.get<{ content?: string | null }>(`webresourceset(${w.webresourceid})?$select=content`).catch(() => ({ content: null }));
      return { name: w.name, text: r.content ? Buffer.from(r.content, "base64").toString("utf8") : "" };
    }),
    dv.all<{ name?: string; objecttypecode?: string; formxml?: string }>("systemforms?$select=name,objecttypecode,formxml&$filter=type eq 2 or type eq 7 or type eq 6", 5000).catch(() => [])
  ]);
  const used = formsByScript(forms);
  const hits = texts.flatMap((t) => scanScript(t.name, t.text));
  const files = take.map((w) => {
    const mine = hits.filter((h) => h.file === w.name);
    return { name: w.name, hits: mine.length, removed: mine.filter((h) => h.removed).length, forms: used.get(w.name) ?? [] };
  }).filter((f) => f.hits).sort((a, b) => b.removed - a.removed || b.hits - a.hits || a.name.localeCompare(b.name));
  const unused = take.map((w) => w.name).filter((n) => !used.has(n) && /\.js$/i.test(n));
  return { scripts: custom.length, scanned: take.length, files, hits, unused };
}

/** The module's route handlers. */
export const CLIENTSCRIPT_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/clientscript/scan": async (c) => {
    const env = await c.environment(c.query.get("environment"));
    if (env.kind !== "dataverse") throw new HttpError(400, "Client script is in Dataverse environments.");
    const r = await scanEnvironment(dataverseReader(env.address, (await c.systems()).use(DATAVERSE)));
    if (c.query.get("format") === "xlsx") {
      const file = tablesWorkbook(`Deprecated client script · ${env.name}`, [
        { sheet: "Files", title: "Scripts with deprecated calls", columns: ["Script", "Deprecated calls", "Removed calls", "Forms that load it"], rows: r.files.map((f) => [f.name, f.hits, f.removed, f.forms.join("; ")]) },
        { sheet: "Calls", title: "Every deprecated call", columns: ["Script", "Line", "Call", "Removed", "Use instead", "Code"], rows: r.hits.map((h) => [h.file, h.line, h.api, h.removed ? "Yes" : "No", h.replacement, h.code]) }
      ]);
      return { file, type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", name: `deprecated-client-script-${env.id}.xlsx` };
    }
    return { environment: { id: env.id, name: env.name }, maxScripts: MAX_SCRIPTS, ...r };
  }
};
