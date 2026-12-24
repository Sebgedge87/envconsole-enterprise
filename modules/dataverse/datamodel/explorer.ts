/**
 * The data model of an environment's apps, for support and for the Data Model Explorer (the user's own
 * ERD and model designer, which imports the model JSON built here).
 *
 * `readAppModel` reads which model-driven apps there are, which tables each uses, every table's
 * columns, lookups, choices, alternate keys and many-to-many relationships, record counts, which
 * solutions each table is in (with versions), and app use from the Application Insights months the
 * Usage page keeps. Reads only: every request is a GET.
 *
 * `explorerJson` turns a model into the Explorer's model JSON (shape recorded in docs/HANDOFF.md);
 * `modelWorkbook` and `modelMermaid` give the Excel dictionary and the diagram; `appModelChanges` lists
 * what changed between two models, for Support view's discovery snapshots. All four are pure.
 */
import type { ModelRelationship, ModelReport } from "../../../legacy/src/core/datamodel.js";
import { mermaidDiagram } from "../../../legacy/src/core/datamodel.js";
import type { ConfigChange } from "../../../legacy/src/core/cmdb.js";
import type { Reader } from "../../../platform/connect/contract.js";
import type { Environment } from "../../../platform/directory/directory.js";
import { buildXlsx, type XCell } from "../../../platform/documents/xlsx.js";
import type { OrgStore } from "../../../platform/storage/store.js";
import { recordCounts } from "../capacity/counts.js";
import { keptLoads } from "../usage/index.js";

/** The most tables in one model. */
export const MAX_TABLES = 300;
/** A table "grows fast" between two snapshots when it gains at least this share of its rows… */
export const GROWTH_SHARE = 0.2;
/** …and at least this many rows. */
export const GROWTH_ROWS = 1000;

/** What to model: apps by unique name (left out = every app, empty = none), a solution's tables, and extra tables by logical name. */
export interface ModelScope {
  apps?: string[];
  solution?: string;
  tables?: string[];
  /** "all" columns (on demand), or "key" columns only: custom ones, lookups, the primary name and required ones (kept with snapshots). */
  columns?: "all" | "key";
}

/** One column of a modelled table. */
export interface AppColumn {
  logicalName: string;
  schemaName: string;
  displayName: string;
  description: string;
  type: string;
  custom: boolean;
  required: string;
  secured: boolean;
  /** 0 simple, 1 calculated, 2 rollup, 3 formula (Dataverse's SourceType). */
  source: number;
  maxLength?: number;
  options?: { value: number; label: string }[];
  /** Lookups: the tables it points at. */
  targets?: string[];
  /** Lookups: the relationship and what happens to this row when the parent is deleted. */
  relationship?: string;
  cascadeDelete?: string;
}

/** One modelled table. */
export interface AppTable {
  logicalName: string;
  schemaName: string;
  displayName: string;
  pluralName: string;
  description: string;
  custom: boolean;
  managed: boolean;
  ownership: string;
  auditEnabled: boolean;
  isActivity: boolean;
  hasNotes: boolean;
  hasActivities: boolean;
  objectTypeCode: number;
  primaryId: string;
  primaryName: string;
  modifiedOn?: string;
  records: number | null;
  /** Names of the apps that use it (empty when it came from a solution or the typed list only). */
  apps: string[];
  /** "uniquename version" for each solution it's in. */
  solutions: string[];
  keys: { name: string; displayName: string; columns: string[] }[];
  columns: AppColumn[];
}

/** One model-driven app. */
export interface AppInfo {
  id: string;
  uniqueName: string;
  name: string;
  managed: boolean;
  /** Logical names of the tables the app uses. */
  tables: string[];
  /** From the last full month in Application Insights, when it's connected. */
  users?: number;
  views?: number;
}

/** The model of one environment's chosen apps at one moment. */
export interface AppModel {
  capturedAt: string;
  env: { id: string; name: string };
  scope: ModelScope;
  /** Every app in the environment; `chosen` marks the modelled ones. */
  apps: (AppInfo & { chosen: boolean })[];
  tables: AppTable[];
  relationships: ModelRelationship[];
  /** Solutions holding a modelled custom table, with versions. */
  solutions: { uniqueName: string; name: string; version: string }[];
  /** The month app use is from, when there is one. */
  usePeriod?: string;
  /** Parts that couldn't be read; the rest of the model is kept. */
  errors: Record<string, string>;
}

