/**
 * Merge records: two accounts or two contacts, one kept and one merged into it. The check reads
 * both records and says what differs, which empty columns on the kept record could be filled from
 * the other, what Dataverse will move across, and anything that stops the merge. The merge itself
 * goes through the change route (always a reason and approval, one pair at a time) and calls
 * Dataverse's own Merge action, which moves the linked records and deactivates the merged record.
 */
import { DATAVERSE, dataverseBase, dataverseReader } from "../../../connectors/dataverse/index.js";
import type { ChangeKind, Writer } from "../../../platform/changes/changes.js";
import type { ChangeRunner } from "../../../platform/changes/runners.js";
import type { Reader } from "../../../platform/connect/contract.js";
import type { ConnectorHub } from "../../../platform/connect/hub.js";
import type { Environment } from "../../../platform/directory/directory.js";
import { HttpError, type RouteHandler } from "../../../platform/http/server.js";
import { can } from "../../../platform/identity/permissions.js";

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FV = "@OData.Community.Display.V1.FormattedValue";
/** The tables Merge works on here, with their set, id and name columns. */
export const MERGE_TABLES = {
  account: { set: "accounts", id: "accountid", name: "name" },
  contact: { set: "contacts", id: "contactid", name: "fullname" }
} as const;
type Table = keyof typeof MERGE_TABLES;
type Row = Record<string, unknown>;
type Plain = string | number | boolean;

/** Columns never offered for copying: keys, system columns, calculated and owner columns. */
const SYSTEM = /^(createdon|modifiedon|overriddencreatedon|versionnumber|statecode|statuscode|importsequencenumber|timezoneruleversionnumber|utcconversiontimezonecode|exchangerate|processid|stageid|traversedpath|merged|participatesinworkflow|entityimage.*|.*_base|address\d_addressid|address\d_composite|fullname|yomifullname|onholdtime|lastonholdtime|lastusedincampaign|msdyn_.*score.*|adx_.*|aging.*|.*_date|.*_state)$/i;

/** Whether a column can be copied from the merged record to the kept one. Pure. */
export function copyable(table: Table, column: string): boolean {
  return !column.startsWith("_") && !column.includes("@") && column !== MERGE_TABLES[table].id && !SYSTEM.test(column) && /^[a-z][a-z0-9_]*$/.test(column);
}

const empty = (v: unknown) => v === null || v === undefined || v === "";
const show = (r: Row, k: string) => {
  const f = r[`${k}${FV}`];
  if (typeof f === "string") return f;
  return empty(r[k]) ? "" : String(r[k]);
};

/** One column that differs between the two records. */
export interface Difference { column: string; kept: string; merged: string; keptEmpty: boolean; canCopy: boolean; lookup: boolean }

/** The columns that differ, and which can be copied to the kept record. Pure. */
export function differences(table: Table, kept: Row, merged: Row): Difference[] {
  const keys = new Set([...Object.keys(kept), ...Object.keys(merged)].filter((k) => !k.includes("@") && !k.startsWith("@")));
  const out: Difference[] = [];
  for (const k of keys) {
    const lookup = /^_\w+_value$/.test(k);
    if (lookup && /^_(owninguser|owningteam|owningbusinessunit|createdby|modifiedby|createdonbehalfby|modifiedonbehalfby|transactioncurrencyid|masterid)_value$/.test(k)) continue;
    if (!lookup && !copyable(table, k)) continue;
    const a = kept[k], b = merged[k];
    if (empty(b) && empty(a)) continue;
    if (JSON.stringify(a ?? null) === JSON.stringify(b ?? null)) continue;
    const plain = ["string", "number", "boolean"].includes(typeof b);
    out.push({ column: lookup ? k.slice(1, -6) : k, kept: show(kept, k), merged: show(merged, k), keptEmpty: empty(a), canCopy: !lookup && plain && !empty(b), lookup });
  }
  return out.sort((x, y) => Number(y.keptEmpty && y.canCopy) - Number(x.keptEmpty && x.canCopy) || x.column.localeCompare(y.column));
}

/** What the check found. */
export interface MergeCheck {
  table: Table;
  kept: { id: string; name: string; state: string; active: boolean };
  merged: { id: string; name: string; state: string; active: boolean };
  differences: Difference[];
  moves: { relationship: string; table: string; count: number }[];
  blockers: string[];
  warnings: string[];
}

async function readOne(dv: Reader, table: Table, id: string): Promise<Row> {
  const T = MERGE_TABLES[table];
  try {
    return await dv.get<Row>(`${T.set}(${id})`);
  } catch (e) {
    if (/\b404\b|not found|does not exist/i.test((e as Error).message)) throw new HttpError(404, `There's no ${table} with id ${id}.`);
    throw e;
  }
}

