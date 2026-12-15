import { trimChar } from "./util.js";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { azureToken } from "./azureidentity.js";
import { appendAccess as appendAccessFile, readAccess as readAccessFile, type AccessEntry } from "./accesslog.js";
import { appendActionToFile as appendActionFile, readActions as readActionsFile, type ActionEntry } from "./actionLog.js";
import { dataHome, readSecure, writeSecure } from "./secure.js";

/** A person's console preferences (menu, theme, project…), as text values. */
export type Profile = Record<string, string>;

/**
 * Where the console keeps what must outlive a restart and be shared between people:
 * the activity log, the access log (both only ever added to), each person's profile,
 * and sign-in sessions (sealed by the caller before they get here).
 */
export interface Store {
  readonly kind: "files" | "azure table";
  /** Where it is, for messages (no secrets). */
  readonly where: string;
  appendAction(e: ActionEntry): Promise<void>;
  readActions(limit: number): Promise<ActionEntry[]>;
  appendAccess(e: AccessEntry): Promise<void>;
  readAccess(limit: number): Promise<AccessEntry[]>;
  getProfile(user: string): Promise<Profile | undefined>;
  putProfile(user: string, profile: Profile): Promise<void>;
  getSession(id: string): Promise<{ data: string; expiresAt: number } | undefined>;
  putSession(id: string, data: string, expiresAt: number): Promise<void>;
  deleteSession(id: string): Promise<void>;
  /**
   * Records the console keeps about environments (what a switch-off turned off, checklist answers):
   * a collection (for example "switchoff|org.crm11.dynamics.com") holds records by ID. One record per
   * thing, so two people saving at once don't overwrite each other's records. Listed in ID order.
   */
  putRecord(collection: string, id: string, data: unknown): Promise<void>;
  getRecord<T>(collection: string, id: string): Promise<T | undefined>;
  listRecords<T>(collection: string, limit?: number): Promise<{ id: string; data: T }[]>;
  /**
   * One shared document per key (monitoring results, drift snapshots, operation locks, the alert
   * outbox), for things that are read and changed as a whole.
   */
  /** Application state shared between hosted instances, scoped by a stable key. */
  getState(key: string): Promise<string | undefined>;
  putState(key: string, value: string): Promise<void>;
  /**
   * Atomically update a shared value. The callback may run again on an Azure
   * ETag conflict, so it must be synchronous and free of external side effects.
   */
  mutateState(key: string, update: (previous: string | undefined) => string): Promise<void>;
}

/** Record IDs: letters, digits, dots, dashes and underscores (safe as file names and table keys). */
export const RECORD_ID = /^[A-Za-z0-9._-]{1,200}$/;
function checkRecordId(id: string): void {
  if (!RECORD_ID.test(id)) throw new Error(`Bad record id: ${id}`);
}
/** An ID that sorts newest first (for records listed latest first), unique even within a millisecond. */
export function newestFirstId(at = new Date()): string {
  return `${String(9_999_999_999_999 - at.getTime()).padStart(13, "0")}-${randomBytes(4).toString("hex")}`;
}

const hashKey = (s: string) => createHash("sha256").update(s).digest("hex");
const home = () => dataHome();

// ------------------------------------------------------------------ files (your own machine)

