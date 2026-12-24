/**
 * Connection handover (function 6): moves one person's cloud flows onto another account's
 * connections, for when someone leaves or hands their work over (usually to a service account).
 *
 * - Solution flows use connection references, so each reference that points at a connection the
 *   person made is pointed at the other account's connection for the same connector.
 * - Flows outside solutions name their connections in their definition (clientdata), so each is
 *   turned off, has the connection names swapped, and is turned back on.
 * - Optionally the other account also becomes the flows' owner.
 *
 * Planning reads only (Dataverse and the Power Apps admin API). The handover itself, and undoing
 * it, go through the change route: a reason every time, approval in production, one audit entry per
 * item. What each item was before is kept in the console's own storage so it can be undone.
 * Ported from the current console's connectionhandover.ts.
 */
import { randomBytes } from "node:crypto";
import { can } from "../../../platform/identity/permissions.js";
import { assertGuid, ConnectorError, odataValue, type Reader } from "../../../platform/connect/contract.js";
import type { ConnectorHub } from "../../../platform/connect/hub.js";
import type { ChangeKind, ItemResult } from "../../../platform/changes/changes.js";
import type { ChangeRunner } from "../../../platform/changes/runners.js";
import type { ChangeTicket } from "../../../platform/changes/writer.js";
import type { Environment } from "../../../platform/directory/directory.js";
import { buildXlsx, type XCell } from "../../../platform/documents/xlsx.js";
import type { RouteCall, RouteHandler } from "../../../platform/http/server.js";
import { HttpError } from "../../../platform/http/server.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";
import type { OrgStore } from "../../../platform/storage/store.js";
import { DATAVERSE, dataverseBase, dataverseReader } from "../../../connectors/dataverse/index.js";
import { connectionsReader, POWER_AUTOMATE } from "../../../connectors/power-automate/index.js";
import { powerPlatformId } from "../capacity/index.js";
import { flowEntries } from "../variables/index.js";

const F = "handover";
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** The connection handover module's manifest. */
export const HANDOVER_MANIFEST: ModuleManifest = {
  id: "handover",
  version: "1.0.0",
  name: "Connection handover",
  dependsOn: [],
  permissions: [
    { id: "handover.read", name: "Plan a connection handover", description: "See what moving one person's flows onto another account's connections would change." },
    { id: "handover.change", name: "Hand flows over", description: "Move flows onto another account's connections, and undo it, through the change route." }
  ],
  features: [{ id: F, name: "Connection handover", plan: "essentials", useCases: ["handover"] }],
  routes: [
    { method: "GET", path: "/api/handover/list", permission: "handover.read", feature: F },
    { method: "GET", path: "/api/handover/record", permission: "handover.read", feature: F },
    { method: "POST", path: "/api/handover/plan", permission: "handover.read", feature: F, changesClientSystem: false },
    { method: "POST", path: "/api/handover/apply", permission: "handover.change", feature: F, changesClientSystem: true },
    { method: "POST", path: "/api/handover/undo", permission: "handover.change", feature: F, changesClientSystem: true }
  ],
  pages: [{ route: "#/handover", title: "Connection handover", group: "Apps & automation", permission: "handover.read", feature: F }],
  jobs: [],
  reports: [{ id: "handover.record", name: "Connection handover record", audience: "both", formats: ["xlsx"], feature: F, description: "What was handed over from one owner to another, kept as a record. Made on the page after a handover.", page: "#/handover" }],
  mcpTools: [],
  useCases: ["handover"]
};

/** Cloud flows read at most. */
export const MAX_FLOWS = 2000;

/** A connection in the environment: which connector, who made it, and whether it works. */
export interface PowerConnection {
  name: string;
  connector: string;
  connectorName: string;
  displayName: string;
  createdById?: string;
  createdByEmail?: string;
  createdAt?: string;
  connected: boolean;
}

/** A person in the environment, as the handover needs them. */
export interface HandoverPerson {
  id: string;
  name: string;
  login: string;
  email?: string;
  /** Their Entra object id, which connections record as their creator. Never sent to the page. */
  aadId?: string;
  /** An application user (a service principal). Its login is then its app (client) id. */
  app?: true;
}

/** The short name of a connector from its id, e.g. shared_office365. */
export const connectorName = (id: string) => id.split("/").pop() ?? id;

