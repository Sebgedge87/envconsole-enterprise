import type { TokenSource } from "./auth.js";

/**
 * Reads from Microsoft Graph for the health check. Only GET, only graph.microsoft.com, only v1.0:
 * it can't change anything in the tenant, whatever the signed-in account is allowed to do.
 */
export type GraphRead = <T = Record<string, unknown>>(path: string) => Promise<T>;

type Fetch = (url: string, init: { method: string; headers: Record<string, string>; signal?: AbortSignal }) => Promise<{ status: number; ok: boolean; text(): Promise<string> }>;

/** Microsoft Graph refused or failed a read, with its HTTP status (401 and 403 mean a missing permission). */
export class GraphReadError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

/** Makes a reader for Microsoft Graph that can only send GET requests to graph.microsoft.com/v1.0, so whatever account it uses, it can't change anything. The health check uses it. */
export function graphReader(tokens: TokenSource, fetchImpl: Fetch = globalThis.fetch as unknown as Fetch): GraphRead {
  return async <T>(path: string): Promise<T> => {
    if (!/^\/v1\.0\/[A-Za-z]/.test(path)) throw new Error("Graph reads must be /v1.0/… paths.");
    const url = new URL("https://graph.microsoft.com" + path);
    if (url.hostname !== "graph.microsoft.com") throw new Error("Graph reads go to graph.microsoft.com only.");
    const token = await tokens.token("https://graph.microsoft.com/");
    const r = await fetchImpl(url.toString(), { method: "GET", headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }, signal: AbortSignal.timeout(30_000) });
    const text = await r.text();
    if (!r.ok) {
      let msg = text;
      try {
        msg = (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? text;
      } catch {
        /* plain text */
      }
      throw new GraphReadError(`Microsoft Graph (${r.status}): ${msg.split("\n")[0]!.slice(0, 200)}`, r.status);
    }
    return JSON.parse(text) as T;
  };
}
