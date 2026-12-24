/**
 * Right to be forgotten: anonymises chosen personal-data columns in Dataverse, either for one person
 * (a parent record and the records related to it, a couple of levels down) or for whole tables.
 *
 * Reads (tables, columns, relationships, preview) are GET only. Anonymising goes through the change
 * route: a reason always, approval in production, an audit entry per record. Neither the audit trail
 * nor a stored approval ever holds the personal data being removed: items carry the table, record id,
 * column names and the seed, and the replacement values are worked out from the seed when written.
 *
 * Dataverse auditing keeps old values. Updating a record on an audited table even adds a new audit
 * row holding the value being replaced. So for audited tables each record's audit history is deleted
 * straight after it is anonymised (the DeleteRecordChangeHistory action), unless the person chooses
 * to keep it, for example under a legal hold. "Audit history only" clears it for records anonymised
 * before, without changing them again.
 */
import { createHmac } from "node:crypto";
import { assertGuid, type Reader } from "../../../platform/connect/contract.js";
import type { ChangeKind } from "../../../platform/changes/changes.js";
import type { ChangeRunner } from "../../../platform/changes/runners.js";
import type { Environment } from "../../../platform/directory/directory.js";
import type { RouteCall, RouteHandler } from "../../../platform/http/server.js";
import { HttpError } from "../../../platform/http/server.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";
import { DATAVERSE, dataverseBase, dataverseReader } from "../../../connectors/dataverse/index.js";
import { fetchCriteria } from "../../../legacy/src/core/cascade.js";

const F = "forget";
/** Records one change may anonymise; run again for more. */
export const MAX_RECORDS = 5000;
/** Records read per related table for one parent record. */
const PER_PARENT = 500;
/** Starting records one FetchXML run may take; run again for more. */
export const MAX_STARTING = 1000;
/** Parent ids per request when reading related records. */
const BATCH = 50;

/** The module's manifest. */
export const FORGET_MANIFEST: ModuleManifest = {
  id: "forget",
  version: "1.0.0",
  name: "Right to be forgotten",
  dependsOn: [],
  permissions: [
    { id: "forget.read", name: "Preview anonymising", description: "See which records and columns would be anonymised. Reads only." },
    { id: "forget.change", name: "Anonymise personal data", description: "Replace personal data in Dataverse with made-up values, through the change route." }
  ],
  features: [{ id: F, name: "Right to be forgotten", plan: "essentials", useCases: ["forget"] }],
  routes: [
    { method: "GET", path: "/api/forget/tables", permission: "forget.read", feature: F },
    { method: "GET", path: "/api/forget/fields", permission: "forget.read", feature: F },
    { method: "GET", path: "/api/forget/related", permission: "forget.read", feature: F },
    { method: "GET", path: "/api/forget/examples", permission: "forget.read", feature: F },
    { method: "GET", path: "/api/forget/seeds", permission: "forget.read", feature: F },
    { method: "POST", path: "/api/forget/preview", permission: "forget.read", feature: F, changesClientSystem: false },
    { method: "POST", path: "/api/forget/run", permission: "forget.change", feature: F, changesClientSystem: true }
  ],
  pages: [{ route: "#/forget", title: "Right to be forgotten", group: "Data", permission: "forget.read", feature: F }],
  jobs: [],
  reports: [],
  mcpTools: [],
  useCases: ["forget"]
};

/** How a column is anonymised. */
export type FieldKind = "email" | "phone" | "name" | "text" | "memo" | "date" | "number";

/** How the made-up values look: marked as made up, realistic but fictional, or emptied. */
export type Style = "marked" | "realistic" | "blank";
const STYLES = new Set<Style>(["marked", "realistic", "blank"]);

/** One record to anonymise. Holds no personal data: names of columns only, the seed and the style. */
export interface ForgetItem {
  table: string;
  entitySet: string;
  id: string;
  fields: { name: string; kind: FieldKind; max?: number }[];
  seed: string;
  /** Missing on items stored before styles existed: marked. */
  style?: Style;
  /** Delete the record's Dataverse audit history after anonymising it (audited tables only). */
  audit?: boolean;
  /** The table's primary key column, for the audit history call. */
  primaryId?: string;
}

/** What happens to Dataverse audit history: deleted after anonymising, kept, or deleted on its own. */
export type AuditChoice = "delete" | "keep" | "only";
const AUDIT_CHOICES = new Set<AuditChoice>(["delete", "keep", "only"]);