/** One connection from the admin API, in the shape above. Pure. */
export function toConnection(raw: Record<string, unknown>): PowerConnection {
  const p = (raw.properties ?? {}) as Record<string, unknown>;
  const by = (p.createdBy ?? {}) as Record<string, string | undefined>;
  const connector = String(p.apiId ?? "");
  const statuses = (Array.isArray(p.statuses) ? p.statuses : []) as { status?: string }[];
  const email = (by.userPrincipalName ?? by.email)?.toLowerCase();
  return {
    name: String(raw.name ?? ""),
    connector,
    connectorName: connectorName(connector),
    displayName: String(p.displayName ?? raw.name ?? ""),
    ...(by.id ? { createdById: by.id.toLowerCase() } : {}),
    ...(email ? { createdByEmail: email } : {}),
    ...(typeof p.createdTime === "string" ? { createdAt: p.createdTime } : {}),
    connected: statuses.length === 0 || statuses.every((s) => s.status === "Connected")
  };
}

/** Whether a connection was made by this person (by Entra object id, or sign-in name). Pure. */
export function madeBy(c: PowerConnection, p: HandoverPerson): boolean {
  if (c.createdById && p.aadId && c.createdById === p.aadId.toLowerCase()) return true;
  const names = [p.login, p.email].filter(Boolean).map((x) => x!.toLowerCase());
  return !!c.createdByEmail && names.includes(c.createdByEmail);
}

