/**
 * Versions & changelog: every solution install, upgrade, update and uninstall in each Dataverse
 * environment (Dataverse's solution history), the version of each solution in each environment side by
 * side, and for each solution its last good version: the version to go back to if the latest import
 * misbehaves, and which environment still has it, so it can be exported from there.
 *
 * Read only. The console never rolls back: going back means exporting the last good version from an
 * environment that has it and importing it, which is done in Power Platform (guidance on the page).
 */
import { DATAVERSE, dataverseReader } from "../../../connectors/dataverse/index.js";
import type { Reader } from "../../../platform/connect/contract.js";
import type { ConnectorHub } from "../../../platform/connect/hub.js";
import type { Environment } from "../../../platform/directory/directory.js";
import { buildXlsx, type XCell } from "../../../platform/documents/xlsx.js";
import { HttpError, type RouteCall, type RouteHandler } from "../../../platform/http/server.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";
import { monthDays, type DayRecord } from "../../../legacy/src/core/changes.js";
import { legacyEnv, legacyStore } from "../../../platform/legacy/bridge.js";
import type { OrgStore } from "../../../platform/storage/store.js";
import type { TenantContext } from "../../../platform/tenancy/context.js";

const F = "versions";
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** The Versions module's manifest. */
export const VERSIONS_MANIFEST: ModuleManifest = {
  id: "versions",
  version: "1.0.0",
  name: "Versions & changelog",
  dependsOn: [],
  permissions: [
    { id: "versions.read", name: "See solution versions and history", description: "See every solution import and uninstall, versions across environments, the last good version of each solution, and Microsoft's updates." },
    { id: "versions.run", name: "Check for Microsoft updates", description: "Read Microsoft's updates, Business Central updates and Message Center now (reads only)." }
  ],
  features: [{ id: F, name: "Versions & changelog", plan: "essentials", useCases: ["drift", "release"] }],
  routes: [
    { method: "GET", path: "/api/versions/history", permission: "versions.read", feature: F },
    { method: "GET", path: "/api/versions/workbook", permission: "versions.read", feature: F },
    { method: "GET", path: "/api/versions/updates", permission: "versions.read", feature: F },
    { method: "GET", path: "/api/versions/updates/workbook", permission: "versions.read", feature: F },
    { method: "POST", path: "/api/versions/updates/check", permission: "versions.run", changesClientSystem: false, feature: F }
  ],
  pages: [
    { route: "#/versions", title: "Versions & changelog", group: "Change & release", permission: "versions.read", feature: F },
    { route: "#/updates", title: "Updates & hotfixes", group: "Change & release", permission: "versions.read", feature: F }
  ],
  jobs: [{ id: "updates.weekly", schedule: "daily", name: "Updates & hotfixes: weekly check", description: "On Mondays, reads Microsoft's solution updates, Business Central updates and Message Center, marks what's new and passes what's due to Alerts. Reads only.", permission: "versions.read", feature: F }],
  reports: [{ id: "versions.workbook", name: "Versions & changelog", audience: "internal", formats: ["xlsx"], feature: F, description: "Solution history, versions across environments and last good versions, from Dataverse.", page: "#/versions", route: "/api/versions/workbook" },
    { id: "updates.workbook", name: "Updates & hotfixes", audience: "both", formats: ["xlsx"], feature: F, description: "Microsoft solution updates, Business Central updates and Message Center posts to plan for, from the latest check.", page: "#/updates", route: "/api/versions/updates/workbook", run: { route: "/api/versions/updates/check" } }],
  mcpTools: [],
  useCases: ["drift", "release"]
};

/** One solution operation from Dataverse's solution history. */
export interface HistoryRow {
  id: string;
  envId: string;
  env: string;
  solution: string;
  version: string;
  /** Import, Uninstall, Export… */
  operation: string;
  /** New, Upgrade, Update, Holding… when Dataverse gives it. */
  kind?: string;
  managed?: boolean;
  publisher?: string;
  start: string;
  end?: string;
  /** Finished without an error. Undefined while it's still running. */
  ok?: boolean;
  error?: string;
}

/** A solution's version in one environment, from its solution list. */
export interface Installed { solution: string; name: string; version: string; managed: boolean; publisher: string }

