import type { DataverseClient } from "./dataverse.js";
import { buildXlsx, type XCell } from "./xlsx.js";

/**
 * Data model check: a list of tables (from a spreadsheet, or typed) checked against an environment.
 * For each, whether it's there (by logical, schema or display name) and what it is; and every
 * relationship it takes part in, with its cardinality, lookup column and cascade rules. Reads only.
 */

export interface ModelTable {
  /** As written in the list. */
  requested: string;
  found: boolean;
  logicalName?: string;
  schemaName?: string;
  displayName?: string;
  collectionName?: string;
  custom?: boolean;
  managed?: boolean;
  /** User or team owned, or organisation owned. */
  ownership?: string;
  isActivity?: boolean;
  primaryId?: string;
  primaryName?: string;
  /** When not found: the closest names in the environment. */
  suggestions?: string[];
}

export interface ModelRelationship {
  schemaName: string;
  /** 1:N for one-to-many (read from the "one" side), N:N for many-to-many. */
  type: "1:N" | "N:N";
  /** The "one" side (1:N) or the first table (N:N). */
  from: string;
  /** The "many" side (1:N) or the second table (N:N). */
  to: string;
  /** The lookup column on the "many" side (1:N), or the intersect table (N:N). */
  via: string;
  cascade?: { delete?: string; assign?: string; share?: string; reparent?: string };
  custom: boolean;
  managed?: boolean;
  /** Both tables are in the list. */
  withinList: boolean;
}

export interface ModelReport {
  tables: ModelTable[];
  relationships: ModelRelationship[];
  /** Tables in the list that weren't found. */
  missing: string[];
}

type EntityRow = {
  LogicalName: string;
  SchemaName: string;
  LogicalCollectionName?: string;
  DisplayName?: { UserLocalizedLabel?: { Label?: string } | null };
  IsCustomEntity?: boolean;
  IsManaged?: boolean;
  OwnershipType?: string;
  IsActivity?: boolean;
  PrimaryIdAttribute?: string;
  PrimaryNameAttribute?: string;
};
type OneToMany = { SchemaName: string; ReferencedEntity: string; ReferencingEntity: string; ReferencingAttribute: string; IsCustomRelationship?: boolean; IsManaged?: boolean; CascadeConfiguration?: { Delete?: string; Assign?: string; Share?: string; Reparent?: string } };
type ManyToMany = { SchemaName: string; Entity1LogicalName: string; Entity2LogicalName: string; IntersectEntityName: string; IsCustomRelationship?: boolean; IsManaged?: boolean };

const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const OWNERSHIP: Record<string, string> = { UserOwned: "User or team", OrganizationOwned: "Organisation", BusinessOwned: "Business unit", None: "None" };

/** Edit distance, for "did you mean" suggestions. */
function distance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)] as number[]);
  for (let j = 1; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length]![b.length]!;
}

/** Tidies a list of table names: one per entry, blanks and repeats removed, at most 300. */
export function cleanTableList(names: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of names) {
    const n = String(raw ?? "").trim();
    if (!n || n.length > 200 || seen.has(key(n))) continue;
    seen.add(key(n));
    out.push(n);
  }
  if (out.length > 300) throw new Error("Check up to 300 tables at a time.");
  return out;
}

