import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { cachedDays } from "./daycache.js";
import { join } from "node:path";
import { odataValue, type DataverseClient } from "./dataverse.js";
import type { TokenSource } from "./auth.js";

/**
 * What one person has done, from Dataverse's audit log: creates, updates, deletes, owner changes,
 * shares, sign-ins and security changes. Exports (Export to Excel and the like) aren't in that log:
 * they're in Microsoft Purview, searched separately (see startExportSearch). Reads only.
 */

export type Category = "created" | "updated" | "deleted" | "assigned" | "shared" | "signin" | "security" | "other";

/** Dataverse audit action codes, grouped into what people mean by them. */
const CATEGORY_OF: Record<number, Category> = {
  1: "created", 61: "created", 115: "created",
  2: "updated", 4: "updated", 5: "updated", 12: "updated", 16: "updated", 17: "updated", 18: "updated", 20: "updated", 21: "updated", 24: "updated", 25: "updated", 41: "updated", 44: "updated", 45: "updated", 33: "updated", 34: "updated",
  3: "deleted", 100: "deleted", 101: "deleted",
  13: "assigned",
  14: "shared", 48: "shared", 49: "shared",
  64: "signin", 65: "signin",
  53: "security", 54: "security", 55: "security", 56: "security", 57: "security", 58: "security", 59: "security", 31: "security", 32: "security", 35: "security", 36: "security",
  102: "security", 103: "security", 104: "security", 105: "security", 106: "security", 107: "security", 108: "security", 109: "security", 110: "security", 111: "security", 112: "security", 113: "security"
};
/** The kind of change an audit action number is (create, update, delete, share, sign-in…), for grouping on the Audit explorer page. */
export const categoryOf = (action: number): Category => CATEGORY_OF[action] ?? "other";

export interface Person {
  id: string;
  name: string;
  login: string;
  disabled: boolean;
  /** A person, an application user (an integration or a flow's service account), or a built-in account like SYSTEM. */
  kind?: "person" | "application" | "system";
  appId?: string;
}

export interface ActivityEntry {
  id: string;
  at: string;
  category: Category;
  /** Dataverse's own name for it, e.g. "Update", "Assign", "User Access via Web". */
  action: string;
  table: string;
  record: string;
  recordId?: string;
  /** For updates: each changed column, old and new value. For deletes: the record's values before. */
  changes: { column: string; old: string; new: string }[];
  /** When a plug-in or integration acted for someone else: the account that actually made the call. */
  callingUser?: string;
  /** Changes made together in one transaction share this. */
  transactionId?: string;
  /** Who made it (shown when looking at the whole environment rather than one person). */
  by?: string;
}

export interface PersonActivity {
  env: string;
  person?: Person;
  entries: ActivityEntry[];
  /** More entries exist than were read (the limit is 5,000 per environment). */
  truncated: boolean;
  /** With the per-day copy: days read from it, and days read from the environment this time. */
  savedDays?: number;
  newDays?: number;
  counts: Record<Category, number>;
}

