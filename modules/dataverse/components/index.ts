/**
 * Flows, classic workflows, business rules and plug-in steps: which are on, and turning them on or
 * off as guarded changes (permission, reason, risk level, approval in production, audit per item).
 * Ported from the current console's components.ts.
 *
 * Risk: turning cloud flows, workflows or business rules on is low; turning them off is medium;
 * plug-in steps are medium either way (they run inside every save of their table).
 */
import { assertGuid, type Reader } from "../../../platform/connect/contract.js";
import type { ChangeKind, Risk } from "../../../platform/changes/changes.js";
import type { RouteHandler } from "../../../platform/http/server.js";
import { HttpError } from "../../../platform/http/server.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";
import { DATAVERSE, dataverseBase, dataverseReader } from "../../../connectors/dataverse/index.js";

const F = "components";

/** The components module's manifest. */
export const COMPONENTS_MANIFEST: ModuleManifest = {
  id: "components",
  version: "1.0.0",
  name: "Flows & plug-ins",
  dependsOn: [],
  permissions: [
    { id: "components.read", name: "See flows and plug-ins", description: "List flows, workflows, business rules and plug-in steps, and whether each is on." },
    { id: "components.change", name: "Turn flows and plug-ins on or off", description: "Turn them on or off, through the change route." }
  ],
  features: [{ id: F, name: "Flows & plug-ins", plan: "essentials", useCases: ["components"] }],
  routes: [
    { method: "GET", path: "/api/components/list", permission: "components.read", feature: F },
    { method: "POST", path: "/api/components/state", permission: "components.change", feature: F, changesClientSystem: true }
  ],
  pages: [{ route: "#/components", title: "Flows & plug-ins", group: "Dataverse & Power Platform", permission: "components.read", feature: F }],
  jobs: [],
  reports: [],
  mcpTools: [],
  useCases: ["components"]
};

/** The four kinds of component. */
export type ComponentKind = "flow" | "workflow" | "rule" | "plugin";
const KINDS: ComponentKind[] = ["flow", "workflow", "rule", "plugin"];

/** In words, for messages. */
export const KIND_WORDS: Record<ComponentKind, string> = { flow: "cloud flows", workflow: "classic workflows", rule: "business rules", plugin: "plug-in steps" };

/** One component and whether it's on. */
export interface ComponentItem {
  id: string;
  kind: ComponentKind;
  name: string;
  on: boolean;
  /** Table (or table, message, stage and mode for plug-in steps). */
  target: string;
  modifiedOn?: string;
  /** Built by the client's organisation, not shipped by Microsoft. */
  custom: boolean;
  solution?: string;
  managed?: boolean;
}

// workflow.category: 5 = cloud flow, 0 = classic workflow, 2 = business rule; type 1 = the definition row.
const CATEGORY: Record<Exclude<ComponentKind, "plugin">, number> = { flow: 5, workflow: 0, rule: 2 };
const STAGE: Record<number, string> = { 10: "Pre-validation", 20: "Pre-operation", 40: "Post-operation" };
const MICROSOFT = /^(microsoft|msdyn|mscrm|msft|dynamics)/i;

/** Which solutions belong to Microsoft or the platform, by solution id. */
async function solutionOwners(dv: Reader): Promise<Map<string, { name: string; microsoft: boolean }>> {
  const m = new Map<string, { name: string; microsoft: boolean }>();
  try {
    const rows = await dv.all<{ solutionid: string; friendlyname: string; uniquename: string; publisherid?: { uniquename?: string; customizationprefix?: string } | null }>(
      "solutions?$select=solutionid,friendlyname,uniquename&$expand=publisherid($select=uniquename,customizationprefix)"
    );
    for (const r of rows) {
      const pub = r.publisherid?.uniquename ?? "";
      const system = r.uniquename === "System" || MICROSOFT.test(pub) || MICROSOFT.test(r.publisherid?.customizationprefix ?? "");
      m.set(r.solutionid.toLowerCase(), { name: r.friendlyname, microsoft: system && r.uniquename !== "Active" && r.uniquename !== "Default" });
    }
  } catch {
    /* without the map everything counts as custom */
  }
  return m;
}

