import { appendAction } from "./actionLog.js";
import { requireAccess } from "./access.js";
import { checkPolicy } from "./components.js";
import { assertGuid, type DataverseClient } from "./dataverse.js";
import { resolveNames, type Component } from "./compare.js";

/**
 * Unmanaged layers: components that a managed solution put in the environment and that were then
 * changed directly in it (Dataverse calls these "active customisations"). They sit on top of the
 * managed solution, so later imports of it don't change what people see until the layer is removed.
 *
 * Finding them: the solution component summary for the Default solution (every component) marks the
 * ones with an active customisation. Where that isn't available, the Active (unmanaged) solution's
 * components are matched against the components of managed solutions.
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
export async function listUnmanagedLayers(client: DataverseClient, rules: PermittedLayer[] = []): Promise<{ layers: UnmanagedLayer[]; method: "summary" | "solutions"; note?: string }> {
  const sols = await client.getAll<{ solutionid: string; uniquename: string; friendlyname: string; ismanaged: boolean }>("solutions?$select=solutionid,uniquename,friendlyname,ismanaged");
  const byId = new Map(sols.map((s) => [s.solutionid.toLowerCase(), s]));
  const def = sols.find((s) => s.uniquename === "Default");
  let layers: UnmanagedLayer[] = [];
  let method: "summary" | "solutions" = "summary";
  let note: string | undefined;
  try {
    if (!def) throw new Error("no Default solution");
    const rows = await client.getAll<Record<string, unknown>>(`msdyn_solutioncomponentsummaries?$filter=msdyn_solutionid eq ${def.solutionid} and msdyn_hasactivecustomization eq true`, 20000);
    layers = rows.map((r) => {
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
    });
  } catch (e) {
    // Fall back: components of the Active (unmanaged) solution that a managed solution also contains.
    method = "solutions";
    note = `Read from solution components (the component summary wasn't available: ${(e as Error).message.split("\n")[0]!.slice(0, 120)}). Names are looked up; any still shown as an ID are of a type Dataverse doesn't name.`;
    const active = sols.find((s) => s.uniquename === "Active");
    if (!active) return { layers: [], method, note: "There's no Active solution to compare with." };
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
  return { layers, method, note };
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
