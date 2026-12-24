/**
 * The connector contract (design pack 2). Each connector declares the hosts it may reach, the
 * permissions it needs in a client's tenant and the token audience; `createReader` gives back a
 * reader that can only send GET, only to those hosts, with one error shape for every connector.
 * There is no way to get a writing client here: writes go through the change route (writer.ts).
 */

/** The connectors. */
export type ConnectorId = "dataverse" | "business-central" | "sharepoint" | "graph" | "azure" | "app-insights" | "power-automate" | "msrc";

/** What a connector declares about itself. */
export interface ConnectorManifest {
  id: ConnectorId;
  name: string;
  /** The only hosts it may reach (matched against the whole host name). */
  hosts: RegExp[];
  /** Shown to the admin when connecting a client. */
  tenantPermissions: string[];
  /** Off unless the client has this add-on. */
  addOn?: "business-central" | "sharepoint";
  /** The token audience for a base address (for example the Dataverse environment's own URL). */
  resource: (base: string) => string;
}

/** What kind of failure, so pages can say what to do. */
export type ConnectorErrorKind = "sign-in" | "consent" | "permission" | "not-found" | "busy" | "unavailable" | "bad-request" | "refused";

/** The one error shape every connector uses: a plain message and, where there is one, the fix. */
export class ConnectorError extends Error {
  constructor(
    readonly kind: ConnectorErrorKind,
    message: string,
    readonly connector: ConnectorId,
    readonly status?: number,
    readonly fix?: string
  ) {
    super(message);
  }
}

/** Gives a bearer token for a resource (already scoped to one organisation and client). */
export interface TokenSource {
  token(resource: string): Promise<string>;
}

/** Reads from one environment, site or subscription. */
export interface Reader {
  readonly connector: ConnectorId;
  readonly base: string;
  /** One GET, answered as JSON. */
  get<T>(path: string): Promise<T>;
  /** One GET, answered as text (CSV reports). */
  text(path: string): Promise<string>;
  /** Follows nextLink paging until every row is read, or `max`. */
  all<T>(path: string, max?: number): Promise<T[]>;
}

/** The fetch a reader or writer uses (injected in tests). */
export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; signal?: AbortSignal }) => Promise<Response>;

/** What a reader needs. */
export interface ReaderOptions {
  /** The address paths are relative to, e.g. https://example.crm11.dynamics.com/api/data/v9.2/ */
  base: string;
  tokens: TokenSource;
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  maxRetries?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  headers?: Record<string, string>;
  /** Told about every request sent, for run limits and support. */
  onRead?: (connector: ConnectorId) => void;
}

/** Whether a host is one the connector may reach. */
export function hostAllowed(m: ConnectorManifest, url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  return u.protocol === "https:" && !u.username && !u.password && m.hosts.some((h) => h.test(u.hostname));
}

const AADSTS_CONSENT = /AADSTS(65001|65004|700016|500011|90094)/;

/** Turns an HTTP failure into the shared error, with the message the service gave when there is one. */
export function errorFor(m: ConnectorManifest, status: number, body: string): ConnectorError {
  let said = "";
  try {
    const j = JSON.parse(body) as { error?: { message?: string } | string; message?: string; error_description?: string };
    said = (typeof j.error === "object" ? j.error?.message : undefined) ?? j.error_description ?? j.message ?? "";
  } catch {
    said = body.slice(0, 200);
  }
  const tail = said ? ` ${m.name} said: ${said}` : "";
  if (AADSTS_CONSENT.test(said)) return new ConnectorError("consent", `The client's tenant hasn't consented to the console for ${m.name}.${tail}`, m.id, status, `Ask the client's admin to consent. Needed: ${m.tenantPermissions.join(", ")}.`);
  if (status === 401) return new ConnectorError("sign-in", `Signing in to ${m.name} didn't work.${tail}`, m.id, status, "Sign in again, or check the client's connection in Admin › Clients.");
  if (status === 403) return new ConnectorError("permission", `${m.name} refused: the account doesn't have the access needed.${tail}`, m.id, status, `Needed: ${m.tenantPermissions.join(", ")}.`);
  if (status === 404) return new ConnectorError("not-found", `${m.name} couldn't find that.${tail}`, m.id, status);
  if (status === 429) return new ConnectorError("busy", `${m.name} is busy; try again in a minute.`, m.id, status);
  if (status >= 500) return new ConnectorError("unavailable", `${m.name} isn't answering properly (${status}); try again later.`, m.id, status);
  return new ConnectorError("bad-request", `${m.name} couldn't read that (${status}).${tail}`, m.id, status);
}