/** Every connection in the environment, from the Power Apps admin API. GET only. */
async function listConnections(r: Reader): Promise<PowerConnection[]> {
  try {
    return (await r.all<Record<string, unknown>>("connections?api-version=2016-11-01", 5000)).map(toConnection);
  } catch (e) {
    if (e instanceof ConnectorError && (e.kind === "permission" || e.kind === "sign-in"))
      throw new HttpError(403, "Power Platform didn't allow reading the environment's connections. It needs the Power Platform administrator role, or Environment Admin for this environment.");
    throw e;
  }
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const USER_SELECT = "systemuserid,fullname,domainname,internalemailaddress,azureactivedirectoryobjectid,applicationid";

/**
 * A person in the environment by sign-in name, or a service principal (application user) by its app
 * (client) id or its name. Reads only.
 */
async function findPerson(dv: Reader, login: string, envName: string): Promise<HandoverPerson> {
  const want = login.trim();
  if (!want || want.length > 320) throw new HttpError(400, "Give the person's sign-in name (for example sam@example.com), or a service principal's app (client) id.");
  const find = async (filter: string, top = 1) =>
    (await dv.get<{ value: Record<string, unknown>[] }>(`systemusers?$select=${USER_SELECT}&$filter=${filter}&$top=${top}`)).value ?? [];
  let rows = GUID.test(want)
    ? await find(`applicationid eq ${want.toLowerCase()}`)
    : await find(`domainname eq ${odataValue(want)}`);
  if (!rows.length && !GUID.test(want)) {
    rows = await find(`fullname eq ${odataValue(want)} and applicationid ne null`, 2);
    if (rows.length > 1) throw new HttpError(400, `Several application users are called ${want} in ${envName}. Give the app (client) id instead.`);
  }
  const u = rows[0];
  if (!u) throw new HttpError(400, `There's no user or application user ${want} in ${envName}.`);
  const appId = typeof u.applicationid === "string" && u.applicationid ? u.applicationid.toLowerCase() : undefined;
  return {
    id: String(u.systemuserid).toLowerCase(),
    name: String(u.fullname ?? want),
    login: appId ?? String(u.domainname ?? want),
    ...(typeof u.internalemailaddress === "string" ? { email: u.internalemailaddress } : {}),
    ...(typeof u.azureactivedirectoryobjectid === "string" ? { aadId: u.azureactivedirectoryobjectid.toLowerCase() } : {}),
    ...(appId ? { app: true as const } : {})
  };
}

/** A cloud flow, with the connections its definition names. */
interface FlowRecord {
  id: string;
  name: string;
  on: boolean;
  ownerId?: string;
  clientdata: string;
  entries: ReturnType<typeof flowEntries>;
}

/** Every cloud flow in the environment. Reads only. */
async function listFlows(dv: Reader): Promise<FlowRecord[]> {
  const rows = await dv.all<Record<string, unknown>>("workflows?$select=workflowid,name,statecode,clientdata,_ownerid_value&$filter=category eq 5", MAX_FLOWS);
  return rows.map((r) => {
    const clientdata = String(r.clientdata ?? "");
    return { id: String(r.workflowid).toLowerCase(), name: String(r.name ?? ""), on: Number(r.statecode) === 1, ...(typeof r._ownerid_value === "string" ? { ownerId: r._ownerid_value.toLowerCase() } : {}), clientdata, entries: flowEntries(clientdata) };
  });
}

/** Connection references with the connection each points at. Reads only. */
async function listReferences(dv: Reader): Promise<{ id: string; logicalName: string; displayName: string; connector: string; connectionId?: string }[]> {
  const rows = await dv.all<Record<string, unknown>>("connectionreferences?$select=connectionreferenceid,connectionreferencelogicalname,connectionreferencedisplayname,connectorid,connectionid");
  return rows.map((r) => ({
    id: String(r.connectionreferenceid).toLowerCase(),
    logicalName: String(r.connectionreferencelogicalname ?? ""),
    displayName: String(r.connectionreferencedisplayname || r.connectionreferencelogicalname || ""),
    connector: String(r.connectorid ?? ""),
    ...(typeof r.connectionid === "string" && r.connectionid ? { connectionId: r.connectionid } : {})
  }));
}

/**
 * The flow's definition with each named connection swapped (old name to new name). Pure. Only
 * flows outside solutions name connections directly; connection references are left alone.
 */
export function swapConnections(clientdata: string, swaps: Map<string, string>): string {
  const def = JSON.parse(clientdata) as { properties?: { connectionReferences?: Record<string, Record<string, unknown>> } };
  for (const v of Object.values(def.properties?.connectionReferences ?? {})) {
    const connection = v.connection as Record<string, unknown> | undefined;
    if (typeof v.connectionName === "string" && swaps.has(v.connectionName)) v.connectionName = swaps.get(v.connectionName);
    if (connection && typeof connection.name === "string" && swaps.has(connection.name)) connection.name = swaps.get(connection.name);
  }
  return JSON.stringify(def);
}

/** A connection as the page sees it. */
type ConnView = Pick<PowerConnection, "name" | "displayName" | "connected" | "createdAt">;
const connView = (c: PowerConnection): ConnView => ({ name: c.name, displayName: c.displayName, connected: c.connected, ...(c.createdAt ? { createdAt: c.createdAt } : {}) });

/** What a handover would do. The people are shown without their Entra ids. */
export interface HandoverPlan {
  environment: { id: string; name: string; production: boolean; reasonRequired?: boolean };
  from: { id: string; name: string; login: string };
  to: { id: string; name: string; login: string; app?: true };
  connectors: { connector: string; connectorName: string; from: ConnView[]; to?: ConnView; choices: ConnView[] }[];
  references: { id: string; logicalName: string; displayName: string; connector: string; from: string; to?: string; flows: { id: string; name: string }[] }[];
  flows: { id: string; name: string; on: boolean; swaps: { key: string; connector: string; from: string; to?: string }[] }[];
  /** Flows that use a reference being changed (turned off and on again, if chosen). */
  referenceFlows: { id: string; name: string; on: boolean }[];
  /** Flows the person handing over owns: their owner changes too, if chosen. */
  owned: { id: string; name: string; on: boolean }[];
  /** Connectors the other account has no working connection for: their items are skipped. */
  missing: string[];
  /** More flows than MAX_FLOWS: some may be missing. */
  capped?: boolean;
}

/** The other account's connection to use for a connector: the one chosen, or its newest working one. Pure. */
export function pickTo(choices: PowerConnection[], chosen: string | undefined): PowerConnection | undefined {
  const working = choices.filter((c) => c.connected);
  const picked = chosen ? working.find((c) => c.name === chosen) : undefined;
  return picked ?? [...working].sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""))[0];
}

/**
 * Works out a handover from what was read. Pure: the people, every connection, every connection
 * reference and every flow in, the plan out.
 */
