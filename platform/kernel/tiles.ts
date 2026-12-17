import type { FailureSeries } from "./failure-series.js";
/**
 * Overview tiles: each module may add tiles to a client's overview, filled from what the console has
 * already kept (saved checks, readings and snapshots), so the overview is quick and never reads a
 * client's systems. A tile shows only when its feature is on for the client and the person has its
 * permission, as the menu does. A tile that fails says so; the others still show.
 */
import type { Environment } from "../directory/directory.js";
import { can, type AccessModel } from "../identity/permissions.js";
import type { OrgStore } from "../storage/store.js";
import type { TenantContext } from "../tenancy/context.js";
import type { Entitled, ModuleRegistry } from "./registry.js";

/** What a tile's work gets: the client, its environments and the console's store. */
export interface TileCall {
  ctx: TenantContext & { clientId: string };
  store: OrgStore;
  environments: Environment[];
  now: Date;
}

/** How a tile reads: its figure, a line under it, and optionally a trend or a breakdown to chart. */
export interface TileReading {
  value: number | string;
  sub: string;
  tone?: "bad" | "warn" | "good" | "neutral";
  /** A trend for a sparkline, oldest first. */
  trend?: { at: string; v: number }[];
  /** A breakdown (usually by environment) for the tile's chart on the overview. With `group`, parts stack by group. */
  parts?: { name: string; v: number; tone?: "accent" | "bad" | "warn" | "good" | "muted"; group?: string }[];
  /** What the breakdown shows, for its chart's title. */
  partsLabel?: string;
  failures?: FailureSeries[];
  /** Readings over time, one line each (usually per environment), for a line chart on the overview. */
  series?: { name: string; points: { at: string; v: number }[] }[];
  /** What the lines show, for the chart's title. */
  seriesLabel?: string;
}

/** A tile's work. Undefined when there's nothing kept yet (the tile then says so). */
export type TileWork = (call: TileCall) => Promise<TileReading | undefined>;

/** One tile as the overview gets it. */
export interface TileAnswer extends Partial<TileReading> {
  id: string;
  name: string;
  route: string;
  /** Nothing kept yet. */
  empty?: boolean;
  error?: string;
}

/** Fills every tile the person may see for the client, in manifest order. */
export async function readTiles(registry: ModuleRegistry, works: Record<string, TileWork>, ctx: TenantContext & { clientId: string }, access: AccessModel, entitled: Entitled, store: OrgStore, environments: Environment[], now = new Date()): Promise<TileAnswer[]> {
  const wanted = registry.list().flatMap((m) => (m.tiles ?? [])
    .filter((t) => registry.featureOn(m.id, t.feature, entitled) && can(ctx, access, t.permission) && works[`${m.id}/${t.id}`])
    .map((t) => ({ key: `${m.id}/${t.id}`, def: t })));
  return Promise.all(wanted.map(async ({ key, def }): Promise<TileAnswer> => {
    const head = { id: key, name: def.name, route: def.route };
    try {
      const r = await works[key]!({ ctx, store, environments, now });
      return r ? { ...head, ...r } : { ...head, empty: true };
    } catch (e) {
      return { ...head, error: String((e as Error)?.message ?? e).split("\n")[0]!.slice(0, 200) };
    }
  }));
}


/** Include days without failures, but never invent dates after the last read. */
export function failureDays(now: Date): Record<string, number> {
  return Object.fromEntries(Array.from({ length: 7 }, (_, i) =>
    [new Date(now.getTime() - (6 - i) * 86400000).toISOString().slice(0, 10), 0]));
}

/** Combine saved failure counts for a tile's sparkline. */
function failureTrend(rows: FailureSeries[]) {
  if (!rows.length) return undefined;
  return Object.keys(rows[0]!.days).map(at => ({ at, v: rows.reduce((sum, row) => sum + row.days[at]!, 0) }));
}


/** Compare only complete sources ending on the same UTC date. */
export function failureTile(collection: "job-failures" | "run-failures"): TileWork {
  return async ({ ctx, store, environments }) => {
    const envs = environments.filter(e => e.kind === "dataverse");
    const snapshots = await store.listRecords<{ at: string; groups: Partial<Record<FailureSeries["kind"], Record<string, number>>> | null }>(
      `client/${ctx.clientId}/${collection}`);
    const all: FailureSeries[] = [];
    for (const { id, data } of snapshots) {
      const env = envs.find(e => e.id === id);
      if (!env || !data.groups) continue;
      for (const [kind, days] of Object.entries(data.groups)) {
        all.push({ environment: id, name: env.name, at: data.at, kind: kind as FailureSeries["kind"], days });
      }
    }
    const day = all.map(r => r.at.slice(0, 10)).sort((a, b) => {
      if (a < b) return -1;
      if (a > b) return 1;
      return 0;
    }).at(-1);
    if (!day) return undefined;
    const failures = all.filter(r => r.at.startsWith(day));
    const trend = failureTrend(failures)!;
    const value = trend.reduce((sum, p) => sum + p.v, 0);
    const count = new Set(failures.map(r => r.environment)).size;
    return { value, trend, failures, tone: value ? "bad" : "good",
      sub: `7 UTC dates to ${day} · ${count} of ${envs.length} environments · ${[...new Set(failures.map(r => r.kind))].join(", ")}` };
  };
}
