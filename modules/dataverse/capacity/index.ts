/**
 * Capacity and growth: how much Dataverse database, file and log storage an environment uses, one
 * reading kept per environment per day so growth and a projection build up, and the tables with the
 * most records. Ported from the current console's capacity.ts.
 *
 * Read only, whatever role the account holds (pack 2, criterion 17): the Power Platform admin API
 * needs the Power Platform or Dynamics 365 administrator role, but this module only ever sends GET,
 * and only to the capacity endpoint. Without the role, the answer names the role to ask for.
 */
import type { JobWork } from "../../../platform/jobs/schedules.js";
import { buildXlsx, type XSheet } from "../../../platform/documents/xlsx.js";
import { ConnectorError, type Reader } from "../../../platform/connect/contract.js";
import type { ConnectorHub } from "../../../platform/connect/hub.js";
import type { Environment } from "../../../platform/directory/directory.js";
import type { RouteHandler } from "../../../platform/http/server.js";
import { HttpError } from "../../../platform/http/server.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";
import type { TileWork } from "../../../platform/kernel/tiles.js";
import type { OrgStore } from "../../../platform/storage/store.js";
import { DATAVERSE, dataverseReader } from "../../../connectors/dataverse/index.js";
import { POWER_AUTOMATE, adminReader } from "../../../connectors/power-automate/index.js";

const F = "capacity";

/** The capacity module's manifest. */
export const CAPACITY_MANIFEST: ModuleManifest = {
  id: "capacity",
  version: "1.0.0",
  name: "Capacity",
  dependsOn: [],
  permissions: [{ id: "capacity.read", name: "Read capacity", description: "See storage use, growth and the largest tables." }],
  features: [{ id: F, name: "Capacity and growth", plan: "essentials", useCases: ["capacity"] }],
  routes: [
    { method: "GET", path: "/api/capacity/workbook", permission: "capacity.read", feature: F },
    { method: "GET", path: "/api/capacity/report", permission: "capacity.read", feature: F },
    { method: "GET", path: "/api/capacity/history", permission: "capacity.read", feature: F }
  ],
  pages: [{ route: "#/capacity", title: "Capacity", group: "Dataverse & Power Platform", permission: "capacity.read", feature: F }],
  tiles: [{ id: "database", name: "Database storage", route: "#/capacity", permission: "capacity.read", feature: F }],
  jobs: [{ id: "capacity.daily", schedule: "daily", name: "Capacity: daily reading", description: "Reads each Dataverse environment's database, file and log storage and keeps the day's reading, for the growth chart. Reads only.", permission: "capacity.read", feature: F }],
  reports: [{ id: "capacity.workbook", name: "Capacity", audience: "internal", formats: ["xlsx"], feature: F,
    description: "Database, file and log storage for an environment, its growth and the largest tables. Reads the environment now.",
    page: "#/capacity", route: "/api/capacity/workbook", ask: { environment: "environment" } }],
  mcpTools: [],
  useCases: ["capacity"]
};

/** One day's use for one environment, in megabytes. */
export interface CapacityReading {
  /** YYYY-MM-DD (UTC). One a day is kept; a later one that day replaces it. */
  date: string;
  databaseMb: number;
  fileMb: number;
  logMb: number;
  /** When Microsoft last refreshed the figures (about once a day). */
  updatedOn?: string;
}

/** Growth per 30 days, and where use would be in 3, 6 and 12 months at that rate. */
export interface CapacityGrowth {
  basisDays: number;
  readings: number;
  perMonthMb: { database: number; file: number; log: number };
  projectedMb: { months: number; database: number; file: number; log: number }[];
}

/** What the Capacity page shows for one environment. Parts that couldn't be read say why. */
export interface CapacityReport {
  environmentId: string;
  name: string;
  powerPlatformId?: string;
  current?: CapacityReading;
  error?: string;
  history: CapacityReading[];
  growth?: CapacityGrowth;
  tables: { table: string; name: string; records: number }[];
  tablesError?: string;
}

