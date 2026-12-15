import type { EnvConfig } from "./config.js";
import type { TokenSource } from "./auth.js";
import { PolicyError } from "./errors.js";
import { trackingStore } from "./tracking.js";

/** Raised when a change is attempted in read-only (health-check) mode. */
export class ReadOnlyError extends PolicyError {}

/** An error answer from Dataverse, with its HTTP status and error code, so callers can tell "not supported" (400) from "no permission" (403) and the like. */
export class DataverseError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string
  ) {
    super(message);
  }
}

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{
  status: number;
  ok: boolean;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}>;

export interface ClientOptions {
  fetchImpl?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  maxRetries?: number;
  /** Health-check (read-only) mode: anything other than a read is refused before it's sent. */
  readOnly?: boolean;
  /** Stops reading when the person cancels (or closes the page): no further requests are sent. */
  signal?: AbortSignal;
  /**
   * Reads (GET) in the environments it lists go through the reader app; changes, and WhoAmI (which
   * must say who the person is), always use the person's own sign-in.
   */
  appReads?: { tokens: TokenSource; urls: () => Set<string> };
  /** Told about each request (and rows read so far), to show what a long read is doing. */
  onActivity?: (env: EnvConfig, e: { path: string; rows?: number }) => void;
}

/** Thrown when a read was stopped because the person cancelled it. */
export class CancelledError extends Error {
  constructor() {
    super("Stopped.");
  }
}

/**
 * A signal for one request, stopped when `parent` is (the person cancelled) or after `timeoutMs`.
 * Node's fetch keeps its listener on the signal it's given until memory is cleaned up, not when the
 * request ends, so passing one long-lived signal to hundreds of requests (a health check) piles them up.
 * Each request gets its own signal instead, and its link to the parent is removed as soon as it's done.
 */
export function requestSignal(parent?: AbortSignal, timeoutMs?: number): { signal: AbortSignal | undefined; done: () => void } {
  if (!parent && !timeoutMs) return { signal: undefined, done: () => undefined };
  const c = new AbortController();
  const stop = () => c.abort(parent?.reason);
  if (parent?.aborted) c.abort(parent.reason);
  else parent?.addEventListener("abort", stop, { once: true });
  const timer = timeoutMs ? setTimeout(() => c.abort(new DOMException("The request took too long", "TimeoutError")), timeoutMs) : undefined;
  timer?.unref?.();
  return {
    signal: c.signal,
    done: () => {
      parent?.removeEventListener("abort", stop);
      if (timer) clearTimeout(timer);
    }
  };
}

const API = "/api/data/v9.2/";

/** Thin Dataverse Web API client for one environment. */
export class DataverseClient {
  private readonly fetchImpl: FetchLike;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly maxRetries: number;
  readonly readOnly: boolean;
  private readonly signal?: AbortSignal;
  private readonly appReads?: ClientOptions["appReads"];
  private readonly onActivity?: ClientOptions["onActivity"];

  constructor(
    readonly env: EnvConfig,
    private readonly tokens: TokenSource,
    opts: ClientOptions = {}
  ) {
    this.fetchImpl = opts.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.maxRetries = opts.maxRetries ?? 4;
    this.readOnly = opts.readOnly === true;
    this.signal = opts.signal;
    this.appReads = opts.appReads;
    this.onActivity = opts.onActivity;
  }

  /** Whether reads in this environment go through the reader app. */
  get readsAsApp(): boolean {
    return !!this.appReads?.urls().has(this.env.url.toLowerCase());
  }

  /** Builds an absolute URL for a relative API path, refusing anything that could leave this environment. */
  url(path: string): string {
    if (/^[a-z]+:/i.test(path) || path.startsWith("/") || path.includes("..") || path.includes("\\")) {
      throw new Error(`Refusing unsafe API path: ${path}`);
    }
    return this.env.url + API + path;
  }

  private sameEnv(absolute: string): boolean {
    try {
      const u = new URL(absolute);
      return u.origin === this.env.url && u.pathname.startsWith(API);
    } catch {
      return false;
    }
  }

