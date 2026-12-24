/**
 * Environment variables and connection references: their values in each environment, and setting a
 * variable's value as a guarded change (medium risk: approval in production). Secret variables are
 * shown by name only: their value (a Key Vault reference) is never returned or changed here.
 * Ported from the current console's configdata.ts.
 */
import { can } from "../../../platform/identity/permissions.js";
import { assertGuid, type Reader } from "../../../platform/connect/contract.js";
import type { ChangeKind } from "../../../platform/changes/changes.js";
import type { ChangeRunner } from "../../../platform/changes/runners.js";
import type { Environment } from "../../../platform/directory/directory.js";
import type { RouteCall, RouteHandler } from "../../../platform/http/server.js";
import { HttpError } from "../../../platform/http/server.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";
import { DATAVERSE, dataverseBase, dataverseReader } from "../../../connectors/dataverse/index.js";

const F = "variables";

/** The variables module's manifest. */
export const VARIABLES_MANIFEST: ModuleManifest = {
  id: "variables",
  version: "1.0.0",
  name: "Connections & variables",
  dependsOn: [],
  permissions: [
    { id: "variables.read", name: "See environment variables", description: "See environment variables and connection references." },
    { id: "variables.change", name: "Set environment variables", description: "Set a variable's value, through the change route." }
  ],
  features: [{ id: F, name: "Connections & variables", plan: "essentials", useCases: ["config"] }],
  routes: [
    { method: "GET", path: "/api/variables/list", permission: "variables.read", feature: F },
    { method: "GET", path: "/api/variables/connections", permission: "variables.read", feature: F },
    { method: "GET", path: "/api/variables/all", permission: "variables.read", feature: F },
    { method: "POST", path: "/api/variables/set", permission: "variables.change", feature: F, changesClientSystem: true }
  ],
  pages: [{ route: "#/variables", title: "Connections & variables", group: "Apps & automation", permission: "variables.read", feature: F }],
  jobs: [],
  reports: [],
  mcpTools: [],
  useCases: ["config"]
};

/** Environment variable type codes and their names. */
export const ENV_VAR_TYPES: Record<number, string> = {
  100000000: "Text",
  100000001: "Number",
  100000002: "Yes/No",
  100000003: "JSON",
  100000004: "Data source",
  100000005: "Secret"
};
const SECRET = 100000005;

/** One environment variable. A secret has no values here, only its name. */
export interface EnvVar {
  definitionId: string;
  schemaName: string;
  displayName: string;
  type: string;
  secret: boolean;
  defaultValue?: string;
  /** The environment's own value (overrides the default). */
  currentValue?: string;
  valueId?: string;
  /** The value flows and apps will use. */
  effective?: string;
  /** No value and no default (never true for secrets, whose values aren't read). */
  missing: boolean;
}

/** One connection reference and whether it has a connection. */
export interface ConnectionRef {
  id: string;
  logicalName: string;
  displayName: string;
  connector: string;
  connected: boolean;
  /** Who owns the connection reference. */
  owner?: string;
  /** The owner's account is turned off. */
  ownerDisabled?: boolean;
}

/** Environment variables with their default, current and effective values. Secret values are dropped as soon as they're read. */
export async function listEnvVars(dv: Reader): Promise<EnvVar[]> {
  const rows = await dv.all<{
    environmentvariabledefinitionid: string;
    schemaname: string;
    displayname?: string;
    type?: number;
    defaultvalue?: string | null;
    environmentvariabledefinition_environmentvariablevalue?: { environmentvariablevalueid: string; value?: string | null }[];
  }>(
    "environmentvariabledefinitions?$select=environmentvariabledefinitionid,schemaname,displayname,type,defaultvalue" +
      "&$expand=environmentvariabledefinition_environmentvariablevalue($select=environmentvariablevalueid,value)&$orderby=schemaname"
  );
  return rows.map((r) => {
    const secret = r.type === SECRET;
    const v = r.environmentvariabledefinition_environmentvariablevalue?.[0];
    if (secret) return { definitionId: r.environmentvariabledefinitionid, schemaName: r.schemaname, displayName: r.displayname || r.schemaname, type: "Secret", secret: true, missing: false };
    const current = v?.value || undefined;
    const def = r.defaultvalue || undefined;
    const effective = current ?? def;
    return {
      definitionId: r.environmentvariabledefinitionid,
      schemaName: r.schemaname,
      displayName: r.displayname || r.schemaname,
      type: ENV_VAR_TYPES[r.type ?? 0] ?? "Text",
      secret: false,
      ...(def !== undefined ? { defaultValue: def } : {}),
      ...(current !== undefined ? { currentValue: current } : {}),
      ...(v?.environmentvariablevalueid ? { valueId: v.environmentvariablevalueid } : {}),
      ...(effective !== undefined ? { effective } : {}),
      missing: effective === undefined
    };
  });
}

