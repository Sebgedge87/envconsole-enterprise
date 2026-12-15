import type { TokenSource } from "./auth.js";
import { appendAction, type ActionEntry } from "./actionLog.js";
import { requireAccess } from "./access.js";
import { listConnectionRefs } from "./configdata.js";
import { statePatch } from "./components.js";
import { assertGuid, odataString, type DataverseClient } from "./dataverse.js";
import { addsLayer } from "./layers.js";
import { environmentId } from "./runs.js";
import { newestFirstId, type Store } from "./store.js";

/**
 * Connection handover: moves one person's cloud flows onto another account's connections, for when
 * someone leaves or hands their work over (usually to a service account).
 *
 * - Solution flows use connection references, so each reference that points at a connection the
 *   person created is pointed at the other account's connection for the same connector (one change
 *   moves every flow using it).
 * - Flows outside solutions name their connections directly in their definition (clientdata), so each
 *   is turned off, has the connection names swapped, and is turned back on.
 * - Optionally the other account also becomes the flows' owner.
 *
 * Connections themselves can't be created for someone else (they need that account's own sign-in), so
 * the account taking over must already have a connection for each connector; the plan says which are
 * missing. Planning only reads. Applying needs System Administrator and a reason, keeps a snapshot for
 * undo, and logs each change. Where it's used: the Connection handover page
 * (server/routes/connectionhandover.ts) and `pcx connections handover`.
 */

const POWERAPPS_API = "https://api.powerapps.com";
const CONNECTIONS_API_VERSION = "2016-11-01";
/** Cloud flows read at most (Dataverse workflows, category 5). */
export const MAX_FLOWS = 5000;

/** The Power Apps admin API refused or failed. */
export class HandoverError extends Error {
  constructor(message: string, readonly status = 0) {
    super(message);
  }
}

/** A connection in the environment: which connector, who made it, and whether it works. */
export interface PowerConnection {
  /** The connection's name, which flows and connection references point at. */
  name: string;
  /** The connector's ID, e.g. /providers/Microsoft.PowerApps/apis/shared_office365. */
  connector: string;
  /** The connector's short name, e.g. shared_office365. */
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
  /** Their Entra ID object ID, which connections record as their creator. */
  aadId?: string;
}

/** The short name of a connector from its ID. */
export const connectorName = (id: string) => id.split("/").pop() ?? id;

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; signal?: AbortSignal }) => Promise<{ status: number; ok: boolean; text(): Promise<string> }>;

/** One connection from the admin API, in the shape above. */
function toConnection(raw: Record<string, unknown>): PowerConnection {
  const p = (raw.properties ?? {}) as Record<string, unknown>;
  const by = (p.createdBy ?? {}) as Record<string, string | undefined>;
  const connector = String(p.apiId ?? "");
  const statuses = (p.statuses ?? []) as { status?: string }[];
  return {
    name: String(raw.name ?? ""),
    connector,
    connectorName: connectorName(connector),
    displayName: String(p.displayName ?? raw.name ?? ""),
    createdById: by.id?.toLowerCase(),
    createdByEmail: (by.userPrincipalName ?? by.email)?.toLowerCase(),
    createdAt: typeof p.createdTime === "string" ? p.createdTime : undefined,
    connected: statuses.length === 0 || statuses.every((s) => s.status === "Connected")
  };
}

/**
 * Every connection in an environment, with who created it, from the Power Apps admin API.
 *
 * @throws HandoverError naming the role needed when the API refuses (401/403).
 */
export async function listConnections(tokens: TokenSource, envId: string, fetchImpl: FetchLike): Promise<PowerConnection[]> {
  let token: string;
  try {
    token = await tokens.token("https://service.powerapps.com/");
  } catch (e) {
    throw new HandoverError(`Couldn't get permission to read the environment's connections: ${(e as Error).message.split("\n")[0]}`);
  }
  const out: PowerConnection[] = [];
  let next: string | undefined = `${POWERAPPS_API}/providers/Microsoft.PowerApps/scopes/admin/environments/${encodeURIComponent(envId)}/connections?api-version=${CONNECTIONS_API_VERSION}`;
  for (let page = 0; next && page < 50; page++) {
    const res = await fetchImpl(next, { method: "GET", headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }, signal: AbortSignal.timeout(60_000) });
    const text = await res.text();
    if (res.status === 401 || res.status === 403) throw new HandoverError("Power Platform didn't allow reading the environment's connections. It needs the Power Platform administrator role, or Environment Admin for this environment.", res.status);
    if (!res.ok) throw new HandoverError(`Power Platform returned ${res.status} reading the connections: ${text.slice(0, 160)}`, res.status);
    const body = JSON.parse(text) as { value?: Record<string, unknown>[]; nextLink?: string };
    out.push(...(body.value ?? []).map((r) => toConnection(r)));
    next = body.nextLink && new URL(body.nextLink).origin === POWERAPPS_API ? body.nextLink : undefined;
  }
  return out;
}

