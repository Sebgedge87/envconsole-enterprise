/**
 * Audit explorer (function 19): what one person, or the whole environment, has done according to
 * Dataverse's audit log; a record's whole history from a pasted link, with before and after values side
 * by side; the bulk delete and import jobs in the period; and what probably made a change. Reads only.
 *
 * The original console also started Microsoft Purview audit searches. Starting one is a POST to the
 * client's tenant, so it is left out until it is agreed as a change kind (see docs/HANDOFF.md).
 */
import { bulkJobs, categoryOf, environmentActivity, findPeople, personActivity, type ActivityEntry, type Category, type Person } from "../../../legacy/src/core/auditexplorer.js";
import { findOrigin } from "../../../legacy/src/core/auditorigin.js";
import type { DataverseClient } from "../../../legacy/src/core/dataverse.js";
import { sinceDate, untilDate } from "../../../legacy/src/core/util.js";
import { DATAVERSE } from "../../../connectors/dataverse/index.js";
import { GRAPH, graphReader } from "../../../connectors/graph/index.js";
import type { ChangeKind, Writer } from "../../../platform/changes/changes.js";
import type { ChangeRunner } from "../../../platform/changes/runners.js";
import type { ConnectorHub } from "../../../platform/connect/hub.js";
import type { Environment } from "../../../platform/directory/directory.js";
import { can } from "../../../platform/identity/permissions.js";
import { buildXlsx, type XCell } from "../../../platform/documents/xlsx.js";
import { auditSummary, renderAuditHtml, renderAuditCsv } from "../../../legacy/src/core/auditsummary.js";
import { csvWorkbook } from "../../../legacy/src/core/sheetexport.js";
import { legacyClient, legacyEnv } from "../../../platform/legacy/bridge.js";
import type { RouteCall, RouteHandler } from "../../../platform/http/server.js";
import { HttpError } from "../../../platform/http/server.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";
import { everyDataverse } from "../shared/every.js";

