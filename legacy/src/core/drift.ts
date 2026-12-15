import type { DataverseClient } from "./dataverse.js";
import { isMicrosoftPublisher, listSolutions } from "./solutions.js";

/**
 * Data model drift: compares the custom tables and custom columns of two environments (for example
 * DEV and UAT), so differences show up before a deployment instead of during one: tables or columns
 * only in one environment, and columns whose type, required level or display name differ.
 *
 * Custom means made by someone (a publisher prefix such as ex_), on custom or standard tables, so
 * account.ex_rating is compared but account.name isn't. Dataverse also counts tables from Microsoft's
 * own apps (msdyn_, Copilot, Marketing…) as custom, so by default only your own publishers' prefixes
 * are compared (worked out from the non-Microsoft solutions installed); a prefix narrows it to one.
 * Reads only (table and column definitions). Where it's used: GET /api/drift (src/server/index.ts),
 * the Data model drift page (public/drift.js), `pcx drift` (src/cli/reviews.ts).
 */

/** One environment's custom data model. */
export interface ModelSnapshot {
  /** Custom tables: logical name and display name. */
  tables: { table: string; name: string }[];
  /** Custom columns on any table. */
  columns: ModelColumn[];
}

/** One custom column. */
export interface ModelColumn {
  table: string;
  column: string;
  name: string;
  /** Dataverse's type name, for example StringType, LookupType, PicklistType. */
  type: string;
  /** None, Recommended, ApplicationRequired or SystemRequired. */
  required: string;
}

/** One column that's in both environments but different. */
export interface ColumnDifference {
  table: string;
  column: string;
  /** What differs: type, required or name, with each environment's value. */
  changes: { what: "type" | "required" | "name"; a: string; b: string }[];
}

/** The differences between environment A and environment B. */
export interface DriftReport {
  a: string;
  b: string;
  prefix?: string;
  /** The publisher prefixes compared (your own, by default), or empty when everything was compared. */
  prefixes: string[];
  /** How many custom tables and columns each has (after the prefix). */
  counts: { a: { tables: number; columns: number }; b: { tables: number; columns: number } };
  tablesOnlyInA: { table: string; name: string }[];
  tablesOnlyInB: { table: string; name: string }[];
  /** Columns only in one (not counting those on a table that's only in that one: they come with it). */
  columnsOnlyInA: ModelColumn[];
  columnsOnlyInB: ModelColumn[];
  different: ColumnDifference[];
  /** True when nothing differs. */
  same: boolean;
}

type Label = { UserLocalizedLabel?: { Label?: string } | null } | null | undefined;
interface RawTable {
  LogicalName: string;
  IsCustomEntity?: boolean;
  DisplayName?: Label;
  Attributes?: { LogicalName: string; DisplayName?: Label; AttributeType?: string; AttributeTypeName?: { Value?: string } | null; RequiredLevel?: { Value?: string } | null; AttributeOf?: string | null }[];
}

const label = (l: Label) => l?.UserLocalizedLabel?.Label ?? "";

/**
 * Reads an environment's custom tables and custom columns (one request: every table with its custom
 * columns). Columns that are only part of another (a lookup's name column, for example) are left out.
 * Reads only.
 *
 * Called by: dataModelDrift.
 * @param prefix Only tables and columns whose logical name starts with this (for example ex_).
 */
export async function readCustomModel(client: DataverseClient, prefix?: string | string[]): Promise<ModelSnapshot> {
  const r = await client.get<{ value: RawTable[] }>(
    "EntityDefinitions?$select=LogicalName,IsCustomEntity,DisplayName&$expand=Attributes($select=LogicalName,DisplayName,AttributeType,AttributeTypeName,RequiredLevel,AttributeOf;$filter=IsCustomAttribute eq true)"
  );
  const prefixes = (Array.isArray(prefix) ? prefix : prefix ? [prefix] : []).map((p) => p.toLowerCase());
  const wanted = (name: string) => !prefixes.length || prefixes.some((p) => name.toLowerCase().startsWith(p));
  const tables = r.value.filter((t) => t.IsCustomEntity && wanted(t.LogicalName)).map((t) => ({ table: t.LogicalName, name: label(t.DisplayName) || t.LogicalName }));
  const columns = r.value.flatMap((t) =>
    (t.Attributes ?? [])
      .filter((a) => !a.AttributeOf && wanted(a.LogicalName))
      .map((a) => ({ table: t.LogicalName, column: a.LogicalName, name: label(a.DisplayName) || a.LogicalName, type: a.AttributeTypeName?.Value ?? a.AttributeType ?? "", required: a.RequiredLevel?.Value ?? "None" }))
  );
  const byName = (x: { table: string; column?: string }, y: { table: string; column?: string }) => x.table.localeCompare(y.table) || (x.column ?? "").localeCompare(y.column ?? "");
  return { tables: tables.sort(byName), columns: columns.sort(byName) };
}