/** Whether a connection was created by this person (by Entra ID object ID, or sign-in name). */
export function madeBy(c: PowerConnection, p: HandoverPerson): boolean {
  if (c.createdById && p.aadId && c.createdById === p.aadId.toLowerCase()) return true;
  const names = [p.login, p.email].filter(Boolean).map((x) => x!.toLowerCase());
  return !!c.createdByEmail && names.includes(c.createdByEmail);
}

/**
 * A person in the environment by sign-in name. Reads only.
 * @throws Error when there's no such user.
 */
export async function findPerson(client: DataverseClient, login: string): Promise<HandoverPerson> {
  const want = login.trim();
  if (!want || want.length > 320) throw new Error("Give the person's sign-in name (for example sam@example.com).");
  const r = await client.get<{ value: Record<string, unknown>[] }>(
    `systemusers?$select=systemuserid,fullname,domainname,internalemailaddress,azureactivedirectoryobjectid&$filter=domainname eq ${odataString(want)}&$top=1`
  );
  const u = r.value[0];
  if (!u) throw new Error(`There's no user ${want} in ${client.env.label ?? client.env.name}.`);
  return {
    id: String(u.systemuserid).toLowerCase(),
    name: String(u.fullname ?? want),
    login: String(u.domainname ?? want),
    email: typeof u.internalemailaddress === "string" ? u.internalemailaddress : undefined,
    aadId: typeof u.azureactivedirectoryobjectid === "string" ? u.azureactivedirectoryobjectid.toLowerCase() : undefined
  };
}

// ------------------------------------------------------------------ flows and what they use

/** A cloud flow's connections, as named in its definition. */
interface FlowConnectionEntry {
  /** The key in the definition's connectionReferences, e.g. shared_office365. */
  key: string;
  /** A connection named directly (flows outside solutions). */
  connectionName?: string;
  /** A connection reference (solution flows). */
  referenceLogicalName?: string;
}

/** A cloud flow from Dataverse. */
export interface FlowRecord {
  id: string;
  name: string;
  on: boolean;
  ownerId?: string;
  clientdata: string;
  entries: FlowConnectionEntry[];
}

/** The connections a flow's definition names, from its clientdata. Pure. */
export function flowEntries(clientdata: string): FlowConnectionEntry[] {
  let refs: Record<string, Record<string, unknown>> = {};
  try {
    refs = ((JSON.parse(clientdata) as { properties?: { connectionReferences?: Record<string, Record<string, unknown>> } }).properties?.connectionReferences) ?? {};
  } catch {
    return [];
  }
  return Object.entries(refs).map(([key, v]) => {
    const connection = (v.connection ?? {}) as Record<string, unknown>;
    const named = v.connectionName ?? connection.name;
    return {
      key,
      connectionName: typeof named === "string" ? named : undefined,
      referenceLogicalName: typeof connection.connectionReferenceLogicalName === "string" ? connection.connectionReferenceLogicalName.toLowerCase() : undefined
    };
  });
}

/** Every cloud flow in the environment, with the connections its definition names. Reads only. */
async function listFlows(client: DataverseClient): Promise<FlowRecord[]> {
  const rows = await client.getAll<Record<string, unknown>>("workflows?$select=workflowid,name,statecode,clientdata,_ownerid_value&$filter=category eq 5", MAX_FLOWS);
  return rows.map((r) => {
    const clientdata = String(r.clientdata ?? "");
    return { id: String(r.workflowid).toLowerCase(), name: String(r.name ?? ""), on: Number(r.statecode) === 1, ownerId: typeof r._ownerid_value === "string" ? r._ownerid_value.toLowerCase() : undefined, clientdata, entries: flowEntries(clientdata) };
  });
}