export function buildPlan(
  env: Environment,
  from: HandoverPerson,
  to: HandoverPerson,
  conns: PowerConnection[],
  refs: Awaited<ReturnType<typeof listReferences>>,
  flows: FlowRecord[],
  use: Record<string, string> = {}
): HandoverPlan {
  const theirs = conns.filter((c) => madeBy(c, from));
  const connectorIds = [...new Set(theirs.map((c) => c.connector))].sort((a, b) => connectorName(a).localeCompare(connectorName(b)));
  const connectors = connectorIds.map((connector) => {
    const options = conns.filter((c) => c.connector === connector && madeBy(c, to));
    const chosen = pickTo(options, use[connector]);
    return { connector, connectorName: connectorName(connector), from: theirs.filter((c) => c.connector === connector).map(connView), ...(chosen ? { to: connView(chosen) } : {}), choices: options.map(connView) };
  });
  const swapTo = new Map<string, string | undefined>();
  for (const c of connectors) for (const f of c.from) swapTo.set(f.name, c.to?.name);
  const references: HandoverPlan["references"] = [];
  for (const r of refs) {
    if (!r.connectionId || !swapTo.has(r.connectionId)) continue;
    const logical = r.logicalName.toLowerCase();
    const using = flows.filter((f) => f.entries.some((e) => e.referenceLogicalName === logical)).map((f) => ({ id: f.id, name: f.name }));
    const target = swapTo.get(r.connectionId);
    references.push({ id: r.id, logicalName: r.logicalName, displayName: r.displayName, connector: connectorName(r.connector), from: r.connectionId, ...(target ? { to: target } : {}), flows: using });
  }
  const byName = new Map(conns.map((c) => [c.name, c]));
  const flowChanges: HandoverPlan["flows"] = [];
  for (const f of flows) {
    const swaps = f.entries
      .filter((e) => e.connectionName && swapTo.has(e.connectionName))
      .map((e) => {
        const target = swapTo.get(e.connectionName!);
        return { key: e.key, connector: byName.get(e.connectionName!)?.connectorName ?? e.key, from: e.connectionName!, ...(target ? { to: target } : {}) };
      });
    if (swaps.length) flowChanges.push({ id: f.id, name: f.name, on: f.on, swaps });
  }
  const usingRefs = new Set(references.flatMap((r) => r.flows.map((f) => f.id)));
  return {
    environment: { id: env.id, name: env.name, production: env.production, ...(env.reasonRequired ? { reasonRequired: true } : {}) },
    from: { id: from.id, name: from.name, login: from.login },
    to: { id: to.id, name: to.name, login: to.login, ...(to.app ? { app: true as const } : {}) },
    connectors,
    references,
    flows: flowChanges,
    referenceFlows: flows.filter((f) => usingRefs.has(f.id)).map((f) => ({ id: f.id, name: f.name, on: f.on })),
    owned: flows.filter((f) => f.ownerId === from.id).map((f) => ({ id: f.id, name: f.name, on: f.on })),
    missing: connectors.filter((c) => !c.to).map((c) => c.connectorName),
    ...(flows.length >= MAX_FLOWS ? { capped: true } : {})
  };
}

/** Reads everything a plan needs and works it out. GET only, to Dataverse and the Power Apps admin API. */
async function planFor(hub: ConnectorHub, env: Environment, who: { from: string; to: string }, use: Record<string, string>): Promise<HandoverPlan> {
  const dv = dataverseReader(env.address, hub.use(DATAVERSE));
  const [from, to] = await Promise.all([findPerson(dv, who.from, env.name), findPerson(dv, who.to, env.name)]);
  if (from.id === to.id) throw new HttpError(400, "Choose two different people: the one handing over and the one taking over.");
  const ppId = await powerPlatformId(dv);
  if (!ppId) throw new HttpError(400, `Couldn't find ${env.name}'s Power Platform environment id.`);
  const [conns, refs, flows] = await Promise.all([listConnections(connectionsReader(ppId, hub.use(POWER_AUTOMATE))), listReferences(dv), listFlows(dv)]);
  return buildPlan(env, from, to, conns, refs, flows, use);
}

// ------------------------------------------------------------------ the changes

/** One step of a handover. Every item carries the handover it belongs to, so it can be undone. */
export type HandoverItem =
  | { type: "reference"; handover: string; from: string; to: string; id: string; name: string; connector: string; connection: string }
  | { type: "flow"; handover: string; from: string; to: string; id: string; name: string; swaps: [string, string][]; restart: boolean; ownerId?: string };

/** One step of undoing a handover. */
export interface UndoItem {
  type: "reference" | "flow";
  handover: string;
  id: string;
  name: string;
}

/** Handing flows over: medium risk (approval in production), always with a reason. */
export const HANDOVER_APPLY: ChangeKind<HandoverItem> = {
  id: "handover.apply",
  name: "Connection handover",
  risk: "medium",
  permission: "handover.change",
  alwaysReason: true,
  maxItems: 500,
  describe: (i) =>
    i.type === "reference"
      ? `Connection reference ${i.name}: point at ${i.to}'s ${i.connector} connection`
      : `Flow ${i.name}: ${[(() => {
        if (i.swaps.length) return "use " + i.to + "'s connections";
        if (i.restart) return "turn off and on for the new connection";
        return "";
      })(), i.ownerId ? ("owner becomes " + i.to) : ""].filter(Boolean).join("; ") || "no change"}`
};

