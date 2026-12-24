/**
 * Data checks (before a run): check the records a process (cloud flow, classic workflow, plug-in
 * or custom API) will work on, before it runs. The query comes from the process where the console
 * can read it (a flow's List rows FetchXML or filter, or its trigger), or from the person. Rules
 * cover fields, related records and expected outputs; results show counts and exceptions, on the
 * page, as an interactive HTML report and as Excel.
 *
 * Reads only (GET). Saved checks and each run's counts are kept in the console's own storage; the
 * records and their values are read live and never kept. "Keep as before" keeps record ids and
 * keyed hashes only, so a check after the run can say what changed and what didn't.
 */
import { createHmac, randomBytes } from "node:crypto";
import { fetchCriteria } from "../../../legacy/src/core/cascade.js";
import { DATAVERSE, dataverseReader } from "../../../connectors/dataverse/index.js";
import type { Reader } from "../../../platform/connect/contract.js";
import type { Environment } from "../../../platform/directory/directory.js";
import { can } from "../../../platform/identity/permissions.js";
import type { RouteCall, RouteHandler } from "../../../platform/http/server.js";
import { HttpError } from "../../../platform/http/server.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";
import { show, type Value } from "./formula.js";
import { listProcesses } from "./process.js";
import { checkFromJson, derive, evaluateRules, neededColumns, cell, type Check, type DataSet, type Exception, type Rec } from "./rules.js";
import { compareHtml, compareWorkbook, runHtml, runWorkbook } from "./report.js";

const F = "datacheck";
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const HTML = "text/html; charset=utf-8";

/** The data checks module. */
export const DATACHECK_MANIFEST: ModuleManifest = {
  id: "datacheck",
  version: "1.0.0",
  name: "Data checks",
  dependsOn: [],
  permissions: [
    { id: "datacheck.read", name: "Run data checks", description: "Check the records a process will use, and see counts and exceptions. Reads only." },
    { id: "datacheck.change", name: "Save data checks", description: "Save, change and delete named data checks." }
  ],
  features: [{ id: F, name: "Data checks", plan: "essentials", useCases: ["datacheck"] }],
  routes: [
    { method: "GET", path: "/api/datacheck/processes", permission: "datacheck.read", feature: F },
    { method: "GET", path: "/api/datacheck/columns", permission: "datacheck.read", feature: F },
    { method: "GET", path: "/api/datacheck/checks", permission: "datacheck.read", feature: F },
    { method: "POST", path: "/api/datacheck/checks", permission: "datacheck.change", feature: F, changesClientSystem: false },
    { method: "POST", path: "/api/datacheck/checks/delete", permission: "datacheck.change", feature: F, changesClientSystem: false },
    { method: "POST", path: "/api/datacheck/run", permission: "datacheck.read", feature: F, changesClientSystem: false },
    { method: "POST", path: "/api/datacheck/compare", permission: "datacheck.read", feature: F, changesClientSystem: false }
  ],
  pages: [{ route: "#/datacheck", title: "Data checks", group: "Data", permission: "datacheck.read", feature: F }],
  jobs: [],
  reports: [{ id: "datacheck.run", name: "Data check results", audience: "both", formats: ["xlsx", "html"], feature: F, description: "A data check's results or a comparison of two runs. Run the check on the page.", page: "#/datacheck" }],
  mcpTools: [],
  useCases: ["datacheck"]
};

/** Most records read per data set. */
export const MAX_RECORDS = 5000;
/** Most exception rows returned (the counts always cover every record). */
export const MAX_EXCEPTIONS = 5000;
const BATCH = 50;
const MAX_CHECKS = 100;
const MAX_RUNS = 50;
const BEFORE_DAYS = 14;
const NAME = /^[a-z_][a-z0-9_]{0,99}$/;

const key = (c: RouteCall, rest: string) => `client/${c.ctx.clientId}/datacheck/${rest}`;
const env = async (c: RouteCall, id: unknown): Promise<Environment> => {
  const e = await c.environment(typeof id === "string" ? id : null);
  if (e.kind !== "dataverse") throw new HttpError(400, "Data checks are for Dataverse environments.");
  return e;
};
const reader = async (c: RouteCall, e: Environment) => dataverseReader(e.address, (await c.systems()).use(DATAVERSE));