/**
 * The flow's definition with each named connection swapped (old name → new name). Pure.
 * Only flows outside solutions name connections directly; connection references are left alone.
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

// ------------------------------------------------------------------ the plan

/** One connector the person used: their connection(s) and the one taking over. */
export interface ConnectorSwap {
  connector: string;
  connectorName: string;
  from: PowerConnection[];
  /** The other account's connection for this connector that will be used, if they have one. */
  to?: PowerConnection;
  /** Every connection the other account has for this connector (to choose another). */
  choices: PowerConnection[];
}

/** A connection reference to point at the other account's connection. */
export interface ReferenceChange {
  id: string;
  logicalName: string;
  displayName: string;
  connector: string;
  from: string;
  to?: string;
  flows: { id: string; name: string }[];
}

/** A flow outside solutions whose definition names the person's connections. */
export interface FlowChange {
  id: string;
  name: string;
  on: boolean;
  swaps: { key: string; connector: string; from: string; to?: string }[];
}

/** What a handover would do. */
export interface HandoverPlan {
  env: string;
  from: HandoverPerson;
  to: HandoverPerson;
  connectors: ConnectorSwap[];
  references: ReferenceChange[];
  flows: FlowChange[];
  /** Flows that use a reference being changed (turned off and on again, if chosen). */
  referenceFlows: { id: string; name: string; on: boolean; ownerId?: string }[];
  /** Connectors the other account has no working connection for: their items are skipped. */
  missing: string[];
}

/** Options for a plan: which of the other account's connections to use, per connector. */
export interface PlanChoices {
  /** Connector ID → the other account's connection name to use. */
  use?: Record<string, string>;
}

/** The other account's connection to use for a connector: the one chosen, or the newest working one. */
function pickTo(choices: PowerConnection[], chosen: string | undefined): PowerConnection | undefined {
  const working = choices.filter((c) => c.connected);
  const picked = chosen ? working.find((c) => c.name === chosen) : undefined;
  if (picked) return picked;
  return [...working].sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""))[0];
}

/** The person's connectors, each with the connection taking over. */
function connectorSwaps(conns: PowerConnection[], from: HandoverPerson, to: HandoverPerson, choices: PlanChoices): ConnectorSwap[] {
  const theirs = conns.filter((c) => madeBy(c, from));
  const connectors = [...new Set(theirs.map((c) => c.connector))];
  connectors.sort((a, b) => connectorName(a).localeCompare(connectorName(b)));
  return connectors.map((connector) => {
    const options = conns.filter((c) => c.connector === connector && madeBy(c, to));
    return { connector, connectorName: connectorName(connector), from: theirs.filter((c) => c.connector === connector), to: pickTo(options, choices.use?.[connector]), choices: options };
  });
}

/** The connection references pointing at the person's connections, with the flows using each. */
function referenceChanges(refs: Awaited<ReturnType<typeof listConnectionRefs>>, swapTo: Map<string, string | undefined>, flows: FlowRecord[]): ReferenceChange[] {
  const out: ReferenceChange[] = [];
  for (const r of refs) {
    if (!r.connectionId || !swapTo.has(r.connectionId)) continue;
    const logical = r.logicalName.toLowerCase();
    const using = flows.filter((f) => f.entries.some((e) => e.referenceLogicalName === logical)).map((f) => ({ id: f.id, name: f.name }));
    out.push({ id: r.id, logicalName: r.logicalName, displayName: r.displayName, connector: r.connector, from: r.connectionId, to: swapTo.get(r.connectionId), flows: using });
  }
  return out;
}

/** Flows outside solutions that name the person's connections, with the swap for each. */
function flowChanges(flows: FlowRecord[], swapTo: Map<string, string | undefined>, byName: Map<string, PowerConnection>): FlowChange[] {
  const out: FlowChange[] = [];
  for (const f of flows) {
    const swaps = f.entries
      .filter((e) => e.connectionName && swapTo.has(e.connectionName))
      .map((e) => ({ key: e.key, connector: byName.get(e.connectionName!)?.connector ?? e.key, from: e.connectionName!, to: swapTo.get(e.connectionName!) }));
    if (swaps.length) out.push({ id: f.id, name: f.name, on: f.on, swaps });
  }
  return out;
}

/**
 * What handing one person's flows over to another account would do in this environment: their
 * connectors and the connection taking over each, the connection references to point elsewhere (with
 * the flows using them), and the flows outside solutions to change. Reads only.
 *
 * Called by: POST /api/handover/plan and `pcx connections handover`.
 * @param adminTokens Tokens for the Power Apps admin API (the console's sign-in, or the Azure CLI).
 */
