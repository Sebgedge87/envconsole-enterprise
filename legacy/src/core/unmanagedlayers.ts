import { appendAction } from "./actionLog.js";
import { requireAccess } from "./access.js";
import { checkPolicy } from "./components.js";
import { assertGuid, type DataverseClient } from "./dataverse.js";
import { resolveNames, type Component } from "./compare.js";
import { isMicrosoftPublisher } from "./solutions.js";

/**
 * Unmanaged layers: components that a managed solution put in the environment and that were then
 * changed directly in it (Dataverse calls these "active customisations"). They sit on top of the
 * managed solution, so later imports of it don't change what people see until the layer is removed.
 *
 * Finding them: the solution component summary for the Default solution (every component) marks the
 * ones with an active customisation. Where that isn't available, the Active (unmanaged) solution's
 * components are matched against the components of managed solutions.
 *
 * Each layer is then linked to the managed solution it sits on, by reading the same summary for each
 * managed solution that isn't Microsoft's (Microsoft's own can be checked one at a time), so the
 * check reads solution by solution: how many layers each solution has, and which.
 *
 * Removing one: RemoveActiveCustomizations, the same as Remove active customisations in the maker
 * portal's solution layers. Only the unmanaged layer goes; the managed solution's version comes back.
 */

export interface UnmanagedLayer {
  /** The component's ID (what RemoveActiveCustomizations needs). */
  id: string;
  /** Its type number (componenttype) and name ("Entity", "SystemForm"…). */
  type: number;
  typeName: string;
  /** A friendly name for the type ("Table", "Form"…). */
  typeLabel: string;
  name: string;
  displayName?: string;
  /** The table it belongs to, for forms, views, columns… */
  table?: string;
  /** Managed solutions it comes from, when known. */
  solutions?: string[];
  /** Matches a permitted-layer rule, so it's kept. */
  permitted?: { rule: string; note?: string };
}

/** One managed solution's unmanaged layers. */
export interface SolutionLayers {
  uniqueName: string;
  name: string;
  version?: string;
  publisher?: string;
  /** Published by Microsoft: not checked unless asked for by name (there are many, and layers on them are usually settings). */
  microsoft: boolean;
  /** Whether its layers were looked for. */
  checked: boolean;
  /** Components in it with an unmanaged layer, and how many of those aren't permitted. */
  layers: number;
  open: number;
  error?: string;
}

export interface PermittedLayer {
  /** A type name or label ("SystemForm", "Form"), or empty for any. */
  type?: string;
  /** A pattern for the component's name, display name or table, with * for any text ("account*", "*Main form*"). */
  name: string;
  /** Why it's allowed. */
  note?: string;
}

/**
 * Gives layers read from solution components (which only have an ID and a type number) their names,
 * with the lookup Solution compare uses: the table and column for columns, forms and views; the
 * friendly type for newer component types (type numbers from 10000 up, which are tables of their own),
 * whose table's logical name is also what removing the layer needs. Best effort: a type that can't be
 * looked up keeps its ID.
 */
async function nameLayers(client: DataverseClient, layers: Omit<UnmanagedLayer, "permitted">[]): Promise<void> {
  const comps: Component[] = layers.map((l) => ({ objectId: l.id.toLowerCase(), type: l.type, typeName: l.typeLabel, name: l.id }));
  await resolveNames(client, comps);
  comps.forEach((c, i) => {
    const l = layers[i]!;
    if (c.name !== l.id) l.displayName = c.name;
    l.name = c.uniqueName ?? c.name;
    if (c.parent) l.table = c.parent;
    if (c.typeName && c.typeName !== l.typeLabel) l.typeLabel = c.typeName;
    // Newer component types are tables: removing the layer needs the table's logical name.
    if (c.kind?.startsWith("table:") && /^\d+$/.test(l.typeName)) l.typeName = c.kind.slice("table:".length);
  });
}

