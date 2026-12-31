/**
 * What changed (function 10), with environment snapshots.
 *
 * Each day the console takes a picture of one Dataverse environment (solutions, components, the data
 * model, settings, apps, and processes on or off) and keeps what changed since the day before. The page
 * shows a month as a calendar, a day's changes, the month rolled up, and an Excel download. Snapshots
 * are the lighter capture of solutions and custom processes, kept as a timeline (the last 30).
 *
 * The logic is the original console's legacy/src/core/changes.ts and baselines.ts, unchanged, through
 * the bridge. Read only towards the client: recording a day or a snapshot reads the environment with
 * GET and writes only to the console's own storage (and the audit log).
 */
import { changesWorkbook, dailyChanges, monthChanges, monthDays, type DayChange, type DayRecord, type MonthChanges } from "../../../legacy/src/core/changes.js";
import { captureSnapshot, SnapshotRepository, snapshotTimeline, type TimelinePoint } from "../../../legacy/src/core/baselines.js";
import { legacyClient, legacyEnv, legacyStore } from "../../../platform/legacy/bridge.js";
import { writeAudit } from "../../../platform/audit/audit.js";
import type { RouteCall, RouteHandler } from "../../../platform/http/server.js";
import { HttpError } from "../../../platform/http/server.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";
import type { TileWork } from "../../../platform/kernel/tiles.js";
import type { JobWork } from "../../../platform/jobs/schedules.js";
import { DATAVERSE } from "../../../connectors/dataverse/index.js";
import type { OrgStore } from "../../../platform/storage/store.js";

const F = "whatchanged";
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** The What changed module's manifest. */
export const WHATCHANGED_MANIFEST: ModuleManifest = {
  id: "whatchanged",
  version: "1.0.0",
  name: "What changed",
  dependsOn: [],
  permissions: [
    { id: "whatchanged.read", name: "See what changed", description: "See what changed in an environment each day, and its snapshots." },
    { id: "whatchanged.run", name: "Record what changed", description: "Take today's picture of an environment, or a snapshot, now. Reads the environment only." }
  ],
  features: [{ id: F, name: "What changed", plan: "essentials", useCases: ["changes", "baselines"] }],
  routes: [
    { method: "GET", path: "/api/whatchanged/month", permission: "whatchanged.read", feature: F },
    { method: "GET", path: "/api/whatchanged/xlsx", permission: "whatchanged.read", feature: F },
    { method: "POST", path: "/api/whatchanged/record", permission: "whatchanged.run", feature: F, changesClientSystem: false },
    { method: "GET", path: "/api/whatchanged/snapshots", permission: "whatchanged.read", feature: F },
    { method: "POST", path: "/api/whatchanged/snapshot", permission: "whatchanged.run", feature: F, changesClientSystem: false }
  ],
  pages: [{ route: "#/whatchanged", title: "What changed", group: "Change & release", permission: "whatchanged.read", feature: F }],
  tiles: [{ id: "week", name: "Changes this week", route: "#/whatchanged", permission: "whatchanged.read", feature: F }],
  jobs: [{ id: "whatchanged.daily", schedule: "daily", name: "What changed: daily picture", description: "Takes a picture of each Dataverse environment and records what changed since the day before. Reads only.", permission: "whatchanged.read", feature: F }],
  reports: [{ id: "whatchanged.workbook", name: "What changed", audience: "internal", formats: ["xlsx"], feature: F,
    description: "Every customisation change recorded in an environment for a month, day by day.",
    page: "#/whatchanged", route: "/api/whatchanged/xlsx", ask: { environment: "env", month: "month" } }],
  mcpTools: [],
  useCases: ["changes", "baselines"]
};

async function dataverse(c: RouteCall, id: unknown) {
  const e = await c.environment(typeof id === "string" ? id : null);
  if (e.kind !== "dataverse") throw new HttpError(400, `${e.name} isn't a Dataverse environment.`);
  return e;
}

function monthOf(c: RouteCall): string {
  const m = c.query.get("month") || new Date().toISOString().slice(0, 7);
  if (!MONTH.test(m)) throw new HttpError(400, "The month must look like 2026-12.");
  return m;
}

/** A Microsoft update the updates check found new, kept for What changed. */
export interface NotedUpdate { solution: string; version: string; at: string; kind?: string; ok?: boolean; error?: string; foundAt: string }

