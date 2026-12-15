import type { DataverseClient } from "./dataverse.js";
import type { Evidence, Finding, Rag } from "./health.js";
import { endpointsIn, secretsIn, type MoreCheck, type MoreLoader } from "./healthmore.js";
import { csvCell, mapLimit } from "./util.js";

/**
 * Power Pages (portal) sites in an environment: their site settings, web roles, table permissions, web
 * templates and pages, from either data model (enhanced: powerpagesite / powerpagecomponent; standard:
 * adx_website and the adx_ tables). Security checks on them, and two environments' sites compared.
 * Everything here only reads.
 */

type Row = Record<string, unknown>;

/** A table permission, in either data model. */
export interface TablePermission {
  name: string;
  table: string;
  /** Global, Contact, Account, Parental, Self or the number when unknown. */
  scope: string;
  read: boolean;
  write: boolean;
  create: boolean;
  delete: boolean;
  append: boolean;
  appendTo: boolean;
  /** The names of the web roles it's given to. */
  roles: string[];
}

/** A web role, and whether it's the role for everyone signed out or signed in. */
export interface WebRole {
  id: string;
  name: string;
  anonymous: boolean;
  authenticated: boolean;
  /** How many contacts hold it (undefined when it couldn't be read). */
  holders?: number;
}

/** Code the site runs: web templates (Liquid and HTML), page scripts and HTML content snippets. */
export interface CodeItem {
  kind: "Web template" | "Page script" | "Content snippet";
  name: string;
  text: string;
}

/** A site component and when it was last changed, and by whom. */
export interface ComponentChange {
  kind: string;
  name: string;
  on: string;
  by?: string;
}

/** One Power Pages site, the same shape for both data models. */
export interface PowerPagesSite {
  id: string;
  name: string;
  model: "enhanced" | "standard";
  modifiedOn?: string;
  settings: Record<string, string>;
  roles: WebRole[];
  permissions: TablePermission[];
  templates: string[];
  pages: string[];
  code: CodeItem[];
  changes: ComponentChange[];
}

/** An environment's sites, and what couldn't be read. */
export interface PowerPagesReport {
  env: string;
  url: string;
  sites: PowerPagesSite[];
  errors: string[];
}

/** adx_scope values. */
export const SCOPES: Record<number, string> = { 756150000: "Global", 756150001: "Contact", 756150002: "Account", 756150003: "Parental", 756150004: "Self" };
/** powerpagecomponenttype values this reads. */
const TYPE = { page: 2, snippet: 7, template: 8, setting: 9, role: 11, permission: 18 } as const;
const KIND: Record<number, string> = { 2: "Web page", 7: "Content snippet", 8: "Web template", 9: "Site setting", 11: "Web role", 18: "Table permission" };
const FMT = "@OData.Community.Display.V1.FormattedValue";
/** When a row was changed and by whom, when the row says. */
const changeOf = (kind: string, name: string, r: Row): ComponentChange[] => (r.modifiedon ? [{ kind, name, on: str(r.modifiedon), by: r[`_modifiedby_value${FMT}`] ? str(r[`_modifiedby_value${FMT}`]) : undefined }] : []);

const str = (v: unknown) => (v === undefined || v === null ? "" : String(v));
const yes = (v: unknown) => v === true || v === 1 || v === "true" || v === "True";
const scopeName = (v: unknown) => SCOPES[Number(v)] ?? str(v);
const byName = (a: string, b: string) => a.localeCompare(b);
/** The JSON in a powerpagecomponent's content column, or an empty object. */
function content(r: Row): Row {
  try {
    const c = JSON.parse(str(r.content) || "{}");
    return c && typeof c === "object" ? (c as Row) : {};
  } catch {
    return {};
  }
}
/** A 404 (the table isn't in this environment) means "not this data model", not an error. */
const missing = (e: unknown) => (e as { status?: number }).status === 404 || /\b404\b|Resource not found|does not exist/i.test(String((e as Error)?.message));
const first = (e: unknown) => String((e as Error)?.message ?? e).split("\n")[0];

/**
 * A site in the enhanced data model, from its powerpagesite row and its components. Pure.
 *
 * Called by: readEnhanced, and the tests.
 */