/** componenttype → the name RemoveActiveCustomizations expects, and a label for people. */
const TYPES: Record<number, [string, string]> = {
  1: ["Entity", "Table"], 2: ["Attribute", "Column"], 3: ["Relationship", "Relationship"], 9: ["OptionSet", "Choice"], 10: ["EntityRelationship", "Relationship"],
  14: ["EntityKey", "Key"], 20: ["Role", "Security role"], 24: ["Form", "Form (classic)"], 25: ["Organization", "Organization settings"], 26: ["SavedQuery", "View"], 29: ["Workflow", "Process or flow"],
  31: ["Report", "Report"], 36: ["EmailTemplate", "Email template"], 44: ["DuplicateRule", "Duplicate detection rule"], 50: ["RibbonCustomization", "Ribbon"], 59: ["SavedQueryVisualization", "Chart"],
  60: ["SystemForm", "Form"], 61: ["WebResource", "Web resource"], 62: ["SiteMap", "Site map"], 63: ["ConnectionRole", "Connection role"], 65: ["HierarchyRule", "Hierarchy setting"],
  66: ["CustomControl", "Custom control"], 70: ["FieldSecurityProfile", "Column security profile"], 80: ["AppModule", "Model-driven app"], 90: ["PluginType", "Plug-in type"],
  91: ["PluginAssembly", "Plug-in assembly"], 92: ["SDKMessageProcessingStep", "Plug-in step"], 95: ["ServiceEndpoint", "Service endpoint"], 300: ["CanvasApp", "Canvas app"], 371: ["Connector", "Connector"],
  380: ["EnvironmentVariableDefinition", "Environment variable"], 381: ["EnvironmentVariableValue", "Environment variable value"]
};

/** A component type number's Dataverse name (for requests) and label (for people). */
export const typeInfo = (type: number, logicalName?: string): { typeName: string; typeLabel: string } => {
  const t = TYPES[type];
  if (t) return { typeName: t[0], typeLabel: t[1] };
  // Newer component types are tables of their own; their logical name is what Dataverse expects.
  return { typeName: logicalName || String(type), typeLabel: logicalName ? logicalName.replace(/^msdyn_|^msdynce_/, "").replace(/_/g, " ") : `Type ${type}` };
};

const globRe = (p: string) => new RegExp(`^${p.trim().replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`, "i");

/** Which permitted-layer rule (if any) a layer matches. */
export function permittedBy(layer: Omit<UnmanagedLayer, "permitted">, rules: PermittedLayer[]): PermittedLayer | undefined {
  return rules.find((r) => {
    if (!r.name?.trim()) return false;
    if (r.type?.trim() && ![layer.typeName, layer.typeLabel, String(layer.type)].some((t) => t.toLowerCase() === r.type!.trim().toLowerCase())) return false;
    const re = globRe(r.name);
    return [layer.name, layer.displayName, layer.table, layer.table && `${layer.table}.${layer.name}`].some((v) => !!v && re.test(v));
  });
}

const ruleText = (r: PermittedLayer) => `${r.type?.trim() ? `${r.type.trim()}: ` : ""}${r.name.trim()}`;

/** Every unmanaged layer in this environment, with the permitted ones marked. */
interface SolutionRow { solutionid: string; uniquename: string; friendlyname: string; ismanaged: boolean; version?: string; isvisible?: boolean; publisherid?: { uniquename?: string; friendlyname?: string; customizationprefix?: string } }

/** A component summary row with an active customisation, as a layer. */
function fromSummary(r: Record<string, unknown>): UnmanagedLayer {
  const type = Number(r.msdyn_componenttype);
  const t = typeInfo(type, r.msdyn_componentlogicalname as string | undefined);
  return {
    id: String(r.msdyn_objectid ?? ""),
    type,
    ...t,
    typeLabel: String(r.msdyn_componenttypename ?? t.typeLabel),
    name: String(r.msdyn_name ?? r.msdyn_schemaname ?? r.msdyn_objectid ?? ""),
    displayName: (r.msdyn_displayname as string) || undefined,
    table: ((r.msdyn_primaryentityname as string) || undefined) && r.msdyn_primaryentityname !== "none" ? String(r.msdyn_primaryentityname) : undefined
  };
}

const activeIn = (client: DataverseClient, solutionId: string) =>
  client.getAll<Record<string, unknown>>(`msdyn_solutioncomponentsummaries?$filter=msdyn_solutionid eq ${solutionId} and msdyn_hasactivecustomization eq true`, 20000);

const isMsSolution = (s: SolutionRow) => isMicrosoftPublisher({ uniqueName: s.publisherid?.uniquename ?? "", prefix: s.publisherid?.customizationprefix ?? "", friendlyName: s.publisherid?.friendlyname ?? "" });