/** Undoing a handover: the same rules. */
export const HANDOVER_UNDO: ChangeKind<UndoItem> = {
  id: "handover.undo",
  name: "Undo a connection handover",
  risk: "medium",
  permission: "handover.change",
  alwaysReason: true,
  maxItems: 500,
  describe: (i) => `${i.type === "reference" ? "Connection reference" : "Flow"} ${i.name}: put back as it was`
};

/** One step as it was before the handover, kept for undo. */
export interface SnapshotEntry {
  type: "reference" | "flow";
  id: string;
  name: string;
  connector?: string;
  /** References: the connection before and after. */
  before?: string;
  after?: string;
  /** Flows: on or off, and the owner, before. */
  on?: boolean;
  ownerId?: string;
  /** Flows outside solutions: the definition before. */
  clientdata?: string;
  ok: boolean;
  error?: string;
}

/** One handover: who, when, why, and everything as it was before. */
export interface HandoverSnapshot {
  id: string;
  environmentId: string;
  environmentName: string;
  at: string;
  actor: string;
  reason: string;
  from: string;
  to: string;
  owner: boolean;
  entries: SnapshotEntry[];
  undoneAt?: string;
}

/** Where an environment's handovers are kept in the console's own storage. */
export const handoverCollection = (env: Pick<Environment, "clientId" | "id">) => `client/${env.clientId}/handover/${env.id}`;

/** The handovers made in an environment, newest first. Reads the console's storage only. */
export async function listHandovers(store: OrgStore, env: Pick<Environment, "clientId" | "id">, limit = 50): Promise<HandoverSnapshot[]> {
  return (await store.listRecords<HandoverSnapshot>(handoverCollection(env), 500))
    .map((r) => r.data)
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, limit);
}

const firstLine = (e: unknown) => (e as Error).message.split("\n")[0]!;
const FLOW_ON = { statecode: 1, statuscode: 2 };
const FLOW_OFF = { statecode: 0, statuscode: 1 };

/** Saves one step's before-state into its handover's record, making the record on the first step. */
async function keep(store: OrgStore, env: Environment, head: Omit<HandoverSnapshot, "entries" | "environmentId" | "environmentName" | "at">, entry: SnapshotEntry): Promise<void> {
  const col = handoverCollection(env);
  const s = (await store.getRecord<HandoverSnapshot>(col, head.id)) ?? { ...head, environmentId: env.id, environmentName: env.name, at: new Date().toISOString(), entries: [] };
  s.entries = [...s.entries.filter((x) => !(x.type === entry.type && x.id === entry.id)), entry];
  await store.putRecord(col, s.id, s);
}

/**
 * The writer for a handover: for each step it reads the item as it is now (GET), keeps that for
 * undo, then sends the change through the change route's writer.
 */
function applyWriter(hub: ConnectorHub, env: Environment, store: OrgStore, who: { actor: string; reason: string; owner: boolean }) {
  const dv = dataverseReader(env.address, hub.use(DATAVERSE));
  return async (item: HandoverItem, ticket: ChangeTicket) => {
    const w = hub.writer(ticket, DATAVERSE, dataverseBase(env.address));
    const head = { id: item.handover, actor: who.actor, reason: who.reason, from: item.from, to: item.to, owner: who.owner };
    if (item.type === "reference") {
      const now = await dv.get<{ connectionid?: string | null }>(`connectionreferences(${assertGuid(item.id)})?$select=connectionid`);
      const entry: SnapshotEntry = { type: "reference", id: item.id, name: item.name, connector: item.connector, before: now.connectionid ?? "", after: item.connection, ok: false };
      try {
        await w.send("PATCH", `connectionreferences(${assertGuid(item.id)})`, { connectionid: item.connection });
        entry.ok = true;
        return { before: entry.before, after: entry.after };
      } catch (e) {
        entry.error = firstLine(e);
        throw e;
      } finally {
        await keep(store, env, head, entry);
      }
    }
    const now = await dv.get<{ name?: string; statecode?: number; clientdata?: string | null; _ownerid_value?: string }>(`workflows(${assertGuid(item.id)})?$select=name,statecode,clientdata,_ownerid_value`);
    const on = Number(now.statecode) === 1;
    const swaps = new Map(item.swaps);
    const clientdata = swaps.size && now.clientdata ? swapConnections(now.clientdata, swaps) : undefined;
    const entry: SnapshotEntry = { type: "flow", id: item.id, name: item.name, on, ...(now._ownerid_value ? { ownerId: now._ownerid_value.toLowerCase() } : {}), ...(clientdata !== undefined ? { clientdata: now.clientdata! } : {}), ok: false };
    const offFirst = on && (clientdata !== undefined || item.restart);
    try {
      if (offFirst) await w.send("PATCH", `workflows(${item.id})`, FLOW_OFF);
      if (clientdata !== undefined) await w.send("PATCH", `workflows(${item.id})`, { clientdata });
      if (item.ownerId) await w.send("PATCH", `workflows(${item.id})`, { "ownerid@odata.bind": `/systemusers(${assertGuid(item.ownerId)})` });
      if (offFirst) await w.send("PATCH", `workflows(${item.id})`, FLOW_ON);
      entry.ok = true;
      return { before: { on, owner: entry.ownerId ?? null, connections: [...swaps.keys()] }, after: { on, owner: item.ownerId ?? entry.ownerId ?? null, connections: [...swaps.values()] } };
    } catch (e) {
      entry.error = firstLine(e);
      throw e;
    } finally {
      await keep(store, env, head, entry);
    }
  };
}

