import type { DataverseClient } from "./dataverse.js";
import { MS_CODE } from "./firstparty.js";

/**
 * What a bulk delete, owner change, share or re-parent would also do, worked out from the
 * relationships' cascade rules. Only reads: nothing is ever changed here.
 */

export type CascadeAction = "delete" | "assign" | "share" | "reparent";

/** A relationship from a table to the tables that point at it (one-to-many), with its cascade rules. */
interface Rel {
  schemaName: string;
  /** The table holding the lookup (the "child"). */
  referencingEntity: string;
  referencingAttribute: string;
  /** The table being pointed at (the "parent") and its key. */
  referencedEntity: string;
  referencedAttribute: string;
  cascade: Record<string, string>;
  custom: boolean;
}

interface TableInfo {
  logicalName: string;
  displayName: string;
  primaryId: string;
  isActivity: boolean;
}

/** What happens to the records in one related table. */
export type Effect =
  | "deleted" // Cascade on delete: they're deleted too
  | "cleared" // RemoveLink: their lookup is emptied
  | "blocks" // Restrict: the delete fails while any exist
  | "follows" // Cascade (assign/share/reparent): they change too
  | "follows-active" // Active: only active ones change
  | "follows-owned"; // UserOwned: only ones with the same owner change

export interface CascadeNode {
  table: string;
  displayName: string;
  /** How it's reached: the relationship and the lookup column on this table. */
  relationship?: string;
  lookup?: string;
  effect?: Effect;
  custom?: boolean;
  /** Records affected, when a scope was given or "count" was asked for. Undefined: not counted. */
  count?: number;
  /** The count hit Dataverse's 50,000-row limit for counting. */
  countAtLeast?: boolean;
  countError?: string;
  /** This table is already higher up the chain, so it isn't followed again. */
  loop?: boolean;
  /** Deeper levels weren't followed (depth limit). */
  stopped?: boolean;
  children: CascadeNode[];
}

export interface Trigger {
  table: string;
  kind: "plug-in step" | "cloud flow" | "classic workflow";
  name: string;
  detail?: string;
  microsoft: boolean;
}

export interface CascadeReport {
  env: string;
  table: string;
  action: CascadeAction;
  depth: number;
  scope: "all" | "fetchxml" | "ids" | "none";
  root: CascadeNode;
  summary: { deleted: number; cleared: number; blocks: number; follows: number; tables: number; blockedNow: boolean };
  /** Many-to-many relationships whose links are removed on delete. */
  manyToMany: string[];
  triggers: Trigger[];
  triggersError?: string;
  truncated: boolean;
  notes: string[];
}

export interface CascadeOptions {
  action: CascadeAction;
  depth?: number;
  /** Which records: none (rules only), all rows, a FetchXML query on the table, or record IDs. */
  scope?: { kind: "none" } | { kind: "all" } | { kind: "fetchxml"; fetchXml: string } | { kind: "ids"; ids: string[] };
  maxNodes?: number;
}

const ACTION_RULE: Record<CascadeAction, string> = { delete: "Delete", assign: "Assign", share: "Share", reparent: "Reparent" };
const MESSAGES: Record<CascadeAction, string[]> = { delete: ["Delete"], assign: ["Assign", "Update"], share: ["GrantAccess", "ModifyAccess"], reparent: ["Update"] };

const safeName = (n: string) => {
  if (!/^[a-z0-9_]{1,128}$/i.test(n)) throw new Error(`Not a table name: ${n}`);
  return n.toLowerCase();
};
const xmlAttr = (v: string) => v.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The parts of the user's FetchXML that choose the records (its filters and link-entities on the main
 * table), so they can be nested inside a count of related records. Columns and sorting are dropped.
 */
