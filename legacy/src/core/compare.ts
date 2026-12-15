import { createHash } from "node:crypto";
import { assertGuid, odataString, type DataverseClient } from "./dataverse.js";
import { appendAction } from "./actionLog.js";
import { checkPolicy } from "./components.js";
import { diffLines, prettyJson, prettyXml, type DiffLine } from "./diff.js";
import { mapLimit } from "./util.js";
import { requireAccess } from "./access.js";

/** Solution component types (solutioncomponent.componenttype) shown with friendly names. */
export const COMPONENT_TYPES: Record<number, string> = {
  1: "Table",
  2: "Column",
  3: "Relationship",
  9: "Choice",
  10: "Relationship",
  14: "Key",
  20: "Security role",
  21: "Role privilege",
  24: "Form (legacy)",
  26: "View",
  29: "Process / flow",
  31: "Report",
  36: "Email template",
  44: "Duplicate rule",
  59: "Chart",
  60: "Form",
  61: "Web resource",
  62: "Site map",
  63: "Connection role",
  65: "Hierarchy rule",
  66: "Custom control",
  70: "Field security profile",
  80: "Model-driven app",
  90: "Plugin type",
  91: "Plugin assembly",
  92: "Plugin step",
  93: "Plugin step image",
  95: "Service endpoint",
  300: "Canvas app",
  371: "Connector",
  372: "Connector",
  380: "Environment variable",
  381: "Environment variable value"
};

/** The name of a solution component type number ("Entity", "Workflow", "Plugin step"…). */
export function typeName(type: number, fallback?: string): string {
  return COMPONENT_TYPES[type] ?? (fallback || `Type ${type}`);
}

export interface Component {
  objectId: string;
  type: number;
  typeName: string;
  name: string;
  /** Unique name (schema/logical/unique name) used to match the component between environments. */
  uniqueName?: string;
  /** The component kind, the same in every environment (type codes from 10000 up differ per environment). */
  kind?: string;
  parent?: string;
  managed?: boolean;
  /** Has an unmanaged change on top (only meaningful in managed environments). */
  customized?: boolean;
}

interface Summary {
  msdyn_objectid: string;
  msdyn_componenttype: number;
  msdyn_componenttypename?: string;
  msdyn_name?: string;
  msdyn_displayname?: string;
  msdyn_schemaname?: string;
  msdyn_primaryentityname?: string;
  msdyn_iscustomized?: boolean;
  msdyn_ismanaged?: boolean;
}

export interface SolutionInfo {
  id: string;
  version: string;
  isManaged: boolean;
}

/** Finds a solution by its unique name in one environment: its ID, version and whether it's managed. null when it isn't there. */
export async function findSolution(client: DataverseClient, uniqueName: string): Promise<SolutionInfo | null> {
  const r = await client.get<{ value: { solutionid: string; version: string; ismanaged: boolean }[] }>(
    `solutions?$select=solutionid,version,ismanaged&$filter=uniquename eq ${odataString(uniqueName)}`
  );
  const s = r.value[0];
  return s ? { id: s.solutionid, version: s.version, isManaged: s.ismanaged } : null;
}

/** How each known component type is looked up by ID to get its unique and display names. */
export const LOOKUP: Record<number, { set: string; id: string; unique: string; display?: string; parent?: string }> = {
  20: { set: "roles", id: "roleid", unique: "name" },
  26: { set: "savedqueries", id: "savedqueryid", unique: "name", parent: "returnedtypecode" },
  29: { set: "workflows", id: "workflowid", unique: "uniquename", display: "name", parent: "primaryentity" },
  36: { set: "templates", id: "templateid", unique: "title" },
  59: { set: "savedqueryvisualizations", id: "savedqueryvisualizationid", unique: "name", parent: "primaryentitytypecode" },
  60: { set: "systemforms", id: "formid", unique: "name", parent: "objecttypecode" },
  61: { set: "webresourceset", id: "webresourceid", unique: "name", display: "displayname" },
  62: { set: "sitemaps", id: "sitemapid", unique: "sitemapnameunique", display: "sitemapname" },
  63: { set: "connectionroles", id: "connectionroleid", unique: "name" },
  70: { set: "fieldsecurityprofiles", id: "fieldsecurityprofileid", unique: "name" },
  80: { set: "appmodules", id: "appmoduleid", unique: "uniquename", display: "name" },
  90: { set: "plugintypes", id: "plugintypeid", unique: "typename", display: "name" },
  91: { set: "pluginassemblies", id: "pluginassemblyid", unique: "name" },
  92: { set: "sdkmessageprocessingsteps", id: "sdkmessageprocessingstepid", unique: "name" },
  95: { set: "serviceendpoints", id: "serviceendpointid", unique: "name" },
  300: { set: "canvasapps", id: "canvasappid", unique: "name", display: "displayname" },
  380: { set: "environmentvariabledefinitions", id: "environmentvariabledefinitionid", unique: "schemaname", display: "displayname" }
};

