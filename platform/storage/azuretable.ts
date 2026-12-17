/**
 * The store's Backend on Azure Table Storage, for the hosted site. One table; the partition key is the
 * organisation id, so no query can cross organisations. No SDK: the Table REST API is called directly,
 * signed with a bearer token (managed identity) or a Shared Key (Azurite, local testing).
 *
 * Values are split over several properties (V0, V1, …) because one string property holds at most 64 KB;
 * an entity holds 1 MB, so a value is capped at MAX_VALUE_CHARS. Writes use ETags for conditional updates.
 */
import { trimChar } from "../kernel/text.js";
import { createHmac } from "node:crypto";
import type { Backend } from "./store.js";

/** How requests are signed. */
export type TableAuth =
  | { kind: "token"; token: () => Promise<string> }
  | { kind: "sharedKey"; account: string; key: string };

/** What the backend needs. */
export interface AzureTableOptions {
  /** e.g. https://example.table.core.windows.net or http://127.0.0.1:10002/devstoreaccount1 */
  endpoint: string;
  table: string;
  auth: TableAuth;
  fetch?: typeof fetch;
}

const CHUNK = 30_000;
const MAX_CHUNKS = 14;
/** The largest value one key can hold. */
export const MAX_VALUE_CHARS = CHUNK * MAX_CHUNKS;

/** A failure from the Table service, with its HTTP status. */
export class TableError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

