import { spProblem, type SpRead } from "./spread.js";
import type { AreaId, Evidence, Finding, Rag } from "./health.js";
import { healthScore, type HealthScore, type ScoreModel } from "./healthscore.js";
import { suggestBcProject } from "./businesscentral.js";
import { csvCell, mapLimit } from "./util.js";

/**
 * SharePoint: the tenant's sites, its sharing settings and usage report, and for each chosen site its
 * storage, document libraries and their top folders (sizes include everything inside), owners, members
 * and visitors, sharing links and people outside the organisation, items with their own permissions and
 * site settings, with a health check rated like the CE health check. Everything here only reads (through
 * spread.ts, which only sends GET).
 */

type Row = Record<string, unknown>;
const str = (v: unknown) => (v === undefined || v === null ? "" : String(v));
const num = (v: unknown) => (typeof v === "number" ? v : Number.parseFloat(str(v)) || 0);
const byName = (a: string, b: string) => a.localeCompare(b, "en-GB", { sensitivity: "base" });
const EMPTY_GUID = /^0{8}-0{4}-0{4}-0{4}-0{12}$/;

/** One SharePoint site, as Microsoft Graph lists it. */
export interface SpSite {
  /** Graph's site id (host,site collection id,web id). */
  id: string;
  name: string;
  url: string;
  created?: string;
  modified?: string;
}

/** The tenant's sharing settings (Graph admin/sharepoint/settings). */
export interface SpTenantSettings {
  /** disabled, existingExternalUserSharingOnly, externalUserSharingOnly or externalUserAndGuestSharing (Anyone links). */
  sharing: string;
  domainMode?: string;
  allowedDomains: string[];
  blockedDomains: string[];
  resharing?: boolean;
}

/** One row of the SharePoint site usage report. */
export interface SpUsage {
  siteId: string;
  url: string;
  owner: string;
  lastActivity?: string;
  files: number;
  activeFiles: number;
  pageViews: number;
  used: number;
  allocated: number;
  template: string;
}

/** The tenant: sharing settings and usage, each part with why it couldn't be read. */
export interface SpTenant {
  hostname?: string;
  settings?: SpTenantSettings;
  usage: SpUsage[];
  totals: { sites: number; used: number; allocated: number; files: number };
  /** Site URLs are hidden in the usage report (Microsoft 365 admin center › Settings › Reports). */
  concealed?: boolean;
  errors: string[];
}

/** A person (or group) with access. */
export interface SpPerson {
  name: string;
  login: string;
  email?: string;
  guest: boolean;
  group?: boolean;
}

/** A folder, with its size (everything inside). */
export interface SpFolder {
  id: string;
  name: string;
  size: number;
  items: number;
  modified?: string;
}

/** An item (folder or file) with its own permissions. */
export interface SpUnique {
  /** The list item id, to read who has access. */
  id: number;
  path: string;
  folder: boolean;
}

/** One document library. */
export interface SpLibrary {
  /** The Graph drive id. */
  id: string;
  /** The SharePoint list id, when known. */
  listId?: string;
  name: string;
  size?: number;
  folders: SpFolder[];
  files: number;
  filesSize: number;
  unique: SpUnique[];
  /** More items than were looked at, so `unique` may not be every one. */
  uniqueMore?: boolean;
}

/** A sharing link on an item. */
export interface SpLink {
  library: string;
  path: string;
  scope: "Anyone" | "Organisation" | "Specific people";
  roles: string;
  expires?: string;
}

/** Someone outside the organisation given access to an item. */
export interface SpOutside {
  library: string;
  path: string;
  name: string;
  email: string;
}

/** A group of people on the site. */
export interface SpGroup {
  role: "Site admins" | "Owners" | "Members" | "Visitors" | "Microsoft 365 group owners" | "Microsoft 365 group members";
  people: SpPerson[];
}

/** One site's details. */
export interface SpSiteReport {
  site: SpSite;
  storage?: { used: number; percent?: number; limit?: number };
  libraries: SpLibrary[];
  groups: SpGroup[];
  settings: { readOnly?: boolean; lock?: string; shareByLink?: boolean; shareByEmail?: boolean; label?: string | null; groupConnected?: boolean };
  links: SpLink[];
  outside: SpOutside[];
  /** Items whose sharing was looked at, and whether there were more than that. */
  sharingChecked: number;
  sharingMore?: boolean;
  lastActivity?: string;
  errors: string[];
}

/** Sites read for sharing details per site, at most. */
export const SHARING_ITEMS = 100;

/**
 * Every SharePoint site the signed-in account can find (OneDrive sites left out), by name.
 *
 * Called by: GET /api/sp/sites, the report and `pcx sp`.
 */
