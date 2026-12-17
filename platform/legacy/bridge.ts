/**
 * The bridge between the original console's code (brought across unchanged in legacy/) and this
 * platform. A module uses it to run original logic for one client:
 * - legacyClient gives the original DataverseClient, read-only, with this client's tokens. It can
 *   never change anything: writes go only through the change route (platform/changes/writer.ts).
 * - legacyStore gives the original Store interface over OrgStore, so everything the original saves
 *   is kept per organisation and per client.
 */
import { trimChar } from "../kernel/text.js";
import { randomBytes } from "node:crypto";
import { DataverseClient } from "../../legacy/src/core/dataverse.js";
import type { EnvConfig } from "../../legacy/src/core/config.js";
import type { Profile, Store } from "../../legacy/src/core/store.js";
import type { ActionEntry } from "../../legacy/src/core/actionLog.js";
import type { AccessEntry } from "../../legacy/src/core/accesslog.js";
import type { ConnectorHub } from "../connect/hub.js";
import type { ConnectorManifest, FetchLike } from "../connect/contract.js";
import type { Environment } from "../directory/directory.js";
import type { OrgStore } from "../storage/store.js";
import { requireClient, type TenantContext } from "../tenancy/context.js";

/** The original console's description of a Dataverse environment, made from this platform's. */
export function legacyEnv(e: Environment): EnvConfig {
  if (e.kind !== "dataverse") throw new Error(`${e.name} isn't a Dataverse environment.`);
  const name = e.name.replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 40) || "env";
  return { name, label: e.name, url: trimChar(e.address, "/", "end"), managed: e.production || e.reasonRequired === true };
}

/** What legacyClient needs: the client's connector hub, the Dataverse connector, and an optional fetch (tests). */
export interface LegacyClientOptions {
  hub: ConnectorHub;
  connector: ConnectorManifest;
  fetch?: FetchLike;
  signal?: AbortSignal;
}

/**
 * The original DataverseClient for one environment, read-only: any request other than a read is
 * refused before it's sent. Tokens come from this client's connection.
 */
export function legacyClient(e: Environment, o: LegacyClientOptions): DataverseClient {
  const use = o.hub.use(o.connector, o.signal);
  const fetchImpl = o.fetch ?? use.fetch;
  return new DataverseClient(legacyEnv(e), use.tokens, {
    readOnly: true,
    ...(fetchImpl ? { fetchImpl: fetchImpl as never } : {}),
    ...(o.signal ? { signal: o.signal } : {})
  });
}

/** Store keys: the original uses "|" and ":" in names; this platform's keys allow letters, digits, ".", "_" and "-". */
function seg(s: string): string {
  const out = s.replace(/[^A-Za-z0-9._-]/g, (c) => `_${c.charCodeAt(0).toString(16)}_`);
  return /^[A-Za-z0-9]/.test(out) ? out.slice(0, 200) : `x${out}`.slice(0, 200);
}

/**
 * The original Store, kept in this organisation's storage under the current client. Records and
 * shared state work as in the original; the original's own action and access logs, profiles and
 * sessions are not used here (the platform's audit log, settings and sign-in replace them), so they
 * are kept per client only for code that still writes them.
 */
export function legacyStore(store: OrgStore, ctx: TenantContext): Store {
  const client = requireClient(ctx);
  const col = (c: string) => legacyCollection(client,c);
  const state = (k: string) => `legacy/${client}/${seg(k)}`;
  const log = async <T>(kind: string, e: T) => store.putRecord(col(kind), `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`, e);
  const read = async <T>(kind: string, limit: number) => (await store.listRecords<T>(col(kind))).map((r) => r.data).reverse().slice(0, limit);
  return {
    kind: "azure table",
    where: `organisation storage (client ${client})`,
    appendAction: (e: ActionEntry) => log("actions", e),
    readActions: (limit: number) => read<ActionEntry>("actions", limit),
    appendAccess: (e: AccessEntry) => log("access", e),
    readAccess: (limit: number) => read<AccessEntry>("access", limit),
    getProfile: (user: string) => store.getRecord<Profile>(col("profiles"), seg(user)),
    putProfile: (user: string, p: Profile) => store.putRecord(col("profiles"), seg(user), p),
    getSession: async () => undefined,
    putSession: async () => {
      throw new Error("Sessions belong to the platform's sign-in.");
    },
    deleteSession: async () => undefined,
    putRecord: (c: string, id: string, data: unknown) => store.putRecord(col(c), seg(id), data),
    getRecord: <T>(c: string, id: string) => store.getRecord<T>(col(c), seg(id)),
    listRecords: async <T>(c: string, limit?: number) => store.listRecords<T>(col(c), limit),
    getState: (k: string) => store.getState(state(k)),
    putState: (k: string, v: string) => store.putState(state(k), v),
    mutateState: async (k: string, update: (previous: string | undefined) => string) => {
      await store.mutateState(state(k), update);
    }
  };
}

/** Use the original Windows current-user protector for the local sign-in key. */
export { defaultProtector as localKeyProtector } from "../../legacy/src/core/secure.js";

/** Use the bridge's exact collection encoding when migrating scoped original records. */
export function legacyCollection(clientId:string, collection:string):string {
  return `legacy/${clientId}/${seg(collection)}`;
}

/** Access Azure Tables using managed identity or the signed-in Azure CLI account. */
export { azureToken } from "../../legacy/src/core/azureidentity.js";