/** Checks a list of tables against one environment: which are there (by logical, schema or display name, with suggestions for the rest) and every relationship they take part in, with cardinality, lookup and cascade rules. Reads only. The Data model page. */
export async function checkDataModel(client: DataverseClient, names: string[], o: { onTable?: (done: number, total: number) => void } = {}): Promise<ModelReport> {
  const list = cleanTableList(names);
  const all = await client.getAll<EntityRow>("EntityDefinitions?$select=LogicalName,SchemaName,LogicalCollectionName,DisplayName,IsCustomEntity,IsManaged,OwnershipType,IsActivity,PrimaryIdAttribute,PrimaryNameAttribute", 10000);
  const index = new Map<string, EntityRow>();
  for (const e of all) {
    // Logical and schema names win over display names, which can repeat.
    for (const k of [e.LogicalName, e.SchemaName, e.LogicalCollectionName ?? ""].map(key)) if (k) index.set(k, e);
  }
  for (const e of all) {
    const dn = e.DisplayName?.UserLocalizedLabel?.Label;
    if (dn && !index.has(key(dn))) index.set(key(dn), e);
  }
  const tables: ModelTable[] = list.map((requested) => {
    const e = index.get(key(requested));
    if (!e) {
      const k = key(requested);
      const near = all
        .map((x) => ({ x, d: Math.min(distance(k, key(x.LogicalName)), distance(k, key(x.DisplayName?.UserLocalizedLabel?.Label ?? x.LogicalName))) }))
        .filter((m) => m.d <= Math.max(2, Math.floor(k.length / 3)) || key(m.x.LogicalName).includes(k) || (k.length > 3 && k.includes(key(m.x.LogicalName))))
        .sort((a, b) => a.d - b.d)
        .slice(0, 3)
        .map((m) => `${m.x.DisplayName?.UserLocalizedLabel?.Label ?? m.x.LogicalName} (${m.x.LogicalName})`);
      return { requested, found: false, suggestions: near };
    }
    return {
      requested,
      found: true,
      logicalName: e.LogicalName,
      schemaName: e.SchemaName,
      displayName: e.DisplayName?.UserLocalizedLabel?.Label ?? e.LogicalName,
      collectionName: e.LogicalCollectionName,
      custom: !!e.IsCustomEntity,
      managed: e.IsManaged,
      ownership: OWNERSHIP[e.OwnershipType ?? ""] ?? e.OwnershipType,
      isActivity: !!e.IsActivity,
      primaryId: e.PrimaryIdAttribute,
      primaryName: e.PrimaryNameAttribute
    };
  });
  const inList = new Set(tables.filter((t) => t.found).map((t) => t.logicalName!));
  const rels = new Map<string, ModelRelationship>();
  let done = 0;
  for (const logical of inList) {
    const r = await client.get<{ OneToManyRelationships?: OneToMany[]; ManyToOneRelationships?: OneToMany[]; ManyToManyRelationships?: ManyToMany[] }>(
      `EntityDefinitions(LogicalName='${logical}')?$select=LogicalName` +
        "&$expand=OneToManyRelationships($select=SchemaName,ReferencedEntity,ReferencingEntity,ReferencingAttribute,IsCustomRelationship,IsManaged,CascadeConfiguration)" +
        ",ManyToOneRelationships($select=SchemaName,ReferencedEntity,ReferencingEntity,ReferencingAttribute,IsCustomRelationship,IsManaged,CascadeConfiguration)" +
        ",ManyToManyRelationships($select=SchemaName,Entity1LogicalName,Entity2LogicalName,IntersectEntityName,IsCustomRelationship,IsManaged)"
    );
    for (const x of [...(r.OneToManyRelationships ?? []), ...(r.ManyToOneRelationships ?? [])]) {
      if (rels.has(x.SchemaName)) continue;
      const c = x.CascadeConfiguration ?? {};
      rels.set(x.SchemaName, {
        schemaName: x.SchemaName, type: "1:N", from: x.ReferencedEntity, to: x.ReferencingEntity, via: x.ReferencingAttribute,
        cascade: { delete: c.Delete, assign: c.Assign, share: c.Share, reparent: c.Reparent },
        custom: !!x.IsCustomRelationship, managed: x.IsManaged, withinList: inList.has(x.ReferencedEntity) && inList.has(x.ReferencingEntity)
      });
    }
    for (const x of r.ManyToManyRelationships ?? []) {
      if (rels.has(x.SchemaName)) continue;
      rels.set(x.SchemaName, { schemaName: x.SchemaName, type: "N:N", from: x.Entity1LogicalName, to: x.Entity2LogicalName, via: x.IntersectEntityName, custom: !!x.IsCustomRelationship, managed: x.IsManaged, withinList: inList.has(x.Entity1LogicalName) && inList.has(x.Entity2LogicalName) });
    }
    o.onTable?.(++done, inList.size);
  }
  const relationships = [...rels.values()].sort((a, b) => Number(b.withinList) - Number(a.withinList) || a.from.localeCompare(b.from) || a.to.localeCompare(b.to) || a.schemaName.localeCompare(b.schemaName));
  return { tables, relationships, missing: tables.filter((t) => !t.found).map((t) => t.requested) };
}

/** The tables and the relationships between them as a Mermaid ER diagram (draw.io and many tools import it). */
export function mermaidDiagram(r: ModelReport, opts: { withinListOnly?: boolean } = {}): string {
  const label = new Map(r.tables.filter((t) => t.found).map((t) => [t.logicalName!, t.displayName ?? t.logicalName!]));
  const id = (n: string) => n.replace(/[^A-Za-z0-9_]/g, "_");
  const lines = ["erDiagram"];
  for (const t of r.tables.filter((x) => x.found)) lines.push(`  ${id(t.logicalName!)}["${(t.displayName ?? t.logicalName!).replace(/"/g, "'")}"] { string ${id(t.primaryName ?? "name")} }`);
  for (const x of r.relationships.filter((y) => !opts.withinListOnly || y.withinList)) {
    if (!opts.withinListOnly) for (const n of [x.from, x.to]) if (!label.has(n)) { label.set(n, n); lines.push(`  ${id(n)} { string name }`); }
    lines.push(`  ${id(x.from)} ${x.type === "1:N" ? "||--o{" : "}o--o{"} ${id(x.to)} : "${x.type === "1:N" ? x.via : "N:N"}"`);
  }
  return lines.join("\n") + "\n";
}