/** The change kind: medium risk, so production always waits for approval; a reason every time. */
export const FORGET: ChangeKind<ForgetItem> = {
  id: "forget.anonymise",
  name: "Anonymise personal data",
  risk: "medium",
  permission: "forget.change",
  alwaysReason: true,
  maxItems: MAX_RECORDS,
  describe: (i) => {
    const cols = i.fields.map((f) => f.name).join(", ");
    if (!i.audit) return `${i.table} ${i.id}: ${cols}`;
    return cols ? `${i.table} ${i.id}: ${cols}, then audit history` : `${i.table} ${i.id}: audit history`;
  }
};

const PREFIXES = ["anon-", "Anon ", "Removed ", "+00 0000 "];

const FIRST = ["Alex", "Sam", "Jamie", "Morgan", "Taylor", "Jordan", "Casey", "Robin", "Charlie", "Avery", "Riley", "Quinn", "Rowan", "Frankie", "Ellis", "Harper", "Kai", "Logan", "Reese", "Sasha"];
const LAST = ["Example", "Sample", "Placeholder", "Fictional", "Madeup", "Testwood", "Ashby", "Brookfield", "Calder", "Dunmore", "Elmstead", "Fairhurst", "Greystone", "Hollins", "Kingsley", "Marlow", "Northcote", "Penrose", "Rydal", "Westbury"];
const TOWNS = ["Exampleton", "Sampleford", "Testbury", "Placeholder Bay", "Mockley", "Fictonshire", "Demoville", "Dummington"];

/**
 * The made-up value for one column of one record. The same seed and style always give the same value,
 * and a different seed a different one. Fits the column's maximum length.
 */
export function fakeValue(seed: string, table: string, id: string, field: string, kind: FieldKind, max?: number, style: Style = "marked"): string | null {
  if (style === "blank") return null;
  const h = createHmac("sha256", seed).update(`${table}|${id.toLowerCase()}|${field}`).digest("hex");
  // The person's own names come from the record's id, so first name, surname and email agree.
  const p = createHmac("sha256", seed).update(`${table}|${id.toLowerCase()}`).digest();
  const digits = BigInt("0x" + h.slice(0, 12)).toString().padStart(6, "0").slice(-6);
  const fit = (v: string) => (max && v.length > max ? v.slice(0, max) : v);
  const f = field.toLowerCase();
  if (style === "realistic") {
    const first = FIRST[p[0]! % FIRST.length]!, last = LAST[p[1]! % LAST.length]!;
    switch (kind) {
      case "email": return fit(`${first}.${last}.${h.slice(0, 4)}@example.invalid`.toLowerCase());
      case "phone": return fit(`+44 7700 900${digits.slice(-3)}`);
      case "name": const valueFor = () => {
        if (/^(firstname|middlename|nickname|yomifirstname|yomimiddlename)$/.test(f)) return first;
        if (/^(lastname|yomilastname)$/.test(f)) return last;
        return `${first} ${last}`;
      };
      return fit(valueFor());
      case "text":
        if (/line\d$/.test(f)) return fit(`${(p[2]! % 98) + 1} Example Road`);
        if (/city$/.test(f)) return fit(TOWNS[p[3]! % TOWNS.length]!);
        if (/postalcode$/.test(f)) return fit("ZZ99 9ZZ");
        return fit(`Removed ${h.slice(0, 6)}`);
      default: break;
    }
  }
  switch (kind) {
    case "email": return fit(`anon-${h.slice(0, 8)}@example.invalid`);
    case "phone": return fit(`+00 0000 ${digits}`);
    case "name": return fit(`Anon ${h.slice(0, 6)}`);
    case "text": return fit(`Removed ${h.slice(0, 6)}`);
    case "memo": return "";
    case "date": return "1900-01-01";
    case "number": return null;
  }
}

/** Whether a value already looks anonymised by this tool (so whole-table runs move on). A date and time column reads back as 1900-01-01T00:00:00Z, so any value on that day counts. */
export const looksDone = (v: unknown): boolean => v === null || v === "" || (typeof v === "string" && (v.startsWith("1900-01-01") || PREFIXES.some((p) => v.startsWith(p))));

const NAME_RE = /^(firstname|lastname|middlename|nickname|yomifirstname|yomilastname|yomimiddlename|salutation|suffix|spousesname|assistantname|managername|governmentid|employeeid)$/;
const PII_WORDS = new Set(["email", "mobilephone", "fax", "pager", "firstname", "lastname", "middlename", "nickname", "birthdate", "anniversary", "governmentid", "spousesname", "assistantname", "assistantphone", "managername", "managerphone", "description", "notetext", "subject"]);
const PII_NUMBERED = /^(emailaddress|telephone)\d?$/;
const PII_ADDRESS = /^address\d_(line\d|city|postalcode|county|stateorprovince|name|telephone\d|fax|postofficebox)$/;