/** What to tell someone whose account lacks the admin role. */
export const ROLE_NEEDED =
  "Capacity needs the Power Platform administrator or Dynamics 365 administrator role on the account the console signs in with. The console only reads capacity with it; nothing is changed.";

const TYPES: Record<string, "databaseMb" | "fileMb" | "logMb"> = { database: "databaseMb", file: "fileMb", log: "logMb" };

/** An environment's Power Platform id, from Dataverse (RetrieveCurrentOrganization). Reads only. */
export async function powerPlatformId(dataverse: Reader): Promise<string | undefined> {
  const r = await dataverse.get<{ Detail?: { EnvironmentId?: string } }>("RetrieveCurrentOrganization(AccessType=@p)?@p=Microsoft.Dynamics.CRM.EndpointAccessType'Default'");
  const id = r?.Detail?.EnvironmentId;
  return id && /^[A-Za-z0-9-]{1,80}$/.test(id) ? id : undefined;
}

/**
 * Today's database, file and log use from the Power Platform admin API. One GET, to the capacity
 * endpoint only.
 * @throws ConnectorError; a permission or sign-in refusal carries ROLE_NEEDED.
 */
export async function readCapacity(admin: Reader, ppId: string, now = new Date()): Promise<CapacityReading> {
  if (!/^[A-Za-z0-9-]{1,80}$/.test(ppId)) throw new ConnectorError("refused", "Not a Power Platform environment id.", "power-automate");
  let body: { properties?: { capacity?: { capacityType?: string; actualConsumption?: number; ratedConsumption?: number; capacityUnit?: string; updatedOn?: string }[] } };
  try {
    body = await admin.get(`environments/${encodeURIComponent(ppId)}?api-version=2021-04-01&$expand=properties.capacity`);
  } catch (e) {
    if (e instanceof ConnectorError && (e.kind === "permission" || e.kind === "sign-in")) throw new ConnectorError(e.kind, ROLE_NEEDED, e.connector, e.status);
    throw e;
  }
  const reading: CapacityReading = { date: now.toISOString().slice(0, 10), databaseMb: 0, fileMb: 0, logMb: 0 };
  for (const c of body?.properties?.capacity ?? []) {
    const key = TYPES[(c.capacityType ?? "").toLowerCase()];
    if (!key) continue;
    const value = Number(c.actualConsumption ?? c.ratedConsumption ?? 0);
    reading[key] = /gb/i.test(c.capacityUnit ?? "") ? value * 1024 : value;
    if (c.updatedOn && (!reading.updatedOn || c.updatedOn > reading.updatedOn)) reading.updatedOn = c.updatedOn;
  }
  return reading;
}

const collection = (env: Pick<Environment, "clientId" | "id">) => `client/${env.clientId}/capacity/${env.id}`;

/** Keeps a day's reading for an environment (replacing any earlier one that day). Writes our store only. */
export async function saveReading(store: OrgStore, env: Pick<Environment, "clientId" | "id">, reading: CapacityReading): Promise<void> {
  await store.putRecord(collection(env), reading.date, reading);
}

/** Every kept reading for an environment, oldest first (up to two years). */
export async function capacityHistory(store: OrgStore, env: Pick<Environment, "clientId" | "id">): Promise<CapacityReading[]> {
  return (await store.listRecords<CapacityReading>(collection(env), 5000)).map((r) => r.data).sort((a, b) => a.date.localeCompare(b.date)).slice(-730);
}

/**
 * Growth per 30 days for each kind of storage (a straight-line fit through the last 90 days of
 * readings) and the projection at 3, 6 and 12 months. Undefined until readings are a week apart.
 */