export function enhancedSite(site: Row, components: Row[], holders: Map<string, number> = new Map()): PowerPagesSite {
  const of = (t: number) => components.filter((c) => Number(c.powerpagecomponenttype) === t);
  const roles: WebRole[] = of(TYPE.role).map((r) => {
    const c = content(r);
    const id = str(r.powerpagecomponentid);
    return { id, name: str(r.name), anonymous: yes(c.adx_anonymoususersrole ?? c.anonymoususersrole), authenticated: yes(c.adx_authenticatedusersrole ?? c.authenticatedusersrole), ...(holders.has(id) ? { holders: holders.get(id) } : {}) };
  });
  const roleName = new Map(roles.map((r) => [r.id, r.name]));
  const settings: Record<string, string> = {};
  for (const s of of(TYPE.setting)) {
    const c = content(s);
    settings[str(s.name)] = str(c.adx_value ?? c.value ?? "");
  }
  return {
    id: str(site.powerpagesiteid),
    name: str(site.name),
    model: "enhanced",
    modifiedOn: site.modifiedon ? str(site.modifiedon) : undefined,
    settings,
    roles: roles.sort((a, b) => byName(a.name, b.name)),
    permissions: of(TYPE.permission)
      .map((p) => {
        const c = content(p);
        const ids = (c.adx_entitypermission_webrole ?? c.webroles ?? []) as unknown;
        return {
          name: str(p.name),
          table: str(c.adx_entitylogicalname ?? c.entitylogicalname),
          scope: scopeName(c.adx_scope ?? c.scope),
          read: yes(c.adx_read), write: yes(c.adx_write), create: yes(c.adx_create), delete: yes(c.adx_delete), append: yes(c.adx_append), appendTo: yes(c.adx_appendto),
          roles: (Array.isArray(ids) ? ids : []).map((id) => roleName.get(str(id)) ?? str(id)).sort(byName)
        };
      })
      .sort((a, b) => byName(a.name, b.name)),
    templates: of(TYPE.template).map((t) => str(t.name)).sort(byName),
    pages: [...new Set(of(TYPE.page).map((t) => str(t.name)))].sort(byName),
    code: [
      ...of(TYPE.template).map((t) => ({ kind: "Web template" as const, name: str(t.name), text: str(content(t).adx_source ?? content(t).source) })),
      ...of(TYPE.page).map((t) => ({ kind: "Page script" as const, name: str(t.name), text: str(content(t).adx_customjavascript ?? content(t).customjavascript) })),
      ...of(TYPE.snippet).map((t) => ({ kind: "Content snippet" as const, name: str(t.name), text: str(content(t).adx_value ?? content(t).value) }))
    ].filter((c) => c.text.trim()),
    changes: components.flatMap((c) => changeOf(KIND[Number(c.powerpagecomponenttype)] ?? "Component", str(c.name), c)).sort((a, b) => b.on.localeCompare(a.on))
  };
}

/** The standard data model's rows for one environment, before they're split by site. */
export interface StandardRows {
  websites: Row[];
  settings: Row[];
  roles: Row[];
  permissions: Row[];
  templates: Row[];
  pages: Row[];
  snippets?: Row[];
}

/**
 * The sites in the standard (adx_) data model. Rows without a website are given to every site. Pure.
 *
 * Called by: readStandard, and the tests.
 */