/** Counts of the records linked to the merged record, which Dataverse moves to the kept one. Reads only. */
async function linkedCounts(dv: Reader, table: Table, id: string): Promise<MergeCheck["moves"]> {
  const rels = await dv.all<{ SchemaName: string; ReferencingEntity: string; ReferencingAttribute: string }>(`EntityDefinitions(LogicalName='${table}')/OneToManyRelationships?$select=SchemaName,ReferencingEntity,ReferencingAttribute`).catch(() => []);
  const meta = new Map((await dv.all<{ LogicalName: string; EntitySetName?: string }>("EntityDefinitions?$select=LogicalName,EntitySetName,PrimaryIdAttribute,PrimaryNameAttribute,DisplayName,IsActivity").catch(() => [])).map((m) => [m.LogicalName, m.EntitySetName]));
  const wanted = rels.filter((r) => meta.get(r.ReferencingEntity) && !/^(systemuser|team|businessunit|asyncoperation|principalobjectattributeaccess|postfollow|post|bulkdeletefailure|duplicaterecord|syncerror|processsession|mailboxtrackingfolder|userentityinstancedata|annotation)$/.test(r.ReferencingEntity)).slice(0, 40);
  const out: MergeCheck["moves"] = [];
  for (const r of wanted) {
    const got = await dv.get<{ value?: unknown[]; "@odata.count"?: number }>(`${meta.get(r.ReferencingEntity)}?$filter=_${r.ReferencingAttribute}_value eq ${id}&$select=${r.ReferencingAttribute === "regardingobjectid" ? "activityid" : `_${r.ReferencingAttribute}_value`}&$top=1&$count=true`).catch(() => undefined);
    const n = got?.["@odata.count"] ?? got?.value?.length ?? 0;
    if (n) out.push({ relationship: r.SchemaName, table: r.ReferencingEntity, count: n });
  }
  return out.sort((a, b) => b.count - a.count);
}

/** The check for one pair: reads only. */
export async function checkMerge(dv: Reader, table: Table, keptId: string, mergedId: string): Promise<MergeCheck> {
  if (!GUID.test(keptId) || !GUID.test(mergedId)) throw new HttpError(400, "Choose two records by id.");
  const T = MERGE_TABLES[table];
  const blockers: string[] = [], warnings: string[] = [];
  if (keptId.toLowerCase() === mergedId.toLowerCase()) blockers.push("That's the same record twice.");
  const [kept, merged] = await Promise.all([readOne(dv, table, keptId), readOne(dv, table, mergedId)]);
  const who = (r: Row, id: string) => ({ id, name: String(r[T.name] ?? id), state: show(r, "statecode") || (r.statecode === 0 ? "Active" : "Inactive"), active: r.statecode === 0 });
  const k = who(kept, keptId), m = who(merged, mergedId);
  if (!k.active) blockers.push(`The record to keep, ${k.name}, is inactive. Reactivate it first.`);
  if (!m.active) blockers.push(`The record to merge, ${m.name}, is inactive. Dataverse only merges active records.`);
  const parent = table === "account" ? "_parentaccountid_value" : "_parentcustomerid_value";
  if (String(kept[parent] ?? "").toLowerCase() === mergedId.toLowerCase()) warnings.push(`${m.name} is the parent of ${k.name}. After the merge the kept record would point at an inactive parent; clear the parent first.`);
  if (String(merged[parent] ?? "").toLowerCase() === keptId.toLowerCase()) warnings.push(`${k.name} is the parent of ${m.name}; that's fine, but check it's really a duplicate and not a branch.`);
  if (show(kept, "_ownerid_value") && show(merged, "_ownerid_value") && show(kept, "_ownerid_value") !== show(merged, "_ownerid_value")) warnings.push(`They have different owners (${show(kept, "_ownerid_value")} and ${show(merged, "_ownerid_value")}). The kept record keeps its owner.`);
  return { table, kept: k, merged: m, differences: differences(table, kept, merged), moves: await linkedCounts(dv, table, mergedId), blockers, warnings };
}

/** One pair to merge, with the values copied to the kept record. */
export interface MergeItem { table: Table; kept: string; keptName: string; merged: string; mergedName: string; fill: Record<string, Plain> }

/** Merging two records. */
export const MERGE_CHANGE: ChangeKind<MergeItem> = {
  id: "records.merge", name: "Merge two records", risk: "high", permission: "records.change",
  alwaysApproval: true, alwaysReason: true, maxItems: 1,
  describe: (i) => `Merge ${i.table} ${i.mergedName} into ${i.keptName}${Object.keys(i.fill).length ? `, copying ${Object.keys(i.fill).join(", ")}` : ""}`
};

