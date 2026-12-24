/**
 * Linked records: one account or contact and every record linked to it. What it points at (its
 * lookups), the records that point at it (one-to-many relationships), many-to-many links and
 * activities (regarding it, or sent to or from it).
 *
 * Duplicate records (duplicates.ts) finds active accounts and contacts that share a name, email or phone.
 *
 * Reads only, with GET. Merge records will join this module and reuse these reads: merging moves the
 * merged record's "linked here" records to the master.
 */
import type { Reader } from "../../../platform/connect/contract.js";
import type { Environment } from "../../../platform/directory/directory.js";
import { buildXlsx, type XCell } from "../../../platform/documents/xlsx.js";
import type { RouteCall, RouteHandler } from "../../../platform/http/server.js";
import { HttpError } from "../../../platform/http/server.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";
import { DATAVERSE, dataverseReader } from "../../../connectors/dataverse/index.js";
import { guidOf } from "../forget/index.js";
import { duplicatesWorkbook, readDuplicates } from "./duplicates.js";
import { MERGE_HANDLERS } from "./merge.js";

const F = "records";
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
/** Records listed per relationship; the count says how many there are in all. */
export const PER_LINK = 50;
/** Relationships read for one record. */
const MAX_RELS = 300;
/** Reads at a time. */
const PARALLEL = 6;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The tables this works on, with how to find and name their records. */
const TABLES = {
  account: { set: "accounts", id: "accountid", name: "name", search: ["name", "emailaddress1", "accountnumber"], extra: "emailaddress1,accountnumber,address1_city" },
  contact: { set: "contacts", id: "contactid", name: "fullname", search: ["fullname", "emailaddress1"], extra: "emailaddress1,_parentcustomerid_value,address1_city" }
} as const;
type Table = keyof typeof TABLES;

/** System tables that point at most records but say nothing about the business. */
export const IGNORED = /^(asyncoperation|bulkdeletefailure|duplicaterecord|principalobjectattributeaccess|principalobjectaccess|processsession|syncerror|userentityinstancedata|mailboxtrackingfolder|postfollow|postregarding|postrole|workflowlog|activityparty|ownermapping|importdata|importlog|recurringappointmentmaster)$/;
/** Lookups that only repeat the owner. */
const OWNER_COPIES = new Set(["owninguser", "owningteam", "owningbusinessunit"]);

/** The module's manifest. */
export const RECORDS_MANIFEST: ModuleManifest = {
  id: "records",
  version: "1.0.0",
  name: "Linked records",
  dependsOn: [],
  permissions: [
    { id: "records.read", name: "See linked records", description: "See every record linked to an account or contact, likely duplicates, and what a merge would do. Reads only." },
    { id: "records.change", name: "Merge records", description: "Merge one account or contact into another through the change route. Always needs a reason and approval." }
  ],
  features: [{ id: F, name: "Linked records", plan: "essentials", useCases: ["records"] }],
  routes: [
    { method: "GET", path: "/api/records/find", permission: "records.read", feature: F },
    { method: "GET", path: "/api/records/linked", permission: "records.read", feature: F },
    { method: "GET", path: "/api/records/duplicates", permission: "records.read", feature: F },
    { method: "GET", path: "/api/records/merge/check", permission: "records.read", feature: F },
    { method: "POST", path: "/api/records/merge", permission: "records.change", feature: F, changesClientSystem: true }
  ],
  pages: [
    { route: "#/linked", title: "Linked records", group: "Data", permission: "records.read", feature: F },
    { route: "#/duplicates", title: "Duplicate records", group: "Data", permission: "records.read", feature: F },
    { route: "#/merge", title: "Merge records", group: "Data", permission: "records.read", feature: F }
  ],
  jobs: [],
  reports: [{ id: "records.linked", name: "Linked records", audience: "internal", formats: ["xlsx"], feature: F, description: "Everything linked to one account or contact. Choose the record on the page.", page: "#/linked" },
    { id: "records.duplicates", name: "Duplicate accounts", audience: "both", formats: ["xlsx"], feature: F, description: "Active accounts that share a name, email address or phone number.", page: "#/duplicates", route: "/api/records/duplicates", ask: { environment: "environment" } }],
  mcpTools: [],
  useCases: ["records"]
};

