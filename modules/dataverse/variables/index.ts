/**
 * Environment variables and connection references: their values in each environment, and setting a
 * variable's value as a guarded change (medium risk: approval in production). Secret variables are
 * shown by name only: their value (a Key Vault reference) is never returned or changed here.
 * Ported from the current console's configdata.ts.
 */
import { assertGuid, type Reader } from "../../../platform/connect/contract.js";
import type { ChangeKind } from "../../../platform/changes/changes.js";
import type { RouteHandler } from "../../../platform/http/server.js";
import { HttpError } from "../../../platform/http/server.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";
import { DATAVERSE, dataverseBase, dataverseReader } from "../../../connectors/dataverse/index.js";

const F = "variables";

/** The variables module's manifest. */
export const VARIABLES_MANIFEST: ModuleManifest = {
  id: "variables",
  version: "1.0.0",
  name: "Environment variables",
  dependsOn: [],
  permissions: [
    { id: "variables.read", name: "See environment variables", description: "See environment variables and connection references." },
    { id: "variables.change", name: "Set environment variables", description: "Set a variable's value, through the change route." }
  ],
  features: [{ id: F, name: "Environment variables", plan: "essentials", useCases: ["configdata"] }],
  routes: [
    { method: "GET", path: "/api/variables/list", permission: "variables.read", feature: F },
    { method: "GET", path: "/api/variables/connections", permission: "variables.read", feature: F },
    { method: "POST", path: "/api/variables/set", permission: "variables.change", feature: F, changesClientSystem: true }
  ],
  pages: [{ route: "#/variables", title: "Environment variables", group: "Dataverse & Power Platform", permission: "variables.read", feature: F }],
  jobs: [],
  reports: [],
  mcpTools: [],
  useCases: ["configdata"]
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
  const rows = await dv.all<{ connectionreferenceid: string; connectionreferencelogicalname: string; connectionreferencedisplayname?: string; connectorid?: string; connectionid?: string | null }>(
    "connectionreferences?$select=connectionreferenceid,connectionreferencelogicalname,connectionreferencedisplayname,connectorid,connectionid&$orderby=connectionreferencelogicalname"
  );
  return rows.map((r) => ({
    id: r.connectionreferenceid,
    logicalName: r.connectionreferencelogicalname,
    displayName: r.connectionreferencedisplayname || r.connectionreferencelogicalname,
    connector: (r.connectorid ?? "").split("/").pop()?.replace(/^shared_/, "") ?? "",
    connected: !!r.connectionid
  }));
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
  describe: (i) => `${i.schemaName} = ${i.value.length > 60 ? `${i.value.slice(0, 57)}...` : i.value}`
};

const short = (v: string | undefined) => (v === undefined ? null : v.length > 500 ? `${v.slice(0, 497)}...` : v);

/** The variables module's route handlers. */
export const VARIABLES_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/variables/list": async (c) => {
    const env = await c.environment(c.query.get("environment"));
    if (env.kind !== "dataverse") throw new HttpError(400, "Environment variables are in Dataverse environments.");
    return { variables: await listEnvVars(dataverseReader(env.address, (await c.systems()).use(DATAVERSE))) };
  },
  "GET /api/variables/connections": async (c) => {
    const env = await c.environment(c.query.get("environment"));
    if (env.kind !== "dataverse") throw new HttpError(400, "Connection references are in Dataverse environments.");
    return { connections: await listConnectionRefs(dataverseReader(env.address, (await c.systems()).use(DATAVERSE))) };
  },
  "POST /api/variables/set": async (c) => {
    const b = (c.body ?? {}) as { environment?: string; items?: unknown; reason?: string; approvalId?: string };
    const env = await c.environment(b.environment);
    if (env.kind !== "dataverse") throw new HttpError(400, "Environment variables are in Dataverse environments.");
    if (!Array.isArray(b.items)) throw new HttpError(400, '"items" must be a list of { schemaName, value }.');
    const items: SetItem[] = b.items.map((i) => {
      const it = i as { schemaName?: unknown; value?: unknown };
      if (typeof it.schemaName !== "string" || !/^[A-Za-z0-9_]{1,128}$/.test(it.schemaName)) throw new HttpError(400, "Each item needs the variable's schema name.");
      if (typeof it.value !== "string" || it.value.length > 100_000) throw new HttpError(400, "Each item needs a value (text, up to 100,000 characters).");
      return { schemaName: it.schemaName, value: it.value };
    });
    const hub = await c.systems();
    const dv = dataverseReader(env.address, hub.use(DATAVERSE));
    // Checked before anything is sent: every name exists and none is a secret.
    const vars = new Map((await listEnvVars(dv)).map((v) => [v.schemaName, v]));
    for (const i of items) {
      const v = vars.get(i.schemaName);
      if (!v) throw new HttpError(400, `There's no environment variable "${i.schemaName}" in ${env.name}.`);
      if (v.secret) throw new HttpError(400, `${i.schemaName} is a secret: its value lives in Azure Key Vault and isn't set here.`);
    }
    return c.change(SET_VARIABLE, { environmentId: env.id, items, ...(b.reason ? { reason: b.reason } : {}), ...(b.approvalId ? { approvalId: b.approvalId } : {}) }, async (item, _signal, ticket) => {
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
    });
  }
};