  async requestAbsolute<T>(method: string, absolute: string, body?: unknown, extraHeaders: Record<string, string> = {}): Promise<T> {
    if (!this.sameEnv(absolute)) throw new Error(`Refusing to send a token outside ${this.env.url}`);
    if (this.readOnly && method.toUpperCase() !== "GET") throw new ReadOnlyError(`Read-only mode: nothing can be changed in ${this.env.label || this.env.name}.`);
    let attempt = 0;
    this.onActivity?.(this.env, { path: absolute.slice(this.env.url.length + API.length) });
    trackingStore.getStore()?.activity(this.env.name, { path: absolute.slice(this.env.url.length + API.length) });
    for (;;) {
      if (this.signal?.aborted) throw new CancelledError();
      const asApp = method.toUpperCase() === "GET" && this.readsAsApp && !/\/WhoAmI(\?|$)/.test(absolute);
      const token = await (asApp ? this.appReads!.tokens : this.tokens).token(this.env.url);
      const headers: Record<string, string> = {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        "OData-MaxVersion": "4.0",
        "OData-Version": "4.0",
        Prefer: 'odata.include-annotations="OData.Community.Display.V1.FormattedValue",odata.maxpagesize=500',
        ...extraHeaders
      };
      const init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal } = { method, headers };
      const linked = requestSignal(this.signal);
      if (linked.signal) init.signal = linked.signal;
      if (body !== undefined) {
        headers["Content-Type"] = "application/json; charset=utf-8";
        init.body = JSON.stringify(body);
      }
      let res: Awaited<ReturnType<FetchLike>>;
      let text: string;
      try {
        res = await this.fetchImpl(absolute, init);
        text = await res.text();
      } catch (e) {
        if (this.signal?.aborted) throw new CancelledError();
        throw e;
      } finally {
        linked.done();
      }
      if ((res.status === 429 || res.status === 503 || res.status === 502) && attempt < this.maxRetries) {
        const ra = Number(res.headers.get("Retry-After"));
        const wait = Number.isFinite(ra) && ra > 0 ? Math.min(ra, 60) * 1000 : 1000 * 2 ** attempt;
        attempt++;
        await this.sleep(wait);
        continue;
      }
      if (!res.ok) {
        let message = `HTTP ${res.status}`;
        let code: string | undefined;
        try {
          const j = JSON.parse(text) as { error?: { message?: string; code?: string } };
          if (j.error?.message) message = j.error.message;
          code = j.error?.code;
        } catch {
          if (text) message += `: ${text.slice(0, 200)}`;
        }
        throw new DataverseError(`${this.env.name}: ${message}`, res.status, code);
      }
      if (!text) return undefined as T;
      return JSON.parse(text) as T;
    }
  }

  request<T>(method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<T> {
    return this.requestAbsolute<T>(method, this.url(path), body, headers);
  }

  get<T>(path: string): Promise<T> {
    return this.request<T>("GET", path);
  }

  /** Follows @odata.nextLink until all rows are read (or `max` is reached). */
  async getAll<T>(path: string, max = 20_000, onPage?: (rowsSoFar: number) => void): Promise<T[]> {
    const rows: T[] = [];
    let next: string | undefined = this.url(path);
    while (next && rows.length < max) {
      const page: { value?: T[]; "@odata.nextLink"?: string } = await this.requestAbsolute("GET", next);
      rows.push(...(page.value ?? []));
      onPage?.(rows.length);
      this.onActivity?.(this.env, { path, rows: rows.length });
      trackingStore.getStore()?.activity(this.env.name, { path, rows: rows.length });
      next = page["@odata.nextLink"];
    }
    return rows.slice(0, max);
  }

  /** Updates an existing row. If-Match: * stops PATCH from creating a row when the ID is wrong. */
  async update(entitySet: string, id: string, body: Record<string, unknown>): Promise<void> {
    if (!/^[a-z_]+$/i.test(entitySet)) throw new Error(`Bad entity set: ${entitySet}`);
    assertGuid(id);
    return this.request<void>("PATCH", `${entitySet}(${id})`, body, { "If-Match": "*" });
  }
}

const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Whether a string is a GUID (a Dataverse record ID). */
export function isGuid(s: string): boolean {
  return GUID_RE.test(s);
}

/** Throws unless a string is a GUID. Used before an ID goes into a request address. */
export function assertGuid(s: string): void {
  if (!isGuid(s)) throw new Error(`Not a valid ID: ${s}`);
}

/** Escapes a value for use inside an OData string literal. */
export function odataString(s: string): string {
  return `'${s.replace(/'/g, "''")}'`;
}

/** An OData string literal that is also safe inside the query string: quotes doubled, then &, #, + and the like percent-encoded, so a name can't end the filter or add another query option. */
export function odataValue(s: string): string {
  return `'${encodeURIComponent(s.replace(/'/g, "''"))}'`;
}