/** The writer for undoing a handover: puts each step back from the kept record. */
function undoWriter(hub: ConnectorHub, env: Environment, store: OrgStore) {
  return async (item: UndoItem, ticket: ChangeTicket) => {
    const s = await store.getRecord<HandoverSnapshot>(handoverCollection(env), item.handover);
    const e = s?.entries.find((x) => x.type === item.type && x.id === item.id && x.ok);
    if (!s || !e) throw new Error("That step isn't in the handover's record.");
    const w = hub.writer(ticket, DATAVERSE, dataverseBase(env.address));
    if (e.type === "reference") {
      await w.send("PATCH", `connectionreferences(${assertGuid(e.id)})`, { connectionid: e.before || null });
      return { before: e.after, after: e.before };
    }
    await w.send("PATCH", `workflows(${assertGuid(e.id)})`, FLOW_OFF);
    if (e.clientdata !== undefined) await w.send("PATCH", `workflows(${e.id})`, { clientdata: e.clientdata });
    if (e.ownerId && s.owner) await w.send("PATCH", `workflows(${e.id})`, { "ownerid@odata.bind": `/systemusers(${assertGuid(e.ownerId)})` });
    if (e.on) await w.send("PATCH", `workflows(${e.id})`, FLOW_ON);
    return { before: "after the handover", after: { on: e.on, owner: e.ownerId ?? null } };
  };
}

/** Marks a handover undone once every step was put back. */
async function markUndone(store: OrgStore, env: Pick<Environment, "clientId" | "id">, id: string, results: ItemResult[]): Promise<void> {
  if (!results.length || !results.every((r) => r.ok)) return;
  const s = await store.getRecord<HandoverSnapshot>(handoverCollection(env), id);
  if (s) await store.putRecord(handoverCollection(env), id, { ...s, undoneAt: new Date().toISOString() });
}

/** The steps that undo a handover: every step that worked. */
export function undoItems(s: HandoverSnapshot): UndoItem[] {
  return s.entries.filter((e) => e.ok).map((e) => ({ type: e.type, handover: s.id, id: e.id, name: e.name }));
}

/** Carries out an approved handover or undo (see platform/changes/runners.ts). */
export const HANDOVER_RUNNER: ChangeRunner = async (call, kindId, items) => {
  const hub = await call.systems();
  const actor = call.ctx.principal.name ?? call.ctx.principal.id;
  if (kindId === HANDOVER_APPLY.id) {
    const list = items as HandoverItem[];
    const write = applyWriter(hub, call.environment, call.store, { actor, reason: call.reason ?? "", owner: list.some((i) => i.type === "flow" && !!i.ownerId) });
    return { kind: HANDOVER_APPLY as ChangeKind<unknown>, items, writer: (item, _signal, ticket) => write(item as HandoverItem, ticket) };
  }
  if (kindId === HANDOVER_UNDO.id) {
    const write = undoWriter(hub, call.environment, call.store);
    const id = (items[0] as UndoItem | undefined)?.handover ?? "";
    // Two undo requests can both be approved: only the first one runs.
    const done = (await call.store.getRecord<HandoverSnapshot>(handoverCollection(call.environment), id))?.undoneAt;
    if (done) throw new HttpError(409, `That handover was already undone on ${done.slice(0, 16).replace("T", " ")}.`);
    return { kind: HANDOVER_UNDO as ChangeKind<unknown>, items, writer: (item, _signal, ticket) => write(item as UndoItem, ticket), after: (results) => markUndone(call.store, call.environment, id, results) };
  }
  throw new HttpError(400, `Unknown change: ${kindId}.`);
};