/** Connection references and whether each has a connection in this environment. Reads only. */
export async function listConnectionRefs(dv: Reader): Promise<ConnectionRef[]> {
  const rows = await dv.all<{ connectionreferenceid: string; connectionreferencelogicalname: string; connectionreferencedisplayname?: string; connectorid?: string; connectionid?: string | null; owninguser?: { fullname?: string; isdisabled?: boolean } | null; owningteam?: { name?: string } | null }>(
    "connectionreferences?$select=connectionreferenceid,connectionreferencelogicalname,connectionreferencedisplayname,connectorid,connectionid" +
      "&$expand=owninguser($select=fullname,isdisabled),owningteam($select=name)&$orderby=connectionreferencelogicalname"
  );
  return rows.map((r) => {
    const valueFor = () => {
      if (r.owninguser?.fullname) return { owner: r.owninguser.fullname };
      if (r.owningteam?.name) return { owner: `${r.owningteam.name} (team)` };
      return {};
    };
    return ({
    id: r.connectionreferenceid,
    logicalName: r.connectionreferencelogicalname,
    displayName: r.connectionreferencedisplayname || r.connectionreferencelogicalname,
    connector: (r.connectorid ?? "").split("/").pop()?.replace(/^shared_/, "") ?? "",
    connected: !!r.connectionid,
    ...valueFor(),
    ...(r.owninguser?.isdisabled ? { ownerDisabled: true } : {})
  });
  });
}

/** One connection a flow's definition names. */
export interface FlowConnectionEntry {
  key: string;
  connectionName?: string;
  referenceLogicalName?: string;
}

/** The connections a flow's definition names, from its clientdata. Pure. Ported from the current console's connectionhandover.ts. */
export function flowEntries(clientdata: string): FlowConnectionEntry[] {
  let refs: Record<string, Record<string, unknown>> = {};
  try {
    refs = (JSON.parse(clientdata) as { properties?: { connectionReferences?: Record<string, Record<string, unknown>> } }).properties?.connectionReferences ?? {};
  } catch {
    return [];
  }
  return Object.entries(refs).map(([key, v]) => {
    const connection = (v.connection ?? {}) as Record<string, unknown>;
    const named = v.connectionName ?? connection.name;
    return {
      key,
      ...(typeof named === "string" ? { connectionName: named } : {}),
      ...(typeof connection.connectionReferenceLogicalName === "string" ? { referenceLogicalName: connection.connectionReferenceLogicalName.toLowerCase() } : {})
    };
  });
}

/** The most cloud flows read for "used by". */
export const MAX_FLOWS = 500;

/** Which flows use each connection reference (by logical name, lower case) and each variable (by schema name). */
export interface UsedBy {
  refs: Record<string, string[]>;
  vars: Record<string, string[]>;
  /** More flows than MAX_FLOWS: some uses may be missing. */
  capped?: boolean;
}

/** Which cloud flows use each connection reference and variable, from the flows' definitions. Pure. */
export function usedBy(flows: { name: string; clientdata?: string | null }[], schemaNames: string[]): UsedBy {
  const refs: Record<string, string[]> = {};
  const vars: Record<string, string[]> = {};
  const patterns = schemaNames.map((n) => [n, new RegExp(`(^|[^A-Za-z0-9_])${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^A-Za-z0-9_]|$)`)] as const);
  for (const f of flows) {
    const cd = f.clientdata ?? "";
    for (const e of flowEntries(cd)) {
          if (!e.referenceLogicalName) continue;
          const list = refs[e.referenceLogicalName] ?? [];
          refs[e.referenceLogicalName] = list;
          if (!list.includes(f.name)) list.push(f.name);
        }
    for (const [n, re] of patterns) {
          if (!re.test(cd)) continue;
          const list = vars[n] ?? [];
          vars[n] = list;
          list.push(f.name);
        }
  }
  return { refs, vars };
}