/** Links each layer to the managed solutions (not Microsoft's) whose components it is, four solutions at a time. Records a solution it couldn't read. */
async function linkToSolutions(client: DataverseClient, layers: UnmanagedLayer[], managed: SolutionRow[]): Promise<Map<string, string>> {
  const byId = new Map(layers.map((l) => [l.id.toLowerCase(), l]));
  const errors = new Map<string, string>();
  const todo = managed.filter((s) => !isMsSolution(s));
  for (let i = 0; i < todo.length; i += 4) {
    await Promise.all(todo.slice(i, i + 4).map(async (s) => {
      try {
        for (const r of await activeIn(client, s.solutionid)) {
          const l = byId.get(String(r.msdyn_objectid ?? "").toLowerCase());
          if (l && !l.solutions?.includes(s.friendlyname)) l.solutions = [...(l.solutions ?? []), s.friendlyname];
        }
      } catch (e) { errors.set(s.uniquename, (e as Error).message.split("\n")[0]!.slice(0, 160)); }
    }));
  }
  return errors;
}

/**
 * Every unmanaged layer in this environment, with the permitted ones marked and each linked to the
 * managed solution it sits on; `solutions` counts them solution by solution. With `solution` (a managed
 * solution's unique name, Microsoft's included) only that solution is checked.
 */
export async function listUnmanagedLayers(client: DataverseClient, rules: PermittedLayer[] = [], o: { solution?: string } = {}): Promise<{ layers: UnmanagedLayer[]; method: "summary" | "solutions"; note?: string; solutions: SolutionLayers[] }> {
  const sols = await client.getAll<SolutionRow>("solutions?$select=solutionid,uniquename,friendlyname,ismanaged,version,isvisible&$expand=publisherid($select=uniquename,friendlyname,customizationprefix)");
  const byId = new Map(sols.map((s) => [s.solutionid.toLowerCase(), s]));
  const def = sols.find((s) => s.uniquename === "Default");
  const managed = sols.filter((s) => s.ismanaged && s.isvisible !== false && s.uniquename !== "Active" && s.uniquename !== "Default");
  let layers: UnmanagedLayer[] = [];
  let method: "summary" | "solutions" = "summary";
  let note: string | undefined;
  let errors = new Map<string, string>();
  let checked: (s: SolutionRow) => boolean = (s) => !isMsSolution(s);
  const one = o.solution?.trim() ? managed.find((s) => s.uniquename.toLowerCase() === o.solution!.trim().toLowerCase()) : undefined;
  if (o.solution?.trim() && !one) throw new Error(`There's no managed solution called ${o.solution.trim()} in this environment.`);
  try {
    if (one) {
      layers = (await activeIn(client, one.solutionid)).map((r) => ({ ...fromSummary(r), solutions: [one.friendlyname] }));
      checked = (s) => s === one;
    } else {
      if (!def) throw new Error("no Default solution");
      layers = (await activeIn(client, def.solutionid)).map(fromSummary);
      errors = await linkToSolutions(client, layers, managed);
    }
  } catch (e) {
    if (one) throw e;
    // Fall back: components of the Active (unmanaged) solution that a managed solution also contains.
    method = "solutions";
    note = `Read from solution components (the component summary wasn't available: ${(e as Error).message.split("\n")[0]!.slice(0, 120)}). Names are looked up; any still shown as an ID are of a type Dataverse doesn't name.`;
    const active = sols.find((s) => s.uniquename === "Active");
    if (!active) return { layers: [], method, note: "There's no Active solution to compare with.", solutions: [] };
    checked = () => true;
    const unmanaged = await client.getAll<{ objectid: string; componenttype: number }>(`solutioncomponents?$select=objectid,componenttype&$filter=_solutionid_value eq ${active.solutionid}`, 50000);
    const managed = await client.getAll<{ objectid: string; componenttype: number; _solutionid_value: string }>("solutioncomponents?$select=objectid,componenttype,_solutionid_value&$filter=solutionid/ismanaged eq true", 200000);
    const fromManaged = new Map<string, string[]>();
    for (const m of managed) {
      const k = m.objectid.toLowerCase();
      const s = byId.get(m._solutionid_value.toLowerCase());
      if (s && s.uniquename !== "Active" && s.uniquename !== "Default") fromManaged.set(k, [...(fromManaged.get(k) ?? []), s.friendlyname]);
    }
    layers = unmanaged.filter((u) => fromManaged.has(u.objectid.toLowerCase())).map((u) => ({ id: u.objectid, type: u.componenttype, ...typeInfo(u.componenttype), name: u.objectid, solutions: fromManaged.get(u.objectid.toLowerCase()) }));
    await nameLayers(client, layers);
  }
  layers = layers.filter((l) => /^[0-9a-f-]{36}$/i.test(l.id));
  for (const l of layers) {
    const r = permittedBy(l, rules);
    if (r) l.permitted = { rule: ruleText(r), note: r.note };
  }
  layers.sort((a, b) => a.typeLabel.localeCompare(b.typeLabel) || (a.table ?? "").localeCompare(b.table ?? "") || (a.displayName ?? a.name).localeCompare(b.displayName ?? b.name));
  const solutions = managed.map((s): SolutionLayers => {
    const on = layers.filter((l) => l.solutions?.includes(s.friendlyname));
    const error = errors.get(s.uniquename);
    return {
      uniqueName: s.uniquename, name: s.friendlyname, ...(s.version ? { version: s.version } : {}), ...(s.publisherid?.friendlyname ? { publisher: s.publisherid.friendlyname } : {}),
      microsoft: isMsSolution(s), checked: checked(s) && !error, layers: on.length, open: on.filter((l) => !l.permitted).length, ...(error ? { error } : {})
    };
  }).sort((a, b) => b.open - a.open || b.layers - a.layers || Number(a.microsoft) - Number(b.microsoft) || a.name.localeCompare(b.name));
  return { layers, method, note, solutions };
}