interface Meta { table: string; entitySet: string; pk: string; name?: string; display: string; attrs: Map<string, string> }
const label = (d: unknown, fallback: string) => ((d as { UserLocalizedLabel?: { Label?: string } } | undefined)?.UserLocalizedLabel?.Label || fallback);

/** A table's set name, keys and columns (with their types). Reads only. */
async function meta(dv: Reader, table: string, cache: Map<string, Meta>): Promise<Meta> {
  if (!NAME.test(table)) throw new HttpError(400, `"${table}" isn't a table's logical name.`);
  const hit = cache.get(table);
  if (hit) return hit;
  let t: { LogicalName: string; EntitySetName: string; PrimaryIdAttribute: string; PrimaryNameAttribute?: string; DisplayName?: unknown };
  try {
    t = await dv.get(`EntityDefinitions(LogicalName='${table}')?$select=LogicalName,EntitySetName,PrimaryIdAttribute,PrimaryNameAttribute,DisplayName`);
  } catch {
    throw new HttpError(404, `There's no table called ${table} in this environment.`);
  }
  const attrs = await dv.all<{ LogicalName: string; AttributeType?: string }>(`EntityDefinitions(LogicalName='${table}')/Attributes?$select=LogicalName,AttributeType`);
  const m: Meta = { table: t.LogicalName, entitySet: t.EntitySetName, pk: t.PrimaryIdAttribute, ...(t.PrimaryNameAttribute ? { name: t.PrimaryNameAttribute } : {}), display: label(t.DisplayName, t.LogicalName), attrs: new Map(attrs.map((a) => [a.LogicalName, a.AttributeType ?? ""])) };
  cache.set(table, m);
  return m;
}