/** Reads cloud flows' definitions once and works out what uses what. Reads only. */
export async function readUsedBy(dv: Reader, schemaNames: string[]): Promise<UsedBy> {
  const flows = await dv.all<{ name: string; clientdata?: string | null }>("workflows?$select=name,clientdata&$filter=category eq 5 and type eq 1", MAX_FLOWS + 1);
  const r = usedBy(flows.slice(0, MAX_FLOWS), schemaNames);
  return flows.length > MAX_FLOWS ? { ...r, capped: true } : r;
}

/** One value to set. */
export interface SetItem {
  schemaName: string;
  value: string;
}

/** Setting a variable's value: medium risk, so production needs an approval. */
export const SET_VARIABLE: ChangeKind<SetItem> = {
  id: "variables.set",
  name: "Set environment variables",
  risk: "medium",
  permission: "variables.change",
  describe: (i) => `${i.schemaName} = ${i.value.length > 60 ? (String(i.value.slice(0, 57)) + "...") : i.value}`
};

const short = (v: string | undefined) => {
  if (v === undefined) return null;
  if (v.length > 500) return `${v.slice(0, 497)}...`;
  return v;
};

const dataverseEnv = async (c: RouteCall, id: string | null | undefined, what = "Environment variables") => {
  const env = await c.environment(id);
  if (env.kind !== "dataverse") throw new HttpError(400, `${what} are in Dataverse environments.`);
  return env;
};

/** Why a value doesn't fit a variable's type, or undefined when it fits. Pure. */
export function valueProblem(type: string, value: string): string | undefined {
  if (type === "Number" && (value.trim() === "" || !Number.isFinite(Number(value)))) return "needs a number";
  if (type === "Yes/No" && !/^(yes|no|true|false)$/i.test(value.trim())) return "needs yes or no";
  if (type === "JSON") {
    try { JSON.parse(value); } catch { return "needs valid JSON"; }
  }
  return undefined;
}

const parseSetItems = (v: unknown): SetItem[] => {
  if (!Array.isArray(v)) throw new HttpError(400, '"items" must be a list of { schemaName, value }.');
  return v.map((i) => {
    const it = i as { schemaName?: unknown; value?: unknown };
    if (typeof it.schemaName !== "string" || !/^\w{1,128}$/.test(it.schemaName)) throw new HttpError(400, "Each item needs the variable's schema name.");
    if (typeof it.value !== "string" || it.value.length > 100_000) throw new HttpError(400, "Each item needs a value (text, up to 100,000 characters).");
    return { schemaName: it.schemaName, value: it.value };
  });
};

/** Checks every name exists here and isn't a secret, and returns the writer. Reads the variables now, so value ids are current. */
async function setWriter(hub: Awaited<ReturnType<RouteCall["systems"]>>, env: Environment, items: SetItem[]) {
  const vars = new Map((await listEnvVars(dataverseReader(env.address, hub.use(DATAVERSE)))).map((v) => [v.schemaName, v]));
  for (const i of items) {
    const v = vars.get(i.schemaName);
    if (!v) throw new HttpError(400, `There's no environment variable "${i.schemaName}" in ${env.name}.`);
    if (v.secret) throw new HttpError(400, `${i.schemaName} is a secret: its value lives in Azure Key Vault and isn't set here.`);
    const problem = valueProblem(v.type, i.value);
    if (problem) throw new HttpError(400, `${i.schemaName} is a ${v.type} variable and ${problem}.`);
  }
  return async (item: SetItem, ticket: Parameters<typeof hub.writer>[0]) => {
    const v = vars.get(item.schemaName)!;
    const w = hub.writer(ticket, DATAVERSE, dataverseBase(env.address));
    if (v.valueId) await w.send("PATCH", `environmentvariablevalues(${assertGuid(v.valueId)})`, { value: item.value });
    else
      await w.send("POST", "environmentvariablevalues", {
        schemaname: `${item.schemaName}_value`,
        value: item.value,
        "EnvironmentVariableDefinitionId@odata.bind": `/environmentvariabledefinitions(${assertGuid(v.definitionId)})`
      });
    return { before: short(v.currentValue), after: short(item.value) };
  };
}