/** Makes a GET-only reader for one base address of a connector. */
export function createReader(m: ConnectorManifest, o: ReaderOptions): Reader {
  const base = o.base.endsWith("/") ? o.base : `${o.base}/`;
  if (!hostAllowed(m, base)) throw new ConnectorError("refused", `${m.name} can't be read at ${base}: that address isn't one of its hosts.`, m.id);
  const f = o.fetch ?? (globalThis.fetch as FetchLike);
  const sleep = o.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const retries = o.maxRetries ?? 4;
  const resource = m.resource(base);

  const resolve = (path: string) => {
    if (/^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith("/") || path.startsWith("\\") || /(^|\/)(\.|%2e){2}(\/|$|\?)/i.test(path) || path.includes("\\") || !new URL(base + path).href.startsWith(new URL(base).href)) {
      throw new ConnectorError("refused", `Refusing an unsafe path for ${m.name}: ${path}`, m.id);
    }
    return base + path;
  };

  const send = async (url: string, accept: string): Promise<string> => {
    // The method is fixed: a reader has no way to send anything but GET.
    if (!hostAllowed(m, url) || !url.startsWith(new URL(base).origin + "/")) throw new ConnectorError("refused", `Refusing to send a token to ${new URL(url).host} for ${m.name}.`, m.id);
    for (let attempt = 0; ; attempt++) {
      if (o.signal?.aborted) throw new ConnectorError("refused", "Stopped.", m.id);
      const c = new AbortController();
      const stop = () => c.abort();
      o.signal?.addEventListener("abort", stop, { once: true });
      const timer = setTimeout(stop, o.timeoutMs ?? 60_000);
      let r: Response;
      let body: string;
      try {
        const tok = await o.tokens.token(resource);
        r = await f(url, { method: "GET", headers: { ...(tok ? { authorization: `Bearer ${tok}` } : {}), accept, ...o.headers }, signal: c.signal });
        body = await r.text();
      } catch (e) {
        if (e instanceof ConnectorError) throw e;
        throw new ConnectorError("unavailable", `${m.name} couldn't be reached (${(e as Error).message}).`, m.id);
      } finally {
        clearTimeout(timer);
        o.signal?.removeEventListener("abort", stop);
      }
      o.onRead?.(m.id);
      if ((r.status === 429 || r.status === 502 || r.status === 503) && attempt < retries) {
        const ra = Number(r.headers.get("retry-after"));
        await sleep(Number.isFinite(ra) && ra > 0 ? Math.min(ra, 60) * 1000 : 1000 * 2 ** attempt);
        continue;
      }
      if (!r.ok) throw errorFor(m, r.status, body);
      return body;
    }
  };

  const json = async <T>(url: string): Promise<T> => {
    const body = await send(url, "application/json");
    return (body ? JSON.parse(body) : undefined) as T;
  };

  return {
    connector: m.id,
    base,
    get: async <T>(path: string) => json<T>(resolve(path)),
    text: async (path: string) => send(resolve(path), "text/csv, text/plain, */*"),
    async all<T>(path: string, max = 20_000): Promise<T[]> {
      const rows: T[] = [];
      let next: string | undefined = resolve(path);
      while (next && rows.length < max) {
        const page: { value?: T[]; "@odata.nextLink"?: string; nextLink?: string } = await json(next);
        rows.push(...(page.value ?? []));
        next = page["@odata.nextLink"] ?? page.nextLink ?? undefined;
      }
      return rows.slice(0, max);
    }
  };
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Whether a string is a GUID. */
export function isGuid(s: string): boolean {
  return GUID.test(s);
}

/** Throws unless a string is a GUID; used before an id goes into an address. */
export function assertGuid(s: string): string {
  if (!GUID.test(s)) throw new ConnectorError("refused", `Not a valid id: ${s}`, "dataverse");
  return s;
}

/** An OData string literal, safe inside a query string: quotes doubled, then percent-encoded. */
export function odataValue(s: string): string {
  return `'${encodeURIComponent(s.replace(/'/g, "''"))}'`;
}