const LOOKUP = new Set(["Lookup", "Customer", "Owner"]);
/** A column as $select wants it (lookups as _x_value). */
const selectName = (m: Meta, col: string) => (LOOKUP.has(m.attrs.get(col) ?? "") ? `_${col}_value` : col);
/** Checks every column exists, with a readable error. */
function known(m: Meta, cols: Iterable<string>, where: string) {
  const bad = [...cols].filter((c) => !m.attrs.has(c));
  if (bad.length) throw new HttpError(400, `${where}: ${m.display} has no column called ${bad.join(", ")}.`);
}
/** A plain OData filter a person or a flow gave: no query options, no expressions. */
function plainFilter(f: string, where: string): string {
  if (f.length > 4000 || /[&#?]|@\{|@[a-z]+\(/i.test(f)) throw new HttpError(400, `${where}: the filter has parts the console can't use (flow expressions or query options). Edit it, or use FetchXML.`);
  return f;
}
const ids = (rows: Record<string, unknown>[], k: string) => [...new Set(rows.map((r) => r[k]).filter((x): x is string => typeof x === "string"))];
const batches = <T,>(xs: T[]) => Array.from({ length: Math.ceil(xs.length / BATCH) }, (_, i) => xs.slice(i * BATCH, i * BATCH + BATCH));
const inList = (prop: string, xs: string[]) => `Microsoft.Dynamics.CRM.In(PropertyName='${prop}',PropertyValues=[${xs.map((x) => "'" + x.replace(/[^0-9a-f-]/gi, "") + "'").join(",")}])`;

/** Reads a data set's records, and their related records, as the check needs them. Reads only. */
type Row = Record<string, unknown>;
type Relation = Check["relations"][number];

/** Fetch the data set's rows: by ID, by FetchXML or by OData filter. Returns the rows and whether the cap was hit. */
async function fetchRows(dv: Reader, set: DataSet, m: Meta, cols: string[], only?: string[]): Promise<{ rows: Row[]; capped: boolean }> {
  const select = cols.map((c) => selectName(m, c)).join(",");
  if (only) {
    const rows: Row[] = [];
    for (const b of batches(only)) rows.push(...(await dv.all<Row>(m.entitySet + "?$select=" + select + "&$filter=" + inList(m.pk, b), BATCH)));
    return { rows, capped: false };
  }
  if (set.fetchXml) {
    let criteria: string;
    try { criteria = fetchCriteria(set.fetchXml, m.table); } catch (e) { throw new HttpError(400, m.display + ": " + (e as Error).message + "."); }
    const xml = "<fetch count=\"" + MAX_RECORDS + "\" no-lock=\"true\"><entity name=\"" + m.table + "\">" + cols.map((c) => "<attribute name=\"" + c + "\"/>").join("") + criteria + "</entity></fetch>";
    const r = await dv.get<{ value?: Row[]; "@Microsoft.Dynamics.CRM.morerecords"?: boolean }>(m.entitySet + "?fetchXml=" + encodeURIComponent(xml));
    return { rows: r.value ?? [], capped: r["@Microsoft.Dynamics.CRM.morerecords"] === true };
  }
  const filter = set.odataFilter ? "&$filter=" + encodeURIComponent(plainFilter(set.odataFilter, m.display)) : "";
  const rows = await dv.all<Row>(m.entitySet + "?$select=" + select + filter, MAX_RECORDS + 1);
  return rows.length > MAX_RECORDS ? { rows: rows.slice(0, MAX_RECORDS), capped: true } : { rows, capped: false };
}

/** Keep the first row for each primary key, dropping rows without one. */
function uniqueRows(rows: Row[], pk: string): Row[] {
  const seen = new Set<string>();
  return rows.filter((r) => {
    const id = String(r[pk] ?? "");
    if (!id || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

/** Attach each record's parent row for a parent relation. */
async function attachParents(dv: Reader, m: Meta, rm: Meta, rel: Relation, columns: Set<string> | undefined, recs: Rec[]): Promise<void> {
  if (!m.attrs.has(rel.lookup)) throw new HttpError(400, "Related record " + rel.name + ": " + m.display + " has no lookup called " + rel.lookup + ".");
  const pc = [...(columns ?? [])];
  known(rm, pc, "Related record " + rel.name);
  const sel = [...new Set([rm.pk, ...(rm.attrs.has("statecode") ? ["statecode"] : []), ...pc])].map((c) => selectName(rm, c)).join(",");
  const field = "_" + rel.lookup + "_value";
  const found = new Map<string, Row>();
  for (const b of batches(ids(recs.map((r) => r.row), field))) {
    for (const p of await dv.all<Row>(rm.entitySet + "?$select=" + sel + "&$filter=" + inList(rm.pk, b), BATCH)) found.set(String(p[rm.pk]), p);
  }
  for (const rec of recs) { const id = rec.row[field]; rec.parents[rel.name] = typeof id === "string" ? found.get(id) ?? null : null; }
}

/** Count each record's child rows for a child relation. */
async function countChildren(dv: Reader, rm: Meta, rel: Exclude<Relation, { kind: "parent" }>, recs: Rec[]): Promise<void> {
  if (!rm.attrs.has(rel.lookup)) throw new HttpError(400, "Related record " + rel.name + ": " + rm.display + " has no lookup called " + rel.lookup + ".");
  const field = "_" + rel.lookup + "_value";
  const counts = new Map<string, number>();
  const extra = rel.filter ? " and (" + plainFilter(rel.filter, "Related record " + rel.name) + ")" : "";
  for (const b of batches(recs.map((r) => r.id))) {
    const rowsC = await dv.all<Row>(rm.entitySet + "?$select=" + field + "&$filter=" + encodeURIComponent(inList(field, b) + extra), BATCH * 500);
    for (const x of rowsC) { const id = String(x[field] ?? ""); counts.set(id, (counts.get(id) ?? 0) + 1); }
  }
  for (const rec of recs) rec.children[rel.name] = counts.get(rec.id) ?? 0;
}

/** Read a data set's records with the columns, parents and child counts its rules need. */
async function readSet(dv: Reader, set: DataSet, check: Check, cache: Map<string, Meta>, only?: string[]): Promise<{ meta: Meta; recs: Rec[]; capped: boolean }> {
  const m = await meta(dv, set.table, cache);
  const need = neededColumns(check);
  known(m, need.main, "Data set " + m.display);
  const cols = [...new Set([m.pk, ...(m.name ? [m.name] : []), ...need.main, ...(m.attrs.has("statecode") ? ["statecode"] : [])])];
  const fetched = await fetchRows(dv, set, m, cols, only);
  const rows = uniqueRows(fetched.rows, m.pk);
  const recs: Rec[] = rows.map((r) => ({ id: String(r[m.pk]), name: m.name ? String(r[m.name] ?? "") : "", row: r, parents: {}, children: {} }));
  for (const rel of check.relations) {
    const rm = await meta(dv, rel.table, cache);
    if (rel.kind === "parent") await attachParents(dv, m, rm, rel, need.parents.get(rel.name), recs);
    else await countChildren(dv, rm, rel, recs);
  }
  return { meta: m, recs, capped: fetched.capped };
}

/** One data set's result. */
export interface SetResult {
  id: string;
  label: string;
  table: string;
  display: string;
  total: number;
  capped: boolean;
  passed: number;
  withWarnings: number;
  withErrors: number;
  outputs: { id: string; name: string; values: Record<string, string> }[];
}

/** A run's result, as shown and downloaded. */
export interface RunResult {
  check: { id: string; name: string; description?: string };
  environment: string;
  at: string;
  by: string;
  sets: SetResult[];
  rules: { id: string; name: string; severity: "error" | "warning"; count: number; describe: string }[];
  totals: { records: number; passed: number; withWarnings: number; withErrors: number; exceptions: number };
  exceptions: Exception[];
  truncated: boolean;
  derivedNames: string[];
  history: RunSummary[];
  before?: { at: string; records: number };
}

/** What is kept of each run: counts only. */
export interface RunSummary { at: string; by: string; environment: string; records: number; passed: number; withWarnings: number; withErrors: number; rules: Record<string, number> }

/** A rule in words, for reports. Pure. */
export function describeRule(r: Check["rules"][number]): string {
  switch (r.kind) {
    case "required": return `${r.column} is filled in`;
    case "format": const textPart2 = () => {
      if (r.format === "regex") return "match for " + r.pattern;
      if (r.format === "postcode") return "UK postcode";
      return r.format;
    };
    return `${r.column} is a valid ${textPart2()}`;
    case "allowed": return `${r.column} is one of ${r.values.join(", ")}`;
    case "range": return `${r.column} is between ${r.min ?? "…"} and ${r.max ?? "…"}`;
    case "days": return `${r.column} is ${r.from ?? "…"} to ${r.to ?? "…"} days from today`;
    case "order": return `${r.column} is after ${r.after}`;
    case "unique": return `No two records share ${r.columns.join(" and ")}`;
    case "exists": return `A ${r.relation} is linked${r.active ? " and active" : ""}`;
    case "count": const textPart = () => {
      if (r.min !== undefined && r.max !== undefined) return String(r.min) + " to " + r.max;
      if (r.max !== undefined) return "at most " + r.max;
      return "at least " + r.min;
    };
    return `Has ${textPart()} ${r.relation}`;
    case "formula": return r.test;
  }
}

/** The saved checks for this client. */
async function loadChecks(c: RouteCall): Promise<(Check & { savedAt: string; savedBy: string })[]> {
  try { return JSON.parse((await c.store.getState(key(c, "checks"))) ?? "[]"); } catch { return []; }
}
async function loadRuns(c: RouteCall, id: string): Promise<RunSummary[]> {
  try { return JSON.parse((await c.store.getState(key(c, `runs/${id}`))) ?? "[]"); } catch { return []; }
}

interface Before { at: string; environment: string; secret: string; records: Record<string, { h: string; expect: Record<string, string> }> }

const hmac = (secret: string, v: string) => createHmac("sha256", Buffer.from(secret, "base64")).update(v).digest("base64url").slice(0, 22);
/** A record's checked columns as one string to hash. */
function fingerprint(rec: Rec, cols: string[]): string {
  return JSON.stringify(cols.map((col) => cell(rec.row, col).v));
}

/** Runs a check: reads each data set, applies the rules and expected outputs. Reads only. */
async function run(c: RouteCall, e: Environment, check: Check): Promise<{ result: RunResult; recsBySet: Map<string, { recs: Rec[]; m: Meta }> }> {
  const dv = await reader(c, e);
  const cache = new Map<string, Meta>();
  const now = new Date();
  const sets: SetResult[] = [];
  const all: Exception[] = [];
  const recsBySet = new Map<string, { recs: Rec[]; m: Meta }>();
  for (const set of check.sets) {
    const { meta: m, recs, capped } = await readSet(dv, set, check, cache);
    recsBySet.set(set.id, { recs, m });
    const { exceptions, outputs } = evaluateRules(set.id, recs, check, now);
    all.push(...exceptions);
    const errs = new Set(exceptions.filter((x) => x.severity === "error").map((x) => x.id));
    const warns = new Set(exceptions.filter((x) => x.severity === "warning" && !errs.has(x.id)).map((x) => x.id));
    const labelValue = () => {
      if (set.process) return `${set.process.name}${set.process.step ? (" · " + set.process.step) : ""}`;
      return m.display;
    };
    sets.push({
      id: set.id,
      label: labelValue(),
      table: m.table,
      display: m.display,
      total: recs.length,
      capped,
      passed: recs.length - errs.size - warns.size,
      withWarnings: warns.size,
      withErrors: errs.size,
      outputs: recs.slice(0, 200).map((r, i) => ({ id: r.id, name: r.name, values: Object.fromEntries(Object.entries(outputs[i]!).map(([k, v]) => [k, show(v)])) }))
    });
  }
  const ruleList = [
    ...check.rules.map((r) => ({ id: r.id, name: r.name, severity: r.severity, describe: describeRule(r) })),
    ...check.derived.filter((d) => d.check).map((d) => ({ id: `d:${d.name}`, name: `Expected ${d.name}`, severity: d.severity ?? ("error" as const), describe: `${d.name} = ${d.formula}; ${d.check}` }))
  ];
  const rules = ruleList.map((r) => ({ ...r, count: all.filter((x) => x.rule === r.id).length }));
  const sum = (k: "total" | "passed" | "withWarnings" | "withErrors") => sets.reduce((a, s) => a + s[k], 0);
  const result: RunResult = {
    check: { id: check.id, name: check.name, ...(check.description ? { description: check.description } : {}) },
    environment: e.name,
    at: now.toISOString(),
    by: c.ctx.principal.name ?? c.ctx.principal.id,
    sets,
    rules,
    totals: { records: sum("total"), passed: sum("passed"), withWarnings: sum("withWarnings"), withErrors: sum("withErrors"), exceptions: all.length },
    exceptions: all.slice(0, MAX_EXCEPTIONS),
    truncated: all.length > MAX_EXCEPTIONS,
    derivedNames: check.derived.map((d) => d.name.toLowerCase()),
    history: []
  };
  return { result, recsBySet };
}

/** Before and after, by data set. */
export interface CompareResult {
  check: { id: string; name: string };
  environment: string;
  before: string;
  at: string;
  records: number;
  changed: number;
  unchanged: number;
  gone: number;
  expected: { name: string; column: string; met: number; missed: number }[];
  stillMatched: number;
  rows: { id: string; name: string; status: "changed" | "unchanged" | "gone"; missed: string[] }[];
}

const filePart = (s: string) => s.replace(/[^A-Za-z0-9-]+/g, "-").slice(0, 40);

/** The data checks module's route handlers. */
export const DATACHECK_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/datacheck/processes": async (c) => {
    const e = await env(c, c.query.get("environment"));
    return listProcesses(await reader(c, e));
  },
  // A table's columns (for the pickers) and its lookups both ways (for related records).
  "GET /api/datacheck/columns": async (c) => {
    const e = await env(c, c.query.get("environment"));
    const table = (c.query.get("table") ?? "").toLowerCase();
    if (!NAME.test(table)) throw new HttpError(400, "Choose a table.");
    const dv = await reader(c, e);
    const [attrs, rel] = await Promise.all([
      dv.all<{ LogicalName: string; AttributeType?: string; DisplayName?: unknown; AttributeOf?: string | null }>(`EntityDefinitions(LogicalName='${table}')/Attributes?$select=LogicalName,AttributeType,DisplayName,AttributeOf`),
      dv.get<{ ManyToOneRelationships?: { ReferencingAttribute: string; ReferencedEntity: string }[]; OneToManyRelationships?: { ReferencingEntity: string; ReferencingAttribute: string }[] }>(`EntityDefinitions(LogicalName='${table}')?$select=LogicalName&$expand=ManyToOneRelationships($select=ReferencingAttribute,ReferencedEntity),OneToManyRelationships($select=ReferencingEntity,ReferencingAttribute)`).catch(() => ({} as { ManyToOneRelationships?: never[]; OneToManyRelationships?: never[] }))
    ]);
    return {
      columns: attrs.filter((a) => !a.AttributeOf && a.AttributeType !== "Virtual").map((a) => ({ name: a.LogicalName, type: a.AttributeType ?? "", label: label(a.DisplayName, a.LogicalName) })).sort((a, b) => a.label.localeCompare(b.label)),
      parents: (rel.ManyToOneRelationships ?? []).map((r) => ({ lookup: r.ReferencingAttribute, table: r.ReferencedEntity })).sort((a, b) => a.lookup.localeCompare(b.lookup)),
      children: (rel.OneToManyRelationships ?? []).map((r) => ({ table: r.ReferencingEntity, lookup: r.ReferencingAttribute })).sort((a, b) => a.table.localeCompare(b.table))
    };
  },
  "GET /api/datacheck/checks": async (c) => {
    const checks = await loadChecks(c);
    const out = [];
    for (const ch of checks) out.push({ ...ch, last: (await loadRuns(c, ch.id))[0] ?? null, before: await c.store.getState(key(c, `before/${ch.id}`)).then((b) => { if (!b) { return null; } const x = JSON.parse(b) as Before; return Date.parse(x.at) > Date.now() - BEFORE_DAYS * 86400000 ? { at: x.at, records: Object.keys(x.records).length, environment: x.environment } : null; }) });
    return { checks: out, canManage: can(c.ctx, c.access, "datacheck.change") };
  },
  "POST /api/datacheck/checks": async (c) => {
    let check: Check;
    try { check = checkFromJson(c.body); } catch (e) { throw new HttpError(400, (e as Error).message); }
    const checks = await loadChecks(c);
    const i = check.id ? checks.findIndex((x) => x.id === check.id) : -1;
    if (i < 0) {
      if (checks.length >= MAX_CHECKS) throw new HttpError(400, `A client can have up to ${MAX_CHECKS} saved checks. Delete one first.`);
      check.id = randomBytes(6).toString("hex");
    }
    if (checks.some((x) => x.id !== check.id && x.name.toLowerCase() === check.name.toLowerCase())) throw new HttpError(400, `There's already a check called ${check.name}.`);
    const saved = { ...check, savedAt: new Date().toISOString(), savedBy: c.ctx.principal.name ?? c.ctx.principal.id };
    if (i < 0) checks.push(saved); else checks[i] = saved;
    checks.sort((a, b) => a.name.localeCompare(b.name));
    await c.store.putState(key(c, "checks"), JSON.stringify(checks));
    return { check: saved };
  },
  "POST /api/datacheck/checks/delete": async (c) => {
    const id = String((c.body as { id?: unknown } | undefined)?.id ?? "");
    const checks = await loadChecks(c);
    if (!checks.some((x) => x.id === id)) throw new HttpError(404, "That check isn't saved.");
    await c.store.putState(key(c, "checks"), JSON.stringify(checks.filter((x) => x.id !== id)));
    await c.store.deleteState(key(c, `runs/${id}`));
    await c.store.deleteState(key(c, `before/${id}`));
    return { deleted: id };
  },
  // Run a check (saved, by id, or as given). Reads only; a saved check keeps this run's counts.
  "POST /api/datacheck/run": async (c) => {
    const b = (c.body ?? {}) as Record<string, unknown>;
    const e = await env(c, b.environment);
    let check: Check;
    if (typeof b.id === "string" && b.id) {
      const found = (await loadChecks(c)).find((x) => x.id === b.id);
      if (!found) throw new HttpError(404, "That check isn't saved.");
      check = found;
    } else {
      try { check = checkFromJson(b.check); } catch (err) { throw new HttpError(400, (err as Error).message); }
      check.id = "";
    }
    const { result, recsBySet } = await run(c, e, check);
    if (check.id) {
      const summary: RunSummary = { at: result.at, by: result.by, environment: e.name, records: result.totals.records, passed: result.totals.passed, withWarnings: result.totals.withWarnings, withErrors: result.totals.withErrors, rules: Object.fromEntries(result.rules.map((r) => [r.id, r.count])) };
      const runs = [summary, ...(await loadRuns(c, check.id))].slice(0, MAX_RUNS);
      await c.store.putState(key(c, `runs/${check.id}`), JSON.stringify(runs));
      result.history = runs;
      if (b.keepBefore === true) {
        const secret = randomBytes(32).toString("base64");
        const records: Before["records"] = {};
        for (const set of check.sets) {
          const got = recsBySet.get(set.id)!;
          const cols = [...neededColumns(check).main].sort((a, b) => {
            if (a < b) return -1;
            if (a > b) return 1;
            return 0;
          });
          const now = new Date(result.at);
          for (const rec of got.recs) {
            const out = derive(rec, check.derived, now);
            records[`${set.id}|${rec.id}`] = { h: hmac(secret, fingerprint(rec, cols)), expect: Object.fromEntries(check.derived.filter((d) => d.expectIn).map((d) => [d.name, hmac(secret, show(out[d.name.toLowerCase()] ?? null))])) };
          }
        }
        await c.store.putState(key(c, `before/${check.id}`), JSON.stringify({ at: result.at, environment: e.id, secret, records } satisfies Before));
        result.before = { at: result.at, records: Object.keys(records).length };
      }
    }
    const format = b.format;
    const name = `data-check-${filePart(check.name)}-${e.name}-${result.at.slice(0, 10)}`;
    if (format === "html") {
      const client = (await c.directory.clients()).find((x) => x.id === c.ctx.clientId)?.name;
      return { file: runHtml(result, client), type: HTML, name: `${name}.html` };
    }
    if (format === "xlsx") return { file: runWorkbook(result, check), type: XLSX, name: `${name}.xlsx` };
    return result;
  },
  // After the run: what changed since "Keep as before", and which expected outputs didn't happen.
  "POST /api/datacheck/compare": async (c) => {
    const b = (c.body ?? {}) as Record<string, unknown>;
    const check = (await loadChecks(c)).find((x) => x.id === b.id);
    if (!check) throw new HttpError(404, "That check isn't saved.");
    const raw = await c.store.getState(key(c, `before/${check.id}`));
    const before = raw ? (JSON.parse(raw) as Before) : undefined;
    if (!before || Date.parse(before.at) < Date.now() - BEFORE_DAYS * 86400000) throw new HttpError(404, `There's no "before" kept for this check in the last ${BEFORE_DAYS} days. Run it with Keep as before first.`);
    const e = await env(c, before.environment);
    const dv = await reader(c, e);
    const cache = new Map<string, Meta>();
    const cols = [...neededColumns(check).main].sort((a, b) => {
      if (a < b) return -1;
      if (a > b) return 1;
      return 0;
    });
    const rows: CompareResult["rows"] = [];
    const expected = new Map(check.derived.filter((d) => d.expectIn).map((d) => [d.name, { name: d.name, column: d.expectIn!, met: 0, missed: 0 }]));
    let stillMatched = 0;
    for (const set of check.sets) {
      const keys = Object.keys(before.records).filter((k) => k.startsWith(`${set.id}|`));
      const wanted = keys.map((k) => k.slice(set.id.length + 1));
      const { recs } = await readSet(dv, set, { ...check, relations: [] }, cache, wanted);
      const now = new Map(recs.map((r) => [r.id, r]));
      for (const id of wanted) {
        const was = before.records[`${set.id}|${id}`]!;
        const rec = now.get(id);
        if (!rec) { rows.push({ id, name: "", status: "gone", missed: [] }); continue; }
        const missed: string[] = [];
        for (const d of check.derived.filter((x) => x.expectIn)) {
          const ok = hmac(before.secret, show(cell(rec.row, d.expectIn!).v as Value)) === was.expect[d.name];
          const tally = expected.get(d.name)!;
          if (ok) tally.met++; else { tally.missed++; missed.push(`${d.expectIn} isn't the expected ${d.name}`); }
        }
        rows.push({ id, name: rec.name, status: hmac(before.secret, fingerprint(rec, cols)) === was.h ? "unchanged" : "changed", missed });
      }
      // Records the process would pick up again now.
      const again = await readSet(dv, set, { ...check, relations: [] }, cache);
      stillMatched += again.recs.filter((r) => wanted.includes(r.id)).length;
    }
    const result: CompareResult = {
      check: { id: check.id, name: check.name },
      environment: e.name,
      before: before.at,
      at: new Date().toISOString(),
      records: rows.length,
      changed: rows.filter((r) => r.status === "changed").length,
      unchanged: rows.filter((r) => r.status === "unchanged").length,
      gone: rows.filter((r) => r.status === "gone").length,
      expected: [...expected.values()],
      stillMatched,
      rows: rows.slice(0, MAX_EXCEPTIONS)
    };
    const name = `data-check-${filePart(check.name)}-before-after-${result.at.slice(0, 10)}`;
    if (b.format === "html") return { file: compareHtml(result), type: HTML, name: `${name}.html` };
    if (b.format === "xlsx") return { file: compareWorkbook(result), type: XLSX, name: `${name}.xlsx` };
    return result;
  }
};