const updatesCollection = (clientId: string, envId: string, month: string) => `client/${clientId}/whatchanged/updates/${envId.replace(/[^A-Za-z0-9._-]/g, "-")}/${month}`;
const updateId = (u: { solution: string; version: string }) => `${u.solution}_${u.version}`.replace(/[^A-Za-z0-9._-]/g, "-").slice(0, 200);

/**
 * Keeps new Microsoft updates for What changed, on the day Microsoft applied each one. Keyed by solution
 * and version, so the same update is kept once however many checks see it. Only the console's own storage
 * is written; the daily picture's own records are left alone, so the daily run still happens that day.
 */
export async function noteMicrosoftUpdates(store: OrgStore, clientId: string, updates: { envId: string; solution: string; version: string; at: string; kind?: string; ok?: boolean; error?: string }[], foundAt: string): Promise<number> {
  let added = 0;
  for (const u of updates) {
    if (!u.at) continue;
    const col = updatesCollection(clientId, u.envId, u.at.slice(0, 7)), id = updateId(u);
    if (await store.getRecord(col, id)) continue;
    const kept: NotedUpdate = { solution: u.solution, version: u.version, at: u.at, foundAt, ...(u.kind ? { kind: u.kind } : {}), ...(u.ok === undefined ? {} : { ok: u.ok }), ...(u.error ? { error: u.error } : {}) };
    await store.putRecord(col, id, kept);
    added++;
  }
  return added;
}

/** A kept Microsoft update as one of a day's changes. Pure. */
export function updateChange(u: NotedUpdate): DayChange {
  const result = u.ok === false ? `, failed${u.error ? `: ${u.error}` : ""}` : "";
  return { area: "Solution", change: "Changed", type: "Microsoft update", name: u.solution, detail: `Microsoft updated it to ${u.version}${u.kind ? ` (${u.kind})` : ""}${result}`, after: u.version, modifiedBy: "Microsoft", modifiedOn: u.at };
}

/** Adds the kept Microsoft updates to a month's days, making a day for one with no daily picture. Pure. */
export function withUpdates(days: DayRecord[], updates: NotedUpdate[], env: { name: string; url: string }): DayRecord[] {
  const by = new Map(days.map((d) => [d.id, { ...d, counts: { ...d.counts }, byArea: { ...d.byArea }, changes: [...d.changes] }]));
  for (const u of [...updates].sort((a, b) => a.at.localeCompare(b.at))) {
    const id = u.at.slice(0, 10);
    const day = by.get(id) ?? { id, env, capturedAt: u.foundAt, counts: { added: 0, changed: 0, removed: 0, total: 0 }, byArea: {}, changes: [], more: 0, errors: [] };
    day.changes.push(updateChange(u));
    day.counts.changed++; day.counts.total++;
    day.byArea.Solution = (day.byArea.Solution ?? 0) + 1;
    by.set(id, day);
  }
  return [...by.values()].sort((a, b) => a.id.localeCompare(b.id));
}

/** One environment's days in a month, with the month rolled up (Microsoft's updates included). */
export async function readMonth(c: RouteCall): Promise<{ id: string; name: string; month: string; days: DayRecord[]; summary: MonthChanges }> {
  const e = await dataverse(c, c.query.get("env"));
  const month = monthOf(c);
  const env = legacyEnv(e);
  const kept = (await c.store.listRecords<NotedUpdate>(updatesCollection(c.ctx.clientId!, e.id, month))).map((r) => r.data);
  const days = withUpdates(await monthDays(legacyStore(c.store, c.ctx), env.url, month), kept, { name: env.label || env.name, url: env.url });
  return { id: e.id, name: e.name, month, days, summary: monthChanges(month, days) };
}

/** Takes today's picture of the environment in the body now, and records what changed since the last one. */
export async function recordToday(c: RouteCall): Promise<DayRecord> {
  const e = await dataverse(c, (c.body as { environment?: unknown } | undefined)?.environment);
  const hub = await c.systems();
  const record = await dailyChanges(legacyClient(e, { hub, connector: DATAVERSE }), legacyEnv(e), legacyStore(c.store, c.ctx));
  await writeAudit(c.store, c.ctx, { what: "whatchanged.recorded", clientId: c.ctx.clientId, environment: e.id, result: "ok", detail: { day: record.id, changes: record.counts.total } });
  return record;
}