export async function planHandover(client: DataverseClient, adminTokens: TokenSource, fetchImpl: FetchLike, who: { from: string; to: string }, choices: PlanChoices = {}): Promise<HandoverPlan> {
  const [from, to] = await Promise.all([findPerson(client, who.from), findPerson(client, who.to)]);
  if (from.id === to.id) throw new Error("Choose two different people: the one handing over and the one taking over.");
  const envId = await environmentId(client);
  if (!envId) throw new Error(`Couldn't find ${client.env.label ?? client.env.name}'s Power Platform environment ID.`);
  const [conns, refs, flows] = await Promise.all([listConnections(adminTokens, envId, fetchImpl), listConnectionRefs(client), listFlows(client)]);
  const connectors = connectorSwaps(conns, from, to, choices);
  const swapTo = new Map<string, string | undefined>();
  for (const c of connectors) for (const f of c.from) swapTo.set(f.name, c.to?.name);
  const references = referenceChanges(refs, swapTo, flows);
  const usingRefs = new Set(references.flatMap((r) => r.flows.map((f) => f.id)));
  return {
    env: client.env.name,
    from,
    to,
    connectors,
    references,
    flows: flowChanges(flows, swapTo, new Map(conns.map((c) => [c.name, c]))),
    referenceFlows: flows.filter((f) => usingRefs.has(f.id)).map((f) => ({ id: f.id, name: f.name, on: f.on, ownerId: f.ownerId })),
    missing: connectors.filter((c) => !c.to).map((c) => c.connectorName)
  };
}

// ------------------------------------------------------------------ apply and undo

/** One flow's state before a handover. */
export interface FlowSnapshot {
  id: string;
  name: string;
  on: boolean;
  ownerId?: string;
  /** The definition before (only for flows outside solutions, whose definition is changed). */
  clientdata?: string;
  ok: boolean;
  error?: string;
}

/** One handover: who, when, why, and everything as it was before. */
export interface HandoverSnapshot {
  id: string;
  env: string;
  envUrl: string;
  at: string;
  actor?: string;
  reason: string;
  from: string;
  to: string;
  owner: boolean;
  references: { id: string; logicalName: string; connector: string; from: string; to: string; flows: number; ok: boolean; error?: string }[];
  flows: FlowSnapshot[];
  undoneAt?: string;
}

export interface HandoverOptions extends PlanChoices {
  reason?: string;
  actor?: string;
  source: "cli" | "dashboard";
  /** Turn flows using a changed connection reference off and on again (default on). */
  restart?: boolean;
  /** Also make the account taking over the flows' owner (default off). */
  owner?: boolean;
}

/** Where an environment's handover snapshots are kept in the store. */
export const handoverCollection = (envUrl: string) => `handover|${new URL(envUrl).host}`;

/** Turns a flow on or off. */
const setFlowState = (client: DataverseClient, id: string, on: boolean) => client.update("workflows", id, statePatch("flow", on).body);

/** A short error message. */
const firstLine = (e: unknown) => (e as Error).message.split("\n")[0]!;

/** Points one connection reference at the new connection. */
async function applyReference(client: DataverseClient, r: HandoverSnapshot["references"][number]): Promise<void> {
  assertGuid(r.id);
  try {
    await client.update("connectionreferences", r.id, { connectionid: r.to });
    r.ok = true;
  } catch (e) {
    r.error = firstLine(e);
  }
}

/** One flow: off if needed, the new definition (flows outside solutions), owner, then back on. */
async function applyFlow(client: DataverseClient, f: FlowSnapshot, change: { clientdata?: string; restart: boolean; ownerId?: string }): Promise<void> {
  assertGuid(f.id);
  const offFirst = f.on && (change.clientdata !== undefined || change.restart);
  try {
    if (offFirst) await setFlowState(client, f.id, false);
    if (change.clientdata !== undefined) await client.update("workflows", f.id, { clientdata: change.clientdata });
    if (change.ownerId) await client.update("workflows", f.id, { "ownerid@odata.bind": `/systemusers(${change.ownerId})` });
    if (offFirst) await setFlowState(client, f.id, true);
    f.ok = true;
  } catch (e) {
    f.error = firstLine(e);
  }
}

