import type { TokenSource } from "./auth.js";
import { SignInChainError } from "./recordruns.js";
import { signInProblem } from "./bcread.js";

/**
 * Reads from SharePoint: Microsoft Graph (graph.microsoft.com/v1.0) for sites, libraries, folder sizes,
 * sharing and the tenant's settings and usage report, and the SharePoint REST API (/_api/ on the tenant's
 * own *.sharepoint.com host) for site groups, site settings and items with their own permissions.
 * Only GET, only those hosts and paths, so whatever the signed-in account may do, nothing in SharePoint
 * can be changed through it.
 */

/** How SharePoint is named in sign-in messages, and the permissions a sign-in app needs for it. */
export const SP_API = { name: "SharePoint", permission: "the Microsoft Graph permissions Sites.Read.All and Reports.Read.All, and the SharePoint permission AllSites.Read" };

const GRAPH = "graph.microsoft.com";
const SP_HOST = /^[a-z0-9][a-z0-9-]{0,62}\.sharepoint\.com$/;

/** Reads SharePoint: Graph paths (/v1.0/…) and REST paths on a site (/_api/…). */
export interface SpRead {
  /** One Graph read. */
  graph<T = Record<string, unknown>>(path: string): Promise<T>;
  /** Every row of a Graph list, following @odata.nextLink on graph.microsoft.com (up to `pages` pages). */
  graphAll<T = Record<string, unknown>>(path: string, pages?: number): Promise<T[]>;
  /** A Graph read that answers with text (the usage reports are CSV, through a redirect). */
  graphText(path: string): Promise<string>;
  /** One SharePoint REST read on a site (`site` is its URL). */
  rest<T = Record<string, unknown>>(site: string, path: string): Promise<T>;
  /** Every row of a REST list, following its next link on the same host (up to `pages` pages). */
  restAll<T = Record<string, unknown>>(site: string, path: string, pages?: number): Promise<{ rows: T[]; more: boolean }>;
}

type Fetch = (url: string, init: { method: string; headers: Record<string, string>; signal?: AbortSignal; redirect?: "follow" }) => Promise<{ status: number; ok: boolean; text(): Promise<string> }>;

/** SharePoint or Graph refused or failed a read, with its HTTP status (401 and 403 mean a missing permission or role). */
export class SpReadError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

/** A Graph URL for a path, refusing anything but graph.microsoft.com/v1.0. */
export function spGraphUrl(path: string): URL {
  const url = path.startsWith("https://") ? new URL(path) : new URL(`https://${GRAPH}${path}`);
  if (url.hostname !== GRAPH) throw new Error("Graph reads go to graph.microsoft.com only.");
  if (!url.pathname.startsWith("/v1.0/")) throw new Error("Graph reads must be /v1.0/… paths.");
  return url;
}

/** A SharePoint REST URL for a site and path, refusing anything but https on a *.sharepoint.com host and /_api/ paths. */
export function spRestUrl(site: string, path: string): URL {
  const base = new URL(site);
  if (base.protocol !== "https:" || !SP_HOST.test(base.hostname.toLowerCase()) || base.username || base.password || base.port) throw new Error("SharePoint reads go to https://….sharepoint.com only.");
  const url = path.startsWith("https://") ? new URL(path) : new URL(`${base.origin}${base.pathname.replace(/\/+$/, "")}${path}`);
  if (url.hostname !== base.hostname) throw new Error("SharePoint reads stay on the site's own host.");
  if (!url.pathname.includes("/_api/")) throw new Error("SharePoint reads must be /_api/… paths.");
  return url;
}

/** A site's host as a token resource: https://contoso.sharepoint.com/. */
export function spResource(site: string): string {
  return `https://${new URL(site).hostname.toLowerCase()}/`;
}

async function failure(r: { status: number; text(): Promise<string> }, what: string): Promise<SpReadError> {
  const text = await r.text();
  let msg = text;
  try {
    const j = JSON.parse(text) as { error?: { message?: string | { value?: string } }; "odata.error"?: { message?: { value?: string } } };
    const m = j.error?.message ?? j["odata.error"]?.message;
    msg = (typeof m === "string" ? m : m?.value) ?? text;
  } catch {
    /* plain text */
  }
  return new SpReadError(`${what} (${r.status}): ${(msg || "no details").split("\n")[0]!.slice(0, 200)}`, r.status);
}