// ------------------------------------------------------------------ routes

const dataverseEnv = async (c: RouteCall, id: unknown) => {
  const env = await c.environment(typeof id === "string" ? id : null);
  if (env.kind !== "dataverse") throw new HttpError(400, "Connection handover is for Dataverse environments.");
  return env;
};

/** "from" and "to" sign-in names from a request body. */
function whoOf(b: Record<string, unknown>): { from: string; to: string } {
  const from = typeof b.from === "string" ? b.from.trim() : "";
  const to = typeof b.to === "string" ? b.to.trim() : "";
  if (!from || !to) throw new HttpError(400, "Choose the person handing over and the account taking over.");
  return { from, to };
}

/** Which of the other account's connections to use, per connector. */
function useOf(b: Record<string, unknown>): Record<string, string> {
  const use = (b.use && typeof b.use === "object" ? b.use : {}) as Record<string, unknown>;
  return Object.fromEntries(Object.entries(use).filter(([k, v]) => typeof v === "string" && v.length <= 200 && k.length <= 300).slice(0, 200)) as Record<string, string>;
}

/** The reason from a request body: at least 3 characters. */
function reasonOf(b: Record<string, unknown>, what: string): string {
  const r = typeof b.reason === "string" ? b.reason.trim() : "";
  if (r.length < 3) throw new HttpError(400, `Give a reason for ${what} (at least 3 characters).`);
  return r.slice(0, 500);
}

/** The steps for a plan: references that can move, and each flow to change. Pure. */
export function itemsFor(plan: HandoverPlan, id: string, o: { restart: boolean; owner: boolean }): HandoverItem[] {
  const who = { handover: id, from: plan.from.login, to: plan.to.login };
  const refs: HandoverItem[] = plan.references.filter((r) => r.to).map((r) => ({ type: "reference", ...who, id: r.id, name: r.logicalName, connector: r.connector, connection: r.to! }));
  const flows = new Map<string, HandoverItem>();
  // Only the leaver's own flows change owner; other people's flows that use a moved reference keep theirs.
  const mine = new Set((plan.owned ?? []).map((f) => f.id));
  const owner = (id: string) => (o.owner && mine.has(id) ? { ownerId: plan.to.id } : {});
  for (const f of plan.flows) {
    const swaps = f.swaps.filter((s) => s.to).map((s) => [s.from, s.to!] as [string, string]);
    if (swaps.length || (o.owner && mine.has(f.id))) flows.set(f.id, { type: "flow", ...who, id: f.id, name: f.name, swaps, restart: false, ...owner(f.id) });
  }
  if (o.restart || o.owner)
    for (const f of plan.referenceFlows) if (!flows.has(f.id) && ((o.restart && f.on) || (o.owner && mine.has(f.id)))) flows.set(f.id, { type: "flow", ...who, id: f.id, name: f.name, swaps: [], restart: o.restart && f.on, ...owner(f.id) });
  // Every flow the person owns changes owner too, even one that uses none of their connections.
  if (o.owner)
    for (const f of plan.owned ?? []) if (!flows.has(f.id)) flows.set(f.id, { type: "flow", ...who, id: f.id, name: f.name, swaps: [], restart: false, ownerId: plan.to.id });
  return [...refs, ...flows.values()];
}

/** A handover for the page's list. */
const listView = (s: HandoverSnapshot) => ({
  id: s.id, at: s.at, actor: s.actor, reason: s.reason, from: s.from, to: s.to, owner: s.owner,
  references: s.entries.filter((e) => e.type === "reference").length,
  flows: s.entries.filter((e) => e.type === "flow").length,
  failed: s.entries.filter((e) => !e.ok).length,
  ...(s.undoneAt ? { undoneAt: s.undoneAt } : {})
});

