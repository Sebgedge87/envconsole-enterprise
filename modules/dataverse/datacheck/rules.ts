/**
 * Data check rules: what a check is (its data sets, related records, rules and expected outputs),
 * reading a check from JSON, and evaluating the rules over records that were already read. Pure.
 */
import { asDate, columnsOf, evaluate, parseFormula, show, type Node, type Value } from "./formula.js";

/** How bad a broken rule is. */
export type Severity = "error" | "warning";

/** A record related to each checked record: its parent through a lookup, or its children. */
export type Relation =
  | { name: string; kind: "parent"; lookup: string; table: string }
  | { name: string; kind: "children"; table: string; lookup: string; filter?: string };

/** One rule. `column` may be `relation.column` for a parent relation. */
export type Rule = { id: string; name: string; severity: Severity } & (
  | { kind: "required"; column: string }
  | { kind: "format"; column: string; format: "email" | "phone" | "postcode" | "regex"; pattern?: string }
  | { kind: "allowed"; column: string; values: string[] }
  | { kind: "range"; column: string; min?: number; max?: number }
  | { kind: "days"; column: string; from?: number; to?: number }
  | { kind: "order"; column: string; after: string }
  | { kind: "unique"; columns: string[] }
  | { kind: "exists"; relation: string; active?: boolean }
  | { kind: "count"; relation: string; min?: number; max?: number }
  | { kind: "formula"; test: string }
);

/** An expected output: a value worked out per record, an optional check on it, and the column it should be in after the run. */
export interface Derived {
  name: string;
  formula: string;
  /** A formula that must be true; `value` is the worked-out value. */
  check?: string;
  severity?: Severity;
  /** After the run, this column should hold the worked-out value. */
  expectIn?: string;
}

/** Where a data set's records come from. */
export interface DataSet {
  id: string;
  /** The process it was taken from, for the label. */
  process?: { kind: "flow" | "workflow" | "plugin" | "customapi"; id: string; name: string; step?: string };
  table: string;
  fetchXml?: string;
  odataFilter?: string;
}

/** A saved data check. */
export interface Check {
  id: string;
  name: string;
  description?: string;
  environment?: string;
  sets: DataSet[];
  relations: Relation[];
  rules: Rule[];
  derived: Derived[];
}

const NAME = /^[a-z_][a-z0-9_]{0,99}$/;
const COLUMN = /^[a-z_][a-z0-9_]{0,99}(\.[a-z_][a-z0-9_]{0,99})?$/;
const str = (v: unknown, max = 200) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const num = (v: unknown) => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return undefined;
};
const fail = (m: string): never => { throw new Error(m); };

/** Checks a column name, which may be relation.column. */
function column(v: unknown, what: string, relations: Relation[]): string {
  const c = str(v).toLowerCase();
  if (!COLUMN.test(c)) fail(`${what}: give a column's logical name, such as emailaddress1 or contact.emailaddress1.`);
  const rel = c.includes(".") ? c.split(".")[0]! : undefined;
  if (rel && !relations.some((r) => r.name === rel && r.kind === "parent")) fail(`${what}: "${rel}" isn't a related record (a parent lookup) in this check.`);
  return c;
}

/** Reads and checks a check from JSON. Throws a readable error. Pure. */
export function checkFromJson(v: unknown): Check {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const name = str(o.name, 100);
  if (!name) fail("Give the check a name, such as Membership renewal.");
  const sets = (Array.isArray(o.sets) ? o.sets : []).slice(0, 10).map(dataSetFromJson);
  if (!sets.length) fail("Add at least one data set: choose a process, or a table and FetchXML.");
  const relations = (Array.isArray(o.relations) ? o.relations : []).slice(0, 10).map(relationFromJson);
  if (new Set(relations.map((r) => r.name)).size !== relations.length) fail("Each related record needs its own name.");
  const rules = (Array.isArray(o.rules) ? o.rules : []).slice(0, 100).map((x, i) => ruleFromJson(x, i, relations));
  const derived = (Array.isArray(o.derived) ? o.derived : []).slice(0, 20).map(derivedFromJson);
  const description = str(o.description, 500), environment = str(o.environment, 100);
  return { id: str(o.id, 40), name, ...(description ? { description } : {}), ...(environment ? { environment } : {}), sets, relations, rules, derived };
}

const PROCESS_KINDS = ["flow", "workflow", "plugin", "customapi"];