/**
 * Component tables (type codes from 10000 up) whose primary name isn't unique on its own.
 * Custom API parameters, for example, are named per API ("Target" can appear on many), so the API is the parent.
 */
const TABLE_LOOKUP: Record<string, { unique: string; display?: string; parent?: string }> = {
  customapi: { unique: "uniquename", display: "displayname" },
  customapirequestparameter: { unique: "uniquename", display: "displayname", parent: "_customapiid_value" },
  customapiresponseproperty: { unique: "uniquename", display: "displayname", parent: "_customapiid_value" },
  connectionreference: { unique: "connectionreferencelogicalname", display: "connectionreferencedisplayname" }
};

const chunks = <T>(xs: T[], n: number) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));
const label = (l: unknown) => (l as { UserLocalizedLabel?: { Label?: string } } | undefined)?.UserLocalizedLabel?.Label;

/**
 * Fills in names for components listed without them (the fallback list has only IDs and type codes),
 * and works out a kind that's the same in every environment for type codes from 10000 up. Changes the
 * components in place; a type that can't be looked up keeps its IDs as names. Reads only.
 *
 * Called by: listSolutionComponentsDetailed here, and dependencies.ts (to name dependency components).
 */
export async function resolveNames(client: DataverseClient, comps: Component[]): Promise<void> {
  const byType = new Map<number, Component[]>();
  for (const c of comps) byType.set(c.type, [...(byType.get(c.type) ?? []), c]);
  // Type codes from 10000 up belong to tables that hold components (connection references, custom APIs…).
  const defs = new Map<number, { table: string; name?: string }>();
  if ([...byType.keys()].some((t) => t >= 10000 || !COMPONENT_TYPES[t])) {
    await client
      .getAll<{ solutioncomponenttype: number; primaryentityname?: string; name?: string }>("solutioncomponentdefinitions?$select=solutioncomponenttype,primaryentityname,name")
      .then((rows) => rows.forEach((r) => r.primaryentityname && defs.set(r.solutioncomponenttype, { table: r.primaryentityname, name: r.name })))
      .catch(() => undefined);
  }
  await mapLimit([...byType.entries()], 3, async ([type, list]) => {
    try {
      if (type === 1 || type === 2 || type === 9) {
        if (type === 1 || type === 2) {
          const tables = await client.get<{ value: { MetadataId: string; LogicalName: string; DisplayName?: unknown }[] }>("EntityDefinitions?$select=MetadataId,LogicalName,DisplayName");
          const byId = new Map(tables.value.map((t) => [t.MetadataId.toLowerCase(), t]));
          if (type === 1) for (const c of list) { const t = byId.get(c.objectId); if (t) { c.uniqueName = t.LogicalName; c.name = label(t.DisplayName) ?? t.LogicalName; } }
          else {
            // Columns: look each up through the metadata (bounded).
            await mapLimit(list.slice(0, 300), 6, async (c) => {
              const a = await client.get<{ value: { LogicalName: string; EntityLogicalName: string; DisplayName?: unknown }[] }>(`EntityDefinitions?$select=LogicalName&$expand=Attributes($select=LogicalName,EntityLogicalName,DisplayName;$filter=MetadataId eq ${c.objectId})`).catch(() => ({ value: [] }));
              const hit = a.value.flatMap((t) => (t as unknown as { Attributes?: { LogicalName: string; EntityLogicalName: string; DisplayName?: unknown }[] }).Attributes ?? [])[0];
              if (hit) { c.uniqueName = hit.LogicalName; c.parent = hit.EntityLogicalName; c.name = label(hit.DisplayName) ?? hit.LogicalName; }
            });
          }
        } else {
          const sets = await client.get<{ value: { MetadataId: string; Name: string; DisplayName?: unknown }[] }>("GlobalOptionSetDefinitions?$select=MetadataId,Name,DisplayName");
          const byId = new Map(sets.value.map((t) => [t.MetadataId.toLowerCase(), t]));
          for (const c of list) { const t = byId.get(c.objectId); if (t) { c.uniqueName = t.Name; c.name = label(t.DisplayName) ?? t.Name; } }
        }
        return;
      }
      let look = LOOKUP[type];
      const def = defs.get(type);
      if (!look && def) {
        // A component table: the same in every environment, unlike its type code.
        for (const c of list) c.kind = `table:${def.table}`;
        // Find its ID and name columns from the metadata.
        const meta = await client.get<{ EntitySetName?: string; PrimaryIdAttribute?: string; PrimaryNameAttribute?: string; DisplayName?: unknown }>(`EntityDefinitions(LogicalName='${def.table.replace(/[^a-z0-9_]/gi, "")}')?$select=EntitySetName,PrimaryIdAttribute,PrimaryNameAttribute,DisplayName`);
        const known = TABLE_LOOKUP[def.table];
        if (meta.EntitySetName && meta.PrimaryIdAttribute && meta.PrimaryNameAttribute) look = { set: meta.EntitySetName, id: meta.PrimaryIdAttribute, unique: known?.unique ?? meta.PrimaryNameAttribute, display: known?.display ?? (known ? meta.PrimaryNameAttribute : undefined), parent: known?.parent };
        const friendly = label(meta.DisplayName) ?? def.name;
        for (const c of list) if (friendly && (!c.typeName || /^Type \d+$/.test(c.typeName))) c.typeName = friendly;
      }
      if (!look) return;
      const cols = [...new Set([look.id, look.unique, look.display, look.parent].filter(Boolean))].join(",");
      for (const part of chunks(list, 20)) {
        const filter = part.map((c) => `${look!.id} eq ${c.objectId}`).join(" or ");
        const r = await client.get<{ value: Record<string, unknown>[] }>(`${look.set}?$select=${cols}&$filter=${filter}`);
        const byId = new Map(r.value.map((x) => [String(x[look!.id]).toLowerCase(), x]));
        for (const c of part) {
          const x = byId.get(c.objectId);
          if (!x) continue;
          c.uniqueName = String(x[look.unique] ?? "") || undefined;
          c.name = String((look.display && x[look.display]) || x[look.unique] || c.name);
          if (look.parent && x[look.parent] !== undefined && x[look.parent] !== null) c.parent = String(x[`${look.parent}@OData.Community.Display.V1.FormattedValue`] ?? x[look.parent]);
        }
      }
    } catch {
      /* names for this type stay as IDs */
    }
  });
}

