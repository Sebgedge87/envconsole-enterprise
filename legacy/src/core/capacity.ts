import type { DataverseClient } from "./dataverse.js";
import type { TokenSource } from "./auth.js";
import type { Store } from "./store.js";
import { BAP_HOST, BAP_RESOURCE } from "./provision.js";
import { environmentId } from "./runs.js";

/**
 * Capacity and growth: how much Dataverse database, file and log storage an environment uses (the
 * figures the Power Platform admin centre shows), one reading saved per day so growth and a projection
 * build up over time, and the tables with the most records (where the database space is likely going).
 *
 * Reads only. Capacity comes from the Power Platform admin API, which needs the Power Platform or
 * Dynamics 365 administrator role (or the reader app registered as a Power Platform management app);
 * record counts come from Dataverse. Readings are saved in the Store, one record per environment per day.
 */

/** One day's capacity use for one environment, in megabytes. */
export interface CapacityReading {
  /** The day it was read (YYYY-MM-DD, UTC). One reading per day is kept; a later one that day replaces it. */
  date: string;
  databaseMb: number;
  fileMb: number;
  logMb: number;
  /** When Microsoft last updated the figures (they refresh about once a day). */
  updatedOn?: string;
}

/** Growth per kind of storage, worked out from the saved readings. */
export interface CapacityGrowth {
  /** Days between the first and last reading used. Growth needs at least a week. */
  basisDays: number;
  readings: number;
  /** Megabytes added per 30 days (negative when it shrank). */
  perMonthMb: { database: number; file: number; log: number };
  /** Projected use, in megabytes, if it keeps growing at that rate. */
  projectedMb: { months: number; database: number; file: number; log: number }[];
}

/** Thrown when the Power Platform admin API refuses or fails, with what to do about it. */
export class CapacityError extends Error {
  constructor(message: string, readonly status = 0) {
    super(message);
  }
}

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; signal?: AbortSignal }) => Promise<{ status: number; ok: boolean; text(): Promise<string> }>;

const TYPES: Record<string, keyof Omit<CapacityReading, "date" | "updatedOn">> = { database: "databaseMb", file: "fileMb", log: "logMb" };

/**
 * Reads an environment's current database, file and log use from the Power Platform admin API
 * ($expand=properties.capacity on the admin environment). Reads only.
 *
 * Called by: capacityReport (the Capacity page and `pcx capacity`) and the scheduled monitor.
 * @param envId The environment's Power Platform ID (see environmentId in runs.ts), not its address.
 * @throws CapacityError saying which role is missing (401/403) or what Microsoft returned.
 */
export async function readCapacity(tokens: TokenSource, envId: string, fetchImpl: FetchLike = globalThis.fetch as unknown as FetchLike, now = new Date()): Promise<CapacityReading> {
  if (!/^[A-Za-z0-9-]{1,100}$/.test(envId)) throw new CapacityError("Not a Power Platform environment ID");
  let token: string;
  try {
    token = await tokens.token(BAP_RESOURCE);
  } catch (e) {
    throw new CapacityError(`Couldn't get permission to read capacity: ${(e as Error).message.split("\n")[0]}`);
  }
  const url = `${BAP_HOST}/providers/Microsoft.BusinessAppPlatform/scopes/admin/environments/${encodeURIComponent(envId)}?api-version=2021-04-01&$expand=properties.capacity`;
  const res = await fetchImpl(url, { method: "GET", headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }, signal: AbortSignal.timeout(30_000) });
  const text = await res.text();
  if (!res.ok) {
    if (res.status === 401 || res.status === 403)
      throw new CapacityError("Power Platform didn't allow reading capacity. It needs the Power Platform administrator or Dynamics 365 administrator role (or, for the scheduled monitor, the reader app registered as a Power Platform management app).", res.status);
    throw new CapacityError(`Power Platform returned ${res.status} reading capacity: ${text.slice(0, 160)}`, res.status);
  }
  const body = JSON.parse(text) as { properties?: { capacity?: { capacityType?: string; actualConsumption?: number; ratedConsumption?: number; capacityUnit?: string; updatedOn?: string }[] } };
  const reading: CapacityReading = { date: now.toISOString().slice(0, 10), databaseMb: 0, fileMb: 0, logMb: 0 };
  for (const c of body.properties?.capacity ?? []) {
    const key = TYPES[(c.capacityType ?? "").toLowerCase()];
    if (!key) continue;
    const value = Number(c.actualConsumption ?? c.ratedConsumption ?? 0);
    reading[key] = /gb/i.test(c.capacityUnit ?? "") ? value * 1024 : value;
    if (c.updatedOn && (!reading.updatedOn || c.updatedOn > reading.updatedOn)) reading.updatedOn = c.updatedOn;
  }
  return reading;
}

const collection = (url: string) => `capacity|${new URL(url).hostname.toLowerCase()}`;

/** Saves a day's reading for an environment (replacing any earlier one that day). Writes the Store only. */
export async function saveCapacityReading(store: Store, envUrl: string, reading: CapacityReading): Promise<void> {
  await store.putRecord(collection(envUrl), reading.date, reading);
}