/** One linked record. Only its id, name, state and last change: never its other columns. */
export interface LinkedRecord { id: string; name: string; state?: string; modified?: string; url: string }

/** One relationship's records: how many there are, and up to PER_LINK of them. */
export interface Link {
  relationship: string;
  table: string;
  display: string;
  lookup?: string;
  count: number;
  /** Dataverse stopped counting (5,000 or more). */
  atLeast: boolean;
  records: LinkedRecord[];
  error?: string;
}

/** A lookup on the record and what it points at. */
export interface PointsTo { lookup: string; label: string; table: string; display: string; id: string; name: string; url: string }

/** Everything linked to one record. */
export interface LinkedAnswer {
  environment: { id: string; name: string };
  record: { table: Table; display: string; id: string; name: string; state?: string; owner?: string; createdon?: string; modifiedon?: string; url: string };
  pointsTo: PointsTo[];
  linkedHere: Link[];
  manyToMany: Link[];
  activities: Link[];
  /** Relationships with nothing linked, so the page can show them on request. */
  empty: { group: "linkedHere" | "manyToMany"; relationship: string; table: string; display: string; lookup?: string }[];
  truncated: boolean;
}

interface Meta { set: string; id: string; name?: string; display: string; activity: boolean }
type Row = Record<string, unknown>;
const FV = "@OData.Community.Display.V1.FormattedValue";

const tableOf = (v: unknown): Table => {
  if (v === "account" || v === "contact") return v;
  throw new HttpError(400, "Linked records works on accounts and contacts.");
};

async function env(c: RouteCall, id: string | null): Promise<Environment> {
  const e = await c.environment(id);
  if (e.kind !== "dataverse") throw new HttpError(400, "Linked records works on Dataverse environments.");
  return e;
}

async function reader(c: RouteCall, e: Environment): Promise<Reader> {
  // Every annotation, so lookups say which table they point at.
  return dataverseReader(e.address, { ...(await c.systems()).use(DATAVERSE), headers: { prefer: 'odata.include-annotations="*",odata.maxpagesize=500' } });
}

/** The address that opens a record in Dataverse. */
export function recordUrl(address: string, table: string, id: string): string {
  return `${address.replace(/\/+$/, "")}/main.aspx?etn=${encodeURIComponent(table)}&id=${encodeURIComponent(id)}&pagetype=entityrecord`;
}

const label = (d: unknown, fallback: string): string => (d as { UserLocalizedLabel?: { Label?: string } } | undefined)?.UserLocalizedLabel?.Label || fallback;
const errorText = (e: unknown) => String((e as Error)?.message ?? e).split("\n")[0]!.slice(0, 200);

/** Runs jobs a few at a time, keeping their order. */
async function pool<T>(jobs: (() => Promise<T>)[]): Promise<T[]> {
  const out: T[] = new Array(jobs.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(PARALLEL, jobs.length) }, async () => {
    while (next < jobs.length) { const i = next++; out[i] = await jobs[i]!(); }
  }));
  return out;
}

/** Name, key and set for every table, in one read. */
async function allMeta(dv: Reader): Promise<Map<string, Meta>> {
  const rows = await dv.all<{ LogicalName: string; EntitySetName?: string; PrimaryIdAttribute?: string; PrimaryNameAttribute?: string; DisplayName?: unknown; IsActivity?: boolean }>(
    "EntityDefinitions?$select=LogicalName,EntitySetName,PrimaryIdAttribute,PrimaryNameAttribute,DisplayName,IsActivity"
  );
  return new Map(rows.filter((r) => r.EntitySetName).map((r) => [r.LogicalName, {
    set: r.EntitySetName!, id: r.PrimaryIdAttribute ?? `${r.LogicalName}id`, ...(r.PrimaryNameAttribute ? { name: r.PrimaryNameAttribute } : {}),
    display: label(r.DisplayName, r.LogicalName), activity: !!r.IsActivity
  }]));
}