export async function spSites(read: SpRead): Promise<SpSite[]> {
  const rows = await read.graphAll<Row>("/v1.0/sites?search=*&$select=id,displayName,name,webUrl,createdDateTime,lastModifiedDateTime");
  const seen = new Set<string>();
  const out: SpSite[] = [];
  for (const r of rows) {
    const url = str(r.webUrl).replace(/\/+$/, "");
    if (!url || /-my\.sharepoint\.com/i.test(url) || seen.has(url.toLowerCase())) continue;
    seen.add(url.toLowerCase());
    out.push({ id: str(r.id), name: str(r.displayName || r.name) || url, url, ...(r.createdDateTime ? { created: str(r.createdDateTime) } : {}), ...(r.lastModifiedDateTime ? { modified: str(r.lastModifiedDateTime) } : {}) });
  }
  return out.sort((a, b) => byName(a.name, b.name));
}

/**
 * One site by its address (https://contoso.sharepoint.com/sites/hr), read from Graph.
 *
 * Called by: the SharePoint routes and `pcx sp`, for the chosen sites.
 */
export async function spSiteByUrl(read: SpRead, url: string): Promise<SpSite> {
  const u = new URL(url);
  const path = u.pathname.replace(/\/+$/, "");
  const r = await read.graph<Row>(`/v1.0/sites/${u.hostname}${path ? `:${path.split("/").map(encodeURIComponent).join("/")}:` : ""}?$select=id,displayName,name,webUrl,createdDateTime,lastModifiedDateTime`);
  return { id: str(r.id), name: str(r.displayName || r.name) || url, url: str(r.webUrl).replace(/\/+$/, "") || url, ...(r.createdDateTime ? { created: str(r.createdDateTime) } : {}), ...(r.lastModifiedDateTime ? { modified: str(r.lastModifiedDateTime) } : {}) };
}

/** Splits CSV text into rows (quoted fields, doubled quotes, CRLF). Pure. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const t = text.replace(/^﻿/, "");
  for (let i = 0; i < t.length; i++) {
    const ch = t[i]!;
    if (quoted) {
      if (ch === '"' && t[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && t[i + 1] === "\n") i++;
      row.push(cell);
      if (row.some((c) => c !== "")) rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c !== "")) rows.push(row);
  return rows;
}

/** The site usage report's rows from its CSV (columns found by name, so their order doesn't matter). Pure. */
export function parseUsage(csv: string): SpUsage[] {
  const [head, ...rows] = parseCsv(csv);
  if (!head) return [];
  const col = (name: string) => head.findIndex((h) => h.trim().toLowerCase() === name.toLowerCase());
  const at = (r: string[], name: string) => {
    const i = col(name);
    return i < 0 ? "" : (r[i] ?? "").trim();
  };
  return rows
    .filter((r) => at(r, "Is Deleted").toLowerCase() !== "true")
    .map((r) => ({
      siteId: at(r, "Site Id"),
      url: at(r, "Site URL").replace(/\/+$/, ""),
      owner: at(r, "Owner Display Name"),
      ...(at(r, "Last Activity Date") ? { lastActivity: at(r, "Last Activity Date") } : {}),
      files: num(at(r, "File Count")),
      activeFiles: num(at(r, "Active File Count")),
      pageViews: num(at(r, "Page View Count")),
      used: num(at(r, "Storage Used (Byte)")),
      allocated: num(at(r, "Storage Allocated (Byte)")),
      template: at(r, "Root Web Template")
    }));
}

/**
 * The tenant: its SharePoint host, sharing settings (needs the SharePoint administrator or Global reader
 * role) and the 30-day site usage report (needs Reports.Read.All and a reports role), with totals. Each
 * part that can't be read says why; the others still show.
 *
 * Called by: GET /api/sp/sites and /api/sp/report.
 */
export async function spTenant(read: SpRead): Promise<SpTenant> {
  const out: SpTenant = { usage: [], totals: { sites: 0, used: 0, allocated: 0, files: 0 }, errors: [] };
  const [root, settings, usage] = await Promise.allSettled([
    read.graph<Row>("/v1.0/sites/root?$select=siteCollection,webUrl"),
    read.graph<Row>("/v1.0/admin/sharepoint/settings"),
    read.graphText("/v1.0/reports/getSharePointSiteUsageDetail(period='D30')")
  ]);
  if (root.status === "fulfilled") {
    const host = str((root.value.siteCollection as Row | undefined)?.hostname) || (root.value.webUrl ? new URL(str(root.value.webUrl)).hostname : "");
    if (host) out.hostname = host;
  } else out.errors.push(spProblem(root.reason, "The tenant's SharePoint address"));
  if (settings.status === "fulfilled") {
    const s = settings.value;
    out.settings = {
      sharing: str(s.sharingCapability),
      ...(s.sharingDomainRestrictionMode ? { domainMode: str(s.sharingDomainRestrictionMode) } : {}),
      allowedDomains: Array.isArray(s.sharingAllowedDomainList) ? s.sharingAllowedDomainList.map(str) : [],
      blockedDomains: Array.isArray(s.sharingBlockedDomainList) ? s.sharingBlockedDomainList.map(str) : [],
      ...(typeof s.isResharingByExternalUsersEnabled === "boolean" ? { resharing: s.isResharingByExternalUsersEnabled } : {})
    };
  } else out.errors.push(spProblem(settings.reason, "The tenant's sharing settings", true));
  if (usage.status === "fulfilled") {
    out.usage = parseUsage(usage.value);
    out.concealed = out.usage.length > 0 && out.usage.every((u) => !u.url);
    out.totals = {
      sites: out.usage.length,
      used: out.usage.reduce((n, u) => n + u.used, 0),
      allocated: out.usage.reduce((n, u) => n + u.allocated, 0),
      files: out.usage.reduce((n, u) => n + u.files, 0)
    };
  } else out.errors.push(spProblem(usage.reason, "The site usage report", true));
  return out;
}