/** Reads one data set: its table, optional FetchXML or OData filter, and the process it belongs to. */
function dataSetFromJson(x: unknown, i: number): DataSet {
  const s = (x ?? {}) as Record<string, unknown>;
  const table = str(s.table, 100).toLowerCase();
  if (!NAME.test(table)) fail(`Data set ${i + 1}: choose its table.`);
  const fetchXml = str(s.fetchXml, 200000);
  const odataFilter = str(s.odataFilter, 4000);
  const p = s.process as Record<string, unknown> | undefined;
  const step = p ? str(p.step) : "";
  const process = p && PROCESS_KINDS.includes(String(p.kind)) ? { process: { kind: p.kind as "flow", id: str(p.id, 100), name: str(p.name, 200), ...(step ? { step } : {}) } } : {};
  return {
    id: str(s.id, 40) || `s${i + 1}`,
    table,
    ...(fetchXml ? { fetchXml } : {}),
    ...(!fetchXml && odataFilter ? { odataFilter } : {}),
    ...process
  };
}

/** Reads one related record: a parent lookup or a count of children. */
function relationFromJson(x: unknown, i: number): Relation {
  const r = (x ?? {}) as Record<string, unknown>;
  const rn = str(r.name, 40).toLowerCase(), table = str(r.table, 100).toLowerCase(), lookup = str(r.lookup, 100).toLowerCase();
  if (!NAME.test(rn) || !NAME.test(table) || !NAME.test(lookup)) fail(`Related record ${i + 1}: give a short name, its table and the lookup column.`);
  if (r.kind !== "children") return { name: rn, kind: "parent", table, lookup };
  const filter = str(r.filter, 1000);
  return { name: rn, kind: "children", table, lookup, ...(filter ? { filter } : {}) };
}

const sev = (s: unknown): Severity => (s === "warning" ? "warning" : "error");

/** Reads optional lower and upper bounds; at least one must be given. */
function bounds<A extends string, B extends string>(r: Record<string, unknown>, a: A, b: B, missing: string): Partial<Record<A | B, number>> {
  const lo = num(r[a]), hi = num(r[b]);
  if (lo === undefined && hi === undefined) fail(missing);
  return { ...(lo !== undefined ? { [a]: lo } : {}), ...(hi !== undefined ? { [b]: hi } : {}) } as Partial<Record<A | B, number>>;
}

/** Reads a list given as an array or as text split by the pattern. */
const listOf = (v: unknown, split: RegExp | string): unknown[] => (Array.isArray(v) ? v : String(v ?? "").split(split));

/** Reads a format rule, checking a custom pattern compiles. */
function formatRule(r: Record<string, unknown>, where: string): { format: "email" | "phone" | "postcode" | "regex"; pattern?: string } {
  const format = ["email", "phone", "postcode", "regex"].includes(String(r.format)) ? (r.format as "email" | "phone" | "postcode" | "regex") : fail(`${where}: choose a format.`);
  if (format !== "regex") return { format };
  const pattern = str(r.pattern, 300);
  if (!pattern) fail(`${where}: give the pattern.`);
  try { new RegExp(pattern); } catch { fail(`${where}: the pattern isn't valid.`); }
  return { format, pattern };
}

/** Reads one rule and checks the columns and related records it names. */
function ruleFromJson(x: unknown, i: number, relations: Relation[]): Rule {
  const r = (x ?? {}) as Record<string, unknown>;
  const base = { id: str(r.id, 40) || `r${i + 1}`, name: str(r.name, 120) || `Rule ${i + 1}`, severity: sev(r.severity) };
  const where = `Rule "${base.name}"`;
  const col = (v: unknown) => column(v, where, relations);
  const rel = () => { const n = str(r.relation, 40).toLowerCase(); if (!relations.some((x) => x.name === n)) { fail(`${where}: choose a related record.`); } return n; };
  switch (r.kind) {
    case "required": return { ...base, kind: "required", column: col(r.column) };
    case "format": return { ...base, kind: "format", column: col(r.column), ...formatRule(r, where) };
    case "allowed": {
      const values = listOf(r.values, "\n").map((x) => str(x)).filter(Boolean).slice(0, 200);
      if (!values.length) fail(`${where}: list the allowed values.`);
      return { ...base, kind: "allowed", column: col(r.column), values };
    }
    case "range": return { ...base, kind: "range", column: col(r.column), ...bounds(r, "min", "max", `${where}: give a lowest or highest value.`) };
    case "days": return { ...base, kind: "days", column: col(r.column), ...bounds(r, "from", "to", `${where}: give how many days from today.`) };
    case "order": return { ...base, kind: "order", column: col(r.column), after: col(r.after) };
    case "unique": {
      const cols = listOf(r.columns, /[,\n]/).map(col).slice(0, 5);
      if (!cols.length) fail(`${where}: choose the columns.`);
      return { ...base, kind: "unique", columns: cols };
    }
    case "exists": return { ...base, kind: "exists", relation: rel(), active: r.active !== false };
    case "count": return { ...base, kind: "count", relation: rel(), ...bounds(r, "min", "max", `${where}: give the fewest or most.`) };
    case "formula": {
      const test = str(r.test, 500);
      try { parseFormula(test); } catch (e) { fail(`${where}: ${(e as Error).message}`); }
      return { ...base, kind: "formula", test };
    }
  }
  return fail(`${where}: choose what it checks.`);
}