/** A row read from Dataverse as a linked record. */
function asRecord(address: string, table: string, m: Meta, r: Row): LinkedRecord {
  const id = String(r[m.id] ?? r.activityid ?? "");
  const name = (m.name && r[m.name]) ?? r.subject ?? "";
  return {
    id, name: String(name || "(no name)"),
    ...(r[`statecode${FV}`] !== undefined ? { state: String(r[`statecode${FV}`]) } : {}),
    ...(typeof r.modifiedon === "string" ? { modified: r.modifiedon } : {}),
    url: recordUrl(address, table, id)
  };
}

/** Reads one relationship's records with a count; tables without a state or modified date are read again without them. */
async function readLink(dv: Reader, base: string, extra: string): Promise<{ rows: Row[]; count: number; atLeast: boolean }> {
  const sep = base.includes("?") ? "&" : "?";
  let r: { value?: Row[]; "@odata.count"?: number };
  try {
    r = await dv.get(`${base}${sep}$select=${extra},statecode,modifiedon&$orderby=modifiedon desc&$top=${PER_LINK}&$count=true`);
  } catch {
    r = await dv.get(`${base}${sep}$select=${extra}&$top=${PER_LINK}&$count=true`);
  }
  const rows = r.value ?? [];
  const n = r["@odata.count"];
  const count = typeof n === "number" && n >= 0 ? n : rows.length;
  return { rows, count, atLeast: count >= 5000 || (typeof n !== "number" && rows.length >= PER_LINK) };
}

const pick = (m: Meta) => [m.id, ...(m.name ? [m.name] : [])].join(",");