/** Files in ~/.pcx (or PCX_HOME): the logs as before, and one file per profile and per session. */
export class FileStore implements Store {
  readonly kind = "files" as const;
  get where(): string {
    return home();
  }
  async appendAction(e: ActionEntry) {
    appendActionFile(e);
  }
  async readActions(limit: number) {
    return readActionsFile(limit);
  }
  async appendAccess(e: AccessEntry) {
    appendAccessFile(e);
  }
  async readAccess(limit: number) {
    return readAccessFile(limit);
  }
  private file(kind: "profiles" | "sessions" | "state", key: string) {
    return join(home(), kind, `${hashKey(key)}.json`);
  }
  private write(file: string, value: unknown) {
    mkdirSync(join(file, ".."), { recursive: true, mode: 0o700 });
    writeSecure(file, JSON.stringify(value));
  }
  async getProfile(user: string) {
    const f = this.file("profiles", user.toLowerCase());
    if (!existsSync(f)) return undefined;
    try {
      return JSON.parse(readSecure(f)) as Profile;
    } catch {
      return undefined;
    }
  }
  async putProfile(user: string, profile: Profile) {
    this.write(this.file("profiles", user.toLowerCase()), profile);
  }
  async getSession(id: string) {
    const f = this.file("sessions", id);
    if (!existsSync(f)) return undefined;
    try {
      const s = JSON.parse(readSecure(f)) as { data: string; expiresAt: number };
      if (s.expiresAt < Date.now()) {
        rmSync(f, { force: true });
        return undefined;
      }
      return s;
    } catch {
      return undefined;
    }
  }
  async putSession(id: string, data: string, expiresAt: number) {
    this.write(this.file("sessions", id), { data, expiresAt });
    this.sweep();
  }
  async deleteSession(id: string) {
    rmSync(this.file("sessions", id), { force: true });
  }
  private recordDir(collection: string) {
    return join(home(), "records", hashKey(collection));
  }
  async putRecord(collection: string, id: string, data: unknown) {
    checkRecordId(id);
    this.write(join(this.recordDir(collection), `${id}.json`), { collection, id, data });
  }
  async getRecord<T>(collection: string, id: string) {
    checkRecordId(id);
    const f = join(this.recordDir(collection), `${id}.json`);
    if (!existsSync(f)) return undefined;
    try {
      return (JSON.parse(readSecure(f)) as { data: T }).data;
    } catch {
      return undefined;
    }
  }
  async listRecords<T>(collection: string, limit = 1000) {
    const dir = this.recordDir(collection);
    if (!existsSync(dir)) return [];
    const out: { id: string; data: T }[] = [];
    for (const f of readdirSync(dir).filter((x) => x.endsWith(".json")).sort((a, b) => (a < b ? -1 : Number(a > b))).slice(0, limit)) {
      try {
        out.push({ id: f.slice(0, -5), data: (JSON.parse(readSecure(join(dir, f))) as { data: T }).data });
      } catch {
        /* a damaged file is skipped */
      }
    }
    return out;
  }
  async getState(key: string) {
    const file = this.file("state", key);
    return existsSync(file) ? (JSON.parse(readSecure(file)) as { value: string }).value : undefined;
  }
  async putState(key: string, value: string) {
    this.write(this.file("state", key), { value });
  }
  /**
   * Atomically update local state within this Node process using synchronous I/O.
   * Called by hosted-compatible domain repositories. Local files are not intended
   * to coordinate multiple independent web server processes.
   */
  async mutateState(key: string, update: (previous: string | undefined) => string): Promise<void> {
    const f = this.file("state", key);
    const previous = existsSync(f) ? (JSON.parse(readSecure(f)) as { value: string }).value : undefined;
    const next = update(previous);
    this.write(f, { value: next });
  }
  /** Removes sessions that ended more than a day ago (at most once an hour). */
  private sweptAt = 0;
  private sweep() {
    if (Date.now() - this.sweptAt < 3_600_000) return;
    this.sweptAt = Date.now();
    const dir = join(home(), "sessions");
    try {
      for (const f of readdirSync(dir)) if (Date.now() - statSync(join(dir, f)).mtimeMs > 2 * 86_400_000) rmSync(join(dir, f), { force: true });
    } catch {
      /* nothing to tidy */
    }
  }
}

// ------------------------------------------------------------------ Azure Table Storage (the hosted site)

/** The storage emulator's published development account (Azurite). */
const DEV_ACCOUNT = "devstoreaccount1";
const DEV_KEY = "Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/K1SZFPTOtr/KBHBeksoGMGw==";