type Label = { UserLocalizedLabel?: { Label?: string } | null };
type Bool = boolean | { Value?: boolean };
type EntityRow = {
  MetadataId: string; LogicalName: string; SchemaName: string; LogicalCollectionName?: string; DisplayName?: Label; DisplayCollectionName?: Label; Description?: Label;
  IsCustomEntity?: boolean; IsManaged?: boolean; OwnershipType?: string; IsAuditEnabled?: Bool; IsActivity?: boolean; HasNotes?: boolean; HasActivities?: boolean;
  ObjectTypeCode?: number; PrimaryIdAttribute?: string; PrimaryNameAttribute?: string; ModifiedOn?: string; IsIntersect?: boolean; IsPrivate?: boolean;
};
type AttrRow = {
  LogicalName: string; SchemaName?: string; DisplayName?: Label; Description?: Label; AttributeType?: string; AttributeTypeName?: { Value?: string };
  RequiredLevel?: { Value?: string }; IsCustomAttribute?: boolean; IsSecured?: boolean; SourceType?: number | null; AttributeOf?: string | null;
};
type ManyToOne = { SchemaName: string; ReferencedEntity: string; ReferencingEntity: string; ReferencingAttribute: string; IsCustomRelationship?: boolean; IsManaged?: boolean; CascadeConfiguration?: { Delete?: string; Assign?: string; Share?: string; Reparent?: string } };
type ManyToMany = { SchemaName: string; Entity1LogicalName: string; Entity2LogicalName: string; IntersectEntityName: string; IsCustomRelationship?: boolean; IsManaged?: boolean };
type KeyRow = { LogicalName: string; DisplayName?: Label; KeyAttributes?: string[] };
type OptionRow = { LogicalName: string; OptionSet?: { Options?: { Value: number; Label?: Label }[] } | null };

const label = (l?: Label) => l?.UserLocalizedLabel?.Label ?? "";
const bool = (b?: Bool) => (typeof b === "object" ? !!b?.Value : !!b);
const LOGICAL = /^[a-z0-9_]{1,128}$/;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const quote = (s: string) => `'${s.replace(/'/g, "''")}'`;
const errorText = (e: unknown) => (e as Error).message.split("\n")[0]!;

/** Runs `fn` over `items`, at most `limit` at a time. */
async function inBatches<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += limit) out.push(...(await Promise.all(items.slice(i, i + limit).map(fn))));
  return out;
}

/** The environment's model-driven apps and the tables each uses (component type 1). Reads only. */
export async function readApps(r: Reader): Promise<{ apps: AppInfo[]; tableIds: Map<string, string[]> }> {
  const rows = await r.all<{ appmoduleid: string; appmoduleidunique?: string; name: string; uniquename: string; ismanaged?: boolean }>("appmodules?$select=appmoduleid,appmoduleidunique,name,uniquename,ismanaged&$orderby=name", 2000);
  const comps = await r.all<{ objectid?: string; _appmoduleidunique_value?: string }>("appmodulecomponents?$select=objectid,_appmoduleidunique_value&$filter=componenttype eq 1", 50000);
  const byApp = new Map<string, string[]>();
  for (const c of comps) {
    const app = String(c._appmoduleidunique_value ?? "").toLowerCase();
    const id = String(c.objectid ?? "").toLowerCase();
    if (!app || !GUID.test(id)) continue;
    byApp.set(app, [...(byApp.get(app) ?? []), id]);
  }
  const tableIds = new Map<string, string[]>();
  const apps = rows.map((a) => {
    const ids = byApp.get(String(a.appmoduleidunique ?? "").toLowerCase()) ?? byApp.get(a.appmoduleid.toLowerCase()) ?? [];
    tableIds.set(a.uniquename, ids);
    return { id: a.appmoduleid, uniqueName: a.uniquename, name: a.name, managed: !!a.ismanaged, tables: [] as string[] };
  });
  return { apps, tableIds };
}

/** App use for the last full month kept by the Usage page, by app name or unique name. Nothing is read from Microsoft. */
async function appUse(store: OrgStore, e: Environment): Promise<{ month?: string; byName: Map<string, { users: number; views: number }> }> {
  const months = (await keptLoads(store, e).catch(() => [])).filter((m) => m.byApp?.length);
  const last = months.at(-1);
  const byName = new Map<string, { users: number; views: number }>();
  for (const a of last?.byApp ?? []) byName.set(a.app.toLowerCase(), { users: a.users, views: a.views });
  return { month: last?.month, byName };
}

/** The tables of one solution, by MetadataId. Reads only. */
async function solutionTables(r: Reader, uniqueName: string): Promise<string[]> {
  const s = await r.get<{ value: { solutionid: string }[] }>(`solutions?$select=solutionid&$filter=uniquename eq ${quote(uniqueName)}`);
  const id = s.value[0]?.solutionid;
  if (!id) throw new Error(`There's no solution called ${uniqueName}.`);
  const rows = await r.all<{ objectid: string }>(`solutioncomponents?$select=objectid&$filter=componenttype eq 1 and _solutionid_value eq ${id}`, 5000);
  return rows.map((x) => x.objectid.toLowerCase());
}