/** Everything linked to one account or contact. GET only. */
export async function linkedRecords(dv: Reader, e: Environment, table: Table, id: string): Promise<LinkedAnswer> {
  const T = TABLES[table];
  const meta = await allMeta(dv);
  const self = meta.get(table) ?? { set: T.set, id: T.id, name: T.name, display: table, activity: false };
  let rec: Row;
  try {
    rec = await dv.get<Row>(`${T.set}(${id})`);
  } catch (err) {
    if (/\b404\b|does not exist|not found/i.test(errorText(err))) throw new HttpError(404, `There's no ${self.display.toLowerCase()} with that id in ${e.name}.`);
    throw err;
  }
  const url = (t: string, i: string) => recordUrl(e.address, t, i);

  // ---- points to: every filled lookup on the record
  const lookups = await dv.all<{ LogicalName: string; DisplayName?: unknown }>(`EntityDefinitions(LogicalName='${table}')/Attributes/Microsoft.Dynamics.CRM.LookupAttributeMetadata?$select=LogicalName,DisplayName`).catch(() => []);
  const lookupLabel = new Map(lookups.map((l) => [l.LogicalName, label(l.DisplayName, l.LogicalName)]));
  const pointsTo: PointsTo[] = Object.keys(rec)
    .map((k) => /^_(\w+)_value$/.exec(k)?.[1])
    .filter((k): k is string => !!k && !OWNER_COPIES.has(k) && typeof rec[`_${k}_value`] === "string")
    .map((k) => {
      const target = String(rec[`_${k}_value@Microsoft.Dynamics.CRM.lookuplogicalname`] ?? "");
      const tid = String(rec[`_${k}_value`]);
      return { lookup: k, label: lookupLabel.get(k) ?? k, table: target, display: meta.get(target)?.display ?? target, id: tid, name: String(rec[`_${k}_value${FV}`] ?? tid), url: url(target, tid) };
    })
    .sort((a, b) => a.label.localeCompare(b.label));

  // ---- linked here (one-to-many), activities through the activity table once
  const rels = await dv.all<{ SchemaName: string; ReferencingEntity: string; ReferencingAttribute: string }>(
    `EntityDefinitions(LogicalName='${table}')/OneToManyRelationships?$select=SchemaName,ReferencingEntity,ReferencingAttribute`
  );
  const viaPointer = rels.some((r) => r.ReferencingEntity === "activitypointer");
  const oneToMany = rels.filter((r) => !IGNORED.test(r.ReferencingEntity) && meta.has(r.ReferencingEntity) && !(viaPointer && meta.get(r.ReferencingEntity)!.activity && r.ReferencingEntity !== "activitypointer"));
  const m2m = await dv.all<{ SchemaName: string; Entity1LogicalName: string; Entity2LogicalName: string; Entity1NavigationPropertyName: string; Entity2NavigationPropertyName: string }>(
    `EntityDefinitions(LogicalName='${table}')/ManyToManyRelationships?$select=SchemaName,Entity1LogicalName,Entity2LogicalName,Entity1NavigationPropertyName,Entity2NavigationPropertyName`
  ).catch(() => []);
  const truncated = oneToMany.length + m2m.length > MAX_RELS;

  const oneJobs = oneToMany.slice(0, MAX_RELS).map((r) => async (): Promise<Link & { group: "linkedHere" | "activities" }> => {
    const m = meta.get(r.ReferencingEntity)!;
    const activity = r.ReferencingEntity === "activitypointer";
    const base: Link = { relationship: r.SchemaName, table: r.ReferencingEntity, display: activity ? "Activities regarding it" : m.display, lookup: r.ReferencingAttribute, count: 0, atLeast: false, records: [] };
    try {
      const extra = activity ? "activityid,subject,activitytypecode" : pick(m);
      const got = await readLink(dv, `${m.set}?$filter=_${r.ReferencingAttribute}_value eq ${id}`, extra);
      const records = got.rows.map((row) => {
        const kind = activity ? String(row.activitytypecode ?? "activitypointer") : r.ReferencingEntity;
        const x = asRecord(e.address, kind, activity ? { ...m, name: "subject" } : m, row);
        return activity ? { ...x, name: `${String(row[`activitytypecode${FV}`] ?? kind)}: ${x.name}` } : x;
      });
      return { ...base, group: activity ? "activities" : "linkedHere", count: got.count, atLeast: got.atLeast, records };
    } catch (err) {
      return { ...base, group: activity ? "activities" : "linkedHere", error: `Couldn't read: ${errorText(err)}` };
    }
  });
  const manyJobs = m2m.slice(0, Math.max(0, MAX_RELS - oneToMany.length)).map((r) => async (): Promise<Link> => {
    const first = r.Entity1LogicalName === table;
    const other = first ? r.Entity2LogicalName : r.Entity1LogicalName;
    const nav = first ? r.Entity1NavigationPropertyName : r.Entity2NavigationPropertyName;
    const m = meta.get(other);
    const base: Link = { relationship: r.SchemaName, table: other, display: m?.display ?? other, count: 0, atLeast: false, records: [] };
    if (!m || !/^\w+$/.test(nav)) return { ...base, error: "Couldn't read: the related table isn't readable." };
    try {
      const got = await readLink(dv, `${T.set}(${id})/${nav}`, pick(m));
      return { ...base, count: got.count, atLeast: got.atLeast, records: got.rows.map((row) => asRecord(e.address, other, m, row)) };
    } catch (err) {
      return { ...base, error: `Couldn't read: ${errorText(err)}` };
    }
  });
  // Emails, appointments and other activities sent to or from the record, or that it attends.
  const partyJob = async (): Promise<Link> => {
    const base: Link = { relationship: "activityparty", table: "activityparty", display: "Activities it takes part in", lookup: "partyid", count: 0, atLeast: false, records: [] };
    try {
      const r = await dv.get<{ value?: Row[]; "@odata.count"?: number }>(
        `activityparties?$select=participationtypemask&$filter=_partyid_value eq ${id}&$expand=activityid_activitypointer($select=activityid,subject,activitytypecode,statecode,modifiedon)&$top=${PER_LINK}&$count=true`
      );
      const seen = new Set<string>();
      const records: LinkedRecord[] = [];
      for (const p of r.value ?? []) {
        const a = p.activityid_activitypointer as Row | undefined;
        const aid = String(a?.activityid ?? "");
        if (!a || !aid || seen.has(aid)) continue;
        seen.add(aid);
        const kind = String(a.activitytypecode ?? "activitypointer");
        const role = String(p[`participationtypemask${FV}`] ?? "");
        records.push({
          id: aid, name: `${String(a[`activitytypecode${FV}`] ?? kind)}${role ? ` (${role})` : ""}: ${String(a.subject ?? "(no subject)")}`,
          ...(a[`statecode${FV}`] !== undefined ? { state: String(a[`statecode${FV}`]) } : {}),
          ...(typeof a.modifiedon === "string" ? { modified: a.modifiedon } : {}),
          url: url(kind, aid)
        });
      }
      const n = r["@odata.count"];
      const count = typeof n === "number" ? n : records.length;
      return { ...base, count, atLeast: count >= 5000, records };
    } catch (err) {
      return { ...base, error: `Couldn't read: ${errorText(err)}` };
    }
  };

  const [ones, manys, parties] = await Promise.all([pool(oneJobs), pool(manyJobs), partyJob()]);
  const byCount = (a: Link, b: Link) => b.count - a.count || a.display.localeCompare(b.display);
  const shown = (l: Link) => l.count > 0 || !!l.error;
  const strip = ({ group: _g, ...l }: Link & { group: string }): Link => l;
  const linkedHere = ones.filter((l) => l.group === "linkedHere");
  const activities = [...ones.filter((l) => l.group === "activities").map(strip), parties];
  const empty: LinkedAnswer["empty"] = [
    ...linkedHere.filter((l) => !shown(l)).map((l) => ({ group: "linkedHere" as const, relationship: l.relationship, table: l.table, display: l.display, ...(l.lookup ? { lookup: l.lookup } : {}) })),
    ...manys.filter((l) => !shown(l)).map((l) => ({ group: "manyToMany" as const, relationship: l.relationship, table: l.table, display: l.display }))
  ].sort((a, b) => a.display.localeCompare(b.display));

  const name = String(rec[T.name] ?? "") || "(no name)";
  return {
    environment: { id: e.id, name: e.name },
    record: {
      table, display: self.display, id, name, url: url(table, id),
      ...(rec[`statecode${FV}`] !== undefined ? { state: String(rec[`statecode${FV}`]) } : {}),
      ...(rec[`_ownerid_value${FV}`] !== undefined ? { owner: String(rec[`_ownerid_value${FV}`]) } : {}),
      ...(typeof rec.createdon === "string" ? { createdon: rec.createdon } : {}),
      ...(typeof rec.modifiedon === "string" ? { modifiedon: rec.modifiedon } : {})
    },
    pointsTo,
    linkedHere: linkedHere.filter(shown).map(strip).sort(byCount),
    manyToMany: manys.filter(shown).sort(byCount),
    activities: activities.filter(shown),
    empty,
    truncated
  };
}