export function standardSites(rows: StandardRows): PowerPagesSite[] {
  const forSite = (list: Row[], id: string) => list.filter((r) => !r._adx_websiteid_value || str(r._adx_websiteid_value) === id);
  return rows.websites.map((w) => {
    const id = str(w.adx_websiteid);
    const roles: WebRole[] = forSite(rows.roles, id).map((r) => ({ id: str(r.adx_webroleid), name: str(r.adx_name), anonymous: yes(r.adx_anonymoususersrole), authenticated: yes(r.adx_authenticatedusersrole), ...(Array.isArray(r.adx_webrole_contact) ? { holders: (r.adx_webrole_contact as Row[]).length } : {}) }));
    const roleName = new Map(roles.map((r) => [r.id, r.name]));
    const settings: Record<string, string> = {};
    for (const s of forSite(rows.settings, id)) settings[str(s.adx_name)] = str(s.adx_value);
    return {
      id,
      name: str(w.adx_name),
      model: "standard" as const,
      modifiedOn: w.modifiedon ? str(w.modifiedon) : undefined,
      settings,
      roles: roles.sort((a, b) => byName(a.name, b.name)),
      permissions: forSite(rows.permissions, id)
        .map((p) => ({
          name: str(p.adx_entityname),
          table: str(p.adx_entitylogicalname),
          scope: scopeName(p.adx_scope),
          read: yes(p.adx_read), write: yes(p.adx_write), create: yes(p.adx_create), delete: yes(p.adx_delete), append: yes(p.adx_append), appendTo: yes(p.adx_appendto),
          roles: ((p.adx_entitypermission_webrole as Row[] | undefined) ?? []).map((r) => roleName.get(str(r.adx_webroleid)) ?? str(r.adx_name ?? r.adx_webroleid)).sort(byName)
        }))
        .sort((a, b) => byName(a.name, b.name)),
      templates: forSite(rows.templates, id).map((t) => str(t.adx_name)).sort(byName),
      pages: [...new Set(forSite(rows.pages, id).map((t) => str(t.adx_name)))].sort(byName),
      code: [
        ...forSite(rows.templates, id).map((t) => ({ kind: "Web template" as const, name: str(t.adx_name), text: str(t.adx_source) })),
        ...forSite(rows.pages, id).map((t) => ({ kind: "Page script" as const, name: str(t.adx_name), text: str(t.adx_customjavascript) })),
        ...forSite(rows.snippets ?? [], id).map((t) => ({ kind: "Content snippet" as const, name: str(t.adx_name), text: str(t.adx_value) }))
      ].filter((c) => c.text.trim()),
      changes: [
        ...forSite(rows.settings, id).flatMap((r) => changeOf("Site setting", str(r.adx_name), r)),
        ...forSite(rows.roles, id).flatMap((r) => changeOf("Web role", str(r.adx_name), r)),
        ...forSite(rows.permissions, id).flatMap((r) => changeOf("Table permission", str(r.adx_entityname), r)),
        ...forSite(rows.templates, id).flatMap((r) => changeOf("Web template", str(r.adx_name), r)),
        ...forSite(rows.pages, id).flatMap((r) => changeOf("Web page", str(r.adx_name), r)),
        ...forSite(rows.snippets ?? [], id).flatMap((r) => changeOf("Content snippet", str(r.adx_name), r))
      ].sort((a, b) => b.on.localeCompare(a.on))
    };
  });
}

async function readEnhanced(client: DataverseClient): Promise<PowerPagesSite[]> {
  const sites = await client.getAll<Row>("powerpagesites?$select=powerpagesiteid,name,modifiedon");
  if (!sites.length) return [];
  const types = Object.values(TYPE).map((t) => `powerpagecomponenttype eq ${t}`).join(" or ");
  const components = await client.getAll<Row>(`powerpagecomponents?$select=powerpagecomponentid,name,content,powerpagecomponenttype,_powerpagesiteid_value,modifiedon,_modifiedby_value&$filter=${encodeURIComponent(types)}`);
  // Who holds each web role (contacts), read role by role; a role that can't be read is left without a count.
  const holders = new Map<string, number>();
  await mapLimit(components.filter((c) => Number(c.powerpagecomponenttype) === TYPE.role), 4, async (r) => {
    const id = str(r.powerpagecomponentid);
    const rows = await client.getAll<Row>(`powerpagecomponents(${id})/powerpagecomponent_mspp_webrole_contact?$select=contactid`).catch(() => undefined);
    if (rows) holders.set(id, rows.length);
  });
  return sites.map((s) => enhancedSite(s, components.filter((c) => str(c._powerpagesiteid_value) === str(s.powerpagesiteid)), holders));
}

async function readStandard(client: DataverseClient, errors: string[]): Promise<PowerPagesSite[]> {
  const websites = await client.getAll<Row>("adx_websites?$select=adx_websiteid,adx_name,modifiedon");
  if (!websites.length) return [];
  const part = async (what: string, path: string) => client.getAll<Row>(path).catch((e) => (errors.push(`${what} couldn't be read: ${first(e)}`), [] as Row[]));
  const when = "modifiedon,_modifiedby_value";
  const [settings, roles, permissions, templates, pages, snippets] = await Promise.all([
    part("Site settings", `adx_sitesettings?$select=adx_name,adx_value,_adx_websiteid_value,${when}`),
    // With who holds each role; if the contacts can't be expanded, the roles are read without them.
    client.getAll<Row>(`adx_webroles?$select=adx_webroleid,adx_name,adx_anonymoususersrole,adx_authenticatedusersrole,_adx_websiteid_value,${when}&$expand=adx_webrole_contact($select=contactid)`)
      .catch(() => part("Web roles", `adx_webroles?$select=adx_webroleid,adx_name,adx_anonymoususersrole,adx_authenticatedusersrole,_adx_websiteid_value,${when}`)),
    part("Table permissions", `adx_entitypermissions?$select=adx_entityname,adx_entitylogicalname,adx_scope,adx_read,adx_write,adx_create,adx_delete,adx_append,adx_appendto,_adx_websiteid_value,${when}&$expand=adx_entitypermission_webrole($select=adx_webroleid,adx_name)`),
    part("Web templates", `adx_webtemplates?$select=adx_name,adx_source,_adx_websiteid_value,${when}`),
    part("Web pages", `adx_webpages?$select=adx_name,adx_customjavascript,_adx_websiteid_value,${when}&$filter=adx_isroot eq true`),
    part("Content snippets", `adx_contentsnippets?$select=adx_name,adx_value,_adx_websiteid_value,${when}`)
  ]);
  return standardSites({ websites, settings, roles, permissions, templates, pages, snippets });
}