/** Which solutions each table is in, read 20 tables at a time. Default and Active are left out. */
async function tableSolutions(r: Reader, ids: string[]): Promise<{ byTable: Map<string, string[]>; solutions: Map<string, { uniqueName: string; name: string; version: string }> }> {
  const byTable = new Map<string, string[]>();
  const solutions = new Map<string, { uniqueName: string; name: string; version: string }>();
  for (let i = 0; i < ids.length; i += 20) {
    const batch = ids.slice(i, i + 20);
    const rows = await r.all<{ objectid: string; solutionid?: { uniquename?: string; friendlyname?: string; version?: string } }>(
      `solutioncomponents?$select=objectid&$filter=componenttype eq 1 and (${batch.map((id) => `objectid eq ${id}`).join(" or ")})&$expand=solutionid($select=uniquename,friendlyname,version)`, 5000);
    for (const x of rows) {
      const s = x.solutionid;
      if (!s?.uniquename || s.uniquename === "Default" || s.uniquename === "Active") continue;
      const id = x.objectid.toLowerCase();
      const tag = `${s.uniquename} ${s.version ?? ""}`.trim();
      if (!(byTable.get(id) ?? []).includes(tag)) byTable.set(id, [...(byTable.get(id) ?? []), tag]);
      solutions.set(s.uniquename, { uniqueName: s.uniquename, name: s.friendlyname ?? s.uniquename, version: s.version ?? "" });
    }
  }
  return { byTable, solutions };
}

/** Columns, lookups, choices, keys and relationships of one table. Reads only. */
async function readTable(r: Reader, logical: string) {
  const base = `EntityDefinitions(LogicalName=${quote(logical)})`;
  const t = await r.get<{ Attributes?: AttrRow[]; ManyToOneRelationships?: ManyToOne[]; ManyToManyRelationships?: ManyToMany[]; Keys?: KeyRow[] }>(
    `${base}?$select=LogicalName` +
      "&$expand=Attributes($select=LogicalName,SchemaName,DisplayName,Description,AttributeType,AttributeTypeName,RequiredLevel,IsCustomAttribute,IsSecured,SourceType,AttributeOf)" +
      ",ManyToOneRelationships($select=SchemaName,ReferencedEntity,ReferencingEntity,ReferencingAttribute,IsCustomRelationship,IsManaged,CascadeConfiguration)" +
      ",ManyToManyRelationships($select=SchemaName,Entity1LogicalName,Entity2LogicalName,IntersectEntityName,IsCustomRelationship,IsManaged)" +
      ",Keys($select=LogicalName,DisplayName,KeyAttributes)"
  );
  const optional = <T>(path: string) => r.get<{ value: T[] }>(`${base}/Attributes/${path}`).then((x) => x.value).catch(() => [] as T[]);
  const [strings, picks, multis, states, statuses] = await Promise.all([
    optional<{ LogicalName: string; MaxLength?: number }>("Microsoft.Dynamics.CRM.StringAttributeMetadata?$select=LogicalName,MaxLength"),
    optional<OptionRow>("Microsoft.Dynamics.CRM.PicklistAttributeMetadata?$select=LogicalName&$expand=OptionSet($select=Options)"),
    optional<OptionRow>("Microsoft.Dynamics.CRM.MultiSelectPicklistAttributeMetadata?$select=LogicalName&$expand=OptionSet($select=Options)"),
    optional<OptionRow>("Microsoft.Dynamics.CRM.StateAttributeMetadata?$select=LogicalName&$expand=OptionSet($select=Options)"),
    optional<OptionRow>("Microsoft.Dynamics.CRM.StatusAttributeMetadata?$select=LogicalName&$expand=OptionSet($select=Options)")
  ]);
  const maxLength = new Map(strings.map((s) => [s.LogicalName, s.MaxLength]));
  const options = new Map([...picks, ...multis, ...states, ...statuses].map((p) => [p.LogicalName, (p.OptionSet?.Options ?? []).map((o) => ({ value: o.Value, label: label(o.Label) }))]));
  return { attributes: t.Attributes ?? [], manyToOne: t.ManyToOneRelationships ?? [], manyToMany: t.ManyToManyRelationships ?? [], keys: t.Keys ?? [], maxLength, options };
}

/** Whether a column belongs in a "key" model: custom, a lookup, the primary name, or required. */
const keyColumn = (c: AppColumn, primaryName: string) => c.custom || !!c.targets?.length || c.logicalName === primaryName || c.required === "ApplicationRequired" || c.required === "SystemRequired";