/** A handover's record as a workbook: each step, before and after, with who, when and why. Pure. */
export function handoverWorkbook(s: HandoverSnapshot): Buffer {
  const H = (t: string): XCell => ({ v: t, s: "head" });
  const rows: XCell[][] = [
    [{ v: "Connection handover", s: "title" }],
    [{ v: `${s.from} to ${s.to} in ${s.environmentName}, ${s.at.slice(0, 16).replace("T", " ")} by ${s.actor}. Reason: ${s.reason}${s.undoneAt ? (". Undone " + s.undoneAt.slice(0, 16).replace("T", " ") + ".") : ""}`, s: "muted" }],
    [],
    ["Kind", "Name", "Connector", "Before", "After", "Worked", "Error"].map(H),
    ...s.entries.map((e): XCell[] => [
      e.type === "reference" ? "Connection reference" : "Flow",
      e.name,
      e.connector ?? "",
      (() => {
        if (e.type === "reference") return e.before ?? "";
        if (e.clientdata !== undefined) return "named connections";
        return "uses a changed reference";
      })(),
      (() => {
        if (e.type === "reference") return e.after ?? "";
        if (e.clientdata !== undefined) return "other account's connections";
        if (s.owner) return "owner changed";
        return "turned off and on";
      })(),
      { v: e.ok ? "Yes" : "No", s: e.ok ? "green" : "red" },
      e.error ?? ""
    ])
  ];
  return buildXlsx([{ name: "Handover", rows, widths: [22, 40, 22, 40, 40, 10, 50], freezeRow: 4 }], { title: "Connection handover" });
}

/** The connection handover module's route handlers. */
export const HANDOVER_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/handover/list": async (c) => {
    const env = await dataverseEnv(c, c.query.get("environment"));
    return { environment: { id: env.id, name: env.name, production: env.production }, handovers: (await listHandovers(c.store, env)).map(listView), canChange: can(c.ctx, c.access, "handover.change") };
  },
  "GET /api/handover/record": async (c) => {
    const env = await dataverseEnv(c, c.query.get("environment"));
    const id = c.query.get("id") ?? "";
    const s = /^[a-z0-9]{6,40}$/.test(id) ? await c.store.getRecord<HandoverSnapshot>(handoverCollection(env), id) : undefined;
    if (!s) throw new HttpError(404, "That handover wasn't found.");
    return { file: handoverWorkbook(s), type: XLSX, name: `handover-${env.name}-${s.at.slice(0, 10)}.xlsx` };
  },
  "POST /api/handover/plan": async (c) => {
    const b = (c.body ?? {}) as Record<string, unknown>;
    const env = await dataverseEnv(c, b.environment);
    return planFor(await c.systems(), env, whoOf(b), useOf(b));
  },
  /** Plans again (so nothing out of date is used), then sends each step through the change route. */
  "POST /api/handover/apply": async (c) => {
    const b = (c.body ?? {}) as Record<string, unknown>;
    const env = await dataverseEnv(c, b.environment);
    const reason = reasonOf(b, "the handover");
    const hub = await c.systems();
    const plan = await planFor(hub, env, whoOf(b), useOf(b));
    const id = `${Date.now().toString(36)}${randomBytes(4).toString("hex")}`;
    const owner = b.owner === true;
    const items = itemsFor(plan, id, { restart: b.restart !== false, owner });
    if (!items.length) return { status: "nothing-to-change", skipped: plan.missing };
    const write = applyWriter(hub, env, c.store, { actor: c.ctx.principal.name ?? c.ctx.principal.id, reason, owner });
    const r = await c.change(HANDOVER_APPLY, { environmentId: env.id, items, reason }, (item, _signal, ticket) => write(item, ticket));
    return { ...r, handover: id, skipped: plan.missing };
  },
  "POST /api/handover/undo": async (c) => {
    const b = (c.body ?? {}) as Record<string, unknown>;
    const env = await dataverseEnv(c, b.environment);
    const reason = reasonOf(b, "undoing it");
    const id = typeof b.id === "string" ? b.id : "";
    const s = /^[a-z0-9]{6,40}$/.test(id) ? await c.store.getRecord<HandoverSnapshot>(handoverCollection(env), id) : undefined;
    if (!s) throw new HttpError(404, "That handover wasn't found (it may be from another environment).");
    if (s.undoneAt) throw new HttpError(400, `That handover was already undone on ${s.undoneAt.slice(0, 16).replace("T", " ")}.`);
    const items = undoItems(s);
    if (!items.length) return { status: "nothing-to-change" };
    const write = undoWriter(await c.systems(), env, c.store);
    const r = await c.change(HANDOVER_UNDO, { environmentId: env.id, items, reason }, (item, _signal, ticket) => write(item, ticket));
    if (r.status === "applied") await markUndone(c.store, env, s.id, r.results);
    return r;
  }
};