/**
 * Every Power Pages site in an environment, from both data models. A model whose tables aren't there is
 * skipped quietly; anything else that can't be read is listed in `errors`. Reads only.
 *
 * Called by: GET /api/powerpages, the Power Pages health checks and `pcx powerpages`.
 */
export async function readPowerPages(client: DataverseClient): Promise<{ sites: PowerPagesSite[]; errors: string[] }> {
  const errors: string[] = [];
  const [enh, std] = await Promise.allSettled([readEnhanced(client), readStandard(client, errors)]);
  const sites: PowerPagesSite[] = [];
  if (enh.status === "fulfilled") sites.push(...enh.value);
  else if (!missing(enh.reason)) errors.push(`Sites (enhanced data model) couldn't be read: ${first(enh.reason)}`);
  if (std.status === "fulfilled") sites.push(...std.value);
  else if (!missing(std.reason)) errors.push(`Sites (standard data model) couldn't be read: ${first(std.reason)}`);
  return { sites: sites.sort((a, b) => byName(a.name, b.name)), errors };
}

/** One environment's Power Pages report. Reads only. Called by: GET /api/powerpages and `pcx powerpages`. */
export async function powerPagesReport(client: DataverseClient, env: { name: string; url: string }): Promise<PowerPagesReport> {
  const { sites, errors } = await readPowerPages(client);
  return { env: env.name, url: env.url, sites, errors };
}

// ------------------------------------------------------------------ checks

/** A setting's value, looked up without regard to case. */
export function setting(site: PowerPagesSite, name: string): string | undefined {
  const k = Object.keys(site.settings).find((x) => x.toLowerCase() === name.toLowerCase());
  return k === undefined ? undefined : site.settings[k];
}
const on = (v: string | undefined) => v !== undefined && v.trim().toLowerCase() === "true";
const off = (v: string | undefined) => v !== undefined && v.trim().toLowerCase() === "false";
const rights = (p: TablePermission) => [p.read && "read", p.create && "create", p.write && "write", p.delete && "delete", p.append && "append", p.appendTo && "append to"].filter(Boolean).join(", ") || "no rights";
const changes = (p: TablePermission) => p.create || p.write || p.delete;
const worstOf = (list: Rag[]): Rag => (list.includes("red") ? "red" : list.includes("amber") ? "amber" : "green");
/** Tables a Global read on is normal (reference data, published content). */
const REFERENCE = /^(adx_|mspp_|powerpage|knowledgearticle|subject|transactioncurrency|uom|product|pricelevel|.*category$|.*type$)/i;

/** The permissions given to a site's Anonymous Users role(s). */
function anonymousPermissions(site: PowerPagesSite): TablePermission[] {
  const anon = new Set(site.roles.filter((r) => r.anonymous).map((r) => r.name));
  return site.permissions.filter((p) => p.roles.some((r) => anon.has(r)));
}

/**
 * The security findings for an environment's Power Pages sites, in the health check's shape. Empty when
 * there are no sites. Pure.
 *
 * Called by: the Power Pages health checks, GET /api/powerpages and the tests.
 */
