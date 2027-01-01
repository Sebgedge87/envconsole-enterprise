/**
 * API call meter: how many calls each function makes to a client's Microsoft systems, by day.
 *
 * The connector hub counts every request it sends (reads and changes, retries included, since each
 * one counts against the service's limits). After a request, job or change, the counts are added
 * to a daily summary under the client. Only the host, method, endpoint name (ids and query removed)
 * and numbers are kept: never record data, paths with ids, or who asked.
 */
import type { OrgStore } from "../storage/store.js";

/** One kind of call: host, method and endpoint, e.g. "example.crm11.dynamics.com GET roles". */

/** One function's calls on one day. */
export interface FunctionCalls {
  module: string;
  /** Times it ran and reached a client system. */
  runs: number;
  /** Calls in total, and the most in one run. */
  calls: number;
  max: number;
  /** Calls by "METHOD endpoint". */
  endpoints: Record<string, number>;
  /** Calls by host (one host is one environment, site or service). */
  hosts: Record<string, number>;
  /** Calls answered "too many requests" (429), by host. Absent when there were none. */
  throttled?: Record<string, number>;
  /** Reads the older admin API answered because the Power Platform API didn't offer them, by "METHOD endpoint" of the new call. Absent when there were none. */
  fallbacks?: Record<string, number>;
}

/** One day for one client: function key → its calls. */
export type DayCalls = Record<string, FunctionCalls>;

const GUID = /^[{(]?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[)}]?$/i;
const SKIP = /^(api|data|v\d+(\.\d+)*|beta)$/i;

/**
 * The endpoint name of a URL, with ids, keys and the query removed, e.g.
 * ".../api/data/v9.2/roles(…)/roleprivileges_association?$select=…" → "roles()/roleprivileges_association".
 */
export function endpointOf(url: string): string {
  let path: string;
  try { path = new URL(url).pathname; } catch { return "unknown"; }
  const parts = path.split("/").filter(Boolean).filter((s) => !SKIP.test(s)).map((s) => {
    const d = decodeURIComponent(s);
    if (GUID.test(d) || /^\d+$/.test(d)) return "{id}";
    const open = d.indexOf("(");
    const keyless = open > 0 && d.endsWith(")") ? `${d.slice(0, open)}()` : d;
    return keyless.replace(/[^A-Za-z0-9_.(){}@$-]/g, "").slice(0, 60);
  });
  return parts.slice(0, 6).join("/").slice(0, 160) || "/";
}

/** The key for one call. */
export function callKey(method: string, url: string): string {
  let host = "unknown";
  try { host = new URL(url).host.toLowerCase(); } catch { /* keep unknown */ }
  return `${host} ${method.toUpperCase()} ${endpointOf(url)}`;
}

/** Anything that has counted calls (a connector hub). */
export interface Metered {
  calls(): ReadonlyMap<string, number>;
  /** Calls answered "too many requests" (429), keyed like calls(). */
  throttles?(): ReadonlyMap<string, number>;
  /** Reads answered by the older API (`readEither`), keyed like calls() by the new call. */
  fallbacks?(): ReadonlyMap<string, number>;
}

const day = (d: Date) => d.toISOString().slice(0, 10);
const KEEP_DAYS = 35;

/** The store key for one client's day. */
export function callsKey(clientId: string, date: string): string {
  return `client/${clientId}/apicalls/${date}`;
}

/**
 * Adds one run's calls to the client's daily summary. Does nothing if no call was made.
 * Never throws: metering must not break the function it measures.
 */
export async function recordCalls(store: OrgStore, clientId: string, fn: { module: string; key: string }, hubs: Metered[], now = new Date()): Promise<void> {
  try {
    const merged = new Map<string, number>();
    for (const h of hubs) for (const [k, n] of h.calls()) merged.set(k, (merged.get(k) ?? 0) + n);
    const fellBack = new Map<string, number>();
    for (const h of hubs) for (const [k, n] of h.fallbacks?.() ?? []) { const [, method, endpoint] = k.split(" "); fellBack.set(`${method} ${endpoint}`, (fellBack.get(`${method} ${endpoint}`) ?? 0) + n); }
    const total = [...merged.values()].reduce((a, b) => a + b, 0);
    if (!total) return;
    const date = day(now);
    await store.mutateState(callsKey(clientId, date), (prev) => {
      const all = (prev ? JSON.parse(prev) : {}) as DayCalls;
      const f = (all[fn.key] ??= { module: fn.module, runs: 0, calls: 0, max: 0, endpoints: {}, hosts: {} });
      f.runs++;
      f.calls += total;
      f.max = Math.max(f.max, total);
      for (const [k, n] of merged) {
        const [host, method, endpoint] = k.split(" ") as [string, string, string];
        f.endpoints[`${method} ${endpoint}`] = (f.endpoints[`${method} ${endpoint}`] ?? 0) + n;
        f.hosts[host] = (f.hosts[host] ?? 0) + n;
      }
      for (const h of hubs) for (const [k, n] of h.throttles?.() ?? []) {
        const host = k.split(" ")[0]!;
        (f.throttled ??= {})[host] = (f.throttled[host] ?? 0) + n;
      }
      for (const [k, n] of fellBack) (f.fallbacks ??= {})[k] = (f.fallbacks[k] ?? 0) + n;
      return JSON.stringify(all);
    });
    // Forget the day that just fell out of the window.
    await store.deleteState(callsKey(clientId, day(new Date(now.getTime() - KEEP_DAYS * 86_400_000))));
  } catch { /* metering is best effort */ }
}

/** The client's daily summaries for the last `days` days (oldest first), skipping empty days. */
export async function readCalls(store: OrgStore, clientId: string, days: number, now = new Date()): Promise<{ date: string; functions: DayCalls }[]> {
  const out: { date: string; functions: DayCalls }[] = [];
  for (let i = Math.min(Math.max(days, 1), KEEP_DAYS) - 1; i >= 0; i--) {
    const date = day(new Date(now.getTime() - i * 86_400_000));
    const raw = await store.getState(callsKey(clientId, date));
    if (raw) out.push({ date, functions: JSON.parse(raw) as DayCalls });
  }
  return out;
}

/** Microsoft's older Power Platform APIs, which the console leaves for `api.powerplatform.com` as Microsoft offers the same reads there. */
export const OLD_POWER_PLATFORM_HOSTS = ["api.bap.microsoft.com", "api.powerapps.com", "api.flow.microsoft.com"] as const;

/** One function's calls to the older Power Platform APIs over a period. */
export interface LegacyCalls { key: string; module: string; byHost: Record<string, number>; total: number; fallbacks: number }

/** Calls per function to the older Power Platform APIs, and reads the older API answered in place of the new one, most first. Pure. */
export function legacyHostCalls(days: { functions: DayCalls }[]): LegacyCalls[] {
  const out = new Map<string, LegacyCalls>();
  for (const d of days) for (const [key, f] of Object.entries(d.functions)) {
    const old = OLD_POWER_PLATFORM_HOSTS.filter((h) => f.hosts[h]);
    const fell = Object.values(f.fallbacks ?? {}).reduce((a, b) => a + b, 0);
    if (!old.length && !fell) continue;
    const row = out.get(key) ?? { key, module: f.module, byHost: {}, total: 0, fallbacks: 0 };
    for (const h of old) { row.byHost[h] = (row.byHost[h] ?? 0) + f.hosts[h]!; row.total += f.hosts[h]!; }
    row.fallbacks += fell;
    out.set(key, row);
  }
  return [...out.values()].sort((a, b) => b.total - a.total || b.fallbacks - a.fallbacks || a.key.localeCompare(b.key));
}