/** The body of Dataverse's Merge action for one pair. Pure. */
export function mergeBody(i: MergeItem): Record<string, unknown> {
  const T = MERGE_TABLES[i.table];
  const type = `Microsoft.Dynamics.CRM.${i.table}`;
  return { Target: { "@odata.type": type, [T.id]: i.kept }, Subordinate: { "@odata.type": type, [T.id]: i.merged }, UpdateContent: { "@odata.type": type, ...i.fill }, PerformParentingChecks: false };
}

/** The writer: calls Merge once. */
export function mergeWriter(hub: ConnectorHub, env: Environment): Writer<MergeItem> {
  return async (i, _signal, ticket) => {
    if (!GUID.test(i.kept) || !GUID.test(i.merged)) throw new HttpError(400, "The stored pair isn't valid.");
    await hub.writer(ticket, DATAVERSE, dataverseBase(env.address)).send("POST", "Merge", mergeBody(i));
    return { before: { kept: i.keptName, merged: i.mergedName, copied: i.fill }, after: { mergedInto: i.kept, deactivated: i.merged } };
  };
}

const readerFor = (hub: ConnectorHub, env: Environment) => dataverseReader(env.address, { ...hub.use(DATAVERSE), headers: { prefer: 'odata.include-annotations="*",odata.maxpagesize=500' } });
const tableOf = (v: unknown): Table => {
  if (v === "account" || v === "contact") return v;
  throw new HttpError(400, "Merge works on accounts and contacts.");
};

/** Checks the pair again and builds the item, taking the values to copy from the merged record as it is now. */
async function itemFor(dv: Reader, table: Table, kept: string, merged: string, columns: unknown): Promise<MergeItem> {
  const check = await checkMerge(dv, table, kept, merged);
  if (check.blockers.length) throw new HttpError(400, check.blockers.join(" "));
  const wanted = Array.isArray(columns) ? columns.filter((c): c is string => typeof c === "string").slice(0, 100) : [];
  const allowed = new Map(check.differences.filter((d) => d.canCopy).map((d) => [d.column, d]));
  const bad = wanted.filter((c) => !allowed.has(c));
  if (bad.length) throw new HttpError(400, `These columns can't be copied: ${bad.join(", ")}.`);
  const row = await dv.get<Row>(`${MERGE_TABLES[table].set}(${merged})?$select=${wanted.length ? wanted.join(",") : MERGE_TABLES[table].id}`);
  const fill: Record<string, Plain> = {};
  for (const c of wanted) { const v = row[c]; if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") fill[c] = v; }
  return { table, kept, keptName: check.kept.name, merged, mergedName: check.merged.name, fill };
}

/** The merge routes. */
export const MERGE_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/records/merge/check": async (c) => {
    const env = await c.environment(c.query.get("environment"));
    if (env.kind !== "dataverse") throw new HttpError(400, "Merge works on Dataverse environments.");
    const r = await checkMerge(readerFor(await c.systems(), env), tableOf(c.query.get("table")), c.query.get("kept") ?? "", c.query.get("merged") ?? "");
    return { ...r, canMerge: can(c.ctx, c.access, "records.change") };
  },
  "POST /api/records/merge": async (c) => {
    const b = (c.body ?? {}) as Record<string, unknown>;
    const env = await c.environment(typeof b.environment === "string" ? b.environment : null);
    if (env.kind !== "dataverse") throw new HttpError(400, "Merge works on Dataverse environments.");
    const hub = await c.systems();
    const item = await itemFor(readerFor(hub, env), tableOf(b.table), String(b.kept ?? ""), String(b.merged ?? ""), b.copy);
    const reason = typeof b.reason === "string" && b.reason.trim() ? { reason: b.reason.trim().slice(0, 500) } : {};
    return c.change(MERGE_CHANGE, { environmentId: env.id, items: [item], ...reason }, mergeWriter(hub, env));
  }
};

/** Carries out an approved merge once, after checking both records are still active and copying the merged record's current values. */
export const MERGE_RUNNER: ChangeRunner = async (call, kindId, raw) => {
  if (kindId !== MERGE_CHANGE.id) throw new HttpError(400, `Unknown records change "${kindId}".`);
  const i = (raw[0] ?? {}) as Partial<MergeItem>;
  if (raw.length !== 1 || typeof i.kept !== "string" || typeof i.merged !== "string" || !GUID.test(i.kept) || !GUID.test(i.merged)) throw new HttpError(400, "The stored request isn't valid.");
  const hub = await call.systems();
  const item = await itemFor(readerFor(hub, call.environment), tableOf(i.table), i.kept, i.merged, Object.keys(i.fill ?? {}));
  return { kind: MERGE_CHANGE as ChangeKind<unknown>, items: [item], writer: mergeWriter(hub, call.environment) as Writer<unknown> };
};