/** The linked records as a workbook: a summary per relationship and every listed record. Reads nothing. */
export function linkedWorkbook(a: LinkedAnswer): Buffer {
  const H = (t: string): XCell => ({ v: t, s: "head" });
  const groups: [string, Link[]][] = [["Linked here", a.linkedHere], ["Many-to-many", a.manyToMany], ["Activities", a.activities]];
  const summary: XCell[][] = [
    [{ v: `Linked records: ${a.record.name}`, s: "title" }],
    [{ v: `${a.record.display} ${a.record.id} in ${a.environment.name}. Up to ${PER_LINK} records are listed per relationship. Reads only.`, s: "muted" }],
    [],
    ["Group", "Relationship", "Table", "Lookup", "Records", "Note"].map(H),
    ...a.pointsTo.map((p) => ["Points to", p.label, p.display, p.lookup, 1, p.name] as XCell[]),
    ...groups.flatMap(([g, links]) => links.map((l) => [g, l.relationship, l.display, l.lookup ?? "", l.atLeast ? `${l.count}+` : l.count, l.error ?? ""] as XCell[]))
  ];
  const records: XCell[][] = [
    ["Group", "Relationship", "Table", "Record id", "Name", "State", "Modified"].map(H),
    ...a.pointsTo.map((p) => ["Points to", p.label, p.display, p.id, p.name, "", ""] as XCell[]),
    ...groups.flatMap(([g, links]) => links.flatMap((l) => l.records.map((r) => [g, l.relationship, l.display, r.id, r.name, r.state ?? "", r.modified?.slice(0, 10) ?? ""] as XCell[])))
  ];
  return buildXlsx([
    { name: "Summary", rows: summary, widths: [16, 40, 28, 28, 10, 50], freezeRow: 5 },
    { name: "Linked records", rows: records, widths: [16, 40, 24, 38, 44, 14, 12], freezeRow: 2 }
  ], { title: "Linked records" });
}