/** The components of one kind in an environment, with whether each is on. Microsoft's are left out unless asked for. Reads only. */
export async function listComponents(dv: Reader, kind: ComponentKind, includeSystem = false): Promise<ComponentItem[]> {
  const owners = await solutionOwners(dv);
  const owner = (id?: string) => (id ? owners.get(id.toLowerCase()) : undefined);
  let items: ComponentItem[];
  if (kind === "plugin") {
    const level = includeSystem ? "" : "customizationlevel eq 1 and ";
    const rows = await dv.all<{ sdkmessageprocessingstepid: string; name: string; statecode: number; stage: number; mode: number; modifiedon?: string; ismanaged?: boolean; solutionid?: string; customizationlevel?: number; sdkmessageid?: { name?: string } | null; sdkmessagefilterid?: { primaryobjecttypecode?: string } | null }>(
      "sdkmessageprocessingsteps?$select=sdkmessageprocessingstepid,name,statecode,stage,mode,modifiedon,ismanaged,solutionid,customizationlevel" +
        "&$expand=sdkmessageid($select=name),sdkmessagefilterid($select=primaryobjecttypecode)" +
        `&$filter=${level}ishidden/Value eq false&$orderby=name`
    );
    items = rows.map((r) => {
      const o = owner(r.solutionid);
      return {
        id: r.sdkmessageprocessingstepid,
        kind,
        name: r.name,
        on: r.statecode === 0,
        target: [r.sdkmessagefilterid?.primaryobjecttypecode || "any", r.sdkmessageid?.name ?? "", STAGE[r.stage] ?? `stage ${r.stage}`, r.mode === 1 ? "async" : "sync"].filter(Boolean).join(" · "),
        ...(r.modifiedon ? { modifiedOn: r.modifiedon } : {}),
        custom: r.customizationlevel !== 0 && !o?.microsoft,
        ...(o?.name ? { solution: o.name } : {}),
        ...(r.ismanaged !== undefined ? { managed: r.ismanaged } : {})
      };
    });
  } else {
    const rows = await dv.all<{ workflowid: string; name: string; statecode: number; primaryentity?: string; modifiedon?: string; ismanaged?: boolean; solutionid?: string }>(
      `workflows?$select=workflowid,name,statecode,primaryentity,modifiedon,ismanaged,solutionid&$filter=category eq ${CATEGORY[kind]} and type eq 1&$orderby=name`
    );
    items = rows.map((r) => {
      const o = owner(r.solutionid);
      return {
        id: r.workflowid,
        kind,
        name: r.name,
        on: r.statecode === 1,
        target: r.primaryentity && r.primaryentity !== "none" ? r.primaryentity : "—",
        ...(r.modifiedon ? { modifiedOn: r.modifiedon } : {}),
        custom: !o?.microsoft,
        ...(o?.name ? { solution: o.name } : {}),
        ...(r.ismanaged !== undefined ? { managed: r.ismanaged } : {})
      };
    });
  }
  return includeSystem ? items : items.filter((i) => i.custom);
}

/** The state and status pair that turns a component on or off. */
export function statePatch(kind: ComponentKind, on: boolean): { entitySet: string; body: { statecode: number; statuscode: number } } {
  if (kind === "plugin") return { entitySet: "sdkmessageprocessingsteps", body: on ? { statecode: 0, statuscode: 1 } : { statecode: 1, statuscode: 2 } };
  return { entitySet: "workflows", body: on ? { statecode: 1, statuscode: 2 } : { statecode: 0, statuscode: 1 } };
}

/** One item of a state change. */
export interface StateItem {
  id: string;
  name: string;
}

/** The risk of turning a kind of component on or off. */
export function stateRisk(kind: ComponentKind, on: boolean): Risk {
  if (kind === "plugin") return "medium";
  return on ? "low" : "medium";
}

/** The change kind for turning one kind of component on or off. */
export function stateChange(kind: ComponentKind, on: boolean): ChangeKind<StateItem> {
  return {
    id: `components.${kind}.${on ? "on" : "off"}`,
    name: `Turn ${KIND_WORDS[kind]} ${on ? "on" : "off"}`,
    risk: stateRisk(kind, on),
    permission: "components.change",
    describe: (i) => `${i.name} (${i.id})`
  };
}

const kindOf = (v: unknown): ComponentKind => {
  if (typeof v !== "string" || !KINDS.includes(v as ComponentKind)) throw new HttpError(400, `"kind" must be one of ${KINDS.join(", ")}.`);
  return v as ComponentKind;
};

/** The components module's route handlers. */
export const COMPONENTS_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/components/list": async (c) => {
    const env = await c.environment(c.query.get("environment"));
    if (env.kind !== "dataverse") throw new HttpError(400, "Flows and plug-ins are in Dataverse environments.");
    const kind = kindOf(c.query.get("kind") ?? "flow");
    const hub = await c.systems();
    return { kind, items: await listComponents(dataverseReader(env.address, hub.use(DATAVERSE)), kind, c.query.get("system") === "1") };
  },
  "POST /api/components/state": async (c) => {
    const b = (c.body ?? {}) as { environment?: string; kind?: unknown; on?: unknown; items?: unknown; reason?: string; approvalId?: string };
    const env = await c.environment(b.environment);
    if (env.kind !== "dataverse") throw new HttpError(400, "Flows and plug-ins are in Dataverse environments.");
    const kind = kindOf(b.kind);
    if (typeof b.on !== "boolean") throw new HttpError(400, '"on" must be true or false.');
    if (!Array.isArray(b.items)) throw new HttpError(400, '"items" must be a list.');
    const items: StateItem[] = b.items.map((i) => {
      const it = i as { id?: unknown; name?: unknown };
      if (typeof it.id !== "string" || !/^[0-9a-f-]{36}$/i.test(it.id)) throw new HttpError(400, "Each item needs its id.");
      return { id: it.id, name: typeof it.name === "string" ? it.name.slice(0, 200) : it.id };
    });
    const hub = await c.systems();
    const { entitySet, body } = statePatch(kind, b.on);
    const on = b.on;
    return c.change(stateChange(kind, on), { environmentId: env.id, items, ...(b.reason ? { reason: b.reason } : {}), ...(b.approvalId ? { approvalId: b.approvalId } : {}) }, async (item, _signal, ticket) => {
      await hub.writer(ticket, DATAVERSE, dataverseBase(env.address)).send("PATCH", `${entitySet}(${assertGuid(item.id)})`, body);
      return { before: { on: !on }, after: { on } };
    });
  }
};