/** Every saved reading for an environment, oldest first (up to two years). Reads the Store only. */
export async function capacityHistory(store: Store, envUrl: string): Promise<CapacityReading[]> {
  return (await store.listRecords<CapacityReading>(collection(envUrl), 730)).map((r) => r.data).sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Growth per 30 days for each kind of storage (a straight-line fit through the readings of the last
 * 90 days), and where it would be in 3, 6 and 12 months at that rate. Undefined until there are
 * readings at least a week apart. Pure: no reads.
 */
export function capacityGrowth(history: CapacityReading[]): CapacityGrowth | undefined {
  const day = (d: string) => Date.parse(`${d}T00:00:00Z`) / 86_400_000;
  const last = history.at(-1);
  if (!last) return undefined;
  const recent = history.filter((h) => day(last.date) - day(h.date) <= 90);
  const basisDays = day(last.date) - day(recent[0]!.date);
  if (recent.length < 2 || basisDays < 7) return undefined;
  const slope = (pick: (h: CapacityReading) => number) => {
    const xs = recent.map((h) => day(h.date)), ys = recent.map(pick);
    const mx = xs.reduce((a, b) => a + b, 0) / xs.length, my = ys.reduce((a, b) => a + b, 0) / ys.length;
    const num = xs.reduce((a, x, i) => a + (x - mx) * (ys[i]! - my), 0), den = xs.reduce((a, x) => a + (x - mx) ** 2, 0);
    return den ? num / den : 0;
  };
  const perDay = { database: slope((h) => h.databaseMb), file: slope((h) => h.fileMb), log: slope((h) => h.logMb) };
  const ahead = (now: number, rate: number, months: number) => Math.max(0, now + rate * months * 30);
  return {
    basisDays,
    readings: recent.length,
    perMonthMb: { database: perDay.database * 30, file: perDay.file * 30, log: perDay.log * 30 },
    projectedMb: [3, 6, 12].map((months) => ({ months, database: ahead(last.databaseMb, perDay.database, months), file: ahead(last.fileMb, perDay.file, months), log: ahead(last.logMb, perDay.log, months) }))
  };
}

/**
 * The tables with the most records (up to `top`), from Dataverse's daily record counts: where the
 * database space is most likely going. Intersect and private tables are left out. Reads only.
 */
export async function largestTables(client: DataverseClient, top = 15): Promise<{ table: string; name: string; records: number }[]> {
  const defs = await client.getAll<{ LogicalName: string; DisplayName?: { UserLocalizedLabel?: { Label?: string } | null }; IsIntersect?: boolean; IsPrivate?: boolean }>(
    "EntityDefinitions?$select=LogicalName,DisplayName,IsIntersect,IsPrivate",
    5000
  );
  const tables = defs.filter((d) => !d.IsIntersect && !d.IsPrivate && /^[a-z0-9_]+$/.test(d.LogicalName));
  const counts: { table: string; name: string; records: number }[] = [];
  for (let i = 0; i < tables.length; i += 50) {
    const batch = tables.slice(i, i + 50);
    const r = await client
      .get<{ EntityRecordCountCollection?: { Keys?: string[]; Values?: number[] } }>(`RetrieveTotalRecordCount(EntityNames=@p)?@p=[${batch.map((t) => `'${t.LogicalName}'`).join(",")}]`)
      .catch(() => ({}) as { EntityRecordCountCollection?: { Keys?: string[]; Values?: number[] } });
    const keys = r.EntityRecordCountCollection?.Keys ?? [];
    const values = r.EntityRecordCountCollection?.Values ?? [];
    keys.forEach((k, j) => {
      const t = batch.find((b) => b.LogicalName === k);
      counts.push({ table: k, name: t?.DisplayName?.UserLocalizedLabel?.Label ?? k, records: Number(values[j] ?? 0) });
    });
  }
  return counts.filter((c) => c.records > 0).sort((a, b) => b.records - a.records).slice(0, top);
}

/** What the Capacity page shows for one environment. Parts that couldn't be read say why. */
export interface CapacityReport {
  env: string;
  url: string;
  envId?: string;
  current?: CapacityReading;
  error?: string;
  history: CapacityReading[];
  growth?: CapacityGrowth;
  tables: { table: string; name: string; records: number }[];
  tablesError?: string;
}

/**
 * Reads an environment's capacity now, saves it as today's reading, and returns it with the saved
 * history, growth, projection and largest tables. Reading capacity and record counts never changes
 * the environment; only the Store is written (today's reading).
 *
 * Called by: GET /api/capacity in server/index.ts and `pcx capacity`.
 */
export async function capacityReport(client: DataverseClient, tokens: TokenSource, store: Store, o: { fetchImpl?: FetchLike; now?: Date } = {}): Promise<CapacityReport> {
  const report: CapacityReport = { env: client.env.label ?? client.env.name, url: client.env.url, history: [], tables: [] };
  const [id, tables] = await Promise.all([environmentId(client), largestTables(client).catch((e: Error) => e)]);
  if (tables instanceof Error) report.tablesError = tables.message;
  else report.tables = tables;
  report.envId = id;
  if (!id) report.error = "The environment's Power Platform ID couldn't be read, so its capacity couldn't be looked up.";
  else {
    try {
      report.current = await readCapacity(tokens, id, o.fetchImpl, o.now);
      await saveCapacityReading(store, client.env.url, report.current);
    } catch (e) {
      report.error = (e as Error).message;
    }
  }
  report.history = await capacityHistory(store, client.env.url);
  report.growth = capacityGrowth(report.history);
  return report;
}