const CASCADE_WORDS: Record<string, string> = { Cascade: "All", Active: "Active only", UserOwned: "Same owner", NoCascade: "None", RemoveLink: "Clear the lookup", Restrict: "Blocked" };
const cw = (v?: string) => (v ? CASCADE_WORDS[v] ?? v : "");

/** The check as a workbook: the tables (found or not), the relationships with cardinality and cascade rules, and a summary. */
export function dataModelWorkbook(r: ModelReport, env: string): Buffer {
  const H = (t: string): XCell => ({ v: t, s: "head" });
  const label = new Map(r.tables.filter((t) => t.found).map((t) => [t.logicalName!, t.displayName!]));
  const name = (n: string) => (label.has(n) ? `${label.get(n)} (${n})` : n);
  const found = r.tables.filter((t) => t.found);
  const within = r.relationships.filter((x) => x.withinList);
  const summary: XCell[][] = [
    [{ v: "Data model check", s: "title" }],
    [{ v: `${r.tables.length} tables from your list checked against ${env}, ${new Date().toLocaleString("en-GB")}. Reads only.`, s: "muted" }],
    [],
    ["", "Count"].map(H),
    ["Tables in the list", r.tables.length],
    ["Found", found.length],
    [{ v: "Not found", s: r.missing.length ? "red" : "text" }, r.missing.length],
    ["Custom tables", found.filter((t) => t.custom).length],
    ["Relationships between tables in the list", within.length],
    ["Relationships to other tables", r.relationships.length - within.length],
    ["Many-to-many", r.relationships.filter((x) => x.type === "N:N").length]
  ];
  const tables: XCell[][] = [
    ["In your list", "Found", "Display name", "Logical name", "Schema name", "Plural (Web API)", "Custom", "Managed", "Ownership", "Activity", "Primary ID", "Primary name", "Did you mean"].map(H),
    ...r.tables.map((t) => (t.found
      ? [{ v: t.requested, s: "bold" }, { v: "Found", s: "green" }, t.displayName, t.logicalName, t.schemaName, t.collectionName ?? "", t.custom ? "Yes" : "No", t.managed ? "Yes" : "No", t.ownership ?? "", t.isActivity ? "Yes" : "No", t.primaryId ?? "", t.primaryName ?? "", ""]
      : [{ v: t.requested, s: "bold" }, { v: "Not found", s: "red" }, "", "", "", "", "", "", "", "", "", "", { v: (t.suggestions ?? []).join("; "), s: "wrap" }]) as XCell[])
  ];
  const rels: XCell[][] = [
    ["Between tables in the list", "Cardinality", "One (parent)", "Many (child)", "Lookup column / intersect table", "Relationship", "Delete", "Assign", "Share", "Reparent", "Custom", "Managed"].map(H),
    ...r.relationships.map((x) => [
      x.withinList ? { v: "Yes", s: "green" } : "No", { v: x.type === "1:N" ? "One-to-many" : "Many-to-many", s: "bold" }, name(x.from), name(x.to), x.via, x.schemaName,
      cw(x.cascade?.delete), cw(x.cascade?.assign), cw(x.cascade?.share), cw(x.cascade?.reparent), x.custom ? "Yes" : "No", x.managed ? "Yes" : "No"
    ] as XCell[])
  ];
  // Matrix: rows are parents, columns children; each cell lists the lookups between them.
  const matrix: XCell[][] = [[{ v: "One (row) to many (column)", s: "head" }, ...found.map((t) => ({ v: t.displayName ?? t.logicalName!, s: "head" as const }))]];
  for (const p of found) {
    matrix.push([{ v: p.displayName ?? p.logicalName!, s: "head" }, ...found.map((c) => {
      const l = within.filter((x) => x.type === "1:N" && x.from === p.logicalName && x.to === c.logicalName).map((x) => x.via);
      const n = within.filter((x) => x.type === "N:N" && ((x.from === p.logicalName && x.to === c.logicalName) || (x.to === p.logicalName && x.from === c.logicalName))).length;
      const v = [...l, ...(n ? [`N:N ×${n}`] : [])].join(", ");
      return { v, s: v ? ("info" as const) : ("muted" as const) };
    })]);
  }
  return buildXlsx(
    [
      { name: "Summary", rows: summary, widths: [44, 12] },
      { name: "Tables", rows: tables, widths: [26, 12, 26, 26, 26, 26, 9, 9, 16, 9, 22, 22, 50], freezeRow: 2, filter: `A1:M${tables.length}` },
      { name: "Relationships", rows: rels, widths: [12, 14, 34, 34, 30, 40, 16, 16, 16, 16, 9, 9], freezeRow: 2, filter: `A1:L${Math.max(rels.length, 2)}` },
      { name: "Matrix", rows: matrix, widths: [26, ...found.map(() => 18)], freezeRow: 2 }
    ],
    { title: "Data model check" }
  );
}