export interface ComponentList {
  components: Component[];
  /** Why the maker portal's component summary couldn't be used, if it couldn't. */
  summaryError?: string;
}

/** The solution's components, with names. Uses the same summary table as the maker portal, or looks names up. */
export async function listSolutionComponentsDetailed(client: DataverseClient, solutionId: string): Promise<ComponentList> {
  const full = "msdyn_objectid,msdyn_componenttype,msdyn_componenttypename,msdyn_name,msdyn_displayname,msdyn_schemaname,msdyn_primaryentityname,msdyn_iscustomized,msdyn_ismanaged";
  const minimal = "msdyn_objectid,msdyn_componenttype,msdyn_componenttypename,msdyn_name,msdyn_displayname,msdyn_schemaname";
  let summaryError: string | undefined;
  for (const select of [full, minimal]) {
    try {
      const rows = await client.getAll<Summary>(`msdyn_solutioncomponentsummaries?$filter=msdyn_solutionid eq ${solutionId}&$select=${select}`);
      const components: Component[] = rows.map((r) => ({
          objectId: r.msdyn_objectid.toLowerCase(),
          type: r.msdyn_componenttype,
          typeName: typeName(r.msdyn_componenttype, r.msdyn_componenttypename),
          // Type codes from 10000 up differ per environment, so match those by their type name.
          kind: r.msdyn_componenttype >= 10000 ? `name:${(r.msdyn_componenttypename ?? "").toLowerCase()}` : String(r.msdyn_componenttype),
          name: r.msdyn_displayname || r.msdyn_name || r.msdyn_schemaname || r.msdyn_objectid,
          uniqueName: r.msdyn_schemaname || r.msdyn_name || undefined,
          parent: r.msdyn_primaryentityname || undefined,
          managed: r.msdyn_ismanaged,
          customized: r.msdyn_iscustomized
        }));
      // Type codes from 10000 up: look them up so they match by table, parent and unique name in every environment,
      // the same way whether this environment's summary could be read or not.
      await resolveNames(client, components.filter((c) => c.type >= 10000));
      return { components };
    } catch (e) {
      summaryError ??= (e as Error).message.split("\n")[0];
    }
  }
  // Fallback: the plain component list, then look the names up.
  const rows = await client.getAll<{ objectid: string; componenttype: number; ismetadata?: boolean; rootcomponentbehavior?: number }>(`solutioncomponents?$select=objectid,componenttype&$filter=_solutionid_value eq ${solutionId}`);
  const components: Component[] = rows.map((r) => ({ objectId: r.objectid.toLowerCase(), type: r.componenttype, typeName: typeName(r.componenttype), kind: String(r.componenttype), name: r.objectid }));
  await resolveNames(client, components);
  return { components, summaryError };
}