const F = "audit-explorer";
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOGIN = /^(name:[^'"<>]{1,200}|[^\s'"<>]{3,256})$/;
const GRAPH_BASE = "https://graph.microsoft.com/v1.0/";

/** The audit explorer module's manifest. */
export const AUDITEXPLORER_MANIFEST: ModuleManifest = {
  id: "auditexplorer",
  version: "1.0.0",
  name: "Audit explorer",
  dependsOn: [],
  permissions: [
    { id: "auditexplorer.read", name: "Explore the audit log", description: "See what people did, a record's history, bulk jobs, Purview queries and where a change came from." },
    { id: "auditexplorer.change", name: "Start Purview audit searches", description: "Start a Microsoft Purview audit log search in the client's tenant through the change route." }
  ],
  features: [{ id: F, name: "Audit explorer", plan: "professional", useCases: ["auditexplorer"] }],
  routes: [
    { method: "GET", path: "/api/auditexplorer/summary", permission: "auditexplorer.read", feature: F },
    { method: "GET", path: "/api/auditexplorer/people", permission: "auditexplorer.read", feature: F },
    { method: "GET", path: "/api/auditexplorer/activity", permission: "auditexplorer.read", feature: F },
    { method: "GET", path: "/api/auditexplorer/record", permission: "auditexplorer.read", feature: F },
    { method: "GET", path: "/api/auditexplorer/jobs", permission: "auditexplorer.read", feature: F },
    { method: "GET", path: "/api/auditexplorer/origin", permission: "auditexplorer.read", feature: F },
    { method: "GET", path: "/api/auditexplorer/purview", permission: "auditexplorer.read", feature: F },
    { method: "POST", path: "/api/auditexplorer/purview/start", permission: "auditexplorer.change", feature: F, changesClientSystem: true }
  ],
  pages: [{ route: "#/auditexplorer", title: "Audit explorer", group: "Access & security", permission: "auditexplorer.read", feature: F }],
  jobs: [],
  reports: [{ id: "audit.summary", name: "Sign-ins and audit", audience: "internal", formats: ["xlsx", "html"], feature: F,
    description: "Live Dataverse sign-ins and changes by person and table. Contains personal data.",
    page: "#/auditexplorer", route: "/api/auditexplorer/summary", ask: { environment: "environment" } }],
  mcpTools: [],
  useCases: ["auditexplorer"]
};

/** A record a link points at: its table and ID, and the environment address if the link had one. */
export interface RecordRef {
  table: string;
  id: string;
  host?: string;
}

/**
 * Reads a pasted record link (a model-driven app address with etn= and id=, or a Web API address such as
 * .../api/data/v9.2/accounts(<id>)), or "table:id". Returns undefined when it isn't one. Pure.
 */
export function parseRecordLink(text: string): RecordRef | undefined {
  const t = text.trim();
  const plain = /^([a-z0-9_]{1,128})\s{0,10}[:/ ]\s{0,10}\{?([0-9a-f-]{36})\}?$/i.exec(t);
  if (plain && GUID.test(plain[2]!)) return { table: plain[1]!.toLowerCase(), id: plain[2]!.toLowerCase() };
  let url: URL;
  try {
    url = new URL(t);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:") return undefined;
  // Model-driven apps put the record in the query, or in the hash after #.
  const params = new URLSearchParams([url.search.slice(1), url.hash.replace(/^#/, "")].filter(Boolean).join("&"));
  const etn = params.get("etn") ?? undefined;
  const id = (params.get("id") ?? "").replace(/[{}]/g, "");
  if (etn && /^[a-z0-9_]{1,128}$/i.test(etn) && GUID.test(id)) return { table: etn.toLowerCase(), id: id.toLowerCase(), host: url.hostname.toLowerCase() };
  // Web API: .../api/data/v9.x/<entity set>(<id>) — the entity set name stands in for the table until looked up.
  const api = /\/api\/data\/v[\d.]+\/([a-z0-9_]{1,128})\(\{?([0-9a-f-]{36})\}?\)/i.exec(url.pathname);
  if (api && GUID.test(api[2]!)) return { table: `set:${api[1]!.toLowerCase()}`, id: api[2]!.toLowerCase(), host: url.hostname.toLowerCase() };
  return undefined;
}

const fv = (r: Record<string, unknown>, k: string) => r[`${k}@OData.Community.Display.V1.FormattedValue`] as string | undefined;

/** One audit row as an entry, the same way the original's person view reads them. Pure. */
export function toEntry(r: Record<string, unknown>): ActivityEntry {
  const category = categoryOf(Number(r.action));
  let changes: ActivityEntry["changes"] = [];
  try {
    const cd = JSON.parse(String(r.changedata ?? "")) as { changedAttributes?: { logicalName: string; oldValue?: unknown; newValue?: unknown }[] };
    changes = (cd.changedAttributes ?? []).map((c) => ({ column: c.logicalName, old: c.oldValue == null ? "" : String(c.oldValue), new: c.newValue == null ? "" : String(c.newValue) }));
  } catch {
    /* no change data (sign-ins, older entries) */
  }
  return {
    id: String(r.auditid),
    at: String(r.createdon),
    category,
    action: fv(r, "action") ?? String(r.action ?? ""),
    table: String(r.objecttypecode ?? ""),
    record: fv(r, "_objectid_value") ?? "",
    recordId: r._objectid_value ? String(r._objectid_value) : undefined,
    changes,
    callingUser: r._callinguserid_value && r._callinguserid_value !== r._userid_value ? fv(r, "_callinguserid_value") ?? String(r._callinguserid_value) : undefined,
    transactionId: r.transactionid ? String(r.transactionid) : undefined,
    by: fv(r, "_userid_value") ?? (r._userid_value ? String(r._userid_value) : undefined)
  };
}

/** A record's history: every audit entry, newest first, and each changed column's value now. */
export interface RecordHistory {
  table: string;
  id: string;
  name: string;
  entries: ActivityEntry[];
  truncated: boolean;
  /** The column's current value, for columns the history mentions (absent when the record can't be read, e.g. deleted). */
  now?: Record<string, string>;
  deleted: boolean;
}

/** Reads one record's audit history and its current values. Reads only. */
export async function recordHistory(client: DataverseClient, ref: RecordRef, max = 2000): Promise<RecordHistory> {
  let table = ref.table;
  if (table.startsWith("set:")) {
    const set = table.slice(4);
    const r = await client.get<{ value: { LogicalName: string }[] }>(`EntityDefinitions?$select=LogicalName&$filter=EntitySetName eq '${set}'`);
    if (!r.value[0]) throw new HttpError(400, `No table uses the address name ${set}.`);
    table = r.value[0].LogicalName;
  }
  if (!/^[a-z0-9_]{1,128}$/.test(table) || !GUID.test(ref.id)) throw new HttpError(400, "That isn't a record link.");
  const rows = await client.getAll<Record<string, unknown>>(`audits?$select=auditid,createdon,action,operation,objecttypecode,_objectid_value,_userid_value,_callinguserid_value,transactionid,changedata&$filter=_objectid_value eq ${ref.id}&$orderby=createdon desc`, max + 1);
  const entries = rows.slice(0, max).map(toEntry);
  const columns = [...new Set(entries.flatMap((e) => e.changes.map((c) => c.column)))].filter((c) => /^[a-z0-9_]{1,128}$/.test(c));
  let now: Record<string, string> | undefined;
  let name = entries.find((e) => e.record)?.record ?? "";
  let deleted = entries.some((e) => e.category === "deleted");
  try {
    const def = await client.get<{ EntitySetName: string; PrimaryNameAttribute?: string }>(`EntityDefinitions(LogicalName='${table}')?$select=EntitySetName,PrimaryNameAttribute`);
    const pick = [...new Set([...(def.PrimaryNameAttribute ? [def.PrimaryNameAttribute] : []), ...columns])].slice(0, 120);
    const rec = await client.get<Record<string, unknown>>(`${def.EntitySetName}(${ref.id})${pick.length ? ("?$select=" + pick.join(",")) : ""}`);
    now = {};
    for (const c of columns) {
      const v = rec[c] ?? rec[`_${c}_value`];
      now[c] = fv(rec, c) ?? fv(rec, `_${c}_value`) ?? (v == null ? "" : String(v));
    }
    if (def.PrimaryNameAttribute && rec[def.PrimaryNameAttribute]) name = String(rec[def.PrimaryNameAttribute]);
    deleted = false;
  } catch {
    // Deleted, or no read access to the record: the history still shows.
  }
  return { table, id: ref.id, name, entries, truncated: rows.length > max, now, deleted };
}

/** The dates a request asks for: since (7d by default, or start..end) and the optional end. */
function periodOf(c: RouteCall): { since: Date; until?: Date; text: string } {
  const text = (c.query.get("since") || "7d").trim();
  try {
    return { since: sinceDate(text), until: untilDate(text), text };
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
}

/** The environments a request names (all Dataverse ones when it names none). */
const wanted = (c: RouteCall) => new Set((c.query.get("environments") ?? "").split(",").filter(Boolean));

/** Runs `read` in each wanted environment; the others answer null and aren't read. */
async function inWanted<T>(c: RouteCall, read: (client: DataverseClient, env: Environment) => Promise<T>) {
  const w = wanted(c);
  const out = await everyDataverse(c, async (client, env) => (!w.size || w.has(env.id) ? read(client, env) : null));
  for (const id of Object.keys(out.results)) if (out.results[id] === null) delete out.results[id];
  return { ...out, environments: out.environments.filter((e) => !w.size || w.has(e.id)) };
}

const CATEGORY_NAME: Record<Category, string> = { created: "Created", updated: "Updated", deleted: "Deleted", assigned: "Assigned", shared: "Shared", signin: "Signed in", security: "Security", other: "Other" };

/** Audit entries as a workbook, one row per changed column. Pure. */
export function activityWorkbook(title: string, sub: string, rows: { environment: string; entry: ActivityEntry }[]): Buffer {
  const H = (t: string): XCell => ({ v: t, s: "head" });
  const body: XCell[][] = [];
  for (const { environment, entry: e } of rows) {
    const base: XCell[] = [environment, e.at.slice(0, 19).replace("T", " "), CATEGORY_NAME[e.category], e.action, e.by ?? "", e.callingUser ?? "", e.table, e.record];
    if (!e.changes.length) body.push([...base, "", "", ""]);
    for (const ch of e.changes) body.push([...base, ch.column, ch.old, ch.new]);
  }
  return buildXlsx([{
    name: "Audit",
    rows: [[{ v: title, s: "title" }], [{ v: sub, s: "muted" }], [], ["Environment", "When (UTC)", "Kind", "Action", "By", "Through", "Table", "Record", "Column", "Before", "After"].map(H), ...body],
    widths: [14, 20, 12, 18, 26, 22, 20, 32, 26, 40, 40],
    freezeRow: 4
  }], { title });
}

/** The audit explorer module's route handlers. Every one reads only. */
export const AUDITEXPLORER_HANDLERS: Record<string, RouteHandler> = {
  // People (and application users) whose name or sign-in contains the text, across every environment.
  "GET /api/auditexplorer/summary": async c => {
    const env = await c.environment(c.query.get("environment"));
    if (env.kind !== "dataverse") throw new HttpError(400, "Choose a Dataverse environment.");
    const client = legacyClient(env, { hub: await c.systems(), connector: DATAVERSE });
    const result = await auditSummary(client, legacyEnv(env), { days: 30 });
    const name = "sign-ins-and-audit-" + env.id + "-" + new Date().toISOString().slice(0, 10);
    if (c.query.get("format") === "html") {
      const organisation = (await c.directory.clients()).find(x => x.id === c.ctx.clientId)?.name;
      return { file: renderAuditHtml([result], { client: organisation, preparedBy: c.ctx.principal.name }),
        type: "text/html; charset=utf-8", name: name + ".html" };
    }
    const notes = [env.name, "Changes over 30 days", !result.settings.userAccessAudit && "Sign-in logging off",
      result.signIns.error && "Sign-ins unavailable", result.changes.error && "Changes unavailable",
      (result.signIns.capped || result.changes.capped) && "Partial results"].filter(Boolean).join(" · ");
    return { file: csvWorkbook(renderAuditCsv([result]), "Sign-ins and audit", notes), type: XLSX, name: name + ".xlsx" };
  },
  "GET /api/auditexplorer/people": async (c) => {
    const text = (c.query.get("q") ?? "").trim();
    if (text.length < 2 || text.length > 200) return { people: [], errors: {} };
    const per = await everyDataverse(c, (client) => findPeople(client, text));
    const byLogin = new Map<string, Person & { environments: string[] }>();
    for (const [env, people] of Object.entries(per.results)) for (const p of people) {
      const hit = byLogin.get(p.login) ?? { ...p, environments: [] };
      hit.environments.push(env);
      byLogin.set(p.login, hit);
    }
    return { people: [...byLogin.values()].map(({ id: _id, ...p }) => p).sort((a, b) => a.name.localeCompare(b.name)).slice(0, 25), errors: per.errors };
  },
  // One person's activity (login=…), or everyone's (everyone=1), in the chosen environments. format=xlsx for Excel.
  "GET /api/auditexplorer/activity": async (c) => {
    const everyone = c.query.get("everyone") === "1";
    const login = (c.query.get("login") ?? "").trim().toLowerCase();
    if (!everyone && !LOGIN.test(login)) throw new HttpError(400, "Choose a person, or the whole environment.");
    const table = c.query.get("table") || undefined;
    if (table && !/^[a-z0-9_]{1,128}$/i.test(table)) throw new HttpError(400, "That isn't a table name.");
    const { since, until, text } = periodOf(c);
    const per = await inWanted(c, (client) => (everyone ? environmentActivity(client, since, { table, until }) : personActivity(client, login, since, { table, until })));
    if (c.query.get("format") === "xlsx") {
      const rows = per.environments.flatMap((e) => (per.results[e.id]?.entries ?? []).map((entry) => ({ environment: e.name, entry })));
      const who = everyone ? "Everyone" : Object.values(per.results).find((r) => r?.person)?.person?.name ?? login;
      return { file: activityWorkbook(`Audit: ${who}`, `${text}${table ? (", table " + table) : ""}. Read ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC.`, rows), type: XLSX, name: `audit-${everyone ? "everyone" : "person"}-${new Date().toISOString().slice(0, 10)}.xlsx` };
    }
    for (const r of Object.values(per.results)) if (r?.person) delete (r.person as Partial<Person>).id;
    return per;
  },
  // A record's history from a pasted link (or table:id). The link's address picks the environment when it matches one.
  "GET /api/auditexplorer/record": async (c) => {
    const ref = parseRecordLink(c.query.get("link") ?? "");
    if (!ref) throw new HttpError(400, "Paste a link to a record (open it in the app and copy the address), or type table:id.");
    if (!c.ctx.clientId) throw new HttpError(400, "Choose a client first.");
    const envs = (await c.directory.environments(c.ctx.clientId)).filter((e) => e.kind === "dataverse");
    const byHost = ref.host ? envs.find((e) => { try { return new URL(e.address).hostname.toLowerCase() === ref.host; } catch { return false; } }) : undefined;
    if (ref.host && !byHost) throw new HttpError(400, `The link is for ${ref.host}, which isn't one of this client's environments.`);
    const env = byHost ?? (await c.environment(c.query.get("environment")));
    if (env.kind !== "dataverse") throw new HttpError(400, "Record history is for Dataverse environments.");
    const h = await recordHistory(legacyClient(env, { hub: await c.systems(), connector: DATAVERSE }), ref);
    if (c.query.get("format") === "xlsx") {
      return { file: activityWorkbook(`History: ${h.name || h.id}`, `${h.table} ${h.id} in ${env.name}. Read ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC.`, h.entries.map((entry) => ({ environment: env.name, entry }))), type: XLSX, name: `record-history-${h.table}-${new Date().toISOString().slice(0, 10)}.xlsx` };
    }
    return { environment: { id: env.id, name: env.name, production: env.production }, ...h };
  },
  // Bulk delete and import jobs in the period, per environment: the usual cause of many deletes nobody ran by hand.
  "GET /api/auditexplorer/jobs": async (c) => {
    const login = (c.query.get("login") ?? "").trim().toLowerCase();
    if (login && !LOGIN.test(login)) throw new HttpError(400, "Choose a person.");
    const { since, until } = periodOf(c);
    return inWanted(c, (client) => bulkJobs(client, login || "name:-", since, until));
  },
  // What probably made one audited change: jobs, flows, plug-in steps and workflows around that moment.
  "GET /api/auditexplorer/origin": async (c) => {
    const env = await c.environment(c.query.get("environment"));
    if (env.kind !== "dataverse") throw new HttpError(400, "This is for Dataverse environments.");
    try {
      return await findOrigin(legacyClient(env, { hub: await c.systems(), connector: DATAVERSE }), {
        table: c.query.get("table") ?? "", recordId: c.query.get("record") || undefined, at: c.query.get("at") ?? "", category: c.query.get("category") ?? "", columns: (c.query.get("columns") ?? "").split(",").filter(Boolean)
      });
    } catch (e) {
      if (/^Not a /.test((e as Error).message)) throw new HttpError(400, (e as Error).message);
      throw e;
    }
  },
  // Existing Microsoft Purview audit log queries, or one query's records (format=csv for CSV export).
  "GET /api/auditexplorer/purview": async (c) => {
    if (!c.ctx.clientId) throw new HttpError(400, "Choose a client first.");
    const g = graphReader((await c.systems()).use(GRAPH));
    const qid = c.query.get("query")?.trim();
    if (qid) {
      if (!GUID.test(qid)) throw new HttpError(400, "Choose a valid Purview query.");
      const records = await g.all<{ id?: string; createdDateTime?: string; auditLogRecordType?: string; operation?: string; userPrincipalName?: string; objectId?: string; service?: string }>(
        `security/auditLog/queries/${qid}/records`,
        5000
      );
      if (c.query.get("format") === "csv") {
        const cell = (v: unknown) => {
          const s = String(v ?? "");
          const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
          return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
        };
        const rows = [["Date", "User", "Service", "Record type", "Operation", "Object"], ...records.map((r) => [r.createdDateTime, r.userPrincipalName, r.service, r.auditLogRecordType, r.operation, r.objectId])];
        return { file: rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n", type: "text/csv; charset=utf-8", name: `purview-audit-${qid.slice(0, 8)}.csv` };
      }
      return { queryId: qid, records };
    }
    const queries = await g.all<{ id: string; displayName?: string; status?: string; filterStartDateTime?: string; filterEndDateTime?: string; createdDateTime?: string }>("security/auditLog/queries");
    return { queries, canStart: can(c.ctx, c.access, "auditexplorer.change") };
  },
  // Starts a Microsoft Purview audit log query in the client's tenant (always approval-gated through the change route).
  "POST /api/auditexplorer/purview/start": async (c) => {
    if (!c.ctx.clientId) throw new HttpError(400, "Choose a client first.");
    const env = await c.environment(c.query.get("environment"));
    const body = (c.body ?? {}) as { displayName?: unknown; from?: unknown; to?: unknown; users?: unknown; recordTypes?: unknown; reason?: unknown };
    const item = parsePurviewSearch(body);
    const reason = typeof body.reason === "string" && body.reason.trim() ? { reason: body.reason.trim() } : {};
    const hub = await c.systems();
    return c.change(PURVIEW_SEARCH_CHANGE, { environmentId: env.id, items: [item], ...reason }, purviewStartWriter(hub));
  }
};

/** One Microsoft Purview audit log search request. */
export interface PurviewSearchItem {
  displayName: string;
  filterStartDateTime: string;
  filterEndDateTime: string;
  userPrincipalNameFilters?: string[];
  recordTypeFilters?: string[];
}

/** Change kind for starting a Purview audit log query in the client's tenant (always requires reason and approval). */
export const PURVIEW_SEARCH_CHANGE: ChangeKind<PurviewSearchItem> = {
  id: "auditexplorer.purview.start",
  name: "Start Purview audit search",
  risk: "medium",
  permission: "auditexplorer.change",
  alwaysReason: true,
  alwaysApproval: true,
  describe: (item) => `${item.displayName} (${item.filterStartDateTime.slice(0, 10)} to ${item.filterEndDateTime.slice(0, 10)})`
};

/** Validates a Purview audit search payload. */
export function parsePurviewSearch(input: unknown): PurviewSearchItem {
  const o = (input ?? {}) as Record<string, unknown>;
  const displayName = typeof o.displayName === "string" && o.displayName.trim() ? o.displayName.trim().slice(0, 120) : "";
  if (!displayName) throw new HttpError(400, "Enter a display name for the Purview search.");
  const start = String(o.filterStartDateTime ?? o.from ?? "").trim();
  const end = String(o.filterEndDateTime ?? o.to ?? "").trim();
  const sMs = Date.parse(start), eMs = Date.parse(end);
  if (!Number.isFinite(sMs) || !Number.isFinite(eMs) || eMs <= sMs)
    throw new HttpError(400, "Enter a valid start and end date (end must be after start).");
  const rawUsers = o.userPrincipalNameFilters ?? o.users;
  const users = Array.isArray(rawUsers) ? rawUsers.map((u) => String(u).trim()).filter(Boolean).slice(0, 20) : undefined;
  const rawTypes = o.recordTypeFilters ?? o.recordTypes;
  const recordTypes = Array.isArray(rawTypes) ? rawTypes.map((t) => String(t).trim()).filter(Boolean).slice(0, 20) : undefined;
  return {
    displayName,
    filterStartDateTime: new Date(sMs).toISOString(),
    filterEndDateTime: new Date(eMs).toISOString(),
    ...(users?.length ? { userPrincipalNameFilters: users } : {}),
    ...(recordTypes?.length ? { recordTypeFilters: recordTypes } : {})
  };
}

/** Creates the ticketed writer that starts a Purview audit log query via Microsoft Graph. */
export function purviewStartWriter(hub: ConnectorHub): Writer<PurviewSearchItem> {
  return async (item, _signal, ticket) => {
    const created = await hub.writer(ticket, GRAPH, GRAPH_BASE).send<{ id?: string; status?: string }>("POST", "security/auditLog/queries", item);
    return { before: { query: "none" }, after: { queryId: created?.id ?? "started", status: created?.status ?? "notStarted" } };
  };
}

/** Replays approved Purview audit search requests once. */
export const AUDITEXPLORER_RUNNER: ChangeRunner = async (call, kindId, rawItems) => {
  if (kindId !== PURVIEW_SEARCH_CHANGE.id) throw new HttpError(400, `Unknown audit explorer change kind "${kindId}".`);
  const items = rawItems.map(parsePurviewSearch);
  const hub = await call.systems();
  return {
    kind: PURVIEW_SEARCH_CHANGE as ChangeKind<unknown>,
    items: items as unknown[],
    writer: purviewStartWriter(hub) as Writer<unknown>
  };
};