/** For one solution in one environment: what's there now and what to go back to. */
export interface LastGood {
  envId: string;
  env: string;
  solution: string;
  /** The latest import, whatever its result. */
  latest: { version: string; at: string; ok?: boolean };
  /** The version in place: the latest successful import. */
  inPlace?: { version: string; at: string };
  /** The successful version before the one in place: where to go back to. */
  previous?: { version: string; at: string };
  /** Imports that failed since the version in place. */
  failedSince: number;
  /** Other environments where the previous version is installed now, so it can be exported from there. */
  previousIn: string[];
}

const FV = "@OData.Community.Display.V1.FormattedValue";
const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
const label = (r: Record<string, unknown>, k: string) => str(r[`${k}${FV}`]) ?? (r[k] === undefined || r[k] === null ? undefined : String(r[k]));

/** A raw msdyn_solutionhistory row in this module's shape. Pure. */
export function toHistory(r: Record<string, unknown>, env: Pick<Environment, "id" | "name">): HistoryRow {
  const result = r.msdyn_result;
  const error = str(r.msdyn_exceptionmessage) ?? (r.msdyn_errorcode && r.msdyn_errorcode !== 0 ? `Error code ${String(r.msdyn_errorcode)}` : undefined);
  const status = label(r, "msdyn_status");
  const done = status === undefined || /complet/i.test(status);
  const row: HistoryRow = {
    id: String(r.msdyn_solutionhistoryid ?? `${env.id}:${String(r.msdyn_name)}:${String(r.msdyn_starttime)}`),
    envId: env.id,
    env: env.name,
    solution: String(r.msdyn_name ?? "(no name)"),
    version: String(r.msdyn_solutionversion ?? ""),
    operation: label(r, "msdyn_operation") ?? "Unknown",
    start: String(r.msdyn_starttime ?? "")
  };
  const kind = label(r, "msdyn_suboperation"), publisher = str(r.msdyn_publishername), end = str(r.msdyn_endtime);
  if (kind && kind !== "None") row.kind = kind;
  if (typeof r.msdyn_ismanaged === "boolean") row.managed = r.msdyn_ismanaged;
  if (publisher) row.publisher = publisher;
  if (end) row.end = end;
  if (done) row.ok = typeof result === "boolean" ? result && !error : !error;
  if (error) row.error = error.split("\n")[0]!.slice(0, 500);
  return row;
}

const isImport = (h: HistoryRow) => /import/i.test(h.operation);
const MICROSOFT = /^microsoft/i;
/** Microsoft's own solution (by publisher name): these are updates, shown on Updates & hotfixes. */
export const isMicrosoft = (publisher?: string) => MICROSOFT.test((publisher ?? "").trim());

/** Each solution's last good version in each environment, from the history. Pure. */
export function lastGood(history: HistoryRow[], installed: Record<string, Installed[]>, names: Record<string, string>): LastGood[] {
  const groups = new Map<string, HistoryRow[]>();
  for (const h of history.filter((x) => isImport(x) && !isMicrosoft(x.publisher))) {
    const k = `${h.envId}|${h.solution}`;
    groups.set(k, [...(groups.get(k) ?? []), h]);
  }
  const out: LastGood[] = [];
  for (const rows of groups.values()) {
    const desc = [...rows].sort((a, b) => b.start.localeCompare(a.start));
    const top = desc[0]!;
    const goodIdx = desc.findIndex((h) => h.ok === true);
    const inPlace = goodIdx >= 0 ? desc[goodIdx] : undefined;
    const previous = inPlace ? desc.slice(goodIdx + 1).find((h) => h.ok === true && h.version !== inPlace.version) : undefined;
    const item: LastGood = {
      envId: top.envId,
      env: top.env,
      solution: top.solution,
      latest: { version: top.version, at: top.start, ...(top.ok === undefined ? {} : { ok: top.ok }) },
      failedSince: desc.slice(0, goodIdx >= 0 ? goodIdx : desc.length).filter((h) => h.ok === false).length,
      previousIn: []
    };
    if (inPlace) item.inPlace = { version: inPlace.version, at: inPlace.start };
    if (previous) {
      item.previous = { version: previous.version, at: previous.start };
      item.previousIn = Object.entries(installed).filter(([envId, list]) => envId !== top.envId && list.some((s) => (s.solution === top.solution || s.name === top.solution) && s.version === previous.version)).map(([envId]) => names[envId] ?? envId);
    }
    out.push(item);
  }
  return out.sort((a, b) => b.failedSince - a.failedSince || Number(!!b.previous) - Number(!!a.previous) || a.solution.localeCompare(b.solution) || a.env.localeCompare(b.env));
}