export interface TableTarget {
  /** e.g. https://<account>.table.core.windows.net or http://127.0.0.1:10002/devstoreaccount1 */
  endpoint: string;
  account: string;
  /** Account key (Shared Key Lite signing), or a SAS token instead. */
  key?: string;
  sas?: string;
  /** Sign in as the app's managed identity (no key): the hosted site's setting. */
  identity?: boolean;
}

/**
 * Reads a storage connection string: an account key ("DefaultEndpointsProtocol=https;AccountName=…;AccountKey=…"),
 * a SAS ("TableEndpoint=https://….table.core.windows.net;SharedAccessSignature=sv=…") or the local emulator
 * ("UseDevelopmentStorage=true"), or the app's managed identity with no key at all
 * ("TableEndpoint=https://….table.core.windows.net;Authentication=ManagedIdentity", the hosted site's setting).
 */
export function parseConnectionString(cs: string): TableTarget {
  const parts = new Map(
    cs
      .split(";")
      .map((p) => p.trim())
      .filter(Boolean)
      .map((p) => {
        const i = p.indexOf("=");
        return [p.slice(0, i).toLowerCase(), p.slice(i + 1)] as [string, string];
      })
  );
  if (parts.get("usedevelopmentstorage")?.toLowerCase() === "true") {
    return { endpoint: `http://127.0.0.1:10002/${DEV_ACCOUNT}`, account: DEV_ACCOUNT, key: DEV_KEY };
  }
  const sas = parts.get("sharedaccesssignature")?.replace(/^\?/, "");
  const rawEndpoint = parts.get("tableendpoint");
  let endpoint = rawEndpoint === undefined ? undefined : trimChar(rawEndpoint, "/");
  let account = parts.get("accountname");
  if (!endpoint) {
    if (!account) throw new Error("The storage connection string needs AccountName (or TableEndpoint)");
    endpoint = `${parts.get("defaultendpointsprotocol") ?? "https"}://${account}.table.${parts.get("endpointsuffix") ?? "core.windows.net"}`;
  }
  const u = new URL(endpoint);
  if (u.protocol !== "https:" && u.hostname !== "127.0.0.1" && u.hostname !== "localhost") throw new Error("Table Storage must be reached over https");
  account ??= u.hostname.split(".")[0]!;
  if (parts.get("authentication")?.toLowerCase() === "managedidentity") return { endpoint, account, identity: true };
  const key = parts.get("accountkey");
  if (!key && !sas) throw new Error("The storage connection string needs AccountKey, SharedAccessSignature or Authentication=ManagedIdentity");
  return { endpoint, account, key, sas };
}

type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{ status: number; ok: boolean; headers: { get(n: string): string | null }; text(): Promise<string> }>;

const TABLES = { actions: "PcxActions", access: "PcxAccess", profiles: "PcxProfiles", sessions: "PcxSessions", records: "PcxRecords" } as const;

/** Newest first: keys count down, so the table's own order (ascending) lists the latest entries first. */
export function logKeys(at: Date): { PartitionKey: string; RowKey: string } {
  const month = at.getUTCFullYear() * 100 + at.getUTCMonth() + 1;
  return {
    PartitionKey: String(999999 - month).padStart(6, "0"),
    RowKey: `${String(9_999_999_999_999 - at.getTime()).padStart(13, "0")}-${randomBytes(4).toString("hex")}`
  };
}

/** The Store in Azure Table Storage, for the hosted site (and Azurite to try it): logs, profiles, sessions and records in five tables, signed with the managed identity, a key or a SAS. */
export class TableStore implements Store {
  readonly kind = "azure table" as const;
  private ready?: Promise<void>;
  constructor(
    private t: TableTarget,
    private fetchImpl: Fetch = globalThis.fetch as unknown as Fetch,
    private identityToken: () => Promise<string> = () => azureToken("https://storage.azure.com/")
  ) {}

  get where(): string {
    return this.t.endpoint;
  }