/** The result of a handover. */
export interface HandoverResult {
  snapshotId: string;
  references: { name: string; ok: boolean; error?: string }[];
  flows: { name: string; ok: boolean; error?: string }[];
  /** Connectors skipped because the other account has no working connection for them. */
  skipped: string[];
}

/** The snapshot for a plan: references that can be changed, and each affected flow as it is now. */
function snapshotFor(client: DataverseClient, plan: HandoverPlan, o: HandoverOptions, reason: string, current: Map<string, FlowRecord>): HandoverSnapshot {
  const flowIds = new Set([...plan.flows.filter((f) => f.swaps.some((s) => s.to)).map((f) => f.id), ...plan.referenceFlows.map((f) => f.id)]);
  return {
    id: newestFirstId(),
    env: client.env.name,
    envUrl: client.env.url,
    at: new Date().toISOString(),
    actor: o.actor,
    reason,
    from: plan.from.login,
    to: plan.to.login,
    owner: !!o.owner,
    references: plan.references.filter((r) => r.to).map((r) => ({ id: r.id, logicalName: r.logicalName, connector: r.connector, from: r.from, to: r.to!, flows: r.flows.length, ok: false })),
    flows: [...flowIds].map((id) => {
      const f = current.get(id)!;
      const changesDefinition = plan.flows.some((x) => x.id === id);
      return { id, name: f.name, on: f.on, ownerId: f.ownerId, clientdata: changesDefinition ? f.clientdata : undefined, ok: false };
    })
  };
}

/**
 * Hands one person's flows over to another account: plans again (so nothing out of date is used),
 * saves a snapshot, points connection references at the other account's connections, changes the
 * definitions of flows outside solutions (off, change, on), turns flows using a changed reference off
 * and on again (unless told not to), and makes the other account the owner if asked. Connectors the
 * other account has no connection for are skipped. Logs each change. Needs System Administrator and a
 * reason.
 *
 * Called by: POST /api/handover/apply and `pcx connections handover --yes`.
 */
export async function applyHandover(client: DataverseClient, adminTokens: TokenSource, fetchImpl: FetchLike, who: { from: string; to: string }, o: HandoverOptions, store: Store, log: (e: ActionEntry) => void = appendAction): Promise<HandoverResult> {
  const reason = o.reason?.trim() ?? "";
  if (reason.length < 3) throw new Error("Give a reason for the handover (at least 3 characters).");
  await requireAccess(client, "admin", "hand flows over to another account");
  const plan = await planHandover(client, adminTokens, fetchImpl, who, o);
  const current = new Map((await listFlows(client)).map((f) => [f.id, f]));
  const snapshot = snapshotFor(client, plan, o, reason, current);
  await store.putRecord(handoverCollection(client.env.url), snapshot.id, snapshot);
  const entry = (action: string, kind: string, id: string, name: string, ok: boolean, error?: string): ActionEntry => ({ at: new Date().toISOString(), env: client.env.name, action, kind, id, name, reason, actor: o.actor, source: o.source, ok, error, layer: (kind === "flow" && addsLayer(client.env, "flow")) || undefined });
  for (const r of snapshot.references) {
    await applyReference(client, r);
    log(entry(`point at ${plan.to.login}'s connection`, "connectionreference", r.id, r.logicalName, r.ok, r.error));
  }
  const swapsByFlow = new Map(plan.flows.map((f) => [f.id, new Map(f.swaps.filter((s) => s.to).map((s) => [s.from, s.to!]))]));
  const restartIds = new Set(o.restart === false ? [] : plan.referenceFlows.map((f) => f.id));
  for (const f of snapshot.flows) {
    const swaps = swapsByFlow.get(f.id);
    const clientdata = swaps?.size && f.clientdata ? swapConnections(f.clientdata, swaps) : undefined;
    await applyFlow(client, f, { clientdata, restart: restartIds.has(f.id), ownerId: o.owner ? plan.to.id : undefined });
    log(entry(clientdata ? `move to ${plan.to.login}'s connections` : "turn off and on for the new connection", "flow", f.id, f.name, f.ok, f.error));
  }
  await store.putRecord(handoverCollection(client.env.url), snapshot.id, snapshot);
  return {
    snapshotId: snapshot.id,
    references: snapshot.references.map((r) => ({ name: r.logicalName, ok: r.ok, error: r.error })),
    flows: snapshot.flows.map((f) => ({ name: f.name, ok: f.ok, error: f.error })),
    skipped: plan.missing
  };
}