export function fetchCriteria(fetchXml: string, table: string): string {
  const m = /<entity\s+name\s*=\s*["']([a-z0-9_]+)["'][^>]*>([\s\S]*)<\/entity>/i.exec(fetchXml);
  if (!m) throw new Error("The FetchXML needs an <entity name=\"…\"> element");
  if (m[1]!.toLowerCase() !== table.toLowerCase()) throw new Error(`The FetchXML is for ${m[1]}, not ${table}`);
  let inner = m[2]!;
  if (/<!\[CDATA\[|<!DOCTYPE|<!ENTITY/i.test(inner)) throw new Error("The FetchXML can't contain CDATA or entity declarations");
  inner = inner
    .replace(/<attribute\b[^>]*\/>/gi, "")
    .replace(/<attribute\b[^>]*>[\s\S]*?<\/attribute>/gi, "")
    .replace(/<all-attributes\s*\/>/gi, "")
    .replace(/<order\b[^>]*\/>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "");
  return inner.trim();
}

/** What deleting (or reassigning, sharing…) records in a table would do to related tables, following the relationships' cascade rules a few levels deep, optionally counting the records affected. Reads only. The Delete & update check page. */
export async function cascadeReport(client: DataverseClient, table: string, opts: CascadeOptions): Promise<CascadeReport> {
  const root = safeName(table);
  const depth = Math.min(Math.max(opts.depth ?? 3, 1), 5);
  const maxNodes = opts.maxNodes ?? 400;
  const scope = opts.scope ?? { kind: "none" };
  const rule = ACTION_RULE[opts.action];

  // Every table's name, key and whether it's an activity, in one read.
  const tables = new Map<string, TableInfo>();
  const defs = await client.get<{ value: { LogicalName: string; DisplayName?: { UserLocalizedLabel?: { Label?: string } }; PrimaryIdAttribute?: string; IsActivity?: boolean }[] }>(
    "EntityDefinitions?$select=LogicalName,DisplayName,PrimaryIdAttribute,IsActivity"
  );
  for (const d of defs.value) tables.set(d.LogicalName, { logicalName: d.LogicalName, displayName: d.DisplayName?.UserLocalizedLabel?.Label || d.LogicalName, primaryId: d.PrimaryIdAttribute ?? `${d.LogicalName}id`, isActivity: !!d.IsActivity });
  if (!tables.has(root)) throw new Error(`There's no table called ${root} in ${client.env.name}`);
  const info = (t: string): TableInfo => tables.get(t) ?? { logicalName: t, displayName: t, primaryId: `${t}id`, isActivity: false };

  const relCache = new Map<string, Rel[]>();
  const relsOf = async (t: string): Promise<Rel[]> => {
    let r = relCache.get(t);
    if (!r) {
      const raw = await client.get<{ value: { SchemaName: string; ReferencingEntity: string; ReferencingAttribute: string; ReferencedEntity: string; ReferencedAttribute: string; CascadeConfiguration: Record<string, string>; IsCustomRelationship?: boolean }[] }>(
        `EntityDefinitions(LogicalName='${t}')/OneToManyRelationships?$select=SchemaName,ReferencingEntity,ReferencingAttribute,ReferencedEntity,ReferencedAttribute,CascadeConfiguration,IsCustomRelationship`
      );
      const all = raw.value.map((x) => ({ schemaName: x.SchemaName, referencingEntity: x.ReferencingEntity, referencingAttribute: x.ReferencingAttribute, referencedEntity: x.ReferencedEntity, referencedAttribute: x.ReferencedAttribute, cascade: x.CascadeConfiguration ?? {}, custom: !!x.IsCustomRelationship }));
      // Activities are counted once, through the activity table, rather than once per activity type as well.
      const viaPointer = all.some((x) => x.referencingEntity === "activitypointer");
      r = viaPointer ? all.filter((x) => x.referencingEntity === "activitypointer" || !info(x.referencingEntity).isActivity) : all;
      relCache.set(t, r);
    }
    return r;
  };

  let nodes = 1;
  let truncated = false;
  const rootNode: CascadeNode = { table: root, displayName: info(root).displayName, children: [] };
  // Each node remembers the path of relationships from the root, to count its records.
  const paths = new Map<CascadeNode, Rel[]>([[rootNode, []]]);

  const effectOf = (value: string | undefined): Effect | undefined => {
    if (opts.action === "delete") return value === "Cascade" ? "deleted" : value === "RemoveLink" ? "cleared" : value === "Restrict" ? "blocks" : undefined;
    return value === "Cascade" ? "follows" : value === "Active" ? "follows-active" : value === "UserOwned" ? "follows-owned" : undefined;
  };

  const walk = async (node: CascadeNode, level: number, onPath: Set<string>) => {
    const rels = await relsOf(node.table);
    for (const rel of rels.sort((a, b) => a.referencingEntity.localeCompare(b.referencingEntity))) {
      const effect = effectOf(rel.cascade[rule]);
      if (!effect) continue;
      if (nodes >= maxNodes) {
        truncated = true;
        return;
      }
      nodes++;
      const child: CascadeNode = { table: rel.referencingEntity, displayName: info(rel.referencingEntity).displayName, relationship: rel.schemaName, lookup: rel.referencingAttribute, effect, custom: rel.custom, children: [] };
      node.children.push(child);
      paths.set(child, [...paths.get(node)!, rel]);
      const follows = effect === "deleted" || effect === "follows" || effect === "follows-active" || effect === "follows-owned";
      if (!follows) continue;
      if (onPath.has(rel.referencingEntity)) child.loop = true;
      else if (level >= depth) child.stopped = (await relsOf(rel.referencingEntity)).some((r) => effectOf(r.cascade[rule]));
      else await walk(child, level + 1, new Set([...onPath, rel.referencingEntity]));
    }
  };
  await walk(rootNode, 1, new Set([root]));

  // ---- counts
  let criteria = "";
  if (scope.kind === "fetchxml") criteria = fetchCriteria(scope.fetchXml, root);
  if (scope.kind === "ids") {
    const ids = [...new Set(scope.ids.map((i) => i.trim().replace(/[{}]/g, "")).filter(Boolean))];
    if (!ids.length) throw new Error("Paste at least one record ID");
    if (ids.length > 250) throw new Error("Up to 250 record IDs at a time; for more, use a FetchXML query");
    const bad = ids.find((i) => !GUID.test(i));
    if (bad) throw new Error(`Not a record ID: ${bad}`);
    criteria = `<filter><condition attribute="${xmlAttr(info(root).primaryId)}" operator="in">${ids.map((i) => `<value>${i}</value>`).join("")}</condition></filter>`;
  }
  const countFetch = (node: CascadeNode): string => {
    const path = paths.get(node)!;
    // From this table back up to the root: each step joins to the parent through its lookup.
    let inner = criteria;
    for (let i = 0; i < path.length; i++) {
      const rel = path[i]!;
      const parent = rel.referencedEntity;
      inner = `<link-entity name="${xmlAttr(parent)}" from="${xmlAttr(rel.referencedAttribute)}" to="${xmlAttr(rel.referencingAttribute)}" link-type="inner" alias="p${i}">${inner}</link-entity>`;
    }
    return `<fetch aggregate="true"><entity name="${xmlAttr(node.table)}"><attribute name="${xmlAttr(info(node.table).primaryId)}" alias="n" aggregate="count"/>${inner}</entity></fetch>`;
  };
  const count = async (node: CascadeNode) => {
    try {
      const r = await client.get<{ value: { n?: number }[] }>(`${await setName(node.table)}?fetchXml=${encodeURIComponent(countFetch(node))}`);
      node.count = Number(r.value[0]?.n ?? 0);
    } catch (e) {
      const msg = (e as Error).message;
      if (/AggregateQueryRecordLimit|50000|aggregate.*limit/i.test(msg)) {
        node.count = 50_000;
        node.countAtLeast = true;
      } else node.countError = msg.split("\n")[0]!.replace(/^[^:]+:\s*/, "").slice(0, 160);
    }
  };
  const setNames = new Map<string, string>();
  const setName = async (t: string) => {
    let s = setNames.get(t);
    if (!s) {
      const d = await client.get<{ EntitySetName: string }>(`EntityDefinitions(LogicalName='${t}')?$select=EntitySetName`);
      s = d.EntitySetName;
      setNames.set(t, s);
    }
    return s;
  };
  if (scope.kind !== "none") {
    const all: CascadeNode[] = [];
    const collect = (n: CascadeNode) => { all.push(n); n.children.forEach(collect); };
    collect(rootNode);
    let i = 0;
    await Promise.all(Array.from({ length: 6 }, async () => { while (i < all.length) await count(all[i++]!); }));
  }

  // ---- summary
  const sum = { deleted: 0, cleared: 0, blocks: 0, follows: 0, tables: 0, blockedNow: false };
  const seen = new Set<string>();
  const tally = (n: CascadeNode) => {
    if (n.effect) {
      seen.add(n.table);
      const c = n.count ?? 0;
      if (n.effect === "deleted") sum.deleted += c;
      else if (n.effect === "cleared") sum.cleared += c;
      else if (n.effect === "blocks") { sum.blocks += c; if (c > 0) sum.blockedNow = true; }
      else sum.follows += c;
    }
    n.children.forEach(tally);
  };
  tally(rootNode);
  sum.tables = seen.size;

  // ---- many-to-many links (removed on delete)
  let manyToMany: string[] = [];
  if (opts.action === "delete") {
    manyToMany = await client
      .get<{ value: { SchemaName: string; Entity1LogicalName: string; Entity2LogicalName: string }[] }>(`EntityDefinitions(LogicalName='${root}')/ManyToManyRelationships?$select=SchemaName,Entity1LogicalName,Entity2LogicalName`)
      .then((r) => r.value.map((m) => `${m.SchemaName} (${info(m.Entity1LogicalName === root ? m.Entity2LogicalName : m.Entity1LogicalName).displayName})`).sort((a, b) => a.localeCompare(b)))
      .catch(() => []);
  }

  // ---- what else runs: plug-in steps, cloud flows and classic workflows on the affected tables
  const affected = [...new Set([root, ...[...seen].filter((t) => t !== root)])];
  let triggers: Trigger[] = [];
  let triggersError: string | undefined;
  try {
    triggers = await findTriggers(client, affected, opts.action);
  } catch (e) {
    triggersError = (e as Error).message.split("\n")[0];
  }

  const notes: string[] = [];
  if (opts.action === "delete") {
    notes.push("Cascading deletes run in the same transaction as each delete: a large chain can make each delete slow or time out. Delete the deepest records first, in batches.");
    if (sum.blockedNow) notes.push("Some records are blocked by Restrict relationships: those deletes will fail until the related records are deleted or re-pointed.");
  }
  if (opts.action === "assign") notes.push("Changing the owner also shares or re-assigns related records as their Assign rule says. Only records the new owner can see follow when the rule is Active or UserOwned.");
  if (opts.action === "reparent") notes.push("Re-parenting changes who inherits access to the related records (Reparent rule). Changing other columns doesn't cascade, but the Update steps and flows listed below still run.");
  if (scope.kind === "all") notes.push("Counted across every row in the table.");

  return { env: client.env.name, table: root, action: opts.action, depth, scope: scope.kind, root: rootNode, summary: sum, manyToMany, triggers, triggersError, truncated, notes };
}

/** The flow trigger's "message" setting: which of create (1), delete (2) and update (4) start it. */
const FLOW_MESSAGES: Record<number, number> = { 1: 1, 2: 2, 3: 4, 4: 5, 5: 3, 6: 6, 7: 7 };

async function findTriggers(client: DataverseClient, tables: string[], action: CascadeAction): Promise<Trigger[]> {
  const out: Trigger[] = [];
  const msgs = MESSAGES[action];
  const tableSet = new Set(tables);
  // Plug-in steps registered for the operation on these tables (switched on only).
  const steps = await client.getAll<{ name: string; stage: number; mode: number; sdkmessageid?: { name?: string }; sdkmessagefilterid?: { primaryobjecttypecode?: string }; plugintypeid?: { typename?: string } }>(
    `sdkmessageprocessingsteps?$select=name,stage,mode&$expand=sdkmessageid($select=name),sdkmessagefilterid($select=primaryobjecttypecode),plugintypeid($select=typename)&$filter=statecode eq 0 and (${msgs.map((m) => `sdkmessageid/name eq '${m}'`).join(" or ")})`,
    5000
  );
  for (const s of steps) {
    const t = s.sdkmessagefilterid?.primaryobjecttypecode;
    if (!t || !tableSet.has(t)) continue;
    const stage = s.stage === 10 ? "pre-validation" : s.stage === 20 ? "pre-operation" : "post-operation";
    out.push({ table: t, kind: "plug-in step", name: s.name, detail: `${s.sdkmessageid?.name} · ${stage} · ${s.mode === 1 ? "async" : "sync"}`, microsoft: MS_CODE.test(s.plugintypeid?.typename ?? "") });
  }
  // Classic workflows that run on delete / owner change.
  if (action === "delete" || action === "assign") {
    const field = action === "delete" ? "ondelete" : "onchangeownership";
    const wfs = await client
      .getAll<{ name: string; primaryentity: string }>(`workflows?$select=name,primaryentity&$filter=category eq 0 and type eq 1 and statecode eq 1 and ${field} eq true`, 2000)
      .catch(() => []);
    for (const w of wfs) if (tableSet.has(w.primaryentity)) out.push({ table: w.primaryentity, kind: "classic workflow", name: w.name, detail: action === "delete" ? "on delete" : "on owner change", microsoft: false });
  }
  // Cloud flows with a Dataverse "when a row is added, modified or deleted" trigger on these tables.
  const flows = await client
    .getAll<{ name: string; clientdata?: string }>("workflows?$select=name,clientdata&$filter=category eq 5 and statecode eq 1", 2000)
    .catch(() => []);
  const wantBit = action === "delete" ? 2 : 4; // delete, or update for the others
  for (const f of flows) {
    let def: { properties?: { definition?: { triggers?: Record<string, { inputs?: { parameters?: Record<string, unknown> } }> } } };
    try {
      def = JSON.parse(f.clientdata ?? "{}");
    } catch {
      continue;
    }
    for (const tr of Object.values(def.properties?.definition?.triggers ?? {})) {
      const p = tr.inputs?.parameters ?? {};
      const entity = String(p["subscriptionRequest/entityname"] ?? "").toLowerCase();
      const msg = FLOW_MESSAGES[Number(p["subscriptionRequest/message"])] ?? 0;
      if (entity && tableSet.has(entity) && msg & wantBit) {
        out.push({ table: entity, kind: "cloud flow", name: f.name, detail: action === "delete" ? "when a row is deleted" : "when a row is modified", microsoft: false });
        break;
      }
    }
  }
  return out.sort((a, b) => Number(a.microsoft) - Number(b.microsoft) || a.table.localeCompare(b.table) || a.name.localeCompare(b.name));
}