/**
 * Makes a reader for SharePoint that can only send GET requests to graph.microsoft.com/v1.0 and to /_api/
 * on *.sharepoint.com.
 * @param graphTokens Tokens for Microsoft Graph.
 * @param spTokens Tokens for the tenant's SharePoint host (asked for as https://contoso.sharepoint.com/).
 *
 * Called by: the SharePoint routes and `pcx sp`.
 */
export function spReader(graphTokens: TokenSource, spTokens: TokenSource, fetchImpl: Fetch = globalThis.fetch as unknown as Fetch, signal?: AbortSignal): SpRead {
  const sig = () => signal ?? AbortSignal.timeout(60_000);
  const graphRaw = async (path: string) => {
    const url = spGraphUrl(path);
    const token = await graphTokens.token(`https://${GRAPH}/`);
    const r = await fetchImpl(url.toString(), { method: "GET", headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }, signal: sig(), redirect: "follow" });
    if (!r.ok) throw await failure(r, "Microsoft Graph");
    return r.text();
  };
  const graph = async <T>(path: string): Promise<T> => {
    const text = await graphRaw(path);
    return (text ? JSON.parse(text) : {}) as T;
  };
  const rest = async <T>(site: string, path: string): Promise<T> => {
    const url = spRestUrl(site, path);
    const token = await spTokens.token(spResource(site));
    const r = await fetchImpl(url.toString(), { method: "GET", headers: { Authorization: `Bearer ${token}`, Accept: "application/json;odata=nometadata" }, signal: sig() });
    if (!r.ok) throw await failure(r, "SharePoint");
    const text = await r.text();
    return (text ? JSON.parse(text) : {}) as T;
  };
  return {
    graph,
    graphText: graphRaw,
    async graphAll<T>(path: string, pages = 100): Promise<T[]> {
      const out: T[] = [];
      let next: string | undefined = path;
      for (let page = 0; next && page < pages; page++) {
        const body: { value?: T[]; "@odata.nextLink"?: string } = await graph(next);
        out.push(...(body.value ?? []));
        const link = body["@odata.nextLink"];
        next = link && new URL(link).hostname === GRAPH ? link : undefined;
      }
      return out;
    },
    rest,
    async restAll<T>(site: string, path: string, pages = 20): Promise<{ rows: T[]; more: boolean }> {
      const rows: T[] = [];
      let next: string | undefined = path;
      const host = new URL(site).hostname;
      for (let page = 0; next && page < pages; page++) {
        const body: { value?: T[]; "odata.nextLink"?: string; "@odata.nextLink"?: string } = await rest(site, next);
        rows.push(...(body.value ?? []));
        const link = body["odata.nextLink"] ?? body["@odata.nextLink"];
        next = link && new URL(link).hostname === host ? link : undefined;
      }
      return { rows, more: !!next };
    }
  };
}

/** A SharePoint or Graph error as a sentence saying what's missing (a permission, the admin role, or the site). */
export function spProblem(e: unknown, what: string, admin = false): string {
  const status = (e as { status?: number }).status;
  const message = String((e as Error)?.message ?? e);
  if (e instanceof SignInChainError || /AADSTS65002|preauthori/i.test(message)) return signInProblem(e, what, "SharePoint");
  if (status === 401) return `${what} couldn't be read: SharePoint didn't accept the sign-in. The sign-in app may need consenting for ${SP_API.permission} (an administrator does this once), or choose another sign-in app in Settings › Sign-in.`;
  if (status === 403) return `${what} couldn't be read: ${admin ? "you need the SharePoint administrator (or Global reader, or Reports reader for the usage report) role" : "you don't have access to this site (a site owner or the SharePoint administrator can see it)"}.`;
  if (status === 404) return `${what} couldn't be read: not found (the site may have been deleted).`;
  return `${what} couldn't be read: ${message.split("\n")[0]}`;
}