/** Every component in a solution in one environment, with its type and name, for comparing environments. */
export async function listSolutionComponents(client: DataverseClient, solutionId: string): Promise<Component[]> {
  return (await listSolutionComponentsDetailed(client, solutionId)).components;
}

/** The key that matches a component between environments: its kind, table and unique name; its ID otherwise. */
function matchKeys(list: Component[]): Map<string, Component> {
  const out = new Map<string, Component>();
  const named = (c: Component) => (c.uniqueName ? `${c.kind ?? c.type}|${(c.parent ?? "").toLowerCase()}|${c.uniqueName.toLowerCase()}` : undefined);
  const counts = new Map<string, number>();
  for (const c of list) { const k = named(c); if (k) counts.set(k, (counts.get(k) ?? 0) + 1); }
  for (const c of list) {
    const k = named(c);
    // Names that repeat (two forms called "Information" on one table) fall back to the ID.
    out.set(k && counts.get(k) === 1 ? k : `${c.kind ?? c.type}|id|${c.objectId}`, c);
  }
  return out;
}

// ------------------------------------------------------------------ content

type Fetcher = (client: DataverseClient, id: string) => Promise<string>;

const one = async (client: DataverseClient, path: string): Promise<Record<string, unknown>> => client.get<Record<string, unknown>>(path);
const pick = (r: Record<string, unknown>, keys: string[]) => JSON.stringify(Object.fromEntries(keys.map((k) => [k, r[k] ?? null])), null, 2);

