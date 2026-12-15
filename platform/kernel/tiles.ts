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