const SKIP_PUBLISHERS = /^(MicrosoftCorporation|microsoftdynamics|dynamics365)/i;

/** Reads one environment's history (the latest 1,000 operations) and its solution list. GET only. */
export async function readEnvironment(dv: Reader, env: Environment): Promise<{ history: HistoryRow[]; installed: Installed[] }> {
  const [raw, sols] = await Promise.all([
    dv.all<Record<string, unknown>>("msdyn_solutionhistories?$orderby=msdyn_starttime desc", 1000),
    dv.all<{ uniquename: string; friendlyname?: string; version: string; ismanaged: boolean; publisherid?: { uniquename?: string; friendlyname?: string } }>("solutions?$select=uniquename,friendlyname,version,ismanaged&$expand=publisherid($select=uniquename,friendlyname)&$filter=isvisible eq true")
  ]);
  return {
    history: raw.map((r) => toHistory(r, env)),
    installed: sols.map((s) => ({ solution: s.uniquename, name: s.friendlyname ?? s.uniquename, version: s.version, managed: s.ismanaged, publisher: s.publisherid?.friendlyname ?? s.publisherid?.uniquename ?? "" }))
  };
}

/** What the page and the workbook show. */
export interface VersionsAnswer {
  at: string;
  environments: { id: string; name: string; production: boolean }[];
  history: HistoryRow[];
  /** Solution versions by environment id, without Microsoft's own (they're on the Updates page). */
  installed: Record<string, Installed[]>;
  lastGood: LastGood[];
  errors: Record<string, string>;
  /** What changed's daily pictures in the period, newest first (kept by the console; no Microsoft read). */
  daily?: DailyRow[];
}

/** One day's What changed picture of one environment, for the changelog. */
export interface DailyRow { id: string; envId: string; env: string; day: string; added: number; changed: number; removed: number; total: number; areas: string; errors: number }

/** A kept What changed day as a changelog row: the busiest areas first. Pure. */
export function dailyRow(r: DayRecord, env: Pick<Environment, "id" | "name">): DailyRow {
  const areas = Object.entries(r.byArea ?? {}).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([a, n]) => `${a} ${n}`).join(", ");
  return { id: `${env.id}|${r.id}`, envId: env.id, env: env.name, day: r.id, ...r.counts, areas, errors: r.errors?.length ?? 0 };
}

/** The What changed days kept for each Dataverse environment in the last `days` days, newest first. */
export async function dailyPictures(store: OrgStore, ctx: TenantContext, envs: Environment[], days: number, now = new Date()): Promise<DailyRow[]> {
  const since = new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10);
  const months: string[] = [];
  for (let d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)); d.toISOString().slice(0, 7) >= since.slice(0, 7); d.setUTCMonth(d.getUTCMonth() - 1)) months.push(d.toISOString().slice(0, 7));
  const legacy = legacyStore(store, ctx);
  const rows: DailyRow[] = [];
  for (const e of envs.filter((x) => x.kind === "dataverse"))
    for (const m of months)
      for (const r of await monthDays(legacy, legacyEnv(e).url, m)) if (r.id >= since && r.counts.total > 0) rows.push(dailyRow(r, e));
  return rows.sort((a, b) => b.day.localeCompare(a.day) || a.env.localeCompare(b.env));
}