/** Reads one expected output: a formula, an optional check of its value, and an optional column to compare after the run. */
function derivedFromJson(x: unknown, i: number): Derived {
  const d = (x ?? {}) as Record<string, unknown>;
  const dn = str(d.name, 60);
  if (!dn) fail(`Expected output ${i + 1}: give it a name.`);
  const formula = str(d.formula, 500), check = str(d.check, 500), expectIn = str(d.expectIn, 100).toLowerCase();
  try { parseFormula(formula); if (check) parseFormula(check); } catch (e) { fail(`Expected output "${dn}": ${(e as Error).message}`); }
  if (expectIn && !NAME.test(expectIn)) fail(`Expected output "${dn}": the column to compare after the run must be a column of the table.`);
  return { name: dn, formula, ...(check ? { check, severity: sev(d.severity) } : {}), ...(expectIn ? { expectIn } : {}) };
}

/** The columns of the checked table, and of each parent relation, that a check needs. Pure. */
export function neededColumns(c: Check): { main: Set<string>; parents: Map<string, Set<string>> } {
  const main = new Set<string>();
  const parents = new Map<string, Set<string>>(c.relations.filter((r) => r.kind === "parent").map((r) => [r.name, new Set<string>()]));
  const add = (col: string) => { const [a, b] = col.split("."); if (b) parents.get(a!)?.add(b); else main.add(a!); };
  for (const r of c.rules) {
    if ("column" in r) add(r.column);
    if (r.kind === "order") add(r.after);
    if (r.kind === "unique") r.columns.forEach(add);
    if (r.kind === "formula") columnsOf(parseFormula(r.test)).forEach(add);
  }
  for (const d of c.derived) { columnsOf(parseFormula(d.formula)).forEach(add); if (d.check) { columnsOf(parseFormula(d.check)).forEach((x) => x !== "value" && add(x)); } if (d.expectIn) main.add(d.expectIn); }
  for (const r of c.relations) if (r.kind === "parent") main.add(r.lookup);
  return { main, parents };
}

/** One record as read, with what the related records gave it. */
export interface Rec {
  id: string;
  name: string;
  row: Record<string, unknown>;
  /** Parent relation name → the parent row (or null when the lookup is empty or the parent wasn't found). */
  parents: Record<string, Record<string, unknown> | null>;
  /** Children relation name → how many. */
  children: Record<string, number>;
}

/** One broken rule on one record. */
export interface Exception {
  set: string;
  id: string;
  name: string;
  rule: string;
  ruleName: string;
  severity: Severity;
  column?: string;
  value: string;
  detail: string;
}

/** A column's value from a Dataverse row: the plain value, or a lookup's id; with its display label. */
export function cell(row: Record<string, unknown> | null | undefined, col: string): { v: Value; label?: string } {
  if (!row) return { v: null };
  let key;
  if (col in row) key = col;
  else if (`_${col}_value` in row) key = `_${col}_value`;
  else key = col;
  const raw = row[key];
  const label = row[`${key}@OData.Community.Display.V1.FormattedValue`];
  let v: Value;
  if (raw === undefined || raw === null) v = null;
  else if (typeof raw === "number" || typeof raw === "boolean" || typeof raw === "string") v = raw;
  else v = JSON.stringify(raw);
  return { v, ...(typeof label === "string" ? { label } : {}) };
}

/** A record's value for a column or relation.column (labels for choices are used by allowed values only). */
function valueOf(rec: Rec, col: string): { v: Value; label?: string } {
  const [a, b] = col.split(".");
  return b ? cell(rec.parents[a!], b) : cell(rec.row, a!);
}