// Keys are made of [A-Za-z0-9._-] and "/"; RowKey can't hold "/", so it becomes "|", which sorts after
// every other key character, keeping prefix order. "~" sorts after "|", so it bounds a prefix scan.
const toRow = (key: string) => key.replace(/\//g, "|");
const fromRow = (row: string) => row.replace(/\|/g, "/");
const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** Splits a value into the entity's V0..Vn properties. */
export function toProperties(value: string): Record<string, string | number> {
  if (value.length > MAX_VALUE_CHARS) throw new TableError(413, `The value is too large for one record (${value.length} characters; at most ${MAX_VALUE_CHARS}).`);
  const props: Record<string, string | number> = {};
  let n = 0;
  for (let i = 0; i < value.length || n === 0; i += CHUNK) props[`V${n++}`] = value.slice(i, i + CHUNK);
  props.N = n;
  return props;
}

/** Joins V0..Vn back into the value. */
export function fromProperties(e: Record<string, unknown>): string {
  const n = Number(e.N ?? 1);
  let out = "";
  for (let i = 0; i < n; i++) out += String(e[`V${i}`] ?? "");
  return out;
}

/** The Backend on Azure Table Storage. */
export class AzureTableBackend implements Backend {
  private readonly f: typeof fetch;
  private readonly base: string;

  constructor(private readonly o: AzureTableOptions) {
    this.f = o.fetch ?? fetch;
    this.base = trimChar(o.endpoint, "/", "end");
    if (!/^[A-Za-z][A-Za-z0-9]{2,62}$/.test(o.table)) throw new TableError(400, "Table names are 3 to 63 letters and digits, starting with a letter.");
  }

  private async headers(resource: string, extra: Record<string, string> = {}): Promise<Record<string, string>> {
    const date = new Date().toUTCString();
    const h: Record<string, string> = { "x-ms-date": date, "x-ms-version": "2020-12-06", accept: "application/json;odata=nometadata", dataserviceversion: "3.0;NetFx", maxdataserviceversion: "3.0;NetFx", ...extra };
    if (this.o.auth.kind === "token") h.authorization = `Bearer ${await this.o.auth.token()}`;
    else {
      // Shared Key Lite for the Table service: date and the canonical resource (without the query).
      // The canonical resource is "/" + account + the request's path (Azurite's path already starts with the account).
      const path = trimChar(new URL(this.base).pathname, "/", "end");
      const canonical = `/${this.o.auth.account}${path}/${resource.split("?")[0]}`;
      const sig = createHmac("sha256", Buffer.from(this.o.auth.key, "base64")).update(`${date}\n${canonical}`, "utf8").digest("base64");
      h.authorization = `SharedKeyLite ${this.o.auth.account}:${sig}`;
    }
    return h;
  }

  private entity(partition: string, key: string) {
    return `${this.o.table}(PartitionKey=${encodeURIComponent(lit(partition))},RowKey=${encodeURIComponent(lit(toRow(key)))})`;
  }

  private async send(method: string, resource: string, extra: Record<string, string> = {}, body?: unknown): Promise<Response> {
    return this.f(`${this.base}/${resource}`, {
      method,
      headers: await this.headers(resource, { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...extra }),
      ...(body !== undefined ? { body: JSON.stringify(body) } : {})
    });
  }

  private static async fail(r: Response, what: string): Promise<never> {
    const text = await r.text().catch(() => "");
    const code = /"code"\s*:\s*"([^"]+)"/.exec(text)?.[1];
    throw new TableError(r.status, `Azure Table storage refused to ${what} (${r.status}${code ? (" " + code) : ""}).`);
  }

  /** Creates the table if it isn't there yet. */
  async ensureTable(): Promise<void> {
    const r = await this.send("POST", "Tables", { prefer: "return-no-content" }, { TableName: this.o.table });
    if (r.status !== 204 && r.status !== 201 && r.status !== 409) await AzureTableBackend.fail(r, "create the table");
  }

  /** Reads one key. */
  async get(partition: string, key: string): Promise<{ value: string; etag: string } | undefined> {
    const r = await this.send("GET", this.entity(partition, key));
    if (r.status === 404) return undefined;
    if (!r.ok) await AzureTableBackend.fail(r, "read");
    const e = (await r.json()) as Record<string, unknown>;
    return { value: fromProperties(e), etag: r.headers.get("etag") ?? String(e["odata.etag"] ?? "") };
  }

  /** Writes one key: always (ifMatch undefined), only if absent (null), or only if unchanged (an ETag). */
  async put(partition: string, key: string, value: string, ifMatch?: string | null): Promise<boolean> {
    const props = { PartitionKey: partition, RowKey: toRow(key), ...toProperties(value) };
    if (ifMatch === null) {
      const r = await this.send("POST", this.o.table, { prefer: "return-no-content" }, props);
      if (r.status === 409) return false;
      if (!r.ok) await AzureTableBackend.fail(r, "save");
      return true;
    }
    const r = await this.send("PUT", this.entity(partition, key), ifMatch ? { "if-match": ifMatch } : {}, props);
    if (ifMatch && (r.status === 412 || r.status === 404)) return false;
    if (!r.ok) await AzureTableBackend.fail(r, "save");
    return true;
  }

  /** Removes one key (no error when it isn't there). */
  async delete(partition: string, key: string): Promise<void> {
    const r = await this.send("DELETE", this.entity(partition, key), { "if-match": "*" });
    if (r.status !== 404 && !r.ok) await AzureTableBackend.fail(r, "delete");
  }

  /** Lists the keys in a partition that start with a prefix, in order. */
  async list(partition: string, prefix: string): Promise<string[]> {
    const lo = toRow(prefix);
    const filter = `PartitionKey eq ${lit(partition)} and RowKey ge ${lit(lo)} and RowKey lt ${lit(lo + "~")}`;
    const out: string[] = [];
    let next = "";
    for (let page = 0; page < 10_000; page++) {
      const r = await this.send("GET", `${this.o.table}()?$filter=${encodeURIComponent(filter)}&$select=RowKey${next}`);
      if (!r.ok) await AzureTableBackend.fail(r, "list");
      const body = (await r.json()) as { value: { RowKey: string }[] };
      out.push(...body.value.map((e) => fromRow(e.RowKey)).filter((k) => k.startsWith(prefix)));
      const np = r.headers.get("x-ms-continuation-nextpartitionkey");
      const nr = r.headers.get("x-ms-continuation-nextrowkey");
      if (!np && !nr) return out;
      next = `${np ? ("&NextPartitionKey=" + encodeURIComponent(np)) : ""}${nr ? ("&NextRowKey=" + encodeURIComponent(nr)) : ""}`;
    }
    return out;
  }
}