/** The handovers kept for an environment, newest first. Reads only. */
export async function listHandovers(store: Store, envUrl: string, limit = 50): Promise<HandoverSnapshot[]> {
  return (await store.listRecords<HandoverSnapshot>(handoverCollection(envUrl), limit)).map((r) => r.data);
}

/** Puts one flow back: off, its old definition and owner, then its old on/off state. */
async function undoFlow(client: DataverseClient, f: FlowSnapshot): Promise<void> {
  assertGuid(f.id);
  await setFlowState(client, f.id, false);
  if (f.clientdata !== undefined) await client.update("workflows", f.id, { clientdata: f.clientdata });
  if (f.ownerId) await client.update("workflows", f.id, { "ownerid@odata.bind": `/systemusers(${f.ownerId})` });
  if (f.on) await setFlowState(client, f.id, true);
}

/**
 * Undoes a handover: connection references point at the old connections again, and each flow gets its
 * old definition, owner and on/off state back. Needs System Administrator and a reason. Logs each.
 *
 * Called by: POST /api/handover/undo and `pcx connections handover undo`.
 */
export async function undoHandover(client: DataverseClient, snapshotId: string, o: { reason?: string; actor?: string; source: "cli" | "dashboard" }, store: Store, log: (e: ActionEntry) => void = appendAction): Promise<{ name: string; ok: boolean; error?: string }[]> {
  const reason = o.reason?.trim() ?? "";
  if (reason.length < 3) throw new Error("Give a reason for undoing it (at least 3 characters).");
  await requireAccess(client, "admin", "undo a handover");
  const s = await store.getRecord<HandoverSnapshot>(handoverCollection(client.env.url), snapshotId);
  if (!s) throw new Error("That handover wasn't found (it may be from another environment).");
  if (s.undoneAt) throw new Error(`That handover was already undone on ${s.undoneAt.slice(0, 16).replace("T", " ")}.`);
  const results: { name: string; ok: boolean; error?: string }[] = [];
  const done = (kind: string, id: string, name: string, error?: string) => {
    results.push({ name, ok: !error, error });
    log({ at: new Date().toISOString(), env: client.env.name, action: "undo handover", kind, id, name, reason, actor: o.actor, source: o.source, ok: !error, error });
  };
  for (const r of s.references.filter((x) => x.ok)) {
    try {
      assertGuid(r.id);
      await client.update("connectionreferences", r.id, { connectionid: r.from });
      done("connectionreference", r.id, r.logicalName);
    } catch (e) {
      done("connectionreference", r.id, r.logicalName, firstLine(e));
    }
  }
  for (const f of s.flows.filter((x) => x.ok)) {
    try {
      await undoFlow(client, f);
      done("flow", f.id, f.name);
    } catch (e) {
      done("flow", f.id, f.name, firstLine(e));
    }
  }
  if (results.every((r) => r.ok)) await store.putRecord(handoverCollection(client.env.url), s.id, { ...s, undoneAt: new Date().toISOString() });
  return results;
}

/** A CSV cell, quoted, with a leading = + - @ made harmless (Excel would run it as a formula). */
function csvCell(v: unknown): string {
  const s = String(v ?? "");
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
}

/**
 * A handover's record as CSV: each connection reference and flow changed, before and after, with who,
 * when and why. Pure.
 *
 * Called by: GET /api/handover/record and `pcx connections handover --yes`.
 */
export function handoverCsv(s: HandoverSnapshot): string {
  const head = ["Environment", "Kind", "Name", "Connector", "Before", "After", "Worked", "Error", "From", "To", "Owner changed", "Changed by", "At", "Reason"];
  const tail = [s.from, s.to, s.owner ? "Yes" : "No", s.actor ?? "", s.at, s.reason];
  const rows: unknown[][] = [
    ...s.references.map((r) => [s.env, "Connection reference", r.logicalName, connectorName(r.connector), r.from, r.to, r.ok ? "Yes" : "No", r.error ?? "", ...tail]),
    ...s.flows.map((f) => [s.env, "Flow", f.name, "", f.clientdata === undefined ? "uses a changed reference" : "named connections", f.clientdata === undefined ? "turned off and on" : "other account's connections", f.ok ? "Yes" : "No", f.error ?? "", ...tail])
  ];
  return [head, ...rows].map((row) => row.map((v) => csvCell(v)).join(",")).join("\r\n") + "\r\n";
}