const FORMATS: Record<"email" | "phone" | "postcode", RegExp> = {
  email: /^[^\s@]{1,64}@[^\s@.]{1,63}(?:\.[^\s@.]{1,63}){0,8}\.[^\s@.]{2,63}$/,
  phone: /^\+?[0-9 ()-]{7,20}$/,
  postcode: /^[A-Z]{1,2}\d[A-Z0-9]? ?\d[A-Z]{2}$/i
};
const DAY = 86400000;

/** The worked-out expected outputs for a record, by name. */
export function derive(rec: Rec, derived: Derived[], now: Date): Record<string, Value> {
  const out: Record<string, Value> = {};
  const get = (c: string) => (c in out ? out[c]! : valueOf(rec, c).v);
  for (const d of derived) out[d.name.toLowerCase()] = evaluate(parseFormula(d.formula), get, now);
  return out;
}

type RuleOf<K extends Rule["kind"]> = Extract<Rule, { kind: K }>;
type RuleMeta = { id: string; name: string; severity: Severity };

/** What a rule check needs while it runs over one data set. */
interface RuleRun {
  check: Check;
  now: Date;
  today: number;
  dupes: Map<string, Map<string, number>>;
  formula: (s: string) => Node;
  hit: (rec: Rec, r: RuleMeta, detail: string, colName?: string, value?: Value) => void;
}

const isBlank = (v: Value) => v === null || v === "";
const uniqueKey = (rec: Rec, columns: string[]) => JSON.stringify(columns.map((col) => String(valueOf(rec, col).v ?? "").trim().toLowerCase()));
const FORMAT_NAMES: Record<string, string> = { regex: "value", postcode: "UK postcode" };

/** How a count rule's expected range reads: "exactly 2", "1 to 3", "at most 3" or "at least 1". */
function countRange(min?: number, max?: number): string {
  if (min !== undefined && max !== undefined) return min === max ? `exactly ${min}` : `${min} to ${max}`;
  if (max !== undefined) return `at most ${max}`;
  return `at least ${min}`;
}

/** "3 days ago" or "in 3 days". */
const daysText = (days: number) => (days < 0 ? `${-days} days ago` : `in ${days} days`);

/** One checker per rule kind: each records an exception for the record when the rule fails. */
const RULE_CHECKS: { [K in Rule["kind"]]: (rec: Rec, r: RuleOf<K>, run: RuleRun) => void } = {
  required: (rec, r, run) => {
    if (isBlank(valueOf(rec, r.column).v)) run.hit(rec, r, `${r.column} is empty.`, r.column);
  },
  format: (rec, r, run) => {
    const { v } = valueOf(rec, r.column);
    if (isBlank(v)) return;
    const re = r.format === "regex" ? new RegExp(r.pattern!) : FORMATS[r.format];
    if (!re.test(String(v).trim())) run.hit(rec, r, `${r.column} isn't a valid ${FORMAT_NAMES[r.format] ?? r.format}.`, r.column, v);
  },
  allowed: (rec, r, run) => {
    const { v, label } = valueOf(rec, r.column);
    if (isBlank(v)) return;
    const same = (x: string, y: string | undefined) => y !== undefined && x.toLowerCase() === y.toLowerCase();
    if (!r.values.some((x) => same(x, String(v)) || same(x, label))) run.hit(rec, r, `${r.column} is ${label ?? show(v)}, which isn't one of ${r.values.join(", ")}.`, r.column, label ?? v);
  },
  range: (rec, r, run) => {
    const { v } = valueOf(rec, r.column);
    if (isBlank(v)) return;
    const x = typeof v === "number" ? v : Number(v);
    if (Number.isNaN(x)) { run.hit(rec, r, `${r.column} isn't a number.`, r.column, v); return; }
    if ((r.min !== undefined && x < r.min) || (r.max !== undefined && x > r.max)) run.hit(rec, r, `${r.column} is ${show(x)}, outside ${r.min ?? "…"} to ${r.max ?? "…"}.`, r.column, v);
  },
  days: (rec, r, run) => {
    const { v } = valueOf(rec, r.column);
    if (isBlank(v)) return;
    const d = asDate(v);
    if (!d) { run.hit(rec, r, `${r.column} isn't a date.`, r.column, v); return; }
    const days = Math.floor((Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - run.today) / DAY);
    if ((r.from !== undefined && days < r.from) || (r.to !== undefined && days > r.to)) run.hit(rec, r, `${r.column} is ${show(d)}, ${daysText(days)}; expected ${r.from ?? "…"} to ${r.to ?? "…"} days from today.`, r.column, d);
  },
  order: (rec, r, run) => {
    const a = asDate(valueOf(rec, r.column).v), b = asDate(valueOf(rec, r.after).v);
    if (a && b && a.getTime() <= b.getTime()) run.hit(rec, r, `${r.column} (${show(a)}) isn't after ${r.after} (${show(b)}).`, r.column, a);
  },
  unique: (rec, r, run) => {
    const n = run.dupes.get(r.id)?.get(uniqueKey(rec, r.columns)) ?? 0;
    if (n > 1) run.hit(rec, r, `${n} records share the same ${r.columns.join(" and ")}.`, r.columns.join(", "), r.columns.map((col) => show(valueOf(rec, col).v)).join(", "));
  },
  exists: (rec, r, run) => {
    const p = rec.parents[r.relation];
    const rel = run.check.relations.find((x) => x.name === r.relation)!;
    const lookup = rel.kind === "parent" ? rel.lookup : undefined;
    if (!p) run.hit(rec, r, `No ${r.relation} (${lookup ?? rel.table}) is linked.`, lookup);
    else if (r.active && typeof p.statecode === "number" && p.statecode !== 0) run.hit(rec, r, `The linked ${r.relation} is inactive.`, lookup);
  },
  count: (rec, r, run) => {
    const n = rec.children[r.relation] ?? 0;
    if ((r.min !== undefined && n < r.min) || (r.max !== undefined && n > r.max)) run.hit(rec, r, `Has ${n} ${r.relation}; expected ${countRange(r.min, r.max)}.`, undefined, n);
  },
  formula: (rec, r, run) => {
    if (!evaluate(run.formula(r.test), (col) => valueOf(rec, col).v, run.now)) run.hit(rec, r, `Not true: ${r.test}.`);
  }
};