export function powerPagesFindings(sites: PowerPagesSite[]): Finding[] {
  if (!sites.length) return [];
  const base = { area: "powerpages" as const };
  const out: Finding[] = [];

  const anon: Evidence[] = [];
  const anonRag: Rag[] = [];
  for (const s of sites) for (const p of anonymousPermissions(s)) {
    anon.push({ label: `${p.name} (${p.table})`, detail: `${p.scope} scope: ${rights(p)}`, group: s.name });
    anonRag.push(changes(p) ? "red" : "amber");
  }
  out.push({
    ...base, id: "pp-anonymous", title: "Anonymous access to data", rag: worstOf(anonRag), evidence: anon,
    summary: anon.length ? `${anon.length} table permission${anon.length === 1 ? " is" : "s are"} given to people who aren't signed in.` : "No table permission is given to people who aren't signed in.",
    criteria: "Red: anonymous users can create, change or delete records. Amber: anonymous users can read records.",
    recommendation: "Give table permissions to the Authenticated Users role (or narrower roles) instead. Where anonymous reading is intended, limit it to the columns and records needed.",
    effort: "S"
  });

  const global: Evidence[] = [];
  const globalRag: Rag[] = [];
  for (const s of sites) for (const p of s.permissions.filter((x) => x.scope === "Global" && !REFERENCE.test(x.table))) {
    global.push({ label: `${p.name} (${p.table})`, detail: `${rights(p)} · roles: ${p.roles.join(", ") || "none"}`, group: s.name });
    globalRag.push(changes(p) ? "red" : "amber");
  }
  out.push({
    ...base, id: "pp-global", title: "Global-scope table permissions", rag: worstOf(globalRag), evidence: global,
    summary: global.length ? `${global.length} table permission${global.length === 1 ? " sees" : "s see"} every record of a business table.` : "No business table has a Global-scope permission.",
    criteria: "Red: Global scope with create, write or delete. Amber: Global scope with read. Reference tables (categories, types, products, currencies, published content) don't count.",
    recommendation: "Use Contact, Account, Parental or Self scope so people only see their own records.",
    effort: "M"
  });

  const api: Evidence[] = [];
  const apiRag: Rag[] = [];
  for (const s of sites) {
    const anonTables = new Set(anonymousPermissions(s).map((p) => p.table.toLowerCase()));
    for (const [k, v] of Object.entries(s.settings)) {
      const m = /^webapi\/([^/]+)\/(enabled|fields)$/i.exec(k);
      if (!m) continue;
      const table = m[1]!.toLowerCase();
      if (m[2]!.toLowerCase() === "fields" && v.split(",").some((f) => f.trim() === "*")) {
        api.push({ label: table, detail: "Every column is available through the Web API (fields = *)", group: s.name });
        apiRag.push("amber");
      }
      if (m[2]!.toLowerCase() === "enabled" && on(v) && anonTables.has(table)) {
        api.push({ label: table, detail: "The Web API is on and anonymous users have a table permission", group: s.name });
        apiRag.push("red");
      }
    }
  }
  out.push({
    ...base, id: "pp-webapi", title: "Web API exposure", rag: worstOf(apiRag), evidence: api,
    summary: api.length ? `${api.length} Web API setting${api.length === 1 ? "" : "s"} expose${api.length === 1 ? "s" : ""} more than needed.` : "No Web API setting exposes every column or anonymous data.",
    criteria: "Red: the Web API is on for a table anonymous users can reach. Amber: a Webapi/<table>/fields setting of *.",
    recommendation: "List the columns the site needs in Webapi/<table>/fields, and don't turn the Web API on for tables anonymous users can reach.",
    effort: "S"
  });

  const reg: Evidence[] = [];
  for (const s of sites) {
    const enabled = setting(s, "Authentication/Registration/Enabled");
    const open = setting(s, "Authentication/Registration/OpenRegistrationEnabled");
    // Both default to true, so a site without the settings has open registration.
    if (!off(enabled) && !off(open)) reg.push({ label: "Open registration", detail: "Anyone can create an account (Authentication/Registration/Enabled and OpenRegistrationEnabled are on or not set)", group: s.name });
    const external = Object.keys(s.settings).some((k) => /^authentication\/(openidconnect|openauth|saml2|wsfederation)\//i.test(k));
    if (external && on(setting(s, "Authentication/Registration/LocalLoginEnabled"))) reg.push({ label: "Local sign-in", detail: "Local accounts are on alongside an external identity provider", group: s.name });
  }
  out.push({
    ...base, id: "pp-registration", title: "Sign-up and sign-in", rag: reg.length ? "amber" : "green", evidence: reg,
    summary: reg.length ? `${reg.length} sign-up or sign-in setting${reg.length === 1 ? "" : "s"} to review.` : "Registration is limited and local sign-in isn't used alongside an identity provider.",
    criteria: "Amber: open registration (on by default), or local sign-in kept on alongside Entra ID or another identity provider.",
    recommendation: "Set Authentication/Registration/OpenRegistrationEnabled to false (invitation only) unless anyone should be able to sign up, and turn local sign-in off when an identity provider is used.",
    effort: "S", quickWin: true
  });

  const diag: Evidence[] = [];
  for (const s of sites) {
    if (on(setting(s, "Site/EnableCustomPluginError"))) diag.push({ label: "Site/EnableCustomPluginError", detail: "Plugin error messages are shown to visitors", group: s.name });
    for (const k of Object.keys(s.settings).filter((x) => /^(Site\/EnableErrorDetails|Diagnostics\/|Site\/Debug)/i.test(x) && on(s.settings[x]))) diag.push({ label: k, detail: "Diagnostic output is on", group: s.name });
  }
  out.push({
    ...base, id: "pp-diagnostics", title: "Error details shown to visitors", rag: diag.length ? "amber" : "green", evidence: diag,
    summary: diag.length ? `${diag.length} setting${diag.length === 1 ? "" : "s"} show error or diagnostic details to visitors.` : "No setting shows error details to visitors.",
    criteria: "Amber: Site/EnableCustomPluginError or a diagnostics setting is true.",
    recommendation: "Turn these settings off in test and production sites; use them only while debugging in development.",
    effort: "S", quickWin: true
  });

  const headers: Evidence[] = [];
  for (const s of sites) {
    if (setting(s, "HTTP/Content-Security-Policy") === undefined) headers.push({ label: "HTTP/Content-Security-Policy", detail: "No Content Security Policy is set", group: s.name });
    if (setting(s, "HTTP/X-Frame-Options") === undefined && !/frame-ancestors/i.test(setting(s, "HTTP/Content-Security-Policy") ?? "")) headers.push({ label: "HTTP/X-Frame-Options", detail: "Other sites can show this site in a frame (no X-Frame-Options or frame-ancestors)", group: s.name });
  }
  out.push({
    ...base, id: "pp-headers", title: "Security headers", rag: headers.length ? "amber" : "green", evidence: headers,
    summary: headers.length ? `${headers.length} security header${headers.length === 1 ? " is" : "s are"} missing.` : "The Content Security Policy and framing headers are set.",
    criteria: "Amber: HTTP/Content-Security-Policy not set, or framing not limited (HTTP/X-Frame-Options or frame-ancestors).",
    recommendation: "Add the HTTP/Content-Security-Policy and HTTP/X-Frame-Options site settings (test in development first: a strict policy can block scripts the site uses).",
    effort: "M"
  });

  const roleEv: Evidence[] = [];
  for (const s of sites) for (const r of s.roles.filter((x) => ADMIN_ROLE.test(x.name) && (x.holders ?? 0) > ADMIN_HOLDERS)) {
    roleEv.push({ label: r.name, detail: `${r.holders} contacts hold it`, group: s.name });
  }
  out.push({
    ...base, id: "pp-roles", title: "Administrator web roles", rag: roleEv.length ? "amber" : "green", evidence: roleEv,
    summary: roleEv.length ? `${roleEv.length} administrator web role${roleEv.length === 1 ? " is" : "s are"} held by more than ${ADMIN_HOLDERS} contacts.` : `No administrator web role is held by more than ${ADMIN_HOLDERS} contacts.`,
    criteria: `Amber: a web role named like Administrator is held by more than ${ADMIN_HOLDERS} contacts. Web roles whose holders couldn't be read don't count.`,
    recommendation: "Review who holds administrator web roles on the site, and give people narrower roles where they don't need to manage content.",
    effort: "S"
  });

  const secrets: Evidence[] = [];
  const unsafe: Evidence[] = [];
  const insecure: Evidence[] = [];
  for (const s of sites) for (const c of s.code) {
    const found = secretsIn(c.text);
    if (found.length) secrets.push({ label: `${c.kind}: ${c.name}`, detail: found.join(", "), group: s.name });
    const why = UNSAFE.filter((u) => u.re.test(c.text)).map((u) => u.name);
    if (why.length) unsafe.push({ label: `${c.kind}: ${c.name}`, detail: why.join(", "), group: s.name });
    const lower = c.text.toLowerCase();
    const plain = endpointsIn(c.text).filter((h) => lower.includes(`http://${h}`));
    if (plain.length) insecure.push({ label: `${c.kind}: ${c.name}`, detail: `Calls ${plain.join(", ")} over plain http`, group: s.name });
  }
  const scanned = sites.reduce((t, s) => t + s.code.length, 0);
  out.push({
    ...base, id: "pp-code-secrets", title: "Secrets in site code", rag: secrets.length ? "red" : "green", evidence: secrets,
    summary: secrets.length ? `${secrets.length} of ${scanned} templates, page scripts and snippets contain what looks like a secret.` : `None of ${scanned} templates, page scripts and snippets contain a secret.`,
    criteria: "Red: a key, SAS signature, client secret, password or private key in a web template, page script or content snippet (only the kind is shown, never the secret).",
    recommendation: "Remove the secret, change it where it's used, and call the service from a plugin, cloud flow or Azure Function instead, so the key never reaches the browser.",
    effort: "M"
  });
  out.push({
    ...base, id: "pp-code-unsafe", title: "Out-of-date or unsafe site code", rag: unsafe.length || insecure.length ? "amber" : "green", evidence: [...unsafe, ...insecure],
    summary: unsafe.length || insecure.length ? `${unsafe.length + insecure.length} of ${scanned} templates, page scripts and snippets ${unsafe.length + insecure.length === 1 ? "uses" : "use"} an out-of-date library, unsafe script or plain http.` : `None of ${scanned} templates, page scripts and snippets use an out-of-date library, unsafe script or plain http.`,
    criteria: "Amber: jQuery 1.x or 2.x (Microsoft's portal rule flags 2.1.1), eval or document.write, or calls over plain http.",
    recommendation: "Use the jQuery the site ships with or a current version, replace eval and document.write, and call services over https.",
    effort: "M"
  });
  return out;
}

/** Web role names that read as administrators, and how many holders is a lot for one. */
const ADMIN_ROLE = /admin/i;
const ADMIN_HOLDERS = 5;
/** Patterns in site code worth a second look. */
const UNSAFE: { name: string; re: RegExp }[] = [
  { name: "jQuery 1.x or 2.x", re: /jquery[-.@/ ]?v?(1\.\d+|2\.[0-2])(\.\d+)?(\.min)?\.js|jquery\/(1|2)\.\d/i },
  { name: "eval", re: /\beval\s*\(/ },
  { name: "document.write", re: /document\.write(ln)?\s*\(/ }
];

/** The Power Pages checks, as health checks: one read shared between them. */
export const POWER_PAGES_CHECKS: MoreCheck[] = [
  ["pp-anonymous", "Power Pages: anonymous access to data", "Table permissions given to the Anonymous Users web role on each Power Pages site.", "Each permission with its table, scope and rights.", "Red: anonymous users can create, change or delete. Amber: they can read."],
  ["pp-global", "Power Pages: Global-scope table permissions", "Table permissions with Global scope on business tables.", "Each permission with its rights and roles.", "Red: Global with create, write or delete. Amber: Global with read."],
  ["pp-webapi", "Power Pages: Web API exposure", "Webapi/<table>/enabled and fields site settings.", "Each table exposing every column, or open to anonymous users.", "Red: the Web API on for a table anonymous users reach. Amber: fields = *."],
  ["pp-registration", "Power Pages: sign-up and sign-in", "Registration and local sign-in site settings.", "Each site with open registration or local sign-in beside an identity provider.", "Amber: any."],
  ["pp-diagnostics", "Power Pages: error details shown to visitors", "Error and diagnostic site settings.", "Each setting that shows error details.", "Amber: any."],
  ["pp-headers", "Power Pages: security headers", "The Content Security Policy and framing site settings.", "Each missing header.", "Amber: any missing."],
  ["pp-roles", "Power Pages: administrator web roles", "Web roles named like Administrator, and how many contacts hold each.", "Each administrator role held by more than 5 contacts.", "Amber: any."],
  ["pp-code-secrets", "Power Pages: secrets in site code", "Web templates, page scripts and content snippets, scanned for keys, SAS signatures, client secrets and passwords.", "Each item with the kind of secret (never the secret).", "Red: any."],
  ["pp-code-unsafe", "Power Pages: out-of-date or unsafe site code", "Web templates, page scripts and content snippets, scanned for old jQuery, eval, document.write and plain http.", "Each item and what was found.", "Amber: any."]
].map(([id, name, what, returns, rating]) => ({
  name: name!, area: "powerpages", what: what!, returns: returns!, rating: rating!,
  run: async (d: MoreLoader) => {
    const { sites, errors } = await d.shared("powerpages", () => readPowerPages(d.client));
    if (!sites.length) {
      if (errors.length) throw new Error(errors.join("; "));
      return { id: id!, area: "powerpages", title: name!.replace("Power Pages: ", ""), rag: "info", summary: "No Power Pages sites in this environment.", criteria: "", evidence: [] } as Finding;
    }
    return powerPagesFindings(sites).find((f) => f.id === id)!;
  }
}));

// ------------------------------------------------------------------ comparing two environments

/** One difference between the same site in two environments. */
export interface SiteDifference {
  kind: "Site setting" | "Web role" | "Table permission" | "Web template" | "Web page";
  name: string;
  /** What it is in the first environment, or undefined when it isn't there. */
  a?: string;
  b?: string;
}

/**
 * The differences between two copies of a site: settings by name and value, roles, permissions (by name,
 * with table, scope, rights and roles), templates and pages by name. Pure.
 *
 * Called by: GET /api/powerpages/compare, `pcx powerpages --compare` and the tests.
 */
export function compareSites(a: PowerPagesSite, b: PowerPagesSite): SiteDifference[] {
  const out: SiteDifference[] = [];
  const diff = (kind: SiteDifference["kind"], x: Map<string, string>, y: Map<string, string>) => {
    for (const name of [...new Set([...x.keys(), ...y.keys()])].sort(byName)) {
      if (x.get(name) !== y.get(name)) out.push({ kind, name, a: x.get(name), b: y.get(name) });
    }
  };
  const ci = (o: Record<string, string>) => new Map(Object.entries(o).map(([k, v]) => [k, v]));
  diff("Site setting", ci(a.settings), ci(b.settings));
  const role = (r: WebRole) => (r.anonymous ? "Anonymous users" : r.authenticated ? "Authenticated users" : "Assigned");
  diff("Web role", new Map(a.roles.map((r) => [r.name, role(r)])), new Map(b.roles.map((r) => [r.name, role(r)])));
  const perm = (p: TablePermission) => `${p.table} · ${p.scope} · ${rights(p)} · ${p.roles.join(", ") || "no roles"}`;
  diff("Table permission", new Map(a.permissions.map((p) => [p.name, perm(p)])), new Map(b.permissions.map((p) => [p.name, perm(p)])));
  const names = (l: string[]) => new Map(l.map((n) => [n, "Present"]));
  diff("Web template", names(a.templates), names(b.templates));
  diff("Web page", names(a.pages), names(b.pages));
  return out;
}

/** A site as the page shows it: no code text (it can hold secrets), and changes in the period only. */
export interface SiteView extends Omit<PowerPagesSite, "code" | "changes"> {
  code: { kind: CodeItem["kind"]; name: string; size: number }[];
  changes: ComponentChange[];
}
/** An environment as the page shows it, with its findings. */
export interface PowerPagesView {
  env: string;
  url: string;
  sites: SiteView[];
  findings: Finding[];
  errors: string[];
  days: number;
}

/**
 * The report for the page: findings worked out, code text left out, changes limited to the last `days` (or the chosen range)
 * (newest first, up to 500), and people's names replaced when `pseudo` is set. Pure.
 *
 * Called by: GET /api/powerpages and the tests.
 */
export function powerPagesView(r: PowerPagesReport, days: number, now = new Date(), pseudo = false, range?: { since: Date; until: Date }): PowerPagesView {
  const since = (range?.since ?? new Date(now.getTime() - days * 86_400_000)).toISOString();
  const until = range?.until.toISOString() ?? "9999";
  const names = new Map<string, string>();
  const person = (n?: string) => (n === undefined || !pseudo ? n : (names.get(n) ?? (names.set(n, `Person ${names.size + 1}`), names.get(n)!)));
  return {
    env: r.env,
    url: r.url,
    days,
    errors: r.errors,
    findings: powerPagesFindings(r.sites),
    sites: r.sites.map((s) => ({
      ...s,
      code: s.code.map((c) => ({ kind: c.kind, name: c.name, size: c.text.length })),
      changes: s.changes.filter((c) => c.on >= since && c.on < until).slice(0, 500).map((c) => ({ ...c, by: person(c.by) }))
    }))
  };
}

/** The report as CSV rows for Excel: each finding's evidence, then every site setting. */
export function powerPagesCsv(reports: PowerPagesReport[]): string {
  const head = ["Environment", "Site", "Data model", "Kind", "Check or setting", "Rating", "Item", "Detail"];
  const rows: string[][] = [];
  for (const r of reports) {
    for (const f of powerPagesFindings(r.sites)) {
      if (!f.evidence.length) rows.push([r.env, "", "", "Check", f.title, f.rag, "", f.summary]);
      for (const e of f.evidence) rows.push([r.env, e.group ?? "", r.sites.find((s) => s.name === e.group)?.model ?? "", "Check", f.title, f.rag, e.label, e.detail ?? ""]);
    }
    for (const s of r.sites) for (const [k, v] of Object.entries(s.settings).sort(([x], [y]) => byName(x, y))) rows.push([r.env, s.name, s.model, "Site setting", k, "", v, ""]);
    for (const e of r.errors) rows.push([r.env, "", "", "Couldn't read", "", "", "", e]);
  }
  return [head, ...rows].map((row) => row.map((c) => csvCell(c)).join(",")).join("\r\n");
}