/** The module's route handlers. */
export const RECORDS_HANDLERS: Record<string, RouteHandler> = {
  ...MERGE_HANDLERS,
  // Accounts or contacts matching a name, email or number, or the one a GUID or record link names.
  "GET /api/records/find": async (c) => {
    const table = tableOf(c.query.get("table"));
    const T = TABLES[table];
    const q = (c.query.get("q") ?? "").trim();
    const e = await env(c, c.query.get("environment"));
    const dv = await reader(c, e);
    const select = `${T.id},${T.name},statecode,modifiedon,${T.extra}`;
    const guid = guidOf(q);
    let rows: Row[];
    if (GUID.test(guid)) rows = await dv.get<Row>(`${T.set}(${guid})?$select=${select}`).then((r) => [r], () => []);
    else {
      if (q.length < 2 || q.length > 100) throw new HttpError(400, "Type at least 2 characters of a name or email address, or paste a record id or link.");
      const v = q.replace(/'/g, "''");
      const filter = T.search.map((f) => `contains(${f},'${encodeURIComponent(v)}')`).join(" or ");
      rows = (await dv.get<{ value?: Row[] }>(`${T.set}?$select=${select}&$filter=${filter}&$orderby=${T.name}&$top=20`)).value ?? [];
    }
    return {
      results: rows.map((r) => ({
        id: String(r[T.id]), name: String(r[T.name] || "(no name)"),
        ...(r.emailaddress1 ? { email: String(r.emailaddress1) } : {}),
        ...(r[`statecode${FV}`] !== undefined ? { state: String(r[`statecode${FV}`]) } : {}),
        ...(r[`_parentcustomerid_value${FV}`] ? { parent: String(r[`_parentcustomerid_value${FV}`]) } : {}),
        ...(r.accountnumber ? { number: String(r.accountnumber) } : {}),
        ...(r.address1_city ? { city: String(r.address1_city) } : {})
      }))
    };
  },
  // Active accounts or contacts that share a name, email address or phone number.
  "GET /api/records/duplicates": async (c) => {
    const table = tableOf(c.query.get("table") ?? "account");
    const e = await env(c, c.query.get("environment"));
    const answer = await readDuplicates(await reader(c, e), e, table, (id) => recordUrl(e.address, table, id));
    if (c.query.get("format") === "xlsx") return { file: duplicatesWorkbook(answer, (await c.directory.branding()).textColour?.replace("#", "")), type: XLSX, name: `duplicate-${table}s-${e.name}.xlsx` };
    return answer;
  },
  "GET /api/records/linked": async (c) => {
    const table = tableOf(c.query.get("table"));
    const id = guidOf(c.query.get("id") ?? "");
    if (!GUID.test(id)) throw new HttpError(400, "Give the record's id.");
    const e = await env(c, c.query.get("environment"));
    const answer = await linkedRecords(await reader(c, e), e, table, id);
    if (c.query.get("format") === "xlsx") return { file: linkedWorkbook(answer), type: XLSX, name: `linked-${table}-${id.slice(0, 8)}.xlsx` };
    return answer;
  }
};