/** Whether a column's logical name (lower case) suggests personal data: the whole name, or the part after an underscore prefix. */
export function looksPersonal(name: string): boolean {
  const tests = (part: string) => PII_WORDS.has(part) || PII_NUMBERED.test(part) || PII_ADDRESS.test(part);
  if (tests(name)) return true;
  for (let i = name.indexOf("_"); i >= 0; i = name.indexOf("_", i + 1)) if (tests(name.slice(i + 1))) return true;
  return false;
}

/** Sorts a column into a kind, from its type, format and name. Undefined for columns we don't touch. */
export function fieldKind(a: { LogicalName: string; AttributeType?: string; FormatName?: string; Format?: string }): FieldKind | undefined {
  const n = a.LogicalName.toLowerCase();
  const fmt = String(a.FormatName ?? a.Format ?? "").toLowerCase();
  switch (a.AttributeType) {
    case "Memo": return "memo";
    case "DateTime": return "date";
    case "Money": case "Decimal": case "Double": case "Integer": case "BigInt": return "number";
    case "String":
      if (fmt === "email" || /email/.test(n)) return "email";
      if (fmt === "phone" || /(telephone|mobilephone|phone|fax|pager)/.test(n)) return "phone";
      if (NAME_RE.test(n)) return "name";
      return "text";
    default: return undefined;
  }
}

const LOGICAL = /^[a-z][a-z0-9_]{0,127}$/;
const logical = (v: unknown, what = "table"): string => {
  if (typeof v !== "string" || !LOGICAL.test(v)) throw new HttpError(400, `Not a ${what} name: ${JSON.stringify(v)}.`);
  return v;
};

interface TableMeta { table: string; entitySet: string; primaryId: string; name?: string; display: string; audited: boolean }

/** Reads a managed property such as IsAuditEnabled, which comes as { Value: boolean }. */
const managed = (v: unknown): boolean => (typeof v === "boolean" ? v : (v as { Value?: boolean } | undefined)?.Value === true);

async function dataverseEnv(c: RouteCall, id: string | null | undefined): Promise<Environment> {
  const env = await c.environment(id);
  if (env.kind !== "dataverse") throw new HttpError(400, "Right to be forgotten works on Dataverse environments.");
  return env;
}

async function reader(c: RouteCall, env: Environment): Promise<Reader> {
  return dataverseReader(env.address, (await c.systems()).use(DATAVERSE));
}

const label = (d: unknown, fallback: string): string => (d as { UserLocalizedLabel?: { Label?: string } } | undefined)?.UserLocalizedLabel?.Label ?? fallback;

async function tableMeta(dv: Reader, table: string): Promise<TableMeta> {
  const t = await dv.get<{ LogicalName: string; EntitySetName: string; PrimaryIdAttribute: string; PrimaryNameAttribute?: string; DisplayName?: unknown; IsAuditEnabled?: unknown }>(
    `EntityDefinitions(LogicalName='${logical(table)}')?$select=LogicalName,EntitySetName,PrimaryIdAttribute,PrimaryNameAttribute,DisplayName,IsAuditEnabled`
  );
  return { table: t.LogicalName, entitySet: t.EntitySetName, primaryId: t.PrimaryIdAttribute, ...(t.PrimaryNameAttribute ? { name: t.PrimaryNameAttribute } : {}), display: label(t.DisplayName, t.LogicalName), audited: managed(t.IsAuditEnabled) };
}

/** The environment's audit settings: whether auditing is on, and how long the log is kept (-1 forever). Undefined if they can't be read. */
export interface AuditSettings { on: boolean; retentionDays?: number }

async function auditSettings(dv: Reader): Promise<AuditSettings | undefined> {
  try {
    const o = (await dv.get<{ value?: { isauditenabled?: boolean; auditretentionperiodv2?: number }[] }>("organizations?$select=isauditenabled,auditretentionperiodv2")).value?.[0];
    if (!o) return undefined;
    return { on: o.isauditenabled === true, ...(typeof o.auditretentionperiodv2 === "number" ? { retentionDays: o.auditretentionperiodv2 } : {}) };
  } catch { return undefined; }
}

/** Whether a table's changes are audited: the table's setting, and the environment's when it could be read. */
export const isAudited = (tableOn: boolean, env: AuditSettings | undefined): boolean => tableOn && (env?.on ?? true);