/** Counts each unique rule's key across the data set, so duplicates can be found per record. */
function countDuplicates(recs: Rec[], rules: Rule[]): Map<string, Map<string, number>> {
  const dupes = new Map<string, Map<string, number>>();
  for (const r of rules) {
    if (r.kind !== "unique") continue;
    const counts = new Map<string, number>();
    for (const rec of recs) {
      if (!r.columns.some((col) => String(valueOf(rec, col).v ?? "").trim())) continue;
      const k = uniqueKey(rec, r.columns);
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    dupes.set(r.id, counts);
  }
  return dupes;
}

/** Checks a record's expected outputs against their checks. */
function checkDerived(rec: Rec, out: Record<string, Value>, run: RuleRun): void {
  for (const d of run.check.derived) {
    if (!d.check) continue;
    const v = out[d.name.toLowerCase()]!;
    const get = (col: string): Value => {
      if (col === "value") return v;
      return col in out ? out[col]! : valueOf(rec, col).v;
    };
    if (!evaluate(run.formula(d.check), get, run.now)) run.hit(rec, { id: `d:${d.name}`, name: `Expected ${d.name}`, severity: d.severity ?? "error" }, `${d.name} would be ${show(v) || "empty"}; ${d.check} isn't true.`, d.name, v);
  }
}

/** Runs every rule and expected-output check over the records of one data set. Pure apart from `now`. */
export function evaluateRules(set: string, recs: Rec[], c: Check, now = new Date()): { exceptions: Exception[]; outputs: Record<string, Value>[] } {
  const exceptions: Exception[] = [];
  const parsed = new Map<string, Node>();
  const run: RuleRun = {
    check: c, now,
    today: Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
    dupes: countDuplicates(recs, c.rules),
    formula: (s) => { if (!parsed.has(s)) parsed.set(s, parseFormula(s)); return parsed.get(s)!; },
    hit: (rec, r, detail, colName, value = null) =>
      exceptions.push({ set, id: rec.id, name: rec.name, rule: r.id, ruleName: r.name, severity: r.severity, ...(colName ? { column: colName } : {}), value: show(value), detail })
  };
  const outputs: Record<string, Value>[] = [];
  for (const rec of recs) {
    for (const r of c.rules) (RULE_CHECKS[r.kind] as (rec: Rec, r: Rule, run: RuleRun) => void)(rec, r, run);
    const out = derive(rec, c.derived, now);
    checkDerived(rec, out, run);
    outputs.push(out);
  }
  return { exceptions, outputs };
}
