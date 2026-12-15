import type { TokenSource } from "./auth.js";
import { SignInChainError } from "./recordruns.js";

/**
 * Reads from Business Central: the admin center API (/admin/…) and each environment's APIs (/v2.0/…).
 * Only GET, only api.businesscentral.dynamics.com, so whatever the signed-in account may do, nothing in
 * Business Central can be changed through it.
 */
export const BC_HOST = "api.businesscentral.dynamics.com";
/** The token resource for Business Central. */
export const BC_RESOURCE = `https://${BC_HOST}/`;
/** How Business Central is named in sign-in messages, and the permission a sign-in app needs for it. */
export const BC_API = { name: "Business Central", permission: "the Dynamics 365 Business Central delegated permissions (Financials.ReadWrite.All, and AdminCenter.ReadWrite.All for the admin center)" };

/** Reads one Business Central path; with `all`, follows @odata.nextLink and returns every row of `value`. */
export interface BcRead {
  <T = Record<string, unknown>>(path: string): Promise<T>;
  all<T = Record<string, unknown>>(path: string): Promise<T[]>;
}

type Fetch = (url: string, init: { method: string; headers: Record<string, string>; signal?: AbortSignal }) => Promise<{ status: number; ok: boolean; text(): Promise<string> }>;

/** Business Central refused or failed a read, with its HTTP status (401 and 403 mean a missing role or consent). */
export class BcReadError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

/** A full URL for a path, refusing anything outside /admin/ and /v2.0/ on the Business Central host. */
export function bcUrl(path: string): URL {
  const url = path.startsWith("https://") ? new URL(path) : new URL(`https://${BC_HOST}${path.startsWith("/") ? "" : "/"}${path}`);
  if (url.hostname !== BC_HOST) throw new Error("Business Central reads go to api.businesscentral.dynamics.com only.");
  if (!/^\/(admin|v2\.0)\//.test(url.pathname)) throw new Error("Business Central reads must be /admin/… or /v2.0/… paths.");
  return url;
}

/**
 * Makes a reader for Business Central that can only send GET requests to api.businesscentral.dynamics.com.
 *
 * Called by: the Business Central routes and `pcx bc`.
 */
export function bcReader(tokens: TokenSource, fetchImpl: Fetch = globalThis.fetch as unknown as Fetch, signal?: AbortSignal): BcRead {
  const get = async <T>(path: string): Promise<T> => {
    const url = bcUrl(path);
    const token = await tokens.token(BC_RESOURCE);
    const r = await fetchImpl(url.toString(), { method: "GET", headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }, signal: signal ?? AbortSignal.timeout(60_000) });
    const text = await r.text();
    if (!r.ok) {
      let msg = text;
      try {
        msg = (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? text;
      } catch {
        /* plain text */
      }
      throw new BcReadError(`Business Central (${r.status}): ${(msg || "no details").split("\n")[0]!.slice(0, 200)}`, r.status);
    }
    return (text ? JSON.parse(text) : {}) as T;
  };
  const read = get as BcRead;
  read.all = async <T>(path: string): Promise<T[]> => {
    const out: T[] = [];
    let next: string | undefined = path;
    for (let page = 0; next && page < 200; page++) {
      const body: { value?: T[]; "@odata.nextLink"?: string } = await get(next);
      out.push(...(body.value ?? []));
      const link = body["@odata.nextLink"];
      next = link && new URL(link).hostname === BC_HOST ? link : undefined;
    }
    return out;
  };
  return read;
}

/** Whether a message from bcProblem or spProblem is a sign-in problem (the page then offers the sign-in app's set-up). */
export function isSignInMessage(message: string): boolean {
  return /couldn't sign in to (Business Central|SharePoint)/.test(message);
}

/**
 * A sign-in failure as plain sentences: that the console couldn't sign in to the API, why each way in
 * failed (when several were tried), and what to do. Starts with `what` so it reads like the other messages.
 * @param api "Business Central" or "SharePoint".
 */
export function signInProblem(e: unknown, what: string, api: string): string {
  const tries = e instanceof SignInChainError ? e.tries : [];
  const why = tries.length ? ` ${tries.map((t) => `${t.label[0]!.toUpperCase()}${t.label.slice(1)}: ${t.reason}.`).join(" ")}` : ` Microsoft doesn't let the console's normal sign-in app ask for ${api}.`;
  const cliHelps = tries.some((t) => t.label === "Azure CLI" && /not signed in/.test(t.reason));
  return `${what} couldn't be read: the console couldn't sign in to ${api}.${why} To fix it, set up a Business Central and SharePoint sign-in app in Settings › Sign-in (the steps are there)${cliHelps ? ', or run "az login" on this machine and try again' : ""}.`;
}

/** A Business Central error as a sentence saying what's missing (the admin role, consent, or the environment). */
export function bcProblem(e: unknown, what: string, admin = false): string {
  const status = (e as { status?: number }).status;
  const message = String((e as Error)?.message ?? e);
  if (e instanceof SignInChainError || /AADSTS65002|preauthori/i.test(message)) return signInProblem(e, what, "Business Central");
  if (status === 401) return `${what} couldn't be read: Business Central didn't accept the sign-in. The sign-in app may need consenting for Business Central (an administrator does this once), or choose another sign-in app in Settings › Sign-in.`;
  if (status === 403) return `${what} couldn't be read: ${admin ? "you need the Dynamics 365 administrator or Business Central administrator role" : "your Business Central user doesn't have permission (for example the D365 AUTOMATION or SUPER permission set)"}.`;
  if (status === 404) return `${what} couldn't be read: not found (the environment may have been removed, or the API isn't available in this version).`;
  return `${what} couldn't be read: ${message.split("\n")[0]}`;
}