/** Component types whose definitions can be compared line by line. */
export const CONTENT: Record<number, Fetcher> = {
  60: async (c, id) => prettyXml(String((await one(c, `systemforms(${id})?$select=formxml`)).formxml ?? "")),
  26: async (c, id) => {
    const r = await one(c, `savedqueries(${id})?$select=fetchxml,layoutxml`);
    return `<!-- query -->\n${prettyXml(String(r.fetchxml ?? ""))}\n<!-- layout -->\n${prettyXml(String(r.layoutxml ?? ""))}`;
  },
  29: async (c, id) => {
    const r = await one(c, `workflows(${id})?$select=clientdata,xaml`);
    return r.clientdata ? prettyJson(String(r.clientdata)) : prettyXml(String(r.xaml ?? ""));
  },
  61: async (c, id) => {
    const r = await one(c, `webresourceset(${id})?$select=content,webresourcetype`);
    const t = Number(r.webresourcetype);
    const raw = Buffer.from(String(r.content ?? ""), "base64");
    // 1 HTML, 2 CSS, 3 JS, 4 XML, 9 XSL, 11 SVG, 12 RESX: text. Others (images) compare by hash only.
    return [1, 2, 3, 4, 9, 11, 12].includes(t) ? raw.toString("utf8") : `binary content, sha256 ${createHash("sha256").update(raw).digest("hex")}`;
  },
  62: async (c, id) => prettyXml(String((await one(c, `sitemaps(${id})?$select=sitemapxml`)).sitemapxml ?? "")),
  92: async (c, id) =>
    pick(await one(c, `sdkmessageprocessingsteps(${id})?$select=name,stage,mode,rank,filteringattributes,configuration,statecode,asyncautodelete,supporteddeployment`), [
      "name",
      "stage",
      "mode",
      "rank",
      "filteringattributes",
      "configuration",
      "statecode",
      "asyncautodelete",
      "supporteddeployment"
    ]),
  91: async (c, id) => pick(await one(c, `pluginassemblies(${id})?$select=name,version,publickeytoken,isolationmode`), ["name", "version", "publickeytoken", "isolationmode"]),
  380: async (c, id) => pick(await one(c, `environmentvariabledefinitions(${id})?$select=schemaname,type,defaultvalue,isrequired`), ["schemaname", "type", "defaultvalue", "isrequired"])
};

/** The content of one component that can be compared line by line (a form's XML, a web resource's script…), or null for types that can't. */
export async function componentContent(client: DataverseClient, type: number, id: string): Promise<string | null> {
  const f = CONTENT[type];
  return f ? f(client, id) : null;
}

const hash = (s: string) => createHash("sha256").update(s).digest("hex");

// ------------------------------------------------------------------ compare

export type CompareStatus = "same" | "different" | "layer" | "onlyA" | "onlyB" | "present";

export interface CompareRow {
  objectId: string;
  /** The component's ID in each environment (IDs can differ between environments). */
  idA?: string;
  idB?: string;
  type: number;
  typeName: string;
  name: string;
  parent?: string;
  inA: boolean;
  inB: boolean;
  layerA: boolean;
  layerB: boolean;
  status: CompareStatus;
  /** Content can be diffed for this type. */
  diffable: boolean;
}

export interface CompareResult {
  solution: string;
  a: { env: string; version?: string; isManaged?: boolean; installed: boolean };
  b: { env: string; version?: string; isManaged?: boolean; installed: boolean };
  rows: CompareRow[];
  counts: Record<CompareStatus, number>;
  /** Content was only compared for this many components (limit reached). */
  contentLimited: boolean;
  /** Set when names had to be looked up because the component summary wasn't available. */
  note?: string;
}