/** Carries out an approved variable change, reading the variables again first (see platform/changes/runners.ts). */
export const VARIABLES_RUNNER: ChangeRunner = async (call, kindId, items) => {
  if (kindId !== SET_VARIABLE.id) throw new HttpError(400, `Unknown change: ${kindId}.`);
  const write = await setWriter(await call.systems(), call.environment, items as SetItem[]);
  return { kind: SET_VARIABLE as ChangeKind<unknown>, items, writer: (item, _signal, ticket) => write(item as SetItem, ticket) };
};

/** The variables module's route handlers. */
export const VARIABLES_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/variables/list": async (c) => {
    const env = await dataverseEnv(c, c.query.get("environment"));
    return { variables: await listEnvVars(dataverseReader(env.address, (await c.systems()).use(DATAVERSE))) };
  },
  "GET /api/variables/connections": async (c) => {
    const env = await dataverseEnv(c, c.query.get("environment"), "Connection references");
    return { connections: await listConnectionRefs(dataverseReader(env.address, (await c.systems()).use(DATAVERSE))) };
  },
  // Every Dataverse environment side by side, with which flows use each reference and variable.
  "GET /api/variables/all": async (c) => {
    if (!c.ctx.clientId) throw new HttpError(400, "Choose a client first.");
    const envs = (await c.directory.environments(c.ctx.clientId)).filter((e) => e.kind === "dataverse");
    const hub = await c.systems();
    const variables: Record<string, EnvVar[]> = {};
    const connections: Record<string, ConnectionRef[]> = {};
    const used: Record<string, UsedBy> = {};
    const errors: Record<string, string> = {};
    const notes: Record<string, string> = {};
    await Promise.all(
      envs.map(async (e) => {
        const dv = dataverseReader(e.address, hub.use(DATAVERSE));
        try {
          [variables[e.id], connections[e.id]] = await Promise.all([listEnvVars(dv), listConnectionRefs(dv)]);
        } catch (err) {
          errors[e.id] = (err as Error).message;
          return;
        }
        try {
          used[e.id] = await readUsedBy(dv, variables[e.id]!.map((v) => v.schemaName));
          if (used[e.id]!.capped) notes[e.id] = `Only the first ${MAX_FLOWS} cloud flows were checked for what they use.`;
        } catch (err) {
          notes[e.id] = `Which flows use what couldn't be read: ${(err as Error).message}`;
        }
      })
    );
    return { canEdit: can(c.ctx, c.access, "variables.change"), environments: envs.map((e) => ({ id: e.id, name: e.name, production: e.production, ...(e.reasonRequired ? { reasonRequired: true } : {}) })), variables, connections, usedBy: used, errors, notes };
  },
  /**
   * Sets values. `changes` lists each environment's items: one environment follows the usual rules;
   * two or more always become one request that waits for approval. The single-environment shape
   * (`environment`, `items`) still works.
   */
  "POST /api/variables/set": async (c) => {
    const b = (c.body ?? {}) as { environment?: string; items?: unknown; changes?: unknown; reason?: string };
    const list = Array.isArray(b.changes) ? (b.changes as { environment?: string; items?: unknown }[]) : [{ environment: b.environment, items: b.items }];
    if (!list.length || list.length > 50) throw new HttpError(400, '"changes" must list 1 to 50 environments.');
    const changes = await Promise.all(list.map(async (x) => ({ env: await dataverseEnv(c, x.environment), items: parseSetItems(x.items) })));
    const hub = await c.systems();
    // Checked before anything is asked or sent: every name exists in its environment and none is a secret.
    const writers = await Promise.all(changes.map((x) => setWriter(hub, x.env, x.items)));
    const reason = b.reason ? { reason: b.reason } : {};
    if (changes.length > 1) return c.batch(SET_VARIABLE, { changes: changes.map((x) => ({ environmentId: x.env.id, items: x.items })), ...reason });
    const write = writers[0]!;
    return c.change(SET_VARIABLE, { environmentId: changes[0]!.env.id, items: changes[0]!.items, ...reason }, (item, _signal, ticket) => write(item, ticket));
  }
};