const fv = (r: Record<string, unknown>, k: string) => r[`${k}@OData.Community.Display.V1.FormattedValue`] as string | undefined;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** People whose name or sign-in contains the text (enabled and disabled; disabled people's history still counts). */
type RawUser = { systemuserid: string; fullname: string; domainname?: string; isdisabled?: boolean; applicationid?: string | null; accessmode?: number };

/**
 * How a person is looked up in every environment: their sign-in; for an application user (integrations,
 * flows' service accounts) "app:<application ID>", the same everywhere; for built-in accounts with neither
 * (SYSTEM, INTEGRATION) "name:<name>".
 */
const loginOf = (u: RawUser) => (u.domainname ? u.domainname.toLowerCase() : u.applicationid ? `app:${u.applicationid.toLowerCase()}` : `name:${u.fullname}`);
const kindOf = (u: RawUser): Person["kind"] => (u.applicationid ? "application" : u.domainname ? "person" : "system");
const toPerson = (u: RawUser): Person => ({ id: u.systemuserid, name: u.fullname, login: loginOf(u), disabled: !!u.isdisabled, kind: kindOf(u), appId: u.applicationid ?? undefined });

/** People whose name or sign-in contains the text: people, application users and built-in accounts (disabled ones too). */
export async function findPeople(client: DataverseClient, text: string): Promise<Person[]> {
  const t = text.trim();
  if (t.length < 2) return [];
  const q = odataValue(t);
  const r = await client.get<{ value: RawUser[] }>(
    `systemusers?$select=systemuserid,fullname,domainname,isdisabled,applicationid,accessmode&$filter=contains(fullname,${q}) or contains(domainname,${q})&$orderby=fullname&$top=25`
  );
  return r.value.map(toPerson);
}

/** The person with exactly this sign-in (or app:<ID>, name:<name>), in this environment. */
export async function personByLogin(client: DataverseClient, login: string): Promise<Person | undefined> {
  const l = login.trim();
  const filter = l.startsWith("app:") && GUID.test(l.slice(4)) ? `applicationid eq ${l.slice(4)}` : l.startsWith("name:") ? `fullname eq ${odataValue(l.slice(5))} and domainname eq null` : `domainname eq ${odataValue(l)}`;
  const r = await client.get<{ value: RawUser[] }>(`systemusers?$select=systemuserid,fullname,domainname,isdisabled,applicationid,accessmode&$filter=${filter}&$top=1`);
  return r.value[0] ? toPerson(r.value[0]) : undefined;
}

const emptyCounts = (): Record<Category, number> => ({ created: 0, updated: 0, deleted: 0, assigned: 0, shared: 0, signin: 0, security: 0, other: 0 });

function toEntry(r: Record<string, unknown>): ActivityEntry {
  const category = categoryOf(Number(r.action));
  let changes: ActivityEntry["changes"] = [];
  try {
    const cd = JSON.parse(String(r.changedata ?? "")) as { changedAttributes?: { logicalName: string; oldValue?: unknown; newValue?: unknown }[] };
    changes = (cd.changedAttributes ?? []).map((c) => ({ column: c.logicalName, old: c.oldValue == null ? "" : String(c.oldValue), new: c.newValue == null ? "" : String(c.newValue) }));
  } catch {
    /* no change data (sign-ins, older entries) */
  }
  // A deleted record has no name any more: use its name column from the values kept with the delete.
  let record = fv(r, "_objectid_value") ?? "";
  if (!record && category === "deleted") {
    // The table's name column: name, fullname, title, subject, or a custom one like new_name.
    const named = changes.find((c) => /^(name|fullname|title|subject)$/.test(c.column)) ?? changes.find((c) => /_(name|title)$/.test(c.column));
    record = named?.old || named?.new || "";
  }
  return {
    id: String(r.auditid),
    at: String(r.createdon),
    category,
    action: fv(r, "action") ?? String(r.action ?? ""),
    table: String(r.objecttypecode ?? ""),
    record,
    recordId: r._objectid_value ? String(r._objectid_value) : undefined,
    changes,
    callingUser: r._callinguserid_value && r._callinguserid_value !== r._userid_value ? fv(r, "_callinguserid_value") ?? String(r._callinguserid_value) : undefined,
    transactionId: r.transactionid ? String(r.transactionid) : undefined,
    by: fv(r, "_userid_value") ?? (r._userid_value ? String(r._userid_value) : undefined)
  };
}

const tableFilter = (table?: string) => {
  if (!table) return "";
  if (!/^[a-z0-9_]{1,128}$/i.test(table)) throw new Error(`Not a table name: ${table}`);
  return ` and objecttypecode eq '${table.toLowerCase()}'`;
};

/**
 * Audit entries from `from` up to (not including) `to`, newest first: one person's (by their user ID),
 * or everyone's when personId is undefined. `more` when there were over `max`.
 */
async function readAudits(client: DataverseClient, personId: string | undefined, from: Date, to: Date | undefined, table: string | undefined, max: number, onRows?: (n: number) => void): Promise<{ entries: ActivityEntry[]; more: boolean }> {
  let filter = `${personId ? `_userid_value eq ${personId} and ` : ""}createdon ge ${from.toISOString()}`;
  if (to) filter += ` and createdon lt ${to.toISOString()}`;
  filter += tableFilter(table);
  const rows = await client.getAll<Record<string, unknown>>(`audits?$select=auditid,createdon,action,operation,objecttypecode,_objectid_value,_userid_value,_callinguserid_value,transactionid,changedata&$filter=${filter}&$orderby=createdon desc`, max + 1, onRows);
  return { entries: rows.slice(0, max).map(toEntry), more: rows.length > max };
}

function summarise(env: string, person: Person, entries: ActivityEntry[], truncated: boolean, extra: Partial<PersonActivity> = {}): PersonActivity {
  const counts = emptyCounts();
  for (const e of entries) counts[e.category]++;
  return { env, person, entries, truncated, counts, ...extra };
}

/**
 * Everything the audit log has for this person in the period, newest first. With `cacheDir` (your own
 * machine), finished days are kept there, one file per day, so searching for the same person again only
 * reads the days not kept yet, plus today. Past days don't change, so a kept day is never read again.
 */
export type ActivityProgress = { read: number; savedDays?: number; daysToRead?: number };

/** Everything one person did in an environment between two dates, from the audit log: records created, changed and deleted, sharing and sign-ins. Finished days are cached on disk so a repeat search only reads what's new. */
export async function personActivity(client: DataverseClient, login: string, since: Date, opts: { until?: Date; table?: string; max?: number; cacheDir?: string; now?: Date; progress?: (p: ActivityProgress) => void } = {}): Promise<PersonActivity> {
  const person = await personByLogin(client, login);
  if (!person) return { env: client.env.name, entries: [], truncated: false, counts: emptyCounts() };
  if (!GUID.test(person.id)) throw new Error("Unexpected user ID");
  if (opts.cacheDir && !opts.until) return cachedActivity(client, person, since, { ...opts, cacheDir: opts.cacheDir });
  const until = opts.until ? new Date(opts.until.getTime() + 1) : undefined;
  const r = await readAudits(client, person.id, since, until, opts.table, opts.max ?? 5000, (n) => opts.progress?.({ read: n }));
  return summarise(client.env.name, person, r.entries, r.more);
}

// ------------------------------------------------------------------ the per-day copy (your own machine)

/**
 * Everything the audit log has for the whole environment in the period (everyone, not one person),
 * newest first, optionally for one table: up to `max` (5,000) entries, with `truncated` when there are
 * more (read the next, older batch with `until`). Each entry says who made it. Reads only; not kept
 * between searches, since the environment's log keeps growing.
 *
 * Called by: GET /api/auditexplorer/activity?everyone=1 (server/routes/auditexplorer.ts).
 */
export async function environmentActivity(client: DataverseClient, since: Date, opts: { until?: Date; table?: string; max?: number; progress?: (p: ActivityProgress) => void } = {}): Promise<PersonActivity> {
  const until = opts.until ? new Date(opts.until.getTime() + 1) : undefined;
  const r = await readAudits(client, undefined, since, until, opts.table, opts.max ?? 5000, (n) => opts.progress?.({ read: n }));
  const counts = emptyCounts();
  for (const e of r.entries) counts[e.category]++;
  return { env: client.env.name, entries: r.entries, truncated: r.more, counts };
}

/** The folder for one person in one environment: <cache>/<environment host>/<hash of the sign-in>. */
export function personCacheDir(cacheDir: string, envUrl: string, login: string): string {
  return join(cacheDir, new URL(envUrl).hostname, createHash("sha256").update(login.toLowerCase()).digest("hex").slice(0, 32));
}

async function cachedActivity(client: DataverseClient, person: Person, since: Date, opts: { table?: string; cacheDir: string; now?: Date; max?: number; progress?: (p: ActivityProgress) => void }): Promise<PersonActivity> {
  const r = await cachedDays<ActivityEntry>({
    dir: personCacheDir(opts.cacheDir, client.env.url, person.login),
    since,
    now: opts.now,
    max: opts.max,
    label: { env: client.env.url, login: person.login },
    // Every table is kept, so a later search for one table needs nothing new.
    progress: opts.progress,
    read: async (from, to, max, onRows) => {
      const x = await readAudits(client, person.id, from, to, undefined, max, onRows);
      return { items: x.entries, more: x.more };
    },
    at: (e) => e.at
  });
  const table = opts.table?.toLowerCase();
  const entries = table ? r.items.filter((e) => e.table === table) : r.items;
  return summarise(client.env.name, person, entries, r.truncated, { savedDays: r.savedDays, newDays: r.newDays });
}

/** Removes the kept copies: for one person, or everyone. */
export function clearAuditCache(cacheDir: string, envUrls: string[], login?: string): void {
  if (!login) return rmSync(cacheDir, { recursive: true, force: true });
  for (const u of envUrls) rmSync(personCacheDir(cacheDir, u, login), { recursive: true, force: true });
}

// ------------------------------------------------------------------ exports, from Microsoft Purview

/**
 * Exports and reads are recorded by Dataverse's activity logging in Microsoft Purview (the Microsoft 365
 * audit log), not in the environment. Searching it is a query that runs for a few minutes: start it here,
 * then check it with exportSearchResult. Needs the person signed in to be allowed to read the audit log
 * (a Purview audit role) and the sign-in app to be allowed the AuditLogsQuery permission.
 */
type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{ status: number; ok: boolean; text(): Promise<string> }>;

const GRAPH = "https://graph.microsoft.com/v1.0/security/auditLog/queries";

/** Thrown when a Microsoft Purview audit search fails (no permission, search timed out…), with a message saying what to do. */
export class PurviewError extends Error {}

async function graph(tokens: TokenSource, method: string, url: string, body?: unknown, fetchImpl: Fetch = globalThis.fetch as unknown as Fetch) {
  let token: string;
  try {
    token = await tokens.token("https://graph.microsoft.com/");
  } catch (e) {
    throw new PurviewError(`Couldn't get permission to search Microsoft Purview: ${(e as Error).message.split("\n")[0]}`);
  }
  const r = await fetchImpl(url, { method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json" }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
  const text = await r.text();
  let j: Record<string, unknown> = {};
  try {
    j = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    /* not JSON */
  }
  if (!r.ok) {
    const msg = ((j.error as { message?: string } | undefined)?.message ?? text).split("\n")[0]!.slice(0, 200);
    if (r.status === 401 || r.status === 403) {
      throw new PurviewError(`Microsoft Purview refused the search (${r.status}). Searching the audit log needs a Purview audit role (Audit Reader or Audit Logs) and the console's sign-in app to be allowed "AuditLogsQuery-CRM.Read.All" in Entra. Until then, search exports in the Purview portal (Audit › Search, activities "Exported to Excel"). ${msg}`);
    }
    throw new PurviewError(`Microsoft Purview: ${msg}`);
  }
  return j;
}

export interface ExportEntry {
  at: string;
  operation: string;
  table?: string;
  environment?: string;
  rows?: number;
  detail?: string;
}

/** Starts a Purview audit search for this person's Dynamics 365 / Dataverse activity. Returns its ID. */
export async function startExportSearch(tokens: TokenSource, login: string, since: Date, until: Date, fetchImpl?: Fetch): Promise<string> {
  const j = await graph(tokens, "POST", GRAPH, {
    displayName: `Env Console: exports by ${login}`,
    filterStartDateTime: since.toISOString(),
    filterEndDateTime: until.toISOString(),
    recordTypeFilters: ["crm"],
    userPrincipalNameFilters: [login]
  }, fetchImpl);
  if (!j.id) throw new PurviewError("Microsoft Purview didn't start the search");
  return String(j.id);
}

/** Exports, downloads and bulk reads from a finished search, or the search's status while it runs. */
export async function exportSearchResult(tokens: TokenSource, id: string, fetchImpl?: Fetch): Promise<{ status: string; entries: ExportEntry[] }> {
  if (!/^[0-9a-zA-Z-]{8,80}$/.test(id)) throw new PurviewError("Not a search ID");
  const q = await graph(tokens, "GET", `${GRAPH}/${id}`, undefined, fetchImpl);
  const status = String(q.status ?? "unknown");
  if (status !== "succeeded") return { status, entries: [] };
  const entries: ExportEntry[] = [];
  let next: string | undefined = `${GRAPH}/${id}/records?$top=1000`;
  while (next && entries.length < 5000) {
    const page = await graph(tokens, "GET", next, undefined, fetchImpl);
    for (const rec of (page.value as Record<string, unknown>[]) ?? []) {
      const op = String(rec.operation ?? "");
      // Only exports and bulk reads: everything else is already in Dataverse's own audit log above.
      if (!/export|download|retrievemultiple|print|bulk/i.test(op)) continue;
      const data = (rec.auditData ?? {}) as Record<string, unknown>;
      const fields = new Map(((data.Fields as { Name?: string; Value?: string }[]) ?? []).map((f) => [String(f.Name ?? "").toLowerCase(), f.Value]));
      entries.push({
        at: String(rec.createdDateTime ?? data.CreationTime ?? ""),
        operation: op,
        table: String(data.EntityName ?? fields.get("entityname") ?? "") || undefined,
        environment: String(data.InstanceUrl ?? data.CrmOrganizationUniqueName ?? "") || undefined,
        rows: data.ItemCount !== undefined ? Number(data.ItemCount) : fields.get("resultcount") !== undefined ? Number(fields.get("resultcount")) : undefined,
        detail: String(data.Query ?? data.QueryString ?? fields.get("query") ?? "").slice(0, 300) || undefined
      });
    }
    next = page["@odata.nextLink"] as string | undefined;
  }
  return { status, entries: entries.sort((a, b) => b.at.localeCompare(a.at)) };
}

// ------------------------------------------------------------------ jobs that delete or import in bulk

export interface BulkJob {
  kind: "bulk delete" | "import" | "other";
  name: string;
  /** Who created or owns it, and whether that's the person being looked at. */
  by?: string;
  byThisPerson: boolean;
  started?: string;
  completed?: string;
  status?: string;
  /** For bulk deletes: records deleted and records that couldn't be. */
  deleted?: number;
  failed?: number;
  recurring?: boolean;
}

/** Bulk delete and import jobs in the period: the usual cause of many deletes nobody ran by hand. */
export async function bulkJobs(client: DataverseClient, login: string, since: Date, until?: Date): Promise<BulkJob[]> {
  const person = await personByLogin(client, login);
  const pid = person?.id.toLowerCase();
  const settle = <T>(p: Promise<T[]>) => p.catch(() => [] as T[]);
  const [deletes, jobs] = await Promise.all([
    settle(client.getAll<Record<string, unknown>>(`bulkdeleteoperations?$select=name,successcount,failurecount,isrecurring,createdon,statecode,statuscode,_createdby_value,_ownerid_value&$filter=(createdon ge ${since.toISOString()} or modifiedon ge ${since.toISOString()})${until ? ` and createdon lt ${until.toISOString()}` : ""}&$orderby=createdon desc`, 500)),
    // Bulk delete (13), import (5) and import sub-process (17) system jobs.
    settle(client.getAll<Record<string, unknown>>(`asyncoperations?$select=name,operationtype,statuscode,startedon,completedon,_ownerid_value,_createdby_value&$filter=(operationtype eq 13 or operationtype eq 5 or operationtype eq 17) and startedon ge ${since.toISOString()}${until ? ` and startedon lt ${until.toISOString()}` : ""}&$orderby=startedon desc`, 500))
  ]);
  const mine = (r: Record<string, unknown>) => !!pid && [r._createdby_value, r._ownerid_value].some((v) => String(v ?? "").toLowerCase() === pid);
  const out: BulkJob[] = deletes.map((r) => ({
    kind: "bulk delete",
    name: String(r.name ?? ""),
    by: fv(r, "_createdby_value") ?? fv(r, "_ownerid_value"),
    byThisPerson: mine(r),
    started: String(r.createdon ?? ""),
    status: fv(r, "statuscode") ?? fv(r, "statecode"),
    deleted: r.successcount !== undefined ? Number(r.successcount) : undefined,
    failed: r.failurecount !== undefined ? Number(r.failurecount) : undefined,
    recurring: !!r.isrecurring
  }));
  for (const r of jobs) {
    const type = Number(r.operationtype);
    // A bulk delete's own job is already listed above (with its counts).
    if (type === 13 && out.some((b) => b.kind === "bulk delete" && b.name === String(r.name ?? ""))) continue;
    out.push({
      kind: type === 13 ? "bulk delete" : type === 5 || type === 17 ? "import" : "other",
      name: String(r.name ?? ""),
      by: fv(r, "_createdby_value") ?? fv(r, "_ownerid_value"),
      byThisPerson: mine(r),
      started: r.startedon ? String(r.startedon) : undefined,
      completed: r.completedon ? String(r.completedon) : undefined,
      status: fv(r, "statuscode")
    });
  }
  return out.sort((a, b) => Number(b.byThisPerson) - Number(a.byThisPerson) || String(b.started ?? "").localeCompare(String(a.started ?? "")));
}