/** The layers stacked on one component, top first (to see what the unmanaged layer sits on). */
export async function componentLayers(client: DataverseClient, id: string, typeName: string): Promise<{ solution: string; publisher?: string; order: number; managed: boolean; changed?: string }[]> {
  assertGuid(id);
  if (!/^[A-Za-z0-9_]{1,100}$/.test(typeName)) throw new Error("Not a component type");
  const rows = await client.getAll<Record<string, unknown>>(`msdyn_componentlayers?$filter=(msdyn_componentid eq '${id}' and msdyn_solutioncomponentname eq '${typeName}')`);
  return rows
    .map((r) => ({ solution: String(r.msdyn_solutionname ?? ""), publisher: (r.msdyn_publishername as string) || undefined, order: Number(r.msdyn_order ?? 0), managed: String(r.msdyn_solutionname) !== "Active", changed: (r.msdyn_overwritetime as string) || undefined }))
    .sort((a, b) => b.order - a.order);
}

export interface RemoveResult {
  id: string;
  name: string;
  ok: boolean;
  error?: string;
}

/**
 * Removes the unmanaged layer from each component (RemoveActiveCustomizations). Permitted layers are
 * refused, even if asked for. Each removal is recorded on the Activity page.
 */
export async function removeUnmanagedLayers(
  client: DataverseClient,
  items: { id: string; typeName: string; name: string }[],
  o: { reason?: string; actor?: string; source: "cli" | "dashboard"; rules?: PermittedLayer[]; known?: UnmanagedLayer[] },
  log = appendAction
): Promise<RemoveResult[]> {
  checkPolicy(client.env, o.reason);
  await requireAccess(client, "customize", "remove unmanaged layers");
  const known = new Map((o.known ?? []).map((l) => [l.id.toLowerCase(), l]));
  const results: RemoveResult[] = [];
  for (const it of items) {
    assertGuid(it.id);
    const k = known.get(it.id.toLowerCase());
    let r: RemoveResult;
    if (o.known && !k) r = { id: it.id, name: it.name, ok: false, error: "No longer has an unmanaged layer here." };
    else if (k?.permitted) r = { id: it.id, name: it.name, ok: false, error: `Permitted (${k.permitted.rule}), so it's kept.` };
    else {
      try {
        await client.request("POST", "RemoveActiveCustomizations", { SolutionComponentName: k?.typeName ?? it.typeName, ComponentId: it.id });
        r = { id: it.id, name: it.name, ok: true };
      } catch (e) {
        r = { id: it.id, name: it.name, ok: false, error: (e as Error).message.split("\n")[0] };
      }
    }
    results.push(r);
    if (!r.error?.startsWith("Permitted") && !r.error?.startsWith("No longer")) {
      log({ at: new Date().toISOString(), env: client.env.name, action: "remove unmanaged layer", kind: (k?.typeLabel ?? it.typeName).toLowerCase(), id: it.id, name: it.name, reason: o.reason?.trim() || undefined, actor: o.actor, source: o.source, ok: r.ok, error: r.error });
    }
  }
  return results;
}