export function capacityGrowth(history: CapacityReading[]): CapacityGrowth | undefined {
  const day = (d: string) => Date.parse(`${d}T00:00:00Z`) / 86_400_000;
  const last = history.at(-1);
  if (!last) return undefined;
  const recent = history.filter((h) => day(last.date) - day(h.date) <= 90);
  const basisDays = day(last.date) - day(recent[0]!.date);
  if (recent.length < 2 || basisDays < 7) return undefined;
  const slope = (pick: (h: CapacityReading) => number) => {
    const xs = recent.map((h) => day(h.date));
    const ys = recent.map(pick);
    const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
    const my = ys.reduce((a, b) => a + b, 0) / ys.length;
    const num = xs.reduce((a, x, i) => a + (x - mx) * (ys[i]! - my), 0);
    const den = xs.reduce((a, x) => a + (x - mx) ** 2, 0);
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

/** The tables with the most records (Dataverse's daily counts), leaving out intersect and private tables. Reads only. */
export async function largestTables(dataverse: Reader, top = 15): Promise<{ table: string; name: string; records: number }[]> {
  const defs = await dataverse.all<{ LogicalName: string; DisplayName?: { UserLocalizedLabel?: { Label?: string } | null }; IsIntersect?: boolean; IsPrivate?: boolean }>(
    "EntityDefinitions?$select=LogicalName,DisplayName,IsIntersect,IsPrivate",
    5000
  );
  const tables = defs.filter((d) => !d.IsIntersect && !d.IsPrivate && /^[a-z0-9_]+$/.test(d.LogicalName));
  const counts: { table: string; name: string; records: number }[] = [];
  for (let i = 0; i < tables.length; i += 50) {
    const batch = tables.slice(i, i + 50);
    const r = await dataverse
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

/**
 * Reads an environment's capacity now, keeps it as today's reading, and returns it with the history,
 * growth and largest tables. Only our store is written; the client's systems are only read.
 */
export async function capacityReport(hub: ConnectorHub, store: OrgStore, env: Environment, now = new Date()): Promise<CapacityReport> {
  if (env.kind !== "dataverse") throw new HttpError(400, "Capacity is for Dataverse environments.");
  const report: CapacityReport = { environmentId: env.id, name: env.name, history: [], tables: [] };
  const dv = dataverseReader(env.address, hub.use(DATAVERSE));
  const [id, tables] = await Promise.all([powerPlatformId(dv).catch((e: Error) => e), largestTables(dv).catch((e: Error) => e)]);
  if (tables instanceof Error) report.tablesError = tables.message;
  else report.tables = tables;
  if (id instanceof Error) report.error = `The environment couldn't be read: ${id.message}`;
  else if (!id) report.error = "The environment's Power Platform id couldn't be read, so its capacity couldn't be looked up.";
  else {
    report.powerPlatformId = id;
    try {
      report.current = await readCapacity(adminReader(hub.use(POWER_AUTOMATE)), id, now);
      await saveReading(store, env, report.current);
    } catch (e) {
      report.error = (e as Error).message;
    }
  }
  report.history = await capacityHistory(store, env);
  report.growth = capacityGrowth(report.history);
  return report;
}

/**
 * The daily job's work for one client: a reading for each Dataverse environment. Failures are
 * returned per environment, not thrown, so one environment can't stop the rest.
 */
export async function readAllCapacity(hub: ConnectorHub, store: OrgStore, environments: Environment[], now = new Date()): Promise<{ environmentId: string; ok: boolean; error?: string }[]> {
  const out: { environmentId: string; ok: boolean; error?: string }[] = [];
  for (const env of environments.filter((e) => e.kind === "dataverse")) {
    try {
      const id = await powerPlatformId(dataverseReader(env.address, hub.use(DATAVERSE)));
      if (!id) throw new Error("no Power Platform id");
      await saveReading(store, env, await readCapacity(adminReader(hub.use(POWER_AUTOMATE)), id, now));
      out.push({ environmentId: env.id, ok: true });
    } catch (e) {
      out.push({ environmentId: env.id, ok: false, error: (e as Error).message });
    }
  }
  return out;
}

/** The daily job: a capacity reading for each Dataverse environment of the client. */
export const CAPACITY_JOBS: Record<string, JobWork> = {
  "capacity.daily": async ({ store, environments, systems, now }) => {
    const dv = environments.filter((e) => e.kind === "dataverse");
    if (!dv.length) return "No Dataverse environments.";
    const r = await readAllCapacity(await systems(), store, dv, now);
    const name = (id: string) => dv.find((e) => e.id === id)?.name ?? id;
    const ok = r.filter((x) => x.ok).map((x) => name(x.environmentId));
    const bad = r.filter((x) => !x.ok).map((x) => `${name(x.environmentId)}: ${x.error}`);
    if (!ok.length) throw new Error(bad.join("; "));
    return [`Read ${ok.join(", ")}`, ...bad.map((b) => `couldn't read ${b}`)].join("; ");
  }
};

/** The capacity module's route handlers. */
export const CAPACITY_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/capacity/workbook": async (c) => {
    const env = await c.environment(c.query.get("environment"));
    const r = await capacityReport(await c.systems(), c.store, env);
    const sheets: XSheet[] = [];
    const sheet = (name: string, headers: string[], rows: XSheet["rows"]) => {
      sheets.push({ name, freezeRow: 2, widths: headers.map((_, i) => i ? 24 : 36),
        rows: [headers.map((v) => ({ v, s: "head" })), ...rows] });
    };
    const g = r.growth;
    sheet("Capacity", ["Environment", "Database (MB)", "File (MB)", "Log (MB)"], [
      [env.name, r.current?.databaseMb, r.current?.fileMb, r.current?.logMb],
      ...(r.error ? [[r.error]] : []),
      ...(g ? [
        [`Growth per month over ${g.basisDays} days`, g.perMonthMb.database, g.perMonthMb.file, g.perMonthMb.log],
        ...g.projectedMb.map((x) => [`In ${x.months} months`, x.database, x.file, x.log])
      ] : [["Not enough readings for a projection."]])
    ]);
    sheet("Readings", ["Date", "Database (MB)", "File (MB)", "Log (MB)"],
      r.history.map((x) => [x.date, x.databaseMb, x.fileMb, x.logMb]));
    sheet("Largest tables", ["Table", "Logical name", "Records"],
      r.tablesError ? [[r.tablesError]] : r.tables.map((x) => [x.name, x.table, x.records]));
    const file = buildXlsx(sheets, { title: "Capacity – " + env.name, brand: (await c.directory.branding()).colour });
    return { file, type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", name: `capacity-${env.id}.xlsx` };
  },
  "GET /api/capacity/report": async (c) => {
    const env = await c.environment(c.query.get("environment"));
    return capacityReport(await c.systems(), c.store, env);
  },
  "GET /api/capacity/history": async (c) => {
    const env = await c.environment(c.query.get("environment"));
    const history = await capacityHistory(c.store, env);
    return { environmentId: env.id, name: env.name, history, growth: capacityGrowth(history) };
  }
};

/** The overview tile: database storage across the client's Dataverse environments, from the daily readings kept. */
export const CAPACITY_TILES: Record<string, TileWork> = {
  database: async ({ store, environments }) => {
    const byDate = new Map<string, number>();
    const parts: { name: string; v: number }[] = [];
    let growth = 0;
    for (const env of environments.filter((e) => e.kind === "dataverse")) {
      const h = await capacityHistory(store, env);
      if (!h.length) continue;
      parts.push({ name: env.name, v: Math.round(h.at(-1)!.databaseMb) });
      for (const r of h.slice(-60)) byDate.set(r.date, (byDate.get(r.date) ?? 0) + r.databaseMb);
      growth += capacityGrowth(h)?.perMonthMb.database ?? 0;
    }
    if (!parts.length) return undefined;
    const total = parts.reduce((n, p) => n + p.v, 0);
    const gb = (mb: number) => `${(mb / 1024).toFixed(mb >= 10240 ? 0 : 1)} GB`;
    return {
      value: gb(total),
      sub: growth ? `${growth > 0 ? "+" : ""}${gb(growth)} a month` : "Growth needs a week of readings",
      tone: "neutral",
      trend: [...byDate].sort(([a], [b]) => a.localeCompare(b)).map(([at, v]) => ({ at, v: Math.round(v) })),
      parts, partsLabel: "Database storage by environment (MB)"
    };
  }
};