/** The columns of a table that can be anonymised, with a suggestion for which hold personal data. */
async function fields(dv: Reader, table: string) {
  const rows = await dv.all<{ LogicalName: string; AttributeType?: string; IsValidForUpdate?: boolean; AttributeOf?: string | null; DisplayName?: unknown; IsPrimaryName?: boolean }>(
    `EntityDefinitions(LogicalName='${logical(table)}')/Attributes?$select=LogicalName,AttributeType,IsValidForUpdate,AttributeOf,DisplayName,IsPrimaryName`
  );
  let strings: { LogicalName: string; MaxLength?: number; FormatName?: { Value?: string } }[] = [];
  try {
    strings = await dv.all(`EntityDefinitions(LogicalName='${logical(table)}')/Attributes/Microsoft.Dynamics.CRM.StringAttributeMetadata?$select=LogicalName,MaxLength,FormatName`);
  } catch { /* Lengths and formats are a nicety: fall back to names. */ }
  const extra = new Map(strings.map((s) => [s.LogicalName, s]));
  return rows
    .filter((a) => a.IsValidForUpdate && !a.AttributeOf)
    .map((a) => {
      const s = extra.get(a.LogicalName);
      const kind = fieldKind({ LogicalName: a.LogicalName, ...(a.AttributeType ? { AttributeType: a.AttributeType } : {}), ...(s?.FormatName?.Value ? { FormatName: s.FormatName.Value } : {}) });
      return kind ? { name: a.LogicalName, display: label(a.DisplayName, a.LogicalName), kind, ...(s?.MaxLength ? { max: s.MaxLength } : {}), suggested: looksPersonal(a.LogicalName.toLowerCase()) } : undefined;
    })
    .filter((x): x is NonNullable<typeof x> => !!x)
    .sort((a, b) => Number(b.suggested) - Number(a.suggested) || a.name.localeCompare(b.name));
}

/** One table in a request: its columns, and (person mode) how it hangs off another table in the request. */
interface Part { key: string; table: string; fields: { name: string; kind: FieldKind; max?: number }[]; parentKey?: string; lookup?: string }
interface Request { env: Environment; mode: "person" | "tables"; parent?: { table: string; id?: string; email?: string; criteria?: string }; parts: Part[]; seed: string; style: Style; audit: AuditChoice }

const KINDS = new Set<FieldKind>(["email", "phone", "name", "text", "memo", "date", "number"]);

function seedOf(v: unknown): string {
  const seed = typeof v === "string" ? v.trim() : "";
  if (seed.length < 8 || seed.length > 200) throw new HttpError(400, "Give a seed of 8 to 200 characters.");
  return seed;
}

function styleOf(v: unknown): Style {
  if (v === undefined || v === null || v === "") return "marked";
  if (!STYLES.has(v as Style)) throw new HttpError(400, 'The style is "marked", "realistic" or "blank".');
  return v as Style;
}

function auditOf(v: unknown): AuditChoice {
  if (v === undefined || v === null || v === "") return "delete";
  if (!AUDIT_CHOICES.has(v as AuditChoice)) throw new HttpError(400, 'Audit history is "delete", "keep" or "only".');
  return v as AuditChoice;
}