/**
 * The differences between two snapshots. Pure.
 *
 * Called by: dataModelDrift, and the tests.
 */
export function compareModels(a: ModelSnapshot, b: ModelSnapshot, names: { a: string; b: string; prefix?: string; prefixes?: string[] }): DriftReport {
  const tableSet = (s: ModelSnapshot) => new Set(s.tables.map((t) => t.table));
  const colKey = (c: ModelColumn) => `${c.table}.${c.column}`;
  const tA = tableSet(a), tB = tableSet(b);
  const cB = new Map(b.columns.map((c) => [colKey(c), c]));
  const cA = new Map(a.columns.map((c) => [colKey(c), c]));
  const different: ColumnDifference[] = [];
  for (const [key, ca] of cA) {
    const cb = cB.get(key);
    if (!cb) continue;
    const changes: ColumnDifference["changes"] = [];
    if (ca.type !== cb.type) changes.push({ what: "type", a: ca.type, b: cb.type });
    if (ca.required !== cb.required) changes.push({ what: "required", a: ca.required, b: cb.required });
    if (ca.name !== cb.name) changes.push({ what: "name", a: ca.name, b: cb.name });
    if (changes.length) different.push({ table: ca.table, column: ca.column, changes });
  }
  const report: DriftReport = {
    a: names.a,
    b: names.b,
    prefix: names.prefix,
    prefixes: names.prefixes ?? (names.prefix ? [names.prefix] : []),
    counts: { a: { tables: a.tables.length, columns: a.columns.length }, b: { tables: b.tables.length, columns: b.columns.length } },
    tablesOnlyInA: a.tables.filter((t) => !tB.has(t.table)),
    tablesOnlyInB: b.tables.filter((t) => !tA.has(t.table)),
    // A column on a table that's only in one environment comes with the table, so it isn't listed again.
    columnsOnlyInA: a.columns.filter((c) => !cB.has(colKey(c)) && !(tA.has(c.table) && !tB.has(c.table))),
    columnsOnlyInB: b.columns.filter((c) => !cA.has(colKey(c)) && !(tB.has(c.table) && !tA.has(c.table))),
    different,
    same: false
  };
  report.same = !report.tablesOnlyInA.length && !report.tablesOnlyInB.length && !report.columnsOnlyInA.length && !report.columnsOnlyInB.length && !different.length;
  return report;
}

/**
 * The customisation prefixes of the publishers whose solutions are installed, other than Microsoft's,
 * as "prefix_" (for example ex_). Reads only.
 *
 * Called by: dataModelDrift (when no prefix is given and Microsoft's tables aren't wanted).
 */
export async function ownPrefixes(client: DataverseClient): Promise<string[]> {
  const solutions = await listSolutions(client);
  return [...new Set(solutions.filter((s) => !isMicrosoftPublisher(s.publisher) && /^[a-z0-9]{2,8}$/i.test(s.publisher.prefix)).map((s) => `${s.publisher.prefix.toLowerCase()}_`))].sort((a, b) => a.localeCompare(b));
}

/**
 * Reads both environments' custom data models and compares them. Reads only.
 *
 * Called by: GET /api/drift and `pcx drift`.
 * @param prefix Only tables and columns starting with this (letters, digits and underscores).
 * @param o.everything Compare every custom table and column, Microsoft's apps and add-ons included.
 *   Otherwise (and without a prefix) only your own publishers' prefixes are compared (ownPrefixes).
 */
export async function dataModelDrift(a: DataverseClient, b: DataverseClient, prefix?: string, o: { everything?: boolean } = {}): Promise<DriftReport> {
  if (prefix !== undefined && !/^[A-Za-z0-9_]{1,30}$/.test(prefix)) throw new Error("The prefix can only have letters, digits and underscores, for example ex_");
  let prefixes: string[] = prefix ? [prefix] : [];
  if (!prefix && !o.everything) {
    prefixes = [...new Set([...(await ownPrefixes(a)), ...(await ownPrefixes(b))])].sort((a, b) => a.localeCompare(b));
    if (!prefixes.length) throw new Error("No solutions from your own publishers were found, so there's nothing to compare. Give a prefix, or include Microsoft's tables.");
  }
  const [ma, mb] = await Promise.all([readCustomModel(a, prefixes), readCustomModel(b, prefixes)]);
  return compareModels(ma, mb, { a: a.env.label ?? a.env.name, b: b.env.label ?? b.env.name, prefix, prefixes });
}