/** Turns one table's attributes into columns, with lookups matched to their relationships. Pure. */
function columnsOf(t: Awaited<ReturnType<typeof readTable>>): AppColumn[] {
  const lookups = new Map<string, ManyToOne[]>();
  for (const m of t.manyToOne) lookups.set(m.ReferencingAttribute, [...(lookups.get(m.ReferencingAttribute) ?? []), m]);
  return t.attributes
    .filter((a) => !a.AttributeOf && (a.AttributeType !== "Virtual" || a.AttributeTypeName?.Value === "MultiSelectPicklistType") && a.AttributeType !== "EntityName")
    .map((a): AppColumn => {
      const rels = lookups.get(a.LogicalName) ?? [];
      const c: AppColumn = {
        logicalName: a.LogicalName, schemaName: a.SchemaName ?? a.LogicalName, displayName: label(a.DisplayName) || a.LogicalName, description: label(a.Description),
        type: a.AttributeTypeName?.Value?.replace(/Type$/, "") ?? a.AttributeType ?? "", custom: !!a.IsCustomAttribute, required: a.RequiredLevel?.Value ?? "None",
        secured: !!a.IsSecured, source: a.SourceType ?? 0
      };
      const max = t.maxLength.get(a.LogicalName);
      if (typeof max === "number") c.maxLength = max;
      const opts = t.options.get(a.LogicalName);
      if (opts?.length) c.options = opts;
      if (rels.length) {
        c.targets = [...new Set(rels.map((x) => x.ReferencedEntity))];
        c.relationship = rels.map((x) => x.SchemaName).join(", ");
        const del = rels[0]!.CascadeConfiguration?.Delete;
        if (del) c.cascadeDelete = del;
      }
      return c;
    })
    .sort((x, y) => x.logicalName.localeCompare(y.logicalName));
}

/**
 * Reads the model of an environment's chosen apps (every app when none are chosen), a solution's
 * tables and any extra tables. Reads only. A part that fails is noted in `errors`.
 */
