import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { readSecure, writeSecure } from "./secure.js";
import { slowStep } from "./util.js";

/**
 * Keeps history that no longer changes once a day is over (audit entries, for example) in one file per
 * day, so it's read from the environment once. Today is always read live. Used only on your own machine.
 */

const DAY = 86_400_000;
/** Midnight (UTC) at the start of a date's day. */
export const dayStart = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
/** A date's day as YYYY-MM-DD, used as a cache file name. */
export const dayName = (d: Date) => d.toISOString().slice(0, 10);

export interface DayCacheResult<T> {
  items: T[];
  /** Some of the period couldn't be read in full. */
  truncated: boolean;
  /** Finished days taken from the files, and how many of those were read from the environment this time. */
  savedDays: number;
  newDays: number;
}

export interface DayCacheOptions<T> {
  dir: string;
  since: Date;
  now?: Date;
  /** Days finished less than this many days ago are read live as well (for things that can still change after midnight). */
  settleDays?: number;
  /** Reads [from, to) newest first, up to `max`; `more` when there were more than `max`. */
  read: (from: Date, to: Date | undefined, max: number, onRows?: (n: number) => void) => Promise<{ items: T[]; more: boolean }>;
  at: (item: T) => string;
  max?: number;
  /** Written into each file, to say what it holds. */
  label?: Record<string, string>;
  /** Told how far it's got: days already kept, days to read, and entries read so far. */
  progress?: (p: { savedDays: number; daysToRead: number; read: number }) => void;
}

/** Reads something by day (audit entries, run history…), keeping finished days in files so the next read only fetches days not kept yet and the recent days that can still change. */
export async function cachedDays<T>(o: DayCacheOptions<T>): Promise<DayCacheResult<T>> {
  const now = o.now ?? new Date();
  const max = o.max ?? 50_000;
  const liveFrom = new Date(dayStart(now).getTime() - (o.settleDays ?? 0) * DAY);
  const file = (d: Date) => join(o.dir, `${dayName(d)}.json`);
  const days: Date[] = [];
  for (let d = dayStart(o.since); d < liveFrom; d = new Date(d.getTime() + DAY)) days.push(d);
  const missing = days.filter((d) => !existsSync(file(d)));
  let truncated = false;
  let readSoFar = 0;
  o.progress?.({ savedDays: days.length - missing.length, daysToRead: missing.length, read: 0 });
  if (missing.length) {
    const from = missing[0]!;
    const r = await o.read(from, liveFrom, max, (n) => { readSoFar = n; o.progress?.({ savedDays: days.length - missing.length, daysToRead: missing.length, read: n }); });
    // More than one read can hold: the oldest day read is incomplete, so only the days after it are kept.
    const complete = r.more && r.items.length ? dayStart(new Date(o.at(r.items[r.items.length - 1]!))).getTime() + DAY : from.getTime();
    if (r.more) truncated = true;
    const byDay = new Map<string, T[]>();
    for (const it of r.items) {
      const k = dayName(new Date(o.at(it)));
      byDay.set(k, [...(byDay.get(k) ?? []), it]);
    }
    mkdirSync(o.dir, { recursive: true, mode: 0o700 });
    slowStep("saving the audit day cache", () => {
      for (const d of days) {
        if (d.getTime() < Math.max(complete, from.getTime())) continue;
        writeSecure(file(d), JSON.stringify({ ...o.label, day: dayName(d), savedAt: now.toISOString(), items: byDay.get(dayName(d)) ?? [] }));
      }
    });
  }
  const live = await o.read(liveFrom < o.since ? o.since : liveFrom, undefined, max, (n) => o.progress?.({ savedDays: days.length - missing.length, daysToRead: missing.length, read: readSoFar + n }));
  if (live.more) truncated = true;
  const kept: T[] = [];
  let savedDays = 0;
  slowStep("reading the audit day cache", () => {
    for (const d of days) {
      if (!existsSync(file(d))) {
        truncated = true;
        continue;
      }
      try {
        const j = JSON.parse(readSecure(file(d))) as { items?: T[]; entries?: T[] };
        for (const it of j.items ?? j.entries ?? []) kept.push(it);
        savedDays++;
      } catch {
        truncated = true;
      }
    }
  });
  const from = o.since.getTime();
  const items = [...live.items, ...kept].filter((it) => Date.parse(o.at(it)) >= from).sort((a, b) => o.at(b).localeCompare(o.at(a)));
  return { items, truncated, savedDays, newDays: missing.length };
}