/** The environment's saved snapshots as a timeline (oldest first), with what changed at each step. */
export async function readSnapshots(c: RouteCall): Promise<{ id: string; name: string; timeline: TimelinePoint[] }> {
  const e = await dataverse(c, c.query.get("env"));
  const repo = new SnapshotRepository(legacyStore(c.store, c.ctx));
  return { id: e.id, name: e.name, timeline: snapshotTimeline(await repo.history(legacyEnv(e).url)) };
}

/** The daily job: today's picture of each Dataverse environment of the client. One failing doesn't stop the others. */
export const WHATCHANGED_JOBS: Record<string, JobWork> = {
  "whatchanged.daily": async ({ ctx, store, environments, systems }) => {
    const envs = environments.filter((e) => e.kind === "dataverse");
    if (!envs.length) return "No Dataverse environments.";
    const hub = await systems();
    const lines: string[] = [];
    const failed: string[] = [];
    for (const e of envs) {
      try {
        const r = await dailyChanges(legacyClient(e, { hub, connector: DATAVERSE }), legacyEnv(e), legacyStore(store, ctx));
        const textPart = () => {
          if (r.since) return String(r.counts.total) + " change" + (r.counts.total === 1 ? "" : "s");
          return "first picture";
        };
        lines.push(`${e.name}: ${textPart()}`);
      } catch (err) {
        failed.push(`${e.name}: ${(err as Error).message.split("\n")[0]}`);
      }
    }
    if (!lines.length) throw new Error(failed.join("; "));
    return [...lines, ...failed.map((f) => `couldn't read ${f}`)].join("; ");
  }
};

/** The What changed module's route handlers. */
export const WHATCHANGED_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/whatchanged/month": (c) => readMonth(c),
  "GET /api/whatchanged/xlsx": async (c) => {
    const r = await readMonth(c);
    return { file: changesWorkbook(r.name, r.days), type: XLSX, name: `changes-${r.id}-${r.month}.xlsx` };
  },
  "POST /api/whatchanged/record": (c) => recordToday(c),
  "GET /api/whatchanged/snapshots": (c) => readSnapshots(c),
  "POST /api/whatchanged/snapshot": async (c) => {
    const e = await dataverse(c, (c.body as { environment?: unknown } | undefined)?.environment);
    const hub = await c.systems();
    const snap = await captureSnapshot(legacyClient(e, { hub, connector: DATAVERSE }));
    const saved = await new SnapshotRepository(legacyStore(c.store, c.ctx)).save(snap);
    await writeAudit(c.store, c.ctx, { what: "whatchanged.snapshot", clientId: c.ctx.clientId, environment: e.id, result: "ok", detail: { changes: saved.changes.length } });
    return { capturedAt: saved.snapshot.capturedAt, changes: saved.changes, first: !saved.previous };
  }
};

/** The overview tile: customisation changes over the last seven days, from the daily records kept. */
export const WHATCHANGED_TILES: Record<string, TileWork> = {
  week: async ({ ctx, store, environments, now }) => {
    const days: string[] = [];
    for (let i = 6; i >= 0; i--) days.push(new Date(now.getTime() - i * 86400000).toISOString().slice(0, 10));
    const months = [...new Set(days.map((d) => d.slice(0, 7)))];
    const perDay = new Map(days.map((d) => [d, 0]));
    const parts: { name: string; v: number }[] = [];
    let seen = false;
    for (const env of environments.filter((e) => e.kind === "dataverse")) {
      let n = 0;
      for (const m of months) {
        for (const r of await monthDays(legacyStore(store, ctx), legacyEnv(env).url, m) as DayRecord[]) {
          seen = true;
          if (!perDay.has(r.id)) continue;
          perDay.set(r.id, perDay.get(r.id)! + r.counts.total);
          n += r.counts.total;
        }
      }
      parts.push({ name: env.name, v: n });
    }
    if (!seen) return undefined;
    const total = parts.reduce((a, p) => a + p.v, 0);
    const subValue = () => {
      if (total) return `Across ${parts.filter((p) => p.v).length} environment${parts.filter((p) => p.v).length === 1 ? "" : "s"}, last 7 days`;
      return "Nothing changed in the last 7 days";
    };
    return {
      value: total, sub: subValue(),
      tone: "neutral", trend: days.map((at) => ({ at, v: perDay.get(at)! })), parts: parts.filter((p) => p.v), partsLabel: "Changes by environment, last 7 days"
    };
  }
};