function parseRequest(body: unknown, env: Environment): Request {
  const b = (body ?? {}) as Record<string, unknown>;
  let mode: "tables" | "person" | undefined;
  if (b.mode === "tables") mode = "tables";
  else if (b.mode === "person") mode = "person";
  else mode = undefined;
  if (!mode) throw new HttpError(400, 'Choose "person" or "tables".');
  const seed = seedOf(b.seed);
  const style = styleOf(b.style);
  const audit = auditOf(b.auditHistory);
  if (!Array.isArray(b.tables) || !b.tables.length || b.tables.length > 30) throw new HttpError(400, "Choose 1 to 30 tables.");
  const keys = new Set<string>();
  const parts: Part[] = b.tables.map((raw, i) => {
    const t = (raw ?? {}) as Record<string, unknown>;
    const key = typeof t.key === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(t.key) ? t.key : `t${i}`;
    if (keys.has(key)) throw new HttpError(400, `The key "${key}" is used twice.`);
    const fs = Array.isArray(t.fields) ? t.fields : [];
    if ((!fs.length && audit !== "only") || fs.length > 60) throw new HttpError(400, "Choose 1 to 60 columns for each table.");
    const part: Part = {
      key, table: logical(t.table),
      fields: fs.map((f) => {
        const x = (f ?? {}) as Record<string, unknown>;
        if (!KINDS.has(x.kind as FieldKind)) throw new HttpError(400, "Each column needs a kind.");
        return { name: logical(x.name, "column"), kind: x.kind as FieldKind, ...(typeof x.max === "number" && x.max > 0 ? { max: Math.floor(x.max) } : {}) };
      })
    };
    if (mode === "person" && i > 0) {
      if (typeof t.parentKey !== "string" || !keys.has(t.parentKey)) throw new HttpError(400, `Say which table ${part.table} hangs off.`);
      part.parentKey = t.parentKey;
      part.lookup = logical(t.lookup, "lookup column");
    }
    keys.add(key);
    return part;
  });
  let parent: Request["parent"];
  if (mode === "person") {
    const p = (b.parent ?? {}) as Record<string, unknown>;
    const table = logical(p.table);
    if (table !== parts[0]!.table) throw new HttpError(400, "The first table must be the person's own table.");
    const id = typeof p.id === "string" && p.id.trim() ? assertGuid(guidOf(p.id)) : undefined;
    const email = typeof p.email === "string" && p.email.trim() ? p.email.trim() : undefined;
    const fetchXml = typeof p.fetchXml === "string" && p.fetchXml.trim() ? p.fetchXml.trim() : undefined;
    if (!id && !email && !fetchXml) throw new HttpError(400, "Give the record's id or email address, or FetchXML that finds the records.");
    if (email && !/^[^\s@'"]{1,64}@[^\s@'"]{1,190}$/.test(email)) throw new HttpError(400, "That doesn't look like an email address.");
    let criteria: string | undefined;
    if (fetchXml && !id && !email) {
      if (fetchXml.length > 200_000) throw new HttpError(400, "The FetchXML is too long.");
      // Only its filters and links are kept: we choose the columns, so values never leave the server.
      try { criteria = fetchCriteria(fetchXml, table); } catch (e) { throw new HttpError(400, `${(e as Error).message}.`); }
    }
    parent = { table, ...(id ? { id } : {}), ...(email ? { email } : {}), ...(criteria !== undefined ? { criteria } : {}) };
  }
  return { env, mode, ...(parent ? { parent } : {}), parts, seed, style, audit };
}

/** What a read found for one table. Values stay on the server; only ids, column names and counts leave. */
interface Found { part: Part; meta: TableMeta; rows: { id: string; fields: Part["fields"] }[]; skipped: number; capped: boolean; found: number; audited: boolean }

const filled = (v: unknown) => v !== null && v !== undefined && v !== "";

type Row = Record<string, unknown>;
/** Rows read for one part, and whether a limit cut them short. */
interface Read { raw: Row[]; capped: boolean }

/** Read the starting record(s): by id, by FetchXML, or by email address. */
async function startingRows(dv: Reader, req: Request, part: Part, meta: TableMeta, select: string): Promise<Read> {
  const p = req.parent!;
  if (p.id) return { raw: [await dv.get<Row>(meta.entitySet + "(" + p.id + ")?$select=" + select)], capped: false };
  if (p.criteria !== undefined) {
    const attrs = [meta.primaryId, ...part.fields.map((f) => f.name)].map((a) => "<attribute name=\"" + a + "\"/>").join("");
    const xml = "<fetch count=\"" + (MAX_STARTING + 1) + "\" no-lock=\"true\"><entity name=\"" + meta.table + "\">" + attrs + p.criteria + "</entity></fetch>";
    const raw = (await dv.get<{ value?: Row[] }>(meta.entitySet + "?fetchXml=" + encodeURIComponent(xml))).value ?? [];
    if (!raw.length) throw new HttpError(404, "The FetchXML found no " + meta.display + " records in " + req.env.name + ".");
    return raw.length > MAX_STARTING ? { raw: raw.slice(0, MAX_STARTING), capped: true } : { raw, capped: false };
  }
  const raw = await dv.all<Row>(meta.entitySet + "?$select=" + select + "&$filter=emailaddress1 eq '" + p.email!.replace(/'/g, "''") + "'", 10);
  if (!raw.length) throw new HttpError(404, "No " + meta.display + " has that email address in " + req.env.name + ".");
  if (raw.length > 1) throw new HttpError(400, raw.length + " " + meta.display + " records have that email address. Give the record's id instead.");
  return { raw, capped: false };
}

/** Read related records for up to BATCH parents per request. */
async function relatedRows(dv: Reader, part: Part, meta: TableMeta, select: string, parentIds: string[]): Promise<Read> {
  const pids = parentIds.map((x) => assertGuid(x));
  const raw: Row[] = [];
  let capped = false;
  for (let i = 0; i < pids.length; i += BATCH) {
    const batch = pids.slice(i, i + BATCH);
    const limit = PER_PARENT * batch.length;
    const filter = "Microsoft.Dynamics.CRM.In(PropertyName='_" + part.lookup + "_value',PropertyValues=[" + batch.map((x) => "'" + x + "'").join(",") + "])";
    const rows = await dv.all<Row>(meta.entitySet + "?$select=" + select + "&$filter=" + filter, limit + 1);
    if (rows.length > limit) capped = true;
    raw.push(...rows.slice(0, limit));
  }
  return { raw, capped };
}

/** Read the records for one part of the request. */
async function readPart(dv: Reader, req: Request, part: Part, meta: TableMeta, idsByKey: Map<string, string[]>): Promise<Read> {
  const select = [meta.primaryId, ...part.fields.map((f) => f.name)].join(",");
  if (req.mode === "tables") {
    // Read one more than the limit, so a table with more rows than one run reads says so.
    const limit = MAX_RECORDS * 4;
    const raw = await dv.all<Row>(meta.entitySet + "?$select=" + select + "&$orderby=" + meta.primaryId, limit + 1);
    return raw.length > limit ? { raw: raw.slice(0, limit), capped: true } : { raw, capped: false };
  }
  if (!part.parentKey) return startingRows(dv, req, part, meta, select);
  return relatedRows(dv, part, meta, select, idsByKey.get(part.parentKey) ?? []);
}

/** Reads the records a request covers (GET only) and works out which columns of each need changing. */
async function collect(dv: Reader, req: Request, settings: AuditSettings | undefined): Promise<Found[]> {
  const out: Found[] = [];
  const idsByKey = new Map<string, string[]>();
  let total = 0;
  for (const part of req.parts) {
    const meta = await tableMeta(dv, part.table);
    const audited = isAudited(meta.audited, settings);
    const read = await readPart(dv, req, part, meta, idsByKey);
    let capped = read.capped;
    const seen = new Set<string>();
    const rows: Found["rows"] = [];
    let skipped = 0;
    for (const r of read.raw) {
      const id = String(r[meta.primaryId] ?? "");
      if (!id || seen.has(id)) continue;
      seen.add(id);
      // Skip columns already empty, anonymised by this tool, or already holding this seed's value.
      // Audit history only: every record found on an audited table, changing no columns.
      const todo = req.audit === "only" ? [] : part.fields.filter((f) => filled(r[f.name]) && !looksDone(r[f.name]) && r[f.name] !== fakeValue(req.seed, meta.table, id, f.name, f.kind, f.max, req.style));
      const wanted = req.audit === "only" ? audited : todo.length > 0;
      if (!wanted) skipped++;
      else if (total >= MAX_RECORDS) capped = true;
      else { rows.push({ id, fields: todo }); total++; }
    }
    idsByKey.set(part.key, [...seen]);
    out.push({ part, meta, rows, skipped, capped, found: seen.size, audited });
  }
  return out;
}

const itemsOf = (found: Found[], req: Request): ForgetItem[] =>
  found.flatMap((f) => f.rows.map((r) => ({
    table: f.meta.table, entitySet: f.meta.entitySet, id: r.id, fields: r.fields, seed: req.seed, style: req.style, primaryId: f.meta.primaryId,
    ...(f.audited && req.audit !== "keep" ? { audit: true } : {})
  })));

/** The PATCH body for one record: made-up values for its columns. */
export function patchBody(i: ForgetItem): Record<string, string | null> {
  return Object.fromEntries(i.fields.map((f) => [f.name, fakeValue(i.seed, i.table, i.id, f.name, f.kind, f.max, i.style ?? "marked")]));
}

function writerFor(hub: Awaited<ReturnType<RouteCall["systems"]>>, env: Environment) {
  return async (item: ForgetItem, ticket: Parameters<typeof hub.writer>[0]) => {
    if (!/^\w{1,128}$/.test(item.entitySet)) throw new HttpError(400, "Not a table.");
    if (!LOGICAL.test(item.table)) throw new HttpError(400, "Not a table.");
    const w = hub.writer(ticket, DATAVERSE, dataverseBase(env.address));
    const id = assertGuid(item.id);
    if (item.fields.length) await w.send("PATCH", `${item.entitySet}(${id})`, patchBody(item));
    let deleted: number | undefined;
    if (item.audit) {
      // After the update, so the audit row the update itself writes (holding the old values) goes too.
      try {
        const r = await w.send<{ DeletedEntriesCount?: number } | undefined>("POST", "DeleteRecordChangeHistory", { Target: { "@odata.type": `Microsoft.Dynamics.CRM.${item.table}`, [primaryIdOf(item)]: id } });
        deleted = r?.DeletedEntriesCount ?? 0;
      } catch (e) {
        const done = item.fields.length ? "Anonymised, but its" : "Its";
        throw new Error(`${done} audit history wasn't deleted: ${(e as Error).message} Run again with "Audit history only" once fixed.`);
      }
    }
    // Column names only: the audit trail must not keep the personal data being removed.
    return { before: { columns: item.fields.map((f) => f.name) }, after: { anonymised: item.fields.map((f) => f.name), ...(deleted !== undefined ? { auditEntriesDeleted: deleted } : {}) } };
  };
}

/** The primary key column of an item's table: Dataverse names it after the table, with activities sharing activityid. */
function primaryIdOf(i: ForgetItem): string {
  return i.primaryId ?? `${i.table}id`;
}

/** Carries out an approved anonymising change from its stored items (see platform/changes/runners.ts). */
export const FORGET_RUNNER: ChangeRunner = async (call, kindId, items) => {
  if (kindId !== FORGET.id) throw new HttpError(400, `Unknown change: ${kindId}.`);
  const write = writerFor(await call.systems(), call.environment);
  return { kind: FORGET as ChangeKind<unknown>, items, writer: (item, _signal, ticket) => write(item as ForgetItem, ticket) };
};

/** A seed used before, so it can be picked again. Seeds hold no personal data. */
export interface SeedUse { seed: string; style: Style; at: string; environment: string; records: number; by: string }

const seedsKey = (clientId: string) => `client/${clientId}/forget/seeds`;

async function seeds(c: RouteCall): Promise<SeedUse[]> {
  const clientId = c.ctx.clientId;
  if (!clientId) return [];
  try { return JSON.parse((await c.store.getState(seedsKey(clientId))) ?? "[]") as SeedUse[]; } catch { return []; }
}

async function keepSeed(c: RouteCall, use: SeedUse): Promise<void> {
  if (!c.ctx.clientId) return;
  const rest = (await seeds(c)).filter((x) => !(x.seed === use.seed && x.style === use.style));
  await c.store.putState(seedsKey(c.ctx.clientId), JSON.stringify([use, ...rest].slice(0, 20)));
}

const EXAMPLE_ID = "00000000-0000-0000-0000-000000000001";
const EXAMPLES: [string, FieldKind][] = [["firstname", "name"], ["lastname", "name"], ["emailaddress1", "email"], ["telephone1", "phone"], ["address1_line1", "text"], ["address1_city", "text"], ["description", "memo"], ["birthdate", "date"]];

/** The module's route handlers. */
export const FORGET_HANDLERS: Record<string, RouteHandler> = {
  // Tables, each saying whether its changes are audited, and the environment's audit settings.
  "GET /api/forget/tables": async (c) => {
    const dv = await reader(c, await dataverseEnv(c, c.query.get("environment")));
    const rows = await dv.all<{ LogicalName: string; EntitySetName?: string; DisplayName?: unknown; IsActivity?: boolean; IsAuditEnabled?: unknown }>(
      "EntityDefinitions?$select=LogicalName,EntitySetName,DisplayName,IsActivity,IsAuditEnabled&$filter=IsValidForAdvancedFind eq true"
    );
    const settings = await auditSettings(dv);
    return {
      ...(settings ? { audit: settings } : {}),
      tables: rows.filter((t) => t.EntitySetName).map((t) => ({ table: t.LogicalName, display: label(t.DisplayName, t.LogicalName), activity: !!t.IsActivity, audited: isAudited(managed(t.IsAuditEnabled), settings) })).sort((a, b) => a.display.localeCompare(b.display))
    };
  },
  // What a seed and style make, for one made-up contact. Reads nothing from Microsoft.
  "GET /api/forget/examples": async (c) => {
    const seed = seedOf(c.query.get("seed"));
    const style = styleOf(c.query.get("style"));
    return { examples: EXAMPLES.map(([column, kind]) => ({ column, kind, value: fakeValue(seed, "contact", EXAMPLE_ID, column, kind, undefined, style) })) };
  },
  "GET /api/forget/seeds": async (c) => ({ seeds: await seeds(c) }),
  "GET /api/forget/fields": async (c) => {
    const dv = await reader(c, await dataverseEnv(c, c.query.get("environment")));
    return { fields: await fields(dv, logical(c.query.get("table"))) };
  },
  // Tables that point at this one (one-to-many), with the lookup column that points.
  "GET /api/forget/related": async (c) => {
    const dv = await reader(c, await dataverseEnv(c, c.query.get("environment")));
    const table = logical(c.query.get("table"));
    const rels = await dv.all<{ SchemaName: string; ReferencingEntity: string; ReferencingAttribute: string }>(
      `EntityDefinitions(LogicalName='${table}')/OneToManyRelationships?$select=SchemaName,ReferencingEntity,ReferencingAttribute`
    );
    const seen = new Set<string>();
    return {
      related: rels
        .filter((r) => LOGICAL.test(r.ReferencingEntity) && LOGICAL.test(r.ReferencingAttribute) && !/^(asyncoperation|bulkdeletefailure|duplicaterecord|principalobjectattributeaccess|processsession|syncerror|userentityinstancedata|mailboxtrackingfolder|postfollow|postregarding|postrole)$/.test(r.ReferencingEntity))
        .filter((r) => { const k = `${r.ReferencingEntity}|${r.ReferencingAttribute}`; if (seen.has(k)) { return false; } seen.add(k); return true; })
        .map((r) => ({ relationship: r.SchemaName, table: r.ReferencingEntity, lookup: r.ReferencingAttribute }))
        .sort((a, b) => a.table.localeCompare(b.table) || a.lookup.localeCompare(b.lookup))
    };
  },
  "POST /api/forget/preview": async (c) => {
    const env = await dataverseEnv(c, (c.body as { environment?: string } | undefined)?.environment);
    const req = parseRequest(c.body, env);
    const dv = await reader(c, env);
    const settings = await auditSettings(dv);
    const found = await collect(dv, req, settings);
    const total = found.reduce((n, f) => n + f.rows.length, 0);
    return {
      environment: { id: env.id, name: env.name, production: env.production },
      total,
      audit: {
        choice: req.audit,
        ...(settings ? { on: settings.on } : {}),
        ...(settings?.retentionDays !== undefined ? { retentionDays: settings.retentionDays } : {}),
        tables: found.filter((f) => f.audited).map((f) => f.meta.table),
        records: req.audit === "keep" ? 0 : found.filter((f) => f.audited).reduce((n, f) => n + f.rows.length, 0)
      },
      starting: found[0]?.found ?? 0,
      overLimit: found.some((f) => f.capped),
      tables: found.map((f) => ({
        key: f.part.key, table: f.meta.table, display: f.meta.display, records: f.rows.length, alreadyDone: f.skipped, capped: f.capped, audited: f.audited,
        columns: f.part.fields.map((fl) => ({ name: fl.name, kind: fl.kind, records: f.rows.filter((r) => r.fields.some((x) => x.name === fl.name)).length })),
        // Made-up values only: current values never leave the server.
        sample: f.rows.slice(0, 5).map((r) => ({ id: r.id, after: patchBody({ table: f.meta.table, entitySet: f.meta.entitySet, id: r.id, fields: r.fields, seed: req.seed, style: req.style }) }))
      }))
    };
  },
  "POST /api/forget/run": async (c) => {
    const b = (c.body ?? {}) as { environment?: string; reason?: string; confirm?: string };
    const env = await dataverseEnv(c, b.environment);
    if (env.production && (b.confirm ?? "").trim() !== env.name) throw new HttpError(400, `Type ${env.name} to confirm anonymising data in production.`);
    const req = parseRequest(c.body, env);
    const dv = await reader(c, env);
    const found = await collect(dv, req, await auditSettings(dv));
    const items = itemsOf(found, req);
    if (!items.length && found.some((f) => f.capped)) throw new HttpError(400, `The ${(MAX_RECORDS * 4).toLocaleString("en-GB")} rows one run reads are already anonymised, but the table has more. Choose the remaining records another way (for example by id), or ask for the limit to be raised.`);
    if (!items.length) throw new HttpError(400, req.audit === "only" ? "Nothing to do: none of the chosen tables is audited." : "Nothing to anonymise: the chosen columns are empty or already anonymised.");
    const write = writerFor(await c.systems(), env);
    const result = await c.change(FORGET, { environmentId: env.id, items, ...(b.reason ? { reason: b.reason } : {}) }, (item, _signal, ticket) => write(item, ticket));
    if (req.audit !== "only") await keepSeed(c, { seed: req.seed, style: req.style, at: new Date().toISOString(), environment: env.name, records: items.length, by: c.ctx.principal.name ?? c.ctx.principal.id });
    return result;
  }
};

/** Picks the record GUID out of a bare GUID, one in braces, or a pasted record link (`...&id=<guid>` or `(<guid>)`). */
export function guidOf(text: string): string {
  const m = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.exec(/[?&]id=([^&#]+)/i.exec(text)?.[1] ? decodeURIComponent(/[?&]id=([^&#]+)/i.exec(text)![1]!) : text);
  return (m?.[0] ?? text.trim()).toLowerCase();
}
