/**
 * Flows, classic workflows, business rules and plug-in steps: which are on, and turning them on or
 * off as guarded changes (permission, reason, risk level, approval in production, audit per item).
 * Ported from the current console's components.ts.
 *
 * Risk: turning cloud flows, workflows or business rules on is low; turning them off is medium;
 * plug-in steps are medium either way (they run inside every save of their table).
 */
import { assertGuid, type Reader } from "../../../platform/connect/contract.js";
import type { ChangeKind, ItemResult, Risk } from "../../../platform/changes/changes.js";
import type { ChangeRunner } from "../../../platform/changes/runners.js";
import type { Environment } from "../../../platform/directory/directory.js";
import type { OrgStore } from "../../../platform/storage/store.js";
import type { RouteCall, RouteHandler } from "../../../platform/http/server.js";
import { HttpError } from "../../../platform/http/server.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";
import type { TileWork } from "../../../platform/kernel/tiles.js";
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
    { method: "GET", path: "/api/components/all", permission: "components.read", feature: F },
    { method: "GET", path: "/api/components/bulk/plan", permission: "components.read", feature: F },
    { method: "GET", path: "/api/components/switched-off", permission: "components.read", feature: F },
    { method: "POST", path: "/api/components/state", permission: "components.change", feature: F, changesClientSystem: true },
    { method: "POST", path: "/api/components/bulk", permission: "components.change", feature: F, changesClientSystem: true }
  ],
  pages: [{ route: "#/components", title: "Flows & plug-ins", group: "Apps & automation", permission: "components.read", feature: F }],
  tiles: [{ id: "failures", name: "Failed flow runs", route: "#/components", permission: "components.read", feature: F }],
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
  /** Who owns it (flows, workflows, business rules). */
  owner?: string;
  /** The owner's account is turned off: the flow may stop working, or already has. */
  ownerDisabled?: boolean;
  /** Who changed it last. */
  modifiedBy?: string;
  /** Plug-in steps: whose account it runs as ("the calling user" when not set). */
  runsAs?: string;
  /** Failed runs in the last 7 days, when they could be read. */
  failures7d?: number;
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
    const rows = await dv.all<{ sdkmessageprocessingstepid: string; name: string; statecode: number; stage: number; mode: number; modifiedon?: string; ismanaged?: boolean; solutionid?: string; customizationlevel?: number; sdkmessageid?: { name?: string } | null; sdkmessagefilterid?: { primaryobjecttypecode?: string } | null; impersonatinguserid?: { fullname?: string } | null; modifiedby?: { fullname?: string } | null }>(
      "sdkmessageprocessingsteps?$select=sdkmessageprocessingstepid,name,statecode,stage,mode,modifiedon,ismanaged,solutionid,customizationlevel" +
        "&$expand=sdkmessageid($select=name),sdkmessagefilterid($select=primaryobjecttypecode),impersonatinguserid($select=fullname),modifiedby($select=fullname)" +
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
        ...(r.modifiedby?.fullname ? { modifiedBy: r.modifiedby.fullname } : {}),
        runsAs: r.impersonatinguserid?.fullname || "the calling user",
        custom: r.customizationlevel !== 0 && !o?.microsoft,
        ...(o?.name ? { solution: o.name } : {}),
        ...(r.ismanaged !== undefined ? { managed: r.ismanaged } : {})
      };
    });
  } else {
    const rows = await dv.all<{ workflowid: string; name: string; statecode: number; primaryentity?: string; modifiedon?: string; ismanaged?: boolean; solutionid?: string; owninguser?: { fullname?: string; isdisabled?: boolean } | null; owningteam?: { name?: string } | null; modifiedby?: { fullname?: string } | null }>(
      `workflows?$select=workflowid,name,statecode,primaryentity,modifiedon,ismanaged,solutionid&$expand=owninguser($select=fullname,isdisabled),owningteam($select=name),modifiedby($select=fullname)&$filter=category eq ${CATEGORY[kind]} and type eq 1&$orderby=name`
    );
    items = rows.map((r) => {
      const o = owner(r.solutionid);
      const valueFor = () => {
        if (r.owninguser?.fullname) return { owner: r.owninguser.fullname };
        if (r.owningteam?.name) return { owner: `${r.owningteam.name} (team)` };
        return {};
      };
      return {
        id: r.workflowid,
        kind,
        name: r.name,
        on: r.statecode === 1,
        target: r.primaryentity && r.primaryentity !== "none" ? r.primaryentity : "—",
        ...(r.modifiedon ? { modifiedOn: r.modifiedon } : {}),
        ...(r.modifiedby?.fullname ? { modifiedBy: r.modifiedby.fullname } : {}),
        ...valueFor(),
        ...(r.owninguser?.isdisabled ? { ownerDisabled: true } : {}),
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
const GUID = /^[0-9a-f-]{36}$/i;
const DAY = 86_400_000;

/** Failed runs in the last 7 days per component id, and why a source couldn't be read. Reads only. */
export async function recentFailures(dv: Reader, kind: ComponentKind, now = new Date()): Promise<{ counts: Record<string, number>; today?: Record<string, number>; note?: string }> {
  const since = new Date(now.getTime() - 7 * DAY).toISOString();
  const counts: Record<string, number> = {};
  const add = (id?: string | null) => {
    if (id) counts[id.toLowerCase()] = (counts[id.toLowerCase()] ?? 0) + 1;
  };
  try {
    if (kind === "flow") {
      // Cloud flow runs are kept in Dataverse's flowrun table.
      const runs = await dv.all<{ _workflow_value?: string | null; starttime?: string }>(
        `flowruns?$select=_workflow_value,starttime&$filter=status eq 'Failed' and starttime ge ${since}`, 5000);
      const today: Record<string, number> = {};
      const start = Date.parse(now.toISOString().slice(0, 10));
      for (const run of runs) {
        add(run._workflow_value);
        const id = run._workflow_value?.toLowerCase();
        if (id && Date.parse(run.starttime ?? "") >= start) today[id] = (today[id] ?? 0) + 1;
      }
      return { counts, today: runs.length < 5000 && runs.every((r) => Number.isFinite(Date.parse(r.starttime ?? ""))) ? today : undefined };
    } else if (kind === "plugin") {
      // Async plug-in steps leave failed system jobs; synchronous ones fail inside the save and leave none.
      for (const r of await dv.all<{ _owningextensionid_value?: string | null }>(`asyncoperations?$select=_owningextensionid_value&$filter=statuscode eq 31 and operationtype eq 1 and createdon ge ${since}`, 5000)) add(r._owningextensionid_value);
      return { counts, note: "Counts failed asynchronous steps only: synchronous steps fail inside the save and leave no system job." };
    } else if (kind === "workflow") {
      // A classic workflow's system jobs point at its activation, whose parent is the definition listed here.
      for (const r of await dv.all<{ workflowactivationid?: { _parentworkflowid_value?: string | null } | null }>(`asyncoperations?$select=asyncoperationid&$expand=workflowactivationid($select=_parentworkflowid_value)&$filter=statuscode eq 31 and operationtype eq 10 and createdon ge ${since}`, 5000)) add(r.workflowactivationid?._parentworkflowid_value);
    } else {
      return { counts, note: "Business rules run inside forms and saves, so they have no run history." };
    }
  } catch (e) {
    return { counts, note: `Failed runs couldn't be read: ${(e as Error).message}` };
  }
  return { counts };
}

/** One environment's components with their failures in the last 7 days. Reads only. */
async function componentsWithFailures(dv: Reader, kind: ComponentKind, includeSystem: boolean): Promise<{ items: ComponentItem[]; today?: number; note?: string }> {
  const [items, f] = await Promise.all([listComponents(dv, kind, includeSystem), recentFailures(dv, kind)]);
  const counted = kind !== "rule" && !f.note?.startsWith("Failed runs couldn't");
  const today = f.today && items.reduce((sum, item) => sum + (f.today![item.id.toLowerCase()] ?? 0), 0);
  return { today, items: counted ? items.map((i) => ({ ...i, failures7d: f.counts[i.id.toLowerCase()] ?? 0 })) : items, ...(f.note ? { note: f.note } : {}) };
}

// ---- a whole environment at once: everything off, everything on, or back on what was turned off

/** The kinds "turn everything off" covers, in the order they're turned off (plug-ins first: they react to saves). */
export const BULK_KINDS: ComponentKind[] = ["plugin", "workflow", "rule", "flow"];

/** One item in a whole-environment change. */
export interface BulkItem {
  kind: ComponentKind;
  id: string;
  name: string;
}

/** What "turn everything off" turned off, kept per environment so "turn back on" restores exactly those. */
export interface SwitchOff {
  id: string;
  at: string;
  environmentId: string;
  by: string;
  reason?: string;
  items: BulkItem[];
  restoredAt?: string;
  restoredBy?: string;
}

/** The three whole-environment modes. */
export type BulkMode = "off" | "on" | "restore";
const MODES: BulkMode[] = ["off", "on", "restore"];
const switchOffs = (env: Pick<Environment, "clientId" | "id">) => `client/${env.clientId}/components-switchoff/${env.id}`;

/** The switch-offs in an environment, newest first. */
export async function switchOffHistory(store: OrgStore, env: Pick<Environment, "clientId" | "id">): Promise<SwitchOff[]> {
  return (await store.listRecords<SwitchOff>(switchOffs(env), 50)).map((r) => r.data).sort((a, b) => b.at.localeCompare(a.at));
}

/** The latest switch-off not yet turned back on. */
export async function lastSwitchOff(store: OrgStore, env: Pick<Environment, "clientId" | "id">): Promise<SwitchOff | undefined> {
  return (await switchOffHistory(store, env)).find((h) => !h.restoredAt);
}

/** A whole-environment change: always needs approval (answers C and D), with its own item limit. */
export function bulkChange(mode: BulkMode): ChangeKind<BulkItem> {
  const nameValue = () => {
    if (mode === "off") return "Turn everything off";
    if (mode === "on") return "Turn everything on";
    return "Turn back on what was turned off";
  };
  return {
    id: `components.bulk.${mode}`,
    name: nameValue(),
    risk: "medium",
    alwaysApproval: true,
    alwaysReason: true,
    maxItems: 2000,
    permission: "components.change",
    describe: (i) => `${KIND_WORDS[i.kind].replace(/s$/, "")}: ${i.name} (${i.id})`
  };
}

/** What a whole-environment change would do now. Reads only. */
export async function bulkPlan(dv: Reader, store: OrgStore, env: Pick<Environment, "clientId" | "id">, mode: BulkMode): Promise<{ mode: BulkMode; items: BulkItem[]; last?: SwitchOff; alreadyOn?: number; gone?: number }> {
  if (mode !== "restore") {
    const on = mode === "on";
    const items: BulkItem[] = [];
    for (const kind of BULK_KINDS) for (const c of await listComponents(dv, kind)) if (c.on !== on) items.push({ kind, id: c.id, name: c.name });
    return { mode, items };
  }
  const last = await lastSwitchOff(store, env);
  if (!last) return { mode, items: [], alreadyOn: 0, gone: 0 };
  const now = new Map<string, boolean>();
  for (const kind of new Set(last.items.map((i) => i.kind))) for (const c of await listComponents(dv, kind, true)) now.set(`${kind}:${c.id.toLowerCase()}`, c.on);
  const items: BulkItem[] = [];
  let alreadyOn = 0;
  let gone = 0;
  for (const i of last.items) {
    const st = now.get(`${i.kind}:${i.id.toLowerCase()}`);
    if (st === undefined) gone++;
    else if (st) alreadyOn++;
    else items.push(i);
  }
  return { mode, items, last, alreadyOn, gone };
}

/** The writer for one component: one PATCH of its state, through the change ticket. */
function stateWriter(hub: Awaited<ReturnType<RouteCall["systems"]>>, env: Environment, on: boolean) {
  return async (item: { id: string; kind?: ComponentKind }, kind: ComponentKind, ticket: Parameters<Awaited<ReturnType<RouteCall["systems"]>>["writer"]>[0]) => {
    const { entitySet, body } = statePatch(item.kind ?? kind, on);
    await hub.writer(ticket, DATAVERSE, dataverseBase(env.address)).send("PATCH", `${entitySet}(${assertGuid(item.id)})`, body);
    return { before: { on: !on }, after: { on } };
  };
}

/**
 * Rebuilds a whole-environment change from its stored items when it's carried out: only items that
 * still exist are changed, in a safe order, and a restore only ever turns on what the saved
 * switch-off turned off. Afterwards the switch-off is saved, or marked turned back on.
 */
async function replayBulk(call: { ctx: { principal: { id: string; name?: string } }; store: OrgStore; environment: Environment; reason?: string; systems: RouteCall["systems"] }, mode: BulkMode, stored: BulkItem[]) {
  const reason = call.reason;
  const env = call.environment;
  const hub = await call.systems();
  const dv = dataverseReader(env.address, hub.use(DATAVERSE));
  const snapshot = mode === "restore" ? await lastSwitchOff(call.store, env) : undefined;
  if (mode === "restore") {
    if (!snapshot) throw new HttpError(409, "There's no saved switch-off to turn back on.");
    const allowed = new Set(snapshot.items.map((i) => `${i.kind}:${i.id.toLowerCase()}`));
    if (stored.some((i) => !allowed.has(`${i.kind}:${i.id.toLowerCase()}`))) throw new HttpError(409, "This list has items the saved switch-off didn't turn off.");
  }
  const on = mode !== "off";
  // Only what still needs changing: something already in the wanted state is left alone, so a later
  // "turn back on" can't turn on what someone had already turned off by hand.
  const known = new Map<string, BulkItem>();
  for (const kind of new Set(stored.map((i) => i.kind))) for (const c of await listComponents(dv, kind, true)) if (c.on !== on) known.set(`${kind}:${c.id.toLowerCase()}`, { kind, id: c.id, name: c.name });
  const order: ComponentKind[] = on ? ["flow", "rule", "workflow", "plugin"] : BULK_KINDS;
  const items = order.flatMap((k) => stored.filter((i) => i.kind === k).map((i) => known.get(`${k}:${i.id.toLowerCase()}`)).filter((i): i is BulkItem => !!i));
  if (!items.length) throw new HttpError(409, on ? "Everything in this list is already on." : "Everything in this list is already off.");
  const write = stateWriter(hub, env, on);
  const kind = bulkChange(mode);
  return {
    kind: kind as ChangeKind<unknown>,
    items: items as unknown[],
    writer: (item: unknown, _signal: AbortSignal, ticket: Parameters<typeof write>[2]) => write(item as BulkItem, (item as BulkItem).kind, ticket),
    after: async (results: ItemResult[]) => {
      const by = call.ctx.principal.name ?? call.ctx.principal.id;
      const at = new Date().toISOString();
      if (mode === "off") {
        const done = items.filter((i) => results.some((r) => r.ok && r.item === kind.describe(i)));
        if (!done.length) return;
        const rec: SwitchOff = { id: `${String(9_999_999_999_999 - Date.parse(at)).padStart(13, "0")}-${env.id}`, at, environmentId: env.id, by, ...(reason ? { reason } : {}), items: done };
        await call.store.putRecord(switchOffs(env), rec.id, rec);
      } else if (mode === "restore" && snapshot && results.every((r) => r.ok)) {
        const left = await bulkPlan(dv, call.store, env, "restore");
        if (!left.items.length) await call.store.putRecord(switchOffs(env), snapshot.id, { ...snapshot, restoredAt: at, restoredBy: by });
      }
    }
  };
}

/** Carries out an approved Flows & plug-ins change, by its kind id (see platform/changes/runners.ts). */
export const COMPONENTS_RUNNER: ChangeRunner = async (call, kindId, items) => {
  const m = /^components\.(?:(bulk)\.(off|on|restore)|(flow|workflow|rule|plugin)\.(on|off))$/.exec(kindId);
  if (!m) throw new HttpError(400, `Unknown change: ${kindId}.`);
  if (m[1]) return replayBulk(call, m[2] as BulkMode, items as BulkItem[]);
  const kind = m[3] as ComponentKind;
  const on = m[4] === "on";
  const hub = await call.systems();
  const write = stateWriter(hub, call.environment, on);
  return { kind: stateChange(kind, on) as ChangeKind<unknown>, items, writer: (item, _signal, ticket) => write(item as StateItem, kind, ticket) };
};

const parseItems = (v: unknown): StateItem[] => {
  if (!Array.isArray(v)) throw new HttpError(400, '"items" must be a list.');
  return v.map((i) => {
    const it = i as { id?: unknown; name?: unknown };
    if (typeof it.id !== "string" || !GUID.test(it.id)) throw new HttpError(400, "Each item needs its id.");
    return { id: it.id, name: typeof it.name === "string" ? it.name.slice(0, 200) : it.id };
  });
};

const dataverseEnv = async (c: RouteCall, id: string | null | undefined) => {
  const env = await c.environment(id);
  if (env.kind !== "dataverse") throw new HttpError(400, "Flows and plug-ins are in Dataverse environments.");
  return env;
};

/** The components module's route handlers. */
export const COMPONENTS_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/components/list": async (c) => {
    const env = await dataverseEnv(c, c.query.get("environment"));
    const kind = kindOf(c.query.get("kind") ?? "flow");
    const hub = await c.systems();
    return { kind, items: await listComponents(dataverseReader(env.address, hub.use(DATAVERSE)), kind, c.query.get("system") === "1") };
  },
  // Every Dataverse environment side by side; one that can't be read shows its error and the rest still show.
  "GET /api/components/all": async (c) => {
    const kind = kindOf(c.query.get("kind") ?? "flow");
    const system = c.query.get("system") === "1";
    if (!c.ctx.clientId) throw new HttpError(400, "Choose a client first.");
    const envs = (await c.directory.environments(c.ctx.clientId)).filter((e) => e.kind === "dataverse");
    const hub = await c.systems();
    const results: Record<string, ComponentItem[]> = {};
    const errors: Record<string, string> = {};
    const today: Record<string, number> = {};
    const notes: Record<string, string> = {};
    await Promise.all(
      envs.map(async (e) => {
        try {
          const r = await componentsWithFailures(dataverseReader(e.address, hub.use(DATAVERSE)), kind, system);
          results[e.id] = r.items;
          if (r.today !== undefined) today[e.id] = r.today;
          if (r.note) notes[e.id] = r.note;
        } catch (err) {
          errors[e.id] = (err as Error).message;
        }
      })
    );
    // Home uses the last standard cloud-flow view. Never store component names or raw failures here.
    if (kind === "flow" && !system) {
      const counts = Object.fromEntries(envs.map(({ id }) => {
        const items = results[id];
        const count = !items || notes[id] ? null : items.reduce((n, item) => n + (item.failures7d ?? 0), 0);
        return [id, count];
      }));
      await c.store.putRecord(`client/${c.ctx.clientId}`, "flow-failures", { at: new Date().toISOString(), counts, today });
    }
    return { kind, environments: envs.map((e) => ({ id: e.id, name: e.name, production: e.production, ...(e.reasonRequired ? { reasonRequired: true } : {}) })), results, errors, notes };
  },
  /**
   * Turns components on or off. `changes` lists each environment's items: one environment follows
   * the usual rules (approval in production, or by risk level); two or more always become one
   * request that waits for approval. The single-environment shape (`environment`, `items`) still works.
   */
  "POST /api/components/state": async (c) => {
    const b = (c.body ?? {}) as { environment?: string; kind?: unknown; on?: unknown; items?: unknown; changes?: unknown; reason?: string };
    const kind = kindOf(b.kind);
    if (typeof b.on !== "boolean") throw new HttpError(400, '"on" must be true or false.');
    const on = b.on;
    const list = Array.isArray(b.changes) ? (b.changes as { environment?: string; items?: unknown }[]) : [{ environment: b.environment, items: b.items }];
    if (!list.length || list.length > 50) throw new HttpError(400, '"changes" must list 1 to 50 environments.');
    const changes = await Promise.all(list.map(async (x) => ({ env: await dataverseEnv(c, x.environment), items: parseItems(x.items) })));
    const reason = b.reason ? { reason: b.reason } : {};
    if (changes.length > 1) return c.batch(stateChange(kind, on), { changes: changes.map((x) => ({ environmentId: x.env.id, items: x.items })), ...reason });
    const { env, items } = changes[0]!;
    const write = stateWriter(await c.systems(), env, on);
    return c.change(stateChange(kind, on), { environmentId: env.id, items, ...reason }, (item, _signal, ticket) => write(item, kind, ticket));
  },
  "GET /api/components/bulk/plan": async (c) => {
    const env = await dataverseEnv(c, c.query.get("environment"));
    const mode = c.query.get("mode") as BulkMode;
    if (!MODES.includes(mode)) throw new HttpError(400, '"mode" must be off, on or restore.');
    return bulkPlan(dataverseReader(env.address, (await c.systems()).use(DATAVERSE)), c.store, env, mode);
  },
  "GET /api/components/switched-off": async (c) => {
    if (!c.ctx.clientId) throw new HttpError(400, "Choose a client first.");
    const envs = (await c.directory.environments(c.ctx.clientId)).filter((e) => e.kind === "dataverse");
    return Object.fromEntries(await Promise.all(envs.map(async (e) => [e.id, (await lastSwitchOff(c.store, e)) ?? null] as const)));
  },
  // A whole environment at once always waits for approval; it's carried out when approved.
  "POST /api/components/bulk": async (c) => {
    const b = (c.body ?? {}) as { environment?: string; mode?: unknown; reason?: string };
    const env = await dataverseEnv(c, b.environment);
    const mode = b.mode as BulkMode;
    if (!MODES.includes(mode)) throw new HttpError(400, '"mode" must be off, on or restore.');
    const plan = await bulkPlan(dataverseReader(env.address, (await c.systems()).use(DATAVERSE)), c.store, env, mode);
    if (!plan.items.length) throw new HttpError(400, mode === "restore" ? "There's nothing to turn back on." : `Everything is already ${mode}.`);
    return c.batch(bulkChange(mode), { changes: [{ environmentId: env.id, items: plan.items }], ...(b.reason ? { reason: b.reason } : {}) });
  }
};

/** The overview tile: failed cloud flow runs in the last seven days, from the last read kept. */
export const COMPONENTS_TILES: Record<string, TileWork> = {
  failures: async ({ ctx, store, environments, now }) => {
    const snap = await store.getRecord<{ at: string; counts: Record<string, number | null>; today?: Record<string, number> }>(`client/${ctx.clientId}`, "flow-failures");
    if (!snap) return undefined;
    const envs = environments.filter((e) => e.kind === "dataverse" && snap.counts[e.id] != null);
    const total = envs.reduce((n, e) => n + (snap.counts[e.id] ?? 0), 0);
    const today = snap.at.slice(0, 10) === now.toISOString().slice(0, 10) ? envs.reduce((n, e) => n + (snap.today?.[e.id] ?? 0), 0) : undefined;
    return {
      value: total,
      sub: `Last 7 days${today !== undefined ? (", " + today + " today") : ""}. Read ${snap.at.slice(0, 16).replace("T", " ")}.`,
      tone: total ? "bad" : "good",
      parts: envs.map((e) => ({ name: e.name, v: snap.counts[e.id] ?? 0, tone: "bad" as const })),
      partsLabel: "Failed flow runs by environment, last 7 days"
    };
  }
};