export async function readAppModel(r: Reader, e: Environment, store: OrgStore, scope: ModelScope = {}, now = new Date()): Promise<AppModel> {
  const errors: Record<string, string> = {};
  const { apps, tableIds } = await readApps(r);
  const wanted = new Set((scope.apps ?? []).map((a) => a.toLowerCase()));
  // No list means every app; an empty list means none (a solution or typed tables only).
  const chosen = (a: AppInfo) => scope.apps === undefined || wanted.has(a.uniqueName.toLowerCase());
  const defs = await r.all<EntityRow>(
    "EntityDefinitions?$select=MetadataId,LogicalName,SchemaName,LogicalCollectionName,DisplayName,DisplayCollectionName,Description,IsCustomEntity,IsManaged,OwnershipType,IsAuditEnabled,IsActivity,HasNotes,HasActivities,ObjectTypeCode,PrimaryIdAttribute,PrimaryNameAttribute,ModifiedOn,IsIntersect,IsPrivate",
    20000
  );
  const byId = new Map(defs.map((d) => [d.MetadataId.toLowerCase(), d]));
  const byLogical = new Map(defs.map((d) => [d.LogicalName, d]));
  const ids = new Set<string>();
  for (const a of apps) {
    a.tables = (tableIds.get(a.uniqueName) ?? []).map((id) => byId.get(id)?.LogicalName).filter((x): x is string => !!x).sort();
    if (chosen(a)) for (const id of tableIds.get(a.uniqueName) ?? []) if (byId.has(id)) ids.add(id);
  }
  if (scope.solution) {
    try { for (const id of await solutionTables(r, scope.solution)) if (byId.has(id)) ids.add(id); } catch (err) { errors[`solution ${scope.solution}`] = errorText(err); }
  }
  for (const t of scope.tables ?? []) {
    const d = byLogical.get(t.trim().toLowerCase());
    if (d) ids.add(d.MetadataId.toLowerCase());
    else errors[`table ${t}`] = "Not found in this environment.";
  }
  let picked = [...ids].map((id) => byId.get(id)!).filter((d) => !d.IsIntersect && !d.IsPrivate && LOGICAL.test(d.LogicalName));
  if (picked.length > MAX_TABLES) {
    errors.tables = `${picked.length} tables were chosen; the first ${MAX_TABLES} by name are modelled. Choose fewer apps to see the rest.`;
    picked = picked.sort((a, b) => a.LogicalName.localeCompare(b.LogicalName)).slice(0, MAX_TABLES);
  }
  const names = picked.map((d) => d.LogicalName);
  const inModel = new Set(names);
  const appNames = new Map<string, string[]>();
  for (const a of apps.filter(chosen)) for (const t of a.tables) appNames.set(t, [...(appNames.get(t) ?? []), a.name]);

  const counts = await recordCounts(r, names).catch((err) => { errors.records = errorText(err); return new Map<string, number>(); });
  const sols = await tableSolutions(r, picked.map((d) => d.MetadataId.toLowerCase())).catch((err) => {
    errors.solutions = errorText(err);
    return { byTable: new Map<string, string[]>(), solutions: new Map<string, { uniqueName: string; name: string; version: string }>() };
  });
  const rels = new Map<string, ModelRelationship>();
  const tables: AppTable[] = (await inBatches(picked, 4, async (d) => {
    let detail: Awaited<ReturnType<typeof readTable>> | undefined;
    try { detail = await readTable(r, d.LogicalName); } catch (err) { errors[`columns ${d.LogicalName}`] = errorText(err); }
    const primaryName = d.PrimaryNameAttribute ?? "";
    let columns = detail ? columnsOf(detail) : [];
    if (scope.columns === "key") columns = columns.filter((c) => keyColumn(c, primaryName));
    for (const m of detail?.manyToOne ?? []) {
      const c = m.CascadeConfiguration ?? {};
      rels.set(m.SchemaName, { schemaName: m.SchemaName, type: "1:N", from: m.ReferencedEntity, to: m.ReferencingEntity, via: m.ReferencingAttribute,
        cascade: { delete: c.Delete, assign: c.Assign, share: c.Share, reparent: c.Reparent }, custom: !!m.IsCustomRelationship, managed: m.IsManaged,
        withinList: inModel.has(m.ReferencedEntity) && inModel.has(m.ReferencingEntity) });
    }
    for (const m of detail?.manyToMany ?? []) {
      rels.set(m.SchemaName, { schemaName: m.SchemaName, type: "N:N", from: m.Entity1LogicalName, to: m.Entity2LogicalName, via: m.IntersectEntityName,
        custom: !!m.IsCustomRelationship, managed: m.IsManaged, withinList: inModel.has(m.Entity1LogicalName) && inModel.has(m.Entity2LogicalName) });
    }
    const t: AppTable = {
      logicalName: d.LogicalName, schemaName: d.SchemaName, displayName: label(d.DisplayName) || d.LogicalName, pluralName: label(d.DisplayCollectionName) || d.LogicalCollectionName || d.LogicalName,
      description: label(d.Description), custom: !!d.IsCustomEntity, managed: !!d.IsManaged, ownership: d.OwnershipType ?? "", auditEnabled: bool(d.IsAuditEnabled),
      isActivity: !!d.IsActivity, hasNotes: !!d.HasNotes, hasActivities: !!d.HasActivities, objectTypeCode: d.ObjectTypeCode ?? 0,
      primaryId: d.PrimaryIdAttribute ?? "", primaryName, records: counts.get(d.LogicalName) ?? null, apps: (appNames.get(d.LogicalName) ?? []).sort(),
      solutions: (sols.byTable.get(d.MetadataId.toLowerCase()) ?? []).sort(),
      keys: (detail?.keys ?? []).map((k) => ({ name: k.LogicalName, displayName: label(k.DisplayName) || k.LogicalName, columns: k.KeyAttributes ?? [] })),
      columns
    };
    if (d.ModifiedOn) t.modifiedOn = d.ModifiedOn;
    return t;
  })).sort((a, b) => a.logicalName.localeCompare(b.logicalName));

  const use = await appUse(store, e);
  const customSolutions = new Set(tables.filter((t) => t.custom).flatMap((t) => t.solutions.map((s) => s.split(" ")[0]!)));
  const model: AppModel = {
    capturedAt: now.toISOString(), env: { id: e.id, name: e.name }, scope,
    apps: apps.map((a) => {
      const u = use.byName.get(a.name.toLowerCase()) ?? use.byName.get(a.uniqueName.toLowerCase()) ?? use.byName.get(a.id.toLowerCase());
      return { ...a, chosen: chosen(a), ...(u ? { users: u.users, views: u.views } : {}) };
    }),
    tables,
    relationships: [...rels.values()].sort((a, b) => Number(b.withinList) - Number(a.withinList) || a.from.localeCompare(b.from) || a.to.localeCompare(b.to) || a.schemaName.localeCompare(b.schemaName)),
    solutions: [...sols.solutions.values()].filter((s) => customSolutions.has(s.uniqueName)).sort((a, b) => a.uniqueName.localeCompare(b.uniqueName)),
    errors
  };
  if (use.month) model.usePeriod = use.month;
  return model;
}

// ------------------------------------------------------------------ the Explorer's model JSON

