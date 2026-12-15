import { existsSync, renameSync } from "node:fs";
import { join } from "node:path";
import type { DataverseClient } from "./dataverse.js";
import { listComponents, type ComponentKind } from "./components.js";
import { newestFirstId, type Store } from "./store.js";
import { dataHome, readSecure } from "./secure.js";

/**
 * What "turn everything off" switched off in an environment, so "turn back on what was turned off"
 * can turn on exactly those (and not things that were off on purpose before). Each switch-off is its
 * own record in the console's store (files on your machine, Azure Table Storage on the hosted site, so
 * every instance and every redeploy sees it): an ID, the environment, who, when, what, and when it was
 * turned back on. Records are kept per environment by its address, which is unique to one tenant.
 */

export const BULK_KINDS: ComponentKind[] = ["plugin", "workflow", "rule", "flow"];

export interface SwitchItem {
  kind: ComponentKind;
  id: string;
  name: string;
}

export interface SwitchOff {
  /** The record's ID (newest sort first). */
  id?: string;
  at: string;
  env: string;
  url: string;
  actor?: string;
  reason?: string;
  items: SwitchItem[];
  /** When they were turned back on (by "turn back on what was turned off"), and by whom. */
  restoredAt?: string;
  restoredBy?: string;
}

const collection = (url: string) => `switchoff|${new URL(url).hostname.toLowerCase()}`;

/** Switch-offs saved by older versions (one JSON file per environment) are moved into the store once. */
async function importOld(store: Store, url: string): Promise<void> {
  const old = join(dataHome(), "switched-off", `${new URL(url).hostname.replace(/[^a-z0-9.-]/gi, "_")}.json`);
  if (!existsSync(old)) return;
  try {
    const history = (JSON.parse(readSecure(old)) as { history?: SwitchOff[] }).history ?? [];
    for (const h of history) await store.putRecord(collection(url), newestFirstId(new Date(h.at)), h);
    renameSync(old, `${old}.imported`);
  } catch {
    /* left where it is; tried again next time */
  }
}

/** The latest switch-offs in one environment (newest first, each with its ID and restore status), from the console's store. Moves in any saved by older versions first. */
export async function switchOffHistory(store: Store, url: string, limit = 20): Promise<SwitchOff[]> {
  await importOld(store, url);
  return (await store.listRecords<SwitchOff>(collection(url), limit)).map((r) => ({ ...r.data, id: r.id }));
}

/** The latest switch-off that hasn't been turned back on yet. */
export const lastSwitchOff = async (store: Store, url: string): Promise<SwitchOff | undefined> => (await switchOffHistory(store, url)).find((h) => !h.restoredAt);

/** Saves a switch-off as its own record; returns its ID. */
export async function recordSwitchOff(store: Store, entry: SwitchOff): Promise<string | undefined> {
  if (!entry.items.length) return undefined;
  const id = newestFirstId(new Date(entry.at));
  const { id: _ignored, ...data } = entry;
  await store.putRecord(collection(entry.url), id, data);
  return id;
}

/** Marks one switch-off as turned back on (when and by whom), so it isn't offered again. */
export async function markRestored(store: Store, url: string, id: string, by?: string, when = new Date().toISOString()): Promise<void> {
  const rec = await store.getRecord<SwitchOff>(collection(url), id);
  if (!rec) return;
  await store.putRecord(collection(url), id, { ...rec, restoredAt: when, ...(by ? { restoredBy: by } : {}) });
}

/**
 * What turning everything on or off would change in this environment: your own (not Microsoft's)
 * flows, classic workflows, business rules and plug-in steps that aren't already in that state.
 */
export async function bulkPlan(client: DataverseClient, on: boolean, kinds: ComponentKind[] = BULK_KINDS): Promise<{ items: SwitchItem[]; counts: Record<string, { total: number; change: number }> }> {
  const items: SwitchItem[] = [];
  const counts: Record<string, { total: number; change: number }> = {};
  for (const kind of kinds) {
    const all = await listComponents(client, kind);
    const change = all.filter((c) => c.on !== on);
    counts[kind] = { total: all.length, change: change.length };
    items.push(...change.map((c) => ({ kind, id: c.id, name: c.name })));
  }
  return { items, counts };
}

/** The items from a switch-off (the latest not yet restored, unless one is given) that are still off and still exist, to turn back on. Reads only. */
export async function restorePlan(client: DataverseClient, store: Store, saved?: SwitchOff): Promise<{ last?: SwitchOff; items: SwitchItem[]; alreadyOn: number; gone: number }> {
  const last = saved ?? (await lastSwitchOff(store, client.env.url));
  if (!last) return { items: [], alreadyOn: 0, gone: 0 };
  const kinds = [...new Set(last.items.map((i) => i.kind))];
  const now = new Map<string, boolean>();
  for (const kind of kinds) for (const c of await listComponents(client, kind, { includeSystem: true })) now.set(`${kind}:${c.id.toLowerCase()}`, c.on);
  const items: SwitchItem[] = [];
  let alreadyOn = 0;
  let gone = 0;
  for (const i of last.items) {
    const state = now.get(`${i.kind}:${i.id.toLowerCase()}`);
    if (state === undefined) gone++;
    else if (state) alreadyOn++;
    else items.push(i);
  }
  return { last, items, alreadyOn, gone };
}
