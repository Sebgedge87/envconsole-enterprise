/**
 * Tenant-aware storage. A Backend holds raw values by partition and key; the partition is always the
 * organisation id. Code never touches a Backend directly: it asks for an OrgStore with a context, and
 * every key it uses is inside that organisation's partition. There is no method that reads across
 * organisations.
 */
import { checkContext, TenancyError, type TenantContext } from "../tenancy/context.js";

/** A stored value with its version tag, for conditional writes. */
export interface Versioned {
  value: string;
  etag: string;
}

/** Raw storage. `partition` is always an organisation id; keys are slash-separated paths. */
export interface Backend {
  get(partition: string, key: string): Promise<Versioned | undefined>;
  /** Writes `value`. With `ifMatch`, writes only when the stored etag matches (`null` = only when absent); returns false when it didn't. */
  put(partition: string, key: string, value: string, ifMatch?: string | null): Promise<boolean>;
  delete(partition: string, key: string): Promise<void>;
  /** Keys in the partition that start with `prefix`, in key order. */
  list(partition: string, prefix: string): Promise<string[]>;
}

const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;

/** Throws unless `path` is one or more valid segments separated by "/". */
export function assertPath(path: string, what = "key"): void {
  if (typeof path !== "string" || !path.split("/").every((s) => SEGMENT.test(s))) throw new TenancyError(`Not a valid ${what}: ${JSON.stringify(path)}`);
}

/** Raised when a conditional update keeps losing to other writers. */
export class ConflictError extends Error {}

/** One organisation's view of storage. Made only from a checked context. */
export class OrgStore {
  readonly orgId: string;

  constructor(private readonly backend: Backend, ctx: TenantContext) {
    this.orgId = checkContext(ctx).orgId;
  }

  /** Saves a JSON record at `collection/id`. */
  async putRecord(collection: string, id: string, data: unknown): Promise<void> {
    const key = this.recordKey(collection, id);
    await this.backend.put(this.orgId, key, JSON.stringify(data));
  }

  /** Saves a record only if it doesn't exist yet; returns false when it already did. */
  async createRecord(collection: string, id: string, data: unknown): Promise<boolean> {
    return this.backend.put(this.orgId, this.recordKey(collection, id), JSON.stringify(data), null);
  }

  /** Reads a record, or undefined. */
  async getRecord<T>(collection: string, id: string): Promise<T | undefined> {
    const v = await this.backend.get(this.orgId, this.recordKey(collection, id));
    return v ? (JSON.parse(v.value) as T) : undefined;
  }

  /** Lists the records directly in a collection, in id order. */
  async listRecords<T>(collection: string, limit = 1000): Promise<{ id: string; data: T }[]> {
    assertPath(collection, "collection");
    const prefix = `rec/${collection}/`;
    const keys = (await this.backend.list(this.orgId, prefix)).filter((k) => !k.slice(prefix.length).includes("/")).slice(0, limit);
    const out: { id: string; data: T }[] = [];
    for (const k of keys) {
      const v = await this.backend.get(this.orgId, k);
      if (v) out.push({ id: k.slice(prefix.length), data: JSON.parse(v.value) as T });
    }
    return out;
  }

  /**
   * Updates a record with a conditional write: reads it, runs `update`, and writes only if nobody else
   * wrote in between, retrying a few times. `update` may throw to refuse. Returns the record written.
   */
  async mutateRecord<T>(collection: string, id: string, update: (previous: T | undefined) => T, attempts = 20): Promise<T> {
    const k = this.recordKey(collection, id);
    for (let i = 0; i < attempts; i++) {
      const cur = await this.backend.get(this.orgId, k);
      const next = update(cur ? (JSON.parse(cur.value) as T) : undefined);
      if (await this.backend.put(this.orgId, k, JSON.stringify(next), cur ? cur.etag : null)) return next;
    }
    throw new ConflictError(`Too many writers on ${collection}/${id}; try again.`);
  }

  /** Removes a record (no error when it isn't there). */
  async deleteRecord(collection: string, id: string): Promise<void> {
    await this.backend.delete(this.orgId, this.recordKey(collection, id));
  }

  /** Removes every record and piece of state under `path/` (for example "env/acme"). Returns how many went. */
  async deleteUnder(path: string): Promise<number> {
    assertPath(path, "path");
    const keys = [...(await this.backend.list(this.orgId, `rec/${path}/`)), ...(await this.backend.list(this.orgId, `state/${path}/`))];
    for (const k of keys) await this.backend.delete(this.orgId, k);
    return keys.length;
  }

  /** Reads a piece of state, or undefined. */
  async getState(key: string): Promise<string | undefined> {
    assertPath(key, "state key");
    return (await this.backend.get(this.orgId, `state/${key}`))?.value;
  }

  /** Writes a piece of state. */
  async putState(key: string, value: string): Promise<void> {
    assertPath(key, "state key");
    await this.backend.put(this.orgId, `state/${key}`, value);
  }

  /** Removes a piece of state (no error when it isn't there). */
  async deleteState(key: string): Promise<void> {
    assertPath(key, "state key");
    await this.backend.delete(this.orgId, `state/${key}`);
  }

  /**
   * Updates state with a conditional write: reads it, runs `update`, and writes only if nobody else
   * wrote in between, retrying a few times. Returns the value written.
   */
  async mutateState(key: string, update: (previous: string | undefined) => string, attempts = 20): Promise<string> {
    assertPath(key, "state key");
    const k = `state/${key}`;
    for (let i = 0; i < attempts; i++) {
      const cur = await this.backend.get(this.orgId, k);
      const next = update(cur?.value);
      if (await this.backend.put(this.orgId, k, next, cur ? cur.etag : null)) return next;
    }
    throw new ConflictError(`Too many writers on ${key}; try again.`);
  }

  private recordKey(collection: string, id: string): string {
    assertPath(collection, "collection");
    assertPath(id, "record id");
    if (id.includes("/")) throw new TenancyError("A record id can't contain '/'.");
    return `rec/${collection}/${id}`;
  }
}

/** Storage held in memory, for tests and demo mode. */
export class MemoryBackend implements Backend {
  private readonly data = new Map<string, Map<string, Versioned>>();
  private n = 0;

  /** Reads a value. */
  async get(partition: string, key: string): Promise<Versioned | undefined> {
    return this.data.get(partition)?.get(key);
  }

  /** Writes a value, conditionally when `ifMatch` is given. */
  async put(partition: string, key: string, value: string, ifMatch?: string | null): Promise<boolean> {
    let p = this.data.get(partition);
    if (!p) {
      p = new Map();
      this.data.set(partition, p);
    }
    const cur = p.get(key);
    if (ifMatch !== undefined && (ifMatch === null ? cur !== undefined : cur?.etag !== ifMatch)) return false;
    p.set(key, { value, etag: String(++this.n) });
    return true;
  }

  /** Removes a value. */
  async delete(partition: string, key: string): Promise<void> {
    this.data.get(partition)?.delete(key);
  }

  /** Lists keys with a prefix. */
  async list(partition: string, prefix: string): Promise<string[]> {
    return [...(this.data.get(partition)?.keys() ?? [])].filter((k) => k.startsWith(prefix)).sort((a, b) => {
      if (a < b) return -1;
      if (a > b) return 1;
      return 0;
    });
  }
}