/** The publisher prefix most custom tables and columns share, or "new" when there are none. Pure. */
export function commonPrefix(m: AppModel): string {
  const tally = new Map<string, number>();
  const add = (name: string) => {
    const p = /^([a-z0-9]{2,8})_/.exec(name)?.[1];
    if (p && p !== "msdyn" && p !== "adx" && p !== "mspp") tally.set(p, (tally.get(p) ?? 0) + 1);
  };
  for (const t of m.tables) {
    if (t.custom) add(t.logicalName);
    for (const c of t.columns) if (c.custom) add(c.logicalName);
  }
  return [...tally].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? "new";
}

const SOURCE = ["Simple", "Calculated", "Rollup", "Formula"];

/** A column's details as the Explorer's multi-line "Key: value" text. Pure. */
function additionalData(c: AppColumn): string {
  const lines: string[] = [];
  if (c.targets?.length) lines.push(`Targets: ${c.targets.join(", ")}`);
  if (c.maxLength !== undefined) lines.push(`Max Length: ${c.maxLength}`);
  if (c.options?.length) lines.push("Options:", ...c.options.map((o) => `${o.value}: ${o.label}`));
  return lines.join("\n");
}

/** What the Explorer shows in a table's comments: record count, apps and when it was last changed. Pure. */
export function tableNote(t: AppTable): string {
  return [
    `Records: ${t.records === null ? "not read" : t.records.toLocaleString("en-GB")}`,
    `Apps: ${t.apps.join(", ") || "none of the modelled apps"}`,
    ...(t.modifiedOn ? [`Last modified: ${t.modifiedOn.slice(0, 10)}`] : [])
  ].join("\n");
}

/** The model's name: environment, the date it was read and the custom solutions' versions. Pure. */
export function modelName(m: AppModel): string {
  const sols = m.solutions.slice(0, 4).map((s) => `${s.uniqueName} ${s.version}`.trim()).join(", ");
  return [m.env.name, m.capturedAt.slice(0, 10), sols].filter(Boolean).join(" · ");
}

/**
 * The model as the Data Model Explorer's model JSON: tables with their fields, lookups as N:1 fields
 * with "Targets:", many-to-many relationships as N:N rows, the solutions and versions in
 * `solutionHistory`, and record count, apps and last modified in the table's comments (the Explorer's
 * `extraColumns` are per-field columns, so they stay empty). The publisher is inferred. Pure.
 */
export function explorerJson(m: AppModel): Record<string, unknown> {
  const prefix = commonPrefix(m);
  const chosenApps = new Set(m.apps.filter((a) => a.chosen).map((a) => a.name));
  const tables = m.tables.map((t, ti) => {
    const fields: Record<string, unknown>[] = t.columns.map((c, ci) => ({
      id: `f${ti + 1}_${ci + 1}`, logicalName: c.logicalName, schemaName: c.schemaName, displayName: c.displayName, attributeType: c.type, description: c.description,
      isCustom: c.custom, sourceType: SOURCE[c.source] ?? "Simple", requiredLevel: c.required, secured: c.secured, additionalData: additionalData(c),
      showInErd: !!c.targets?.length || c.logicalName === t.primaryName, addToForm: false, comment: "",
      relationshipType: c.targets?.length ? "N:1" : "", relationshipName: c.relationship ?? "", cascadeDelete: c.cascadeDelete ?? "", extras: {}, solutionHistory: []
    }));
    for (const r of m.relationships.filter((x) => x.type === "N:N" && x.from === t.logicalName)) {
      fields.push({
        id: `f${ti + 1}_nn${fields.length + 1}`, logicalName: r.via, schemaName: r.schemaName, displayName: r.schemaName, attributeType: "ManyToMany", description: "",
        isCustom: r.custom, sourceType: "Simple", requiredLevel: "None", secured: false, additionalData: `Targets: ${r.to}`, showInErd: true, addToForm: false, comment: "",
        relationshipType: "N:N", relationshipName: r.schemaName, cascadeDelete: "", extras: {}, solutionHistory: []
      });
    }
    let area = "Other";
    if (t.apps.length > 1) area = "Shared";
    else if (t.apps.length === 1) area = t.apps[0]!;
    return {
      id: `t${ti + 1}`, logicalName: t.logicalName, schemaName: t.schemaName, displayName: t.displayName, pluralName: t.pluralName, description: t.description, area,
      isCustom: t.custom, ownershipType: t.ownership === "OrganizationOwned" ? "OrganizationOwned" : "UserOwned", auditEnabled: t.auditEnabled,
      primaryNameColumn: t.primaryName, primaryKeyColumn: t.primaryId, isActivity: t.isActivity, hasNotes: t.hasNotes, hasActivities: t.hasActivities,
      objectTypeCode: t.objectTypeCode, showInErd: t.apps.some((a) => chosenApps.has(a)) || !t.apps.length, purpose: "", comments: tableNote(t), staticData: "",
      extraColumns: [],
      alternateKeys: t.keys.map((k) => ({ name: k.name, displayName: k.displayName, columns: k.columns })),
      solutionHistory: t.solutions,
      fields
    };
  });
  return {
    name: modelName(m),
    updatedAt: m.capturedAt,
    publisher: { prefix, uniqueName: prefix, displayName: `${prefix} (inferred from the custom tables and columns)`, optionValuePrefix: 10000 },
    tables
  };
}