const isGuestLogin = (login: string) => /#ext#|urn:spo:guest/i.test(login);

/** A person from a SharePoint REST user row. */
function restPerson(u: Row): SpPerson {
  const login = str(u.LoginName);
  const type = num(u.PrincipalType);
  return { name: str(u.Title) || login, login, ...(u.Email ? { email: str(u.Email) } : {}), guest: isGuestLogin(login), ...(type === 4 || type === 8 ? { group: true } : {}) };
}

/** A person from a Graph directory object. */
function graphPerson(u: Row): SpPerson {
  const login = str(u.userPrincipalName || u.mail || u.id);
  return { name: str(u.displayName) || login, login, ...(u.mail ? { email: str(u.mail) } : {}), guest: str(u.userType).toLowerCase() === "guest" || isGuestLogin(login), ...(str(u["@odata.type"]).includes("group") ? { group: true } : {}) };
}

/** System accounts SharePoint lists in groups that aren't people. */
const SYSTEM = /^(system account|sharepoint app|everyone|everyone except external users|nt authority|c:0\(\.s\|true)/i;

/** A path relative to a library's root folder (server-relative URL), without the leading slash. */
function relative(fileRef: string, root: string): string {
  const r = root.replace(/\/+$/, "");
  return fileRef.toLowerCase().startsWith(r.toLowerCase() + "/") ? fileRef.slice(r.length + 1) : fileRef.replace(/^\/+/, "");
}

/** A folder's sub-folders and files, from a Graph children list. */
function children(rows: Row[]): { folders: SpFolder[]; files: number; filesSize: number } {
  const folders: SpFolder[] = [];
  let files = 0;
  let filesSize = 0;
  for (const c of rows) {
    if (c.folder) folders.push({ id: str(c.id), name: str(c.name), size: num(c.size), items: num((c.folder as Row).childCount), ...(c.lastModifiedDateTime ? { modified: str(c.lastModifiedDateTime) } : {}) });
    else {
      files++;
      filesSize += num(c.size);
    }
  }
  folders.sort((a, b) => b.size - a.size || byName(a.name, b.name));
  return { folders, files, filesSize };
}

const CHILDREN = "?$select=id,name,size,folder,file,lastModifiedDateTime&$top=999";

/**
 * One folder's sub-folders (largest first, each with its size including everything inside) and how many
 * files it holds directly. For the folder drill-down.
 *
 * Called by: GET /api/sp/folders.
 */
export async function spFolderChildren(read: SpRead, driveId: string, itemId: string): Promise<{ folders: SpFolder[]; files: number; filesSize: number }> {
  if (!/^[\w!.-]{1,200}$/.test(driveId) || !/^[\w!.-]{1,200}$/.test(itemId)) throw new Error("Not a library or folder id");
  return children(await read.graphAll<Row>(`/v1.0/drives/${driveId}/items/${itemId}/children${CHILDREN}`, 10));
}

/** Who has access to one item, and with what permission levels ("Limited Access" left out). */
export interface SpAccess {
  person: SpPerson;
  roles: string[];
}

/**
 * Who has access to one item with its own permissions (a folder or file), read when asked.
 *
 * Called by: GET /api/sp/access.
 */
export async function spItemAccess(read: SpRead, siteUrl: string, listId: string, itemId: number): Promise<SpAccess[]> {
  if (!/^[0-9a-f-]{36}$/i.test(listId) || !Number.isInteger(itemId) || itemId < 1) throw new Error("Not a list or item id");
  const rows = await read.rest<{ value?: Row[] }>(siteUrl, `/_api/web/lists(guid'${listId}')/items(${itemId})/RoleAssignments?$expand=Member,RoleDefinitionBindings`);
  return (rows.value ?? [])
    .map((ra) => ({
      person: restPerson((ra.Member ?? {}) as Row),
      roles: (Array.isArray(ra.RoleDefinitionBindings) ? (ra.RoleDefinitionBindings as Row[]) : []).map((r) => str(r.Name)).filter((n) => n && n !== "Limited Access")
    }))
    .filter((a) => a.roles.length)
    .sort((a, b) => byName(a.person.name, b.person.name));
}

/** Reads one sharing permission of an item into links and people outside the organisation. */
function sharing(p: Row, library: string, path: string, report: SpSiteReport): void {
  const roles = (Array.isArray(p.roles) ? p.roles.map(str) : []).join(", ");
  const link = p.link as Row | undefined;
  if (link) {
    const scope = str(link.scope).toLowerCase();
    report.links.push({ library, path, scope: scope === "anonymous" ? "Anyone" : scope === "organization" ? "Organisation" : "Specific people", roles: roles || str(link.type), ...(p.expirationDateTime ? { expires: str(p.expirationDateTime) } : {}) });
  }
  const granted = [p.grantedToV2, ...(Array.isArray(p.grantedToIdentitiesV2) ? p.grantedToIdentitiesV2 : [])].filter(Boolean) as Row[];
  for (const g of granted) {
    const who = (g.siteUser ?? g.user) as Row | undefined;
    if (!who) continue;
    const login = str(who.loginName);
    const email = str(who.email);
    if (isGuestLogin(login) || (p.invitation && email)) report.outside.push({ library, path, name: str(who.displayName) || email, email });
  }
}

/**
 * One site's details: storage, libraries with their size and top folders, the site's groups (and its
 * Microsoft 365 group's owners and members), settings, items with their own permissions and, for up to
 * SHARING_ITEMS of them, their sharing links and people outside the organisation. Each part that can't be
 * read says why; the rest still shows.
 * @param usage The site's row of the usage report, for its last activity.
 *
 * Called by: GET /api/sp/report and `pcx sp`.
 */
export async function spSiteReport(read: SpRead, site: SpSite, usage?: SpUsage): Promise<SpSiteReport> {
  const out: SpSiteReport = { site, libraries: [], groups: [], settings: {}, links: [], outside: [], sharingChecked: 0, errors: [] };
  const lastActivity = usage?.lastActivity || site.modified;
  if (lastActivity) out.lastActivity = lastActivity;
  const u = site.url;
  const users = (path: string) => read.restAll<Row>(u, path, 10).then((x) => x.rows);
  const [spSite, use, owners, members, visitors, admins, lists, drives] = await Promise.allSettled([
    read.rest<Row>(u, "/_api/site"),
    read.rest<Row>(u, "/_api/site/usage"),
    users("/_api/web/AssociatedOwnerGroup/Users"),
    users("/_api/web/AssociatedMemberGroup/Users"),
    users("/_api/web/AssociatedVisitorGroup/Users"),
    users("/_api/web/SiteUsers?$filter=IsSiteAdmin eq true"),
    read.rest<{ value?: Row[] }>(u, "/_api/web/lists?$select=Id,Title,BaseTemplate,Hidden,ItemCount,RootFolder/ServerRelativeUrl&$expand=RootFolder&$filter=BaseTemplate eq 101 and Hidden eq false"),
    read.graphAll<Row>(`/v1.0/sites/${site.id}/drives?$select=id,name,webUrl,driveType`, 5)
  ]);

  let groupId = "";
  if (spSite.status === "fulfilled") {
    const s = spSite.value;
    groupId = str(s.GroupId);
    const labelInfo = s.SensitivityLabelInfo as Row | undefined;
    let label: string | null | undefined;
    if (labelInfo && typeof labelInfo === "object") label = str(labelInfo.DisplayName) || (str(labelInfo.Id) && !EMPTY_GUID.test(str(labelInfo.Id)) ? str(labelInfo.Id) : null);
    else if ("SensitivityLabel" in s) label = str(s.SensitivityLabel) && !EMPTY_GUID.test(str(s.SensitivityLabel)) ? str(s.SensitivityLabel) : null;
    out.settings = {
      ...(typeof s.ReadOnly === "boolean" ? { readOnly: s.ReadOnly } : {}),
      ...(str(s.LockIssue) ? { lock: str(s.LockIssue) } : {}),
      ...(typeof s.ShareByLinkEnabled === "boolean" ? { shareByLink: s.ShareByLinkEnabled } : {}),
      ...(typeof s.ShareByEmailEnabled === "boolean" ? { shareByEmail: s.ShareByEmailEnabled } : {}),
      ...(label !== undefined ? { label } : {}),
      groupConnected: !!groupId && !EMPTY_GUID.test(groupId)
    };
  } else out.errors.push(spProblem(spSite.reason, "Site settings"));
  if (use.status === "fulfilled") {
    const used = num(use.value.Storage);
    const pct = use.value.StoragePercentageUsed;
    const percent = typeof pct === "number" && pct > 0 ? pct : undefined;
    out.storage = { used, ...(percent ? { percent, limit: Math.round(used / percent) } : {}), ...(!percent && usage?.allocated ? { limit: usage.allocated, percent: usage.allocated ? used / usage.allocated : undefined } : {}) };
  } else if (usage) out.storage = { used: usage.used, ...(usage.allocated ? { limit: usage.allocated, percent: usage.used / usage.allocated } : {}) };
  else out.errors.push(spProblem(use.reason, "Storage"));

  const people = (r: PromiseSettledResult<Row[]>, role: SpGroup["role"]) => {
    if (r.status === "fulfilled") out.groups.push({ role, people: r.value.map(restPerson).filter((p) => !SYSTEM.test(p.name) && !SYSTEM.test(p.login)).sort((a, b) => byName(a.name, b.name)) });
    else if ((r.reason as { status?: number }).status !== 404) out.errors.push(spProblem(r.reason, role));
  };
  people(admins, "Site admins");
  people(owners, "Owners");
  people(members, "Members");
  people(visitors, "Visitors");
  if (out.settings.groupConnected) {
    const [gOwners, gMembers] = await Promise.allSettled([
      read.graphAll<Row>(`/v1.0/groups/${groupId}/owners?$select=id,displayName,userPrincipalName,mail,userType`, 10),
      read.graphAll<Row>(`/v1.0/groups/${groupId}/members?$select=id,displayName,userPrincipalName,mail,userType`, 20)
    ]);
    for (const [r, role] of [[gOwners, "Microsoft 365 group owners"], [gMembers, "Microsoft 365 group members"]] as const) {
      if (r.status === "fulfilled") out.groups.push({ role, people: r.value.map(graphPerson).sort((a, b) => byName(a.name, b.name)) });
      else out.errors.push(spProblem(r.reason, role));
    }
  }

  // Libraries: Graph drives for sizes and folders, matched to SharePoint lists (for their own permissions) by root folder.
  const roots = new Map<string, Row>();
  if (lists.status === "fulfilled") for (const l of lists.value.value ?? []) roots.set(str((l.RootFolder as Row | undefined)?.ServerRelativeUrl).toLowerCase().replace(/\/+$/, ""), l);
  else out.errors.push(spProblem(lists.reason, "Document libraries"));
  if (drives.status === "rejected") {
    out.errors.push(spProblem(drives.reason, "Library sizes"));
    return out;
  }
  const libs = drives.value.filter((d) => str(d.driveType) === "documentLibrary" || !d.driveType);
  await mapLimit(libs, 3, async (d) => {
    const path = (() => {
      try {
        return decodeURIComponent(new URL(str(d.webUrl)).pathname).toLowerCase().replace(/\/+$/, "");
      } catch {
        return "";
      }
    })();
    const list = roots.get(path);
    const lib: SpLibrary = { id: str(d.id), name: str(d.name), folders: [], files: 0, filesSize: 0, unique: [], ...(list ? { listId: str(list.Id) } : {}) };
    out.libraries.push(lib);
    const [rootItem, kids, items] = await Promise.allSettled([
      read.graph<Row>(`/v1.0/drives/${lib.id}/root?$select=size`),
      read.graphAll<Row>(`/v1.0/drives/${lib.id}/root/children${CHILDREN}`, 10),
      list ? read.restAll<Row>(u, `/_api/web/lists(guid'${str(list.Id)}')/items?$select=Id,FileRef,FSObjType,HasUniqueRoleAssignments&$top=5000`, 20) : Promise.resolve({ rows: [], more: false })
    ]);
    if (rootItem.status === "fulfilled") lib.size = num(rootItem.value.size);
    if (kids.status === "fulfilled") Object.assign(lib, children(kids.value));
    else out.errors.push(spProblem(kids.reason, `Folders in ${lib.name}`));
    if (items.status === "fulfilled") {
      lib.unique = items.value.rows
        .filter((r) => r.HasUniqueRoleAssignments === true)
        .map((r) => ({ id: num(r.Id), path: relative(str(r.FileRef), path), folder: num(r.FSObjType) === 1 }))
        .sort((a, b) => byName(a.path, b.path));
      if (items.value.more) lib.uniqueMore = true;
    } else out.errors.push(spProblem(items.reason, `Items with their own permissions in ${lib.name}`));
  });
  out.libraries.sort((a, b) => (b.size ?? 0) - (a.size ?? 0) || byName(a.name, b.name));

  // Sharing links and people outside the organisation, on items with their own permissions (that's where links live).
  const toCheck = out.libraries.flatMap((l) => l.unique.map((x) => ({ lib: l, x }))).slice(0, SHARING_ITEMS);
  out.sharingChecked = toCheck.length;
  if (out.libraries.reduce((n, l) => n + l.unique.length, 0) > SHARING_ITEMS) out.sharingMore = true;
  let failed = 0;
  let firstFailure = "";
  await mapLimit(toCheck, 4, async ({ lib, x }) => {
    try {
      const enc = x.path.split("/").map(encodeURIComponent).join("/");
      for (const p of await read.graphAll<Row>(`/v1.0/drives/${lib.id}/root:/${enc}:/permissions`, 3)) sharing(p, lib.name, x.path, out);
    } catch (e) {
      failed++;
      firstFailure ||= spProblem(e, `Sharing on ${x.path}`);
    }
  });
  if (failed) out.errors.push(failed === toCheck.length ? firstFailure : `${failed} of ${toCheck.length} items' sharing couldn't be read. ${firstFailure}`);
  out.links.sort((a, b) => byName(a.scope, b.scope) || byName(a.path, b.path));
  return out;
}

// ------------------------------------------------------------------ the health check

/** Storage used, as a share of the site's limit, from which a site is rated amber. */
export const STORAGE_AMBER = 0.75;
/** Storage used, as a share of the site's limit, from which a site is rated red. */
export const STORAGE_RED = 0.9;
/** Items with their own permissions above which a site is rated amber. */
export const UNIQUE_AMBER = 50;
/** Items with their own permissions above which a site is rated red. */
export const UNIQUE_RED = 500;
/** Days without activity after which a site is flagged. */
export const INACTIVE_DAYS = 180;

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;
const pct = (n: number) => `${Math.round(n * 100)}%`;

/** A number of bytes as KB, MB, GB or TB. Pure. */
export function humanBytes(n: number): string {
  if (!n) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  return `${(n / 1024 ** i).toLocaleString("en-GB", { maximumFractionDigits: i < 2 ? 0 : 1 })} ${units[i]}`;
}

/** The people who own the site: site admins, the Owners group and the Microsoft 365 group's owners (groups and system accounts left out). */
export function spOwners(r: SpSiteReport): SpPerson[] {
  const seen = new Map<string, SpPerson>();
  for (const g of r.groups) if (g.role === "Site admins" || g.role === "Owners" || g.role === "Microsoft 365 group owners") for (const p of g.people) if (!p.group) seen.set((p.email || p.login).toLowerCase(), p);
  return [...seen.values()];
}

/** Everyone on the site who is a guest (in any group, or given an item directly). */
export function spGuests(r: SpSiteReport): { name: string; where: string }[] {
  const out = new Map<string, { name: string; where: string[] }>();
  const add = (key: string, name: string, where: string) => {
    const e = out.get(key.toLowerCase()) ?? { name, where: [] };
    if (!e.where.includes(where)) e.where.push(where);
    out.set(key.toLowerCase(), e);
  };
  for (const g of r.groups) for (const p of g.people) if (p.guest) add(p.email || p.login, p.name, g.role);
  for (const o of r.outside) add(o.email || o.name, o.name, `${o.library}/${o.path}`);
  return [...out.values()].map((e) => ({ name: e.name, where: e.where.join(", ") })).sort((a, b) => byName(a.name, b.name));
}

/**
 * The health check's findings for one site, in the CE health check's shape, so they're scored the same
 * way: storage, Anyone links, guests, owners, items with their own permissions, activity, sensitivity
 * label and lock state. Pure.
 *
 * Called by: GET /api/sp/report, `pcx sp health` and the tests.
 */
export function spFindings(r: SpSiteReport, now = new Date()): Finding[] {
  const out: Finding[] = [];
  const add = (area: AreaId, id: string, title: string, rag: Rag, summary: string, criteria: string, evidence: Evidence[], recommendation: string, effort: Finding["effort"] = "S") =>
    out.push({ id, area, title, rag, summary, criteria, evidence, recommendation, effort });

  if (r.storage?.percent !== undefined) {
    const p = r.storage.percent;
    const rag: Rag = p >= STORAGE_RED ? "red" : p >= STORAGE_AMBER ? "amber" : "green";
    add("data", "sp-storage", "Storage", rag, `${humanBytes(r.storage.used)} used${r.storage.limit ? ` of ${humanBytes(r.storage.limit)}` : ""} (${pct(p)}).`, `Red at ${pct(STORAGE_RED)} of the site's storage limit, amber at ${pct(STORAGE_AMBER)}.`,
      r.libraries.filter((l) => l.size).slice(0, 5).map((l) => ({ label: l.name, detail: humanBytes(l.size!) })),
      "Clear out old versions and large files in the biggest libraries, or raise the site's storage limit in the SharePoint admin center.");
  }

  const anyone = r.links.filter((l) => l.scope === "Anyone");
  add("security", "sp-anyone", "Anyone links", anyone.length ? "red" : "green", anyone.length ? `${plural(anyone.length, "Anyone link")}: anyone with the link can open the item without signing in.` : "No Anyone links on the items checked.",
    `Red when any item has an Anyone (anonymous) link. ${r.sharingChecked ? `${plural(r.sharingChecked, "item")} with their own permissions were checked${r.sharingMore ? `, out of more` : ""}.` : "Only items with their own permissions are checked."}`,
    anyone.map((l) => ({ label: `${l.library}/${l.path}`, detail: `${l.roles}${l.expires ? `, expires ${l.expires.slice(0, 10)}` : ", never expires"}` })),
    "Replace Anyone links with links for specific people or the organisation, or set an expiry for Anyone links in the SharePoint admin center.");
  const org = r.links.filter((l) => l.scope === "Organisation");
  if (org.length) add("security", "sp-org-links", "Links for everyone in the organisation", "info", `${plural(org.length, "link")} anyone in the organisation can use.`, "For information.", org.slice(0, 50).map((l) => ({ label: `${l.library}/${l.path}`, detail: l.roles })), "Check these items are meant for everyone in the organisation.");

  const owners = spOwners(r);
  const ownerGuests = owners.filter((p) => p.guest);
  const ownersKnown = r.groups.some((g) => g.role === "Owners" || g.role === "Site admins" || g.role === "Microsoft 365 group owners");
  if (ownersKnown) {
    const rag: Rag = !owners.length || ownerGuests.length ? "red" : owners.length === 1 ? "amber" : "green";
    add("security", "sp-owners", "Owners", rag,
      !owners.length ? "The site has no owner." : ownerGuests.length ? `${plural(ownerGuests.length, "guest")} can manage the site.` : owners.length === 1 ? "The site has one owner, so no one else can look after it if they leave." : `${plural(owners.length, "owner")}.`,
      "Red with no owner or a guest owner, amber with only one owner.",
      owners.map((p) => ({ label: p.name, detail: `${p.email || p.login}${p.guest ? " (guest)" : ""}`, person: true })),
      "Give every site at least two owners from the organisation, and remove guests from the owners.");
  }
  const guests = spGuests(r).filter((g) => !ownerGuests.some((o) => o.name === g.name));
  if (guests.length) add("security", "sp-guests", "Guests with access", "amber", `${plural(guests.length, "person", "people")} from outside the organisation can open the site or some of its items.`, "Amber when anyone outside the organisation has access.",
    guests.map((g) => ({ label: g.name, detail: g.where, person: true })), "Check each guest still needs access; remove the ones who don't, or set guest access to expire in the SharePoint admin center.");

  const unique = r.libraries.reduce((n, l) => n + l.unique.length, 0);
  if (r.libraries.some((l) => l.listId)) {
    const rag: Rag = unique > UNIQUE_RED ? "red" : unique > UNIQUE_AMBER ? "amber" : "green";
    add("security", "sp-unique", "Folders and files with their own permissions", rag, `${plural(unique, "item")} with permissions different from their library${r.libraries.some((l) => l.uniqueMore) ? " (not every item was looked at)" : ""}.`,
      `Red above ${UNIQUE_RED}, amber above ${UNIQUE_AMBER}. Each one makes access harder to follow.`,
      r.libraries.flatMap((l) => l.unique.slice(0, 50).map((x) => ({ label: `${l.name}/${x.path}`, detail: x.folder ? "Folder" : "File" }))).slice(0, 200),
      "Share at the site or library level instead, and put items that need different access in their own library or site.", "M");
  }

  if (r.lastActivity) {
    const days = Math.floor((now.getTime() - new Date(r.lastActivity).getTime()) / 86_400_000);
    if (days > INACTIVE_DAYS) add("alm", "sp-inactive", "No recent activity", "amber", `Nothing has happened on the site for ${plural(days, "day")}.`, `Amber after ${INACTIVE_DAYS} days without activity.`, [{ label: "Last activity", detail: r.lastActivity.slice(0, 10) }], "Ask the owners whether the site is still needed; archive or delete it if not.");
    else add("alm", "sp-inactive", "Recent activity", "green", `Last activity ${r.lastActivity.slice(0, 10)}.`, `Amber after ${INACTIVE_DAYS} days without activity.`, [], "");
  }
  if (r.settings.label === null) add("alm", "sp-label", "Sensitivity label", "amber", "The site has no sensitivity label.", "Amber when the site has no sensitivity label.", [], "Apply a sensitivity label so the site's sharing and guest settings follow your organisation's rules.");
  else if (r.settings.label) add("alm", "sp-label", "Sensitivity label", "green", `Labelled ${r.settings.label}.`, "Amber when the site has no sensitivity label.", [], "");
  if (r.settings.readOnly || r.settings.lock) add("alm", "sp-locked", "Locked or read-only", "info", `The site is ${r.settings.lock ? `locked (${r.settings.lock})` : "read-only"}.`, "For information.", [], "");
  return out;
}

/** The tenant's findings: Anyone links allowed, and guests allowed to share on. Pure. */
export function spTenantFindings(t: SpTenant): Finding[] {
  const s = t.settings;
  if (!s) return [];
  const out: Finding[] = [];
  const anyone = s.sharing === "externalUserAndGuestSharing";
  out.push({ id: "sp-tenant-sharing", area: "security", title: "Tenant external sharing", rag: anyone ? "amber" : "green", summary: anyone ? "Anyone links are allowed across the tenant." : `External sharing: ${sharingName(s.sharing)}.`, criteria: "Amber when the tenant allows Anyone links.", evidence: [{ label: "Sharing", detail: sharingName(s.sharing) }, ...(s.allowedDomains.length ? [{ label: "Allowed domains", detail: s.allowedDomains.join(", ") }] : []), ...(s.blockedDomains.length ? [{ label: "Blocked domains", detail: s.blockedDomains.join(", ") }] : [])], recommendation: anyone ? "Limit sharing to New and existing guests in the SharePoint admin center, or set Anyone links to expire." : "" });
  if (s.resharing) out.push({ id: "sp-tenant-resharing", area: "security", title: "Guests can share on", rag: "amber", summary: "Guests can share items they don't own.", criteria: "Amber when guests may reshare.", evidence: [], recommendation: "Turn off \"Allow guests to share items they don't own\" in the SharePoint admin center." });
  return out;
}

/** The tenant's sharing level in words. */
export function sharingName(v: string): string {
  return ({ disabled: "Only people in your organisation", existingExternalUserSharingOnly: "Existing guests", externalUserSharingOnly: "New and existing guests", externalUserAndGuestSharing: "Anyone" } as Record<string, string>)[v] ?? (v || "Unknown");
}

/** The areas the findings fall in, as the health score needs them. Areas with no findings aren't run. */
export function spAreas(fs: Finding[]): { id: AreaId; name: string; red: number; amber: number; notRun?: boolean }[] {
  const names: Partial<Record<AreaId, string>> = { security: "Sharing and access", data: "Storage", alm: "Site settings and activity" };
  return (Object.keys(names) as AreaId[]).map((id) => {
    const counted = fs.filter((f) => f.area === id && f.rag !== "info");
    return { id, name: names[id]!, red: counted.filter((f) => f.rag === "red").length, amber: counted.filter((f) => f.rag === "amber").length, ...(counted.length ? {} : { notRun: true }) };
  });
}

/** A site's score from its findings (Settings › Health score applies). Pure. */
export function spScore(fs: Finding[], model?: ScoreModel): HealthScore {
  return healthScore(spAreas(fs), model);
}

// ------------------------------------------------------------------ names hidden, projects and Excel

/** The reports with people's names and addresses replaced by Person 1, Person 2… (the same person, the same number). Pure. */
export function pseudonymiseSp(reports: SpSiteReport[]): SpSiteReport[] {
  const names = new Map<string, string>();
  const p = (key: string) => names.get(key.toLowerCase()) ?? (names.set(key.toLowerCase(), `Person ${names.size + 1}`), names.get(key.toLowerCase())!);
  const person = (x: SpPerson): SpPerson => (x.group ? x : { ...x, name: p(x.email || x.login), login: p(x.email || x.login), ...(x.email ? { email: p(x.email) } : {}) });
  return reports.map((r) => ({ ...r, groups: r.groups.map((g) => ({ ...g, people: g.people.map(person) })), outside: r.outside.map((o) => ({ ...o, name: p(o.email || o.name), email: p(o.email || o.name) })) }));
}

/** The project a site probably belongs to, from its name and address ("Contoso HR" or /sites/contoso-hr → Contoso). Undefined when none or several match. Pure. */
export function suggestSpProject(site: Pick<SpSite, "name" | "url">, projects: { name: string; environments: string[] }[], dataverse: { name: string; label?: string | null; url: string }[]): string | undefined {
  const slug = (() => {
    try {
      return decodeURIComponent(new URL(site.url).pathname.split("/").filter(Boolean).pop() ?? "");
    } catch {
      return "";
    }
  })();
  return suggestBcProject(`${site.name} ${slug}`, projects, dataverse);
}

/** Every site's findings, libraries, top folders, people, sharing links and items with their own permissions as CSV, for Excel. Pure. */
export function spCsv(reports: SpSiteReport[], tenant?: SpTenant, now = new Date()): string {
  const head = ["Site", "Address", "Kind", "Name", "Detail", "Rating, size or role", "Library or group"];
  const rows: string[][] = [];
  if (tenant) for (const f of spTenantFindings(tenant)) rows.push(["Tenant", tenant.hostname ?? "", "Check", f.title, f.summary, f.rag, ""]);
  for (const r of reports) {
    const s = [r.site.name, r.site.url];
    for (const f of spFindings(r, now)) {
      if (!f.evidence.length) rows.push([...s, "Check", f.title, f.summary, f.rag, ""]);
      for (const ev of f.evidence) rows.push([...s, "Check", f.title, `${ev.label}${ev.detail ? `: ${ev.detail}` : ""}`, f.rag, ev.group ?? ""]);
    }
    for (const l of r.libraries) {
      rows.push([...s, "Library", l.name, `${plural(l.files, "file")} at the top`, humanBytes(l.size ?? 0), ""]);
      for (const f of l.folders) rows.push([...s, "Folder", f.name, plural(f.items, "item"), humanBytes(f.size), l.name]);
      for (const x of l.unique) rows.push([...s, "Own permissions", x.path, x.folder ? "Folder" : "File", "", l.name]);
    }
    for (const g of r.groups) for (const p of g.people) rows.push([...s, "Person", p.name, `${p.email || p.login}${p.guest ? " (guest)" : ""}`, g.role, g.role]);
    for (const l of r.links) rows.push([...s, "Sharing link", l.path, `${l.scope}${l.expires ? `, expires ${l.expires.slice(0, 10)}` : ""}`, l.roles, l.library]);
    for (const o of r.outside) rows.push([...s, "Outside the organisation", o.name, `${o.email} on ${o.path}`, "", o.library]);
    for (const err of r.errors) rows.push([...s, "Couldn't read", "", err, "", ""]);
  }
  return [head, ...rows].map((row) => row.map((c) => csvCell(c)).join(",")).join("\r\n");
}