  private async call(method: string, path: string, body?: unknown, extra: Record<string, string> = {}, query = "") {
    const url = new URL(this.t.endpoint + path);
    const q = [query, this.t.sas].filter(Boolean).join("&");
    const full = `${url.origin}${url.pathname}${q ? `?${q}` : ""}`;
    const date = new Date().toUTCString();
    const headers: Record<string, string> = {
      "x-ms-date": date,
      "x-ms-version": "2019-02-02",
      Accept: "application/json;odata=nometadata",
      DataServiceVersion: "3.0;NetFx",
      ...extra
    };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (this.t.identity) {
      headers.Authorization = `Bearer ${await this.identityToken()}`;
    } else if (this.t.key && !this.t.sas) {
      // Shared Key Lite: the date and the resource path, signed with the account key.
      const sig = createHmac("sha256", Buffer.from(this.t.key, "base64")).update(`${date}\n/${this.t.account}${url.pathname}`, "utf8").digest("base64");
      headers.Authorization = `SharedKeyLite ${this.t.account}:${sig}`;
    }
    const r = await this.fetchImpl(full, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15_000) });
    return r;
  }

  private async fail(r: { status: number; text(): Promise<string> }, what: string): Promise<never> {
    const t = await r.text().catch(() => "");
    let msg = t;
    try {
      msg = (JSON.parse(t) as { "odata.error"?: { message?: { value?: string } } })["odata.error"]?.message?.value ?? t;
    } catch {
      /* plain text */
    }
    throw new Error(`Table Storage couldn't ${what} (${r.status}): ${String(msg).split("\n")[0]!.slice(0, 200)}`);
  }

  /** Creates the tables the first time (already there is fine). */
  private ensure(): Promise<void> {
    this.ready ??= (async () => {
      for (const name of Object.values(TABLES)) {
        const r = await this.call("POST", "/Tables", { TableName: name }, { Prefer: "return-no-content" });
        // 409: already there. 403: the site may only use its own tables (made by the deploy script), not create them.
        if (!r.ok && r.status !== 409 && r.status !== 403) await this.fail(r, `create the ${name} table`);
      }
    })().catch((e) => {
      this.ready = undefined;
      throw e;
    });
    return this.ready;
  }

  private async insert(table: string, entity: Record<string, unknown>) {
    await this.ensure();
    const r = await this.call("POST", `/${table}`, entity, { Prefer: "return-no-content" });
    if (!r.ok) await this.fail(r, `add to ${table}`);
  }
  private entityPath = (table: string, pk: string, rk: string) => `/${table}(PartitionKey='${encodeURIComponent(pk)}',RowKey='${encodeURIComponent(rk)}')`;
  private async upsert(table: string, pk: string, rk: string, props: Record<string, unknown>) {
    await this.ensure();
    const r = await this.call("PUT", this.entityPath(table, pk, rk), { PartitionKey: pk, RowKey: rk, ...props });
    if (!r.ok) await this.fail(r, `save to ${table}`);
  }
  private async get(table: string, pk: string, rk: string): Promise<Record<string, unknown> | undefined> {
    await this.ensure();
    const r = await this.call("GET", this.entityPath(table, pk, rk));
    if (r.status === 404) return undefined;
    if (!r.ok) await this.fail(r, `read ${table}`);
    return JSON.parse(await r.text()) as Record<string, unknown>;
  }
  private async remove(table: string, pk: string, rk: string) {
    await this.ensure();
    const r = await this.call("DELETE", this.entityPath(table, pk, rk), undefined, { "If-Match": "*" });
    if (!r.ok && r.status !== 404) await this.fail(r, `remove from ${table}`);
  }
  /** The first `limit` entries in table order (newest first for the logs), following continuation pages. */
  private async list(table: string, limit: number, filter = ""): Promise<Record<string, unknown>[]> {
    await this.ensure();
    const out: Record<string, unknown>[] = [];
    let next = "";
    do {
      const r = await this.call("GET", `/${table}()`, undefined, {}, `${filter ? `$filter=${encodeURIComponent(filter)}&` : ""}$top=${Math.min(1000, limit - out.length)}${next}`);
      if (!r.ok) await this.fail(r, `read ${table}`);
      out.push(...((JSON.parse(await r.text()) as { value: Record<string, unknown>[] }).value ?? []));
      const pk = r.headers.get("x-ms-continuation-NextPartitionKey");
      const rk = r.headers.get("x-ms-continuation-NextRowKey");
      next = pk ? `&NextPartitionKey=${encodeURIComponent(pk)}${rk ? `&NextRowKey=${encodeURIComponent(rk)}` : ""}` : "";
    } while (next && out.length < limit);
    return out;
  }
  private static payload<T>(rows: Record<string, unknown>[]): T[] {
    return rows.flatMap((r) => {
      try {
        return [JSON.parse(String(r.Data)) as T];
      } catch {
        return [];
      }
    });
  }

  async appendAction(e: ActionEntry) {
    await this.insert(TABLES.actions, { ...logKeys(new Date(e.at)), Env: e.env, Actor: e.actor ?? "", Data: JSON.stringify(e) });
  }
  async readActions(limit: number) {
    return TableStore.payload<ActionEntry>(await this.list(TABLES.actions, limit));
  }
  async appendAccess(e: AccessEntry) {
    await this.insert(TABLES.access, { ...logKeys(new Date(e.at)), User: e.user, Event: e.event, Data: JSON.stringify(e) });
  }
  async readAccess(limit: number) {
    return TableStore.payload<AccessEntry>(await this.list(TABLES.access, limit));
  }
  async getProfile(user: string) {
    const r = await this.get(TABLES.profiles, "profile", hashKey(user.toLowerCase()));
    return r ? (JSON.parse(String(r.Data)) as Profile) : undefined;
  }
  async putProfile(user: string, profile: Profile) {
    await this.upsert(TABLES.profiles, "profile", hashKey(user.toLowerCase()), { User: user, Data: JSON.stringify(profile) });
  }
  async getSession(id: string) {
    const r = await this.get(TABLES.sessions, "session", hashKey(id));
    if (!r) return undefined;
    const expiresAt = Number(r.ExpiresAt);
    if (!(expiresAt > Date.now())) {
      await this.remove(TABLES.sessions, "session", hashKey(id)).catch(() => undefined);
      return undefined;
    }
    return { data: String(r.Data), expiresAt };
  }
  async putSession(id: string, data: string, expiresAt: number) {
    await this.upsert(TABLES.sessions, "session", hashKey(id), { Data: data, ExpiresAt: String(expiresAt) });
  }
  async deleteSession(id: string) {
    await this.remove(TABLES.sessions, "session", hashKey(id));
  }
  async putRecord(collection: string, id: string, data: unknown) {
    checkRecordId(id);
    await this.upsert(TABLES.records, hashKey(collection), id, { Collection: collection, Data: JSON.stringify(data) });
  }
  async getRecord<T>(collection: string, id: string) {
    checkRecordId(id);
    const r = await this.get(TABLES.records, hashKey(collection), id);
    return r ? (JSON.parse(String(r.Data)) as T) : undefined;
  }
  async listRecords<T>(collection: string, limit = 1000) {
    const rows = await this.list(TABLES.records, limit, `PartitionKey eq '${hashKey(collection)}'`);
    return rows.flatMap((r) => {
      try {
        return [{ id: String(r.RowKey), data: JSON.parse(String(r.Data)) as T }];
      } catch {
        return [];
      }
    });
  }
  /**
   * Read the published value of an application-state key, including its Azure
   * ETag. The metadata row points to immutable generation chunks. Old
   * generations are retained so concurrent readers can finish safely.
   *
   * Called by: getState and mutateState. No business logic belongs here.
   */
  private async stateVersion(key: string): Promise<{ value?: string; etag?: string }> {
    const id = hashKey(key);
    await this.ensure();
    const response = await this.call("GET", this.entityPath(TABLES.profiles, "state", id));
    if (response.status === 404) return {};
    if (!response.ok) await this.fail(response, "read application state");
    const meta = JSON.parse(await response.text()) as Record<string, unknown>;
    const count = Number(meta.Chunks);
    if (!Number.isInteger(count) || count < 0 || count > 256) throw new Error("Invalid stored state chunk count");
    const generation = String(meta.Generation ?? "");
    if (!/^[0-9a-f]{24}$/.test(generation)) throw new Error("Invalid stored state generation");
    const parts: string[] = [];
    for (let i = 0; i < count; i++) {
      const chunk = await this.get(TABLES.profiles, "state-chunk", `${id}-${generation}-${i}`);
      if (!chunk || typeof chunk.Data !== "string") throw new Error("Stored state is incomplete");
      parts.push(chunk.Data);
    }
    const etag = response.headers.get("etag") ?? response.headers.get("ETag") ?? undefined;
    return { value: parts.join(""), etag };
  }

  /**
   * Get a previously persisted value, or undefined when no value has been saved.
   * Called by the domain repositories for switch-off, checklist and snapshots.
   * This read never changes application or Dataverse state.
   */
  async getState(key: string): Promise<string | undefined> {
    return (await this.stateVersion(key)).value;
  }

  /**
   * Unconditionally replace an application-state value using the same safe
   * ETag path as mutateState. This is a last-writer-wins operation by design;
   * domain read/modify/write logic MUST use mutateState instead.
   */
  async putState(key: string, value: string): Promise<void> {
    await this.mutateState(key, () => value);
  }

  /**
   * Atomically mutate a state document through Azure Table Storage ETags.
   *
   * Called by: SnapshotRepository (drift), operation locks, monitoring results and the alert outbox.
   * Each attempt stages immutable chunks, then publishes the
   * generation with If-Match (existing) or POST (new). On 409/412 another writer
   * won, so the updater is rerun against the latest published value.
   *
   * Writes: Azure Table Storage only. Errors are propagated to API callers.
   * The updater must be pure: it may run more than once on contention.
   */
  async mutateState(key: string, update: (previous: string | undefined) => string): Promise<void> {
    const id = hashKey(key);
    await this.ensure();
    for (let attempt = 0; attempt < 6; attempt++) {
      const before = await this.stateVersion(key);
      const next = update(before.value);
      // Bound chunks well under Azure Table Storage's 64 KiB string limit.
      const chunks = next.match(/[\s\S]{1,16000}/g) ?? [];
      if (chunks.length > 256) throw new Error("Stored state exceeds the supported size");
      const generation = randomBytes(12).toString("hex");
      for (let i = 0; i < chunks.length; i++) {
        await this.upsert(TABLES.profiles, "state-chunk", `${id}-${generation}-${i}`, { Data: chunks[i] });
      }
      const entity = { PartitionKey: "state", RowKey: id, Generation: generation, Chunks: chunks.length };
      let published;
      if (before.value === undefined) {
        // Insert is conditional: 409 means someone else inserted first.
        published = await this.call("POST", `/${TABLES.profiles}`, entity, { Prefer: "return-no-content" });
      } else {
        // Without a response ETag we cannot guarantee a safe distributed update.
        if (!before.etag) throw new Error("Azure Table Storage did not return an ETag for shared state");
        published = await this.call("PUT", this.entityPath(TABLES.profiles, "state", id), entity, { "If-Match": before.etag });
      }
      if (published.ok) return;
      if (published.status !== 409 && published.status !== 412) await this.fail(published, "publish shared state");
      if (attempt < 5) await new Promise((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
    }
    throw new Error("Shared state was updated concurrently too many times; retry the operation");
  }
}

/** Table Storage when PCX_STORAGE is set (a connection string, or UseDevelopmentStorage=true for Azurite); files otherwise. */
export function storeFromEnv(env: NodeJS.ProcessEnv = process.env): Store {
  const cs = env.PCX_STORAGE?.trim();
  return cs ? new TableStore(parseConnectionString(cs)) : new FileStore();
}