// ------------------------------------------------------------------ Excel and diagram

/** The model as a ModelReport, so the Data model page's diagram and Mermaid export can draw it. Pure. */
export function asModelReport(m: AppModel): ModelReport {
  return {
    tables: m.tables.map((t) => ({ requested: t.logicalName, found: true, logicalName: t.logicalName, schemaName: t.schemaName, displayName: t.displayName,
      collectionName: t.pluralName, custom: t.custom, managed: t.managed, ownership: t.ownership, isActivity: t.isActivity, primaryId: t.primaryId, primaryName: t.primaryName })),
    relationships: m.relationships,
    missing: []
  };
}

/** The model as a Mermaid ER diagram of the tables in it. Pure. */
export function modelMermaid(m: AppModel): string {
  return mermaidDiagram(asModelReport(m), { withinListOnly: true });
}

/** The model as an Excel data dictionary: summary, apps, tables (with counts, apps and solutions), columns and relationships. Pure. */
export function modelWorkbook(m: AppModel): Buffer {
  const H = (t: string): XCell => ({ v: t, s: "head" });
  const yes = (b: boolean) => (b ? "Yes" : "No");
  const summary: XCell[][] = [
    [{ v: "Data model", s: "title" }],
    [{ v: `${modelName(m)}. Read ${new Date(m.capturedAt).toLocaleString("en-GB")}. Reads only.`, s: "muted" }],
    [],
    ["", "Count"].map(H),
    ["Apps modelled", m.apps.filter((a) => a.chosen).length],
    ["Tables", m.tables.length],
    ["Custom tables", m.tables.filter((t) => t.custom).length],
    ["Columns", m.tables.reduce((n, t) => n + t.columns.length, 0)],
    ["Relationships between the tables", m.relationships.filter((r) => r.withinList).length],
    ["Records", m.tables.reduce((n, t) => n + (t.records ?? 0), 0)],
    ...Object.entries(m.errors).map(([k, v]) => [{ v: `Couldn't read: ${k}`, s: "red" as const }, v] as XCell[])
  ];
  const apps: XCell[][] = [
    ["App", "Unique name", "Modelled", "Managed", "Tables", `Users${m.usePeriod ? ` (${m.usePeriod})` : ""}`, "Page views"].map(H),
    ...m.apps.map((a) => [{ v: a.name, s: "bold" }, a.uniqueName, yes(a.chosen), yes(a.managed), a.tables.length, a.users ?? "", a.views ?? ""] as XCell[])
  ];
  const tables: XCell[][] = [
    ["Display name", "Logical name", "Custom", "Managed", "Ownership", "Records", "Apps", "Solutions", "Columns", "Audited", "Activity", "Last modified"].map(H),
    ...m.tables.map((t) => [{ v: t.displayName, s: "bold" }, t.logicalName, yes(t.custom), yes(t.managed), t.ownership, t.records ?? "", t.apps.join(", "), t.solutions.join(", "), t.columns.length, yes(t.auditEnabled), yes(t.isActivity), t.modifiedOn?.slice(0, 10) ?? ""] as XCell[])
  ];
  const columns: XCell[][] = [
    ["Table", "Column", "Display name", "Type", "Custom", "Required", "Secured", "Max length", "Points to", "Choices"].map(H),
    ...m.tables.flatMap((t) => t.columns.map((c) => [t.logicalName, c.logicalName, c.displayName, c.type, yes(c.custom), c.required, yes(c.secured), c.maxLength ?? "", (c.targets ?? []).join(", "),
      { v: (c.options ?? []).map((o) => `${o.value}: ${o.label}`).join("; "), s: "wrap" }] as XCell[]))
  ];
  const rels: XCell[][] = [
    ["Between modelled tables", "Cardinality", "One (parent)", "Many (child)", "Lookup column / intersect table", "Relationship", "Delete", "Custom"].map(H),
    ...m.relationships.map((r) => [yes(r.withinList), r.type === "1:N" ? "One-to-many" : "Many-to-many", r.from, r.to, r.via, r.schemaName, r.cascade?.delete ?? "", yes(r.custom)] as XCell[])
  ];
  return buildXlsx([
    { name: "Summary", rows: summary, widths: [44, 40] },
    { name: "Apps", rows: apps, widths: [30, 30, 10, 10, 9, 14, 12], freezeRow: 2, filter: `A1:G${Math.max(apps.length, 2)}` },
    { name: "Tables", rows: tables, widths: [28, 28, 9, 9, 18, 12, 36, 44, 9, 9, 9, 14], freezeRow: 2, filter: `A1:L${Math.max(tables.length, 2)}` },
    { name: "Columns", rows: columns, widths: [26, 28, 28, 16, 9, 18, 9, 10, 26, 50], freezeRow: 2, filter: `A1:J${Math.max(columns.length, 2)}` },
    { name: "Relationships", rows: rels, widths: [12, 14, 26, 26, 30, 40, 14, 9], freezeRow: 2, filter: `A1:H${Math.max(rels.length, 2)}` }
  ], { title: `Data model: ${m.env.name}` });
}