/** Reads every Dataverse environment of the client (in parallel, GET only). */
export async function readAll(hub: ConnectorHub, envs: Environment[], days: number, now = new Date()): Promise<VersionsAnswer> {
  const dv = envs.filter((e) => e.kind === "dataverse");
  const since = new Date(now.getTime() - days * 86_400_000).toISOString();
  const history: HistoryRow[] = [];
  const installed: Record<string, Installed[]> = {};
  const errors: Record<string, string> = {};
  await Promise.all(dv.map(async (e) => {
    try {
      const r = await readEnvironment(dataverseReader(e.address, hub.use(DATAVERSE)), e);
      history.push(...r.history);
      installed[e.id] = r.installed.filter((s) => !SKIP_PUBLISHERS.test(s.publisher.replace(/\s+/g, "")));
    } catch (err) {
      errors[e.id] = String((err as Error).message ?? err).split("\n")[0]!;
    }
  }));
  const names = Object.fromEntries(dv.map((e) => [e.id, e.name]));
  history.sort((a, b) => b.start.localeCompare(a.start));
  return {
    at: now.toISOString(),
    environments: dv.map((e) => ({ id: e.id, name: e.name, production: e.production })),
    history: history.filter((h) => h.start >= since),
    installed,
    lastGood: lastGood(history, installed, names),
    errors
  };
}

const dayOf = (s?: string) => (s ? s.slice(0, 10) : "");
/** "Running", "OK" or "Failed". */
function resultOf(ok: boolean | undefined): string {
  if (ok === undefined) return "Running";
  return ok ? "OK" : "Failed";
}

/** The workbook: history, versions side by side and last good versions. */
export function versionsWorkbook(a: VersionsAnswer): Buffer {
  const H = (s: string): XCell => ({ v: s, s: "head" });
  const sols = [...new Set(Object.values(a.installed).flat().map((s) => s.solution))].sort();
  const ver = (envId: string, sol: string) => a.installed[envId]?.find((s) => s.solution === sol)?.version ?? "";
  return buildXlsx([
    { name: "Last good versions", freezeRow: 1, widths: [30, 16, 14, 14, 14, 14, 10, 30],
      rows: [["Solution", "Environment", "Latest import", "Result", "In place", "Go back to", "Failed since", "Previous version is in"].map(H),
        ...a.lastGood.map((g) => [g.solution, g.env, g.latest.version, resultOf(g.latest.ok), g.inPlace?.version ?? "", g.previous?.version ?? "", g.failedSince, g.previousIn.join(", ")])] },
    { name: "Versions by environment", freezeRow: 1, widths: [34, ...a.environments.map(() => 16)],
      rows: [["Solution", ...a.environments.map((e) => e.name)].map(H), ...sols.map((s) => [s, ...a.environments.map((e) => ver(e.id, s))])] },
    { name: "History", freezeRow: 1, widths: [12, 16, 30, 14, 12, 12, 10, 24, 60],
      rows: [["Date", "Environment", "Solution", "Version", "Operation", "Kind", "Result", "Publisher", "Error"].map(H),
        ...a.history.map((h) => [dayOf(h.start), h.env, h.solution, h.version, h.operation, h.kind ?? "", resultOf(h.ok), h.publisher ?? "", h.error ?? ""])] },
    { name: "Daily picture", freezeRow: 1, widths: [12, 16, 10, 10, 10, 10, 60],
      rows: [["Date", "Environment", "Added", "Changed", "Removed", "Total", "Areas"].map(H),
        ...(a.daily ?? []).map((d) => [d.day, d.env, d.added, d.changed, d.removed, d.total, d.areas])] }
  ], { title: "Versions & changelog" });
}

const daysOf = (c: RouteCall) => {
  const d = Number(c.query.get("days") ?? 90);
  if (!Number.isInteger(d) || d < 1 || d > 730) throw new HttpError(400, "Days must be between 1 and 730.");
  return d;
};

/** The module's route handlers. */
export const VERSIONS_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/versions/history": async (c) => {
    if (!c.ctx.clientId) throw new HttpError(400, "Choose a client first.");
    const envs = await c.directory.environments(c.ctx.clientId);
    return { ...(await readAll(await c.systems(), envs, daysOf(c))), daily: await dailyPictures(c.store, c.ctx, envs, daysOf(c)) };
  },
  "GET /api/versions/workbook": async (c) => {
    if (!c.ctx.clientId) throw new HttpError(400, "Choose a client first.");
    const envs = await c.directory.environments(c.ctx.clientId);
    const a = { ...(await readAll(await c.systems(), envs, daysOf(c))), daily: await dailyPictures(c.store, c.ctx, envs, daysOf(c)) };
    return { file: versionsWorkbook(a), type: XLSX, name: "versions-and-changelog.xlsx" };
  }
};