/** Compares one solution between two environments, component by component. */
export async function compareSolution(a: DataverseClient, b: DataverseClient, uniqueName: string, opts: { contentLimit?: number } = {}): Promise<CompareResult> {
  const [sa, sb] = await Promise.all([findSolution(a, uniqueName), findSolution(b, uniqueName)]);
  if (!sa && !sb) throw new Error(`Solution "${uniqueName}" is not installed in ${a.env.name} or ${b.env.name}`);
  const none: ComponentList = { components: [] };
  const [la, lb] = await Promise.all([sa ? listSolutionComponentsDetailed(a, sa.id) : none, sb ? listSolutionComponentsDetailed(b, sb.id) : none]);
  const mapA = matchKeys(la.components);
  const mapB = matchKeys(lb.components);
  const keys = [...new Set([...mapA.keys(), ...mapB.keys()])];

  const rows: CompareRow[] = keys.map((k) => {
    const x = mapA.get(k);
    const y = mapB.get(k);
    const c = (x ?? y)!;
    const layerA = !!(x && a.env.managed && x.managed && x.customized);
    const layerB = !!(y && b.env.managed && y.managed && y.customized);
    return {
      objectId: c.objectId,
      idA: x?.objectId,
      idB: y?.objectId,
      type: c.type,
      typeName: c.typeName,
      name: c.name,
      parent: c.parent,
      inA: !!x,
      inB: !!y,
      layerA,
      layerB,
      status: !x ? "onlyB" : !y ? "onlyA" : "present",
      diffable: !!CONTENT[c.type]
    };
  });

  // Compare definitions where both sides have them.
  const limit = opts.contentLimit ?? 400;
  const toCheck = rows.filter((r) => r.inA && r.inB && r.diffable).slice(0, limit);
  await mapLimit(toCheck, 6, async (r) => {
    try {
      const [ta, tb] = await Promise.all([componentContent(a, r.type, r.idA ?? r.objectId), componentContent(b, r.type, r.idB ?? r.objectId)]);
      if (ta !== null && tb !== null) r.status = hash(ta) === hash(tb) ? "same" : "different";
    } catch {
      /* stays "present" */
    }
  });
  for (const r of rows) if ((r.layerA || r.layerB) && r.status !== "onlyA" && r.status !== "onlyB") r.status = "layer";

  const order: Record<CompareStatus, number> = { layer: 0, different: 1, onlyA: 2, onlyB: 3, present: 4, same: 5 };
  rows.sort((p, q) => order[p.status] - order[q.status] || p.typeName.localeCompare(q.typeName) || p.name.localeCompare(q.name));
  const counts = { same: 0, different: 0, layer: 0, onlyA: 0, onlyB: 0, present: 0 } as Record<CompareStatus, number>;
  rows.forEach((r) => counts[r.status]++);
  return {
    solution: uniqueName,
    a: { env: a.env.name, version: sa?.version, isManaged: sa?.isManaged, installed: !!sa },
    b: { env: b.env.name, version: sb?.version, isManaged: sb?.isManaged, installed: !!sb },
    rows,
    counts,
    contentLimited: rows.filter((r) => r.inA && r.inB && r.diffable).length > limit,
    note: la.summaryError || lb.summaryError ? `The maker portal's component summary couldn't be read (${la.summaryError ?? lb.summaryError}), so names were looked up instead; a few may still show as IDs.` : undefined
  };
}

/** Line diff of one component's definition between two environments. */
export async function diffComponent(a: DataverseClient, b: DataverseClient, type: number, id: string, idB = id): Promise<{ lines: DiffLine[]; changed: boolean; tooLarge?: boolean; supported: boolean }> {
  if (!CONTENT[type]) return { lines: [], changed: false, supported: false };
  const [ta, tb] = await Promise.all([componentContent(a, type, id).catch(() => ""), componentContent(b, type, idB).catch(() => "")]);
  return { ...diffLines(ta ?? "", tb ?? ""), supported: true };
}

// ------------------------------------------------------------------ remove unmanaged layer

/** Names RemoveActiveCustomizations expects, per component type. */
export const LAYER_NAMES: Record<number, string> = {
  1: "Entity",
  2: "Attribute",
  3: "Relationship",
  9: "OptionSet",
  10: "EntityRelationship",
  20: "Role",
  26: "SavedQuery",
  29: "Workflow",
  59: "SavedQueryVisualization",
  60: "SystemForm",
  61: "WebResource",
  62: "SiteMap",
  80: "AppModule",
  92: "SdkMessageProcessingStep",
  380: "EnvironmentVariableDefinition"
};

/**
 * Removes the unmanaged (active) layer from a managed component, so the managed version shows again.
 * Managed environments need a reason; the change is logged.
 */
export async function removeUnmanagedLayer(
  client: DataverseClient,
  type: number,
  id: string,
  name: string,
  opts: { reason?: string; actor?: string; source: "cli" | "dashboard" },
  log = appendAction
): Promise<void> {
  checkPolicy(client.env, opts.reason);
  await requireAccess(client, "customize", "remove unmanaged changes");
  const componentName = LAYER_NAMES[type];
  if (!componentName) throw new Error(`Unmanaged changes on this component type (${typeName(type)}) can't be removed here; use the maker portal.`);
  assertGuid(id);
  let ok = true;
  let error: string | undefined;
  try {
    await client.request("POST", "RemoveActiveCustomizations", { SolutionComponentName: componentName, ComponentId: id });
  } catch (e) {
    ok = false;
    error = (e as Error).message;
  }
  log({ at: new Date().toISOString(), env: client.env.name, action: "remove unmanaged change", kind: typeName(type), id, name, reason: opts.reason?.trim() || undefined, actor: opts.actor, source: opts.source, ok, error });
  if (!ok) throw new Error(error);
}