// ------------------------------------------------------------------ changes between two models

/**
 * What changed between two models of the same environment: tables, columns and relationships added
 * or removed, column type or required level changed, apps added or removed, tables joining or leaving
 * an app, solution versions, new custom tables, and tables growing fast. Pure.
 */
export function appModelChanges(before: AppModel, after: AppModel): ConfigChange[] {
  const out: ConfigChange[] = [];
  const add = (change: ConfigChange["change"], type: string, name: string, detail: string) => out.push({ observed: after.capturedAt, area: "Data model", change, type, name, detail });
  const tb = new Map(before.tables.map((t) => [t.logicalName, t]));
  const ta = new Map(after.tables.map((t) => [t.logicalName, t]));
  for (const t of after.tables) {
    const was = tb.get(t.logicalName);
    if (!was) { add("Added", t.custom ? "Custom table" : "Table", t.logicalName, t.displayName); continue; }
    const cb = new Map(was.columns.map((c) => [c.logicalName, c]));
    const ca = new Set(t.columns.map((c) => c.logicalName));
    for (const c of t.columns) {
      const old = cb.get(c.logicalName);
      if (!old) add("Added", "Column", `${t.logicalName}.${c.logicalName}`, `${c.displayName} (${c.type})`);
      else {
        if (old.type !== c.type) add("Changed", "Column", `${t.logicalName}.${c.logicalName}`, `Type ${old.type} → ${c.type}`);
        if (old.required !== c.required) add("Changed", "Column", `${t.logicalName}.${c.logicalName}`, `Required ${old.required} → ${c.required}`);
      }
    }
    for (const c of was.columns) if (!ca.has(c.logicalName)) add("Removed", "Column", `${t.logicalName}.${c.logicalName}`, c.displayName);
    if (was.records !== null && t.records !== null) {
      const grew = t.records - was.records;
      if (grew >= GROWTH_ROWS && grew >= was.records * GROWTH_SHARE) add("Changed", "Record count", t.logicalName, `Grew fast: ${was.records.toLocaleString("en-GB")} → ${t.records.toLocaleString("en-GB")} rows`);
    }
    const appsB = new Set(was.apps), appsA = new Set(t.apps);
    for (const a of t.apps) if (!appsB.has(a)) add("Added", "Table in app", t.logicalName, `Now used by ${a}`);
    for (const a of was.apps) if (!appsA.has(a)) add("Removed", "Table in app", t.logicalName, `No longer used by ${a}`);
  }
  for (const t of before.tables) if (!ta.has(t.logicalName)) add("Removed", t.custom ? "Custom table" : "Table", t.logicalName, t.displayName);
  const rb = new Set(before.relationships.map((r) => r.schemaName));
  const ra = new Set(after.relationships.map((r) => r.schemaName));
  for (const r of after.relationships) if (!rb.has(r.schemaName)) add("Added", "Relationship", r.schemaName, `${r.from} → ${r.to} (${r.type})`);
  for (const r of before.relationships) if (!ra.has(r.schemaName)) add("Removed", "Relationship", r.schemaName, `${r.from} → ${r.to} (${r.type})`);
  const ab = new Map(before.apps.map((a) => [a.uniqueName, a]));
  const aa = new Set(after.apps.map((a) => a.uniqueName));
  for (const a of after.apps) if (!ab.has(a.uniqueName)) add("Added", "App", a.uniqueName, a.name);
  for (const a of before.apps) if (!aa.has(a.uniqueName)) add("Removed", "App", a.uniqueName, a.name);
  const sb = new Map(before.solutions.map((s) => [s.uniqueName, s.version]));
  for (const s of after.solutions) {
    const v = sb.get(s.uniqueName);
    if (v !== undefined && v !== s.version) add("Changed", "Solution version", s.uniqueName, `${v} → ${s.version}`);
  }
  return out;
}
