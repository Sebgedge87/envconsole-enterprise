/**
 * Run history (function 13): cloud flow runs and plug-in trace logs in one environment, with
 * failures by day, the components failing most, and each failure's error. The logic is the original
 * console's legacy/src/core/runs.ts, unchanged, read through the bridge. Read only: changing the
 * plug-in trace setting will come as a change kind on the change route.
 */
import { buildRunReport, fetchRunData, type RunReport } from "../../../legacy/src/core/runs.js";
import { csvCell } from "../../../legacy/src/core/util.js";
import { legacyClient, legacyEnv, legacyStore } from "../../../platform/legacy/bridge.js";
import type { RouteCall, RouteHandler } from "../../../platform/http/server.js";
import { HttpError } from "../../../platform/http/server.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";
import { DATAVERSE } from "../../../connectors/dataverse/index.js";

import { failureDays, failureTile, type TileWork } from "../../../platform/kernel/tiles.js";

/** Saved run failures for Overview. */
export const RUNS_TILES: Record<string, TileWork> = { failures: failureTile("run-failures") };

const F = "runs";

/** The Run history module's manifest. */
export const RUNS_MANIFEST: ModuleManifest = {
  id: "runs",
  version: "1.0.0",
  name: "Run history",
  dependsOn: [],
  permissions: [{ id: "runs.read", name: "Read run history", description: "See cloud flow runs and plug-in errors, with the error behind each failure." }],
  features: [{ id: F, name: "Run history", plan: "essentials", useCases: ["runs"] }],
  routes: [
    { method: "GET", path: "/api/runs/report", permission: "runs.read", feature: F },
    { method: "GET", path: "/api/runs/csv", permission: "runs.read", feature: F }
  ],
  pages: [{ route: "#/runs", title: "Run history", group: "Health & monitoring", permission: "runs.read", feature: F }],
  tiles: [{ id: "failures", name: "Run history failures", route: "#/runs", permission: "runs.read", feature: F }],
  jobs: [],
  reports: [],
  mcpTools: [],
  useCases: ["runs"]
};

/** The periods the page offers, in days. */
export const RUN_PERIODS = [1, 7, 30] as const;

/** The run report for the environment and period in the query (7 days by default). */
export async function readRuns(c: RouteCall, now = new Date()): Promise<RunReport & { environment: { id: string; name: string }; days: number }> {
  const env = await c.environment(c.query.get("environment"));
  if (env.kind !== "dataverse") throw new HttpError(400, "Run history is for Dataverse environments.");
  const days = Number(c.query.get("days") ?? 7);
  if (!RUN_PERIODS.includes(days as (typeof RUN_PERIODS)[number])) throw new HttpError(400, "The period is 1, 7 or 30 days.");
  const since = new Date(now.getTime() - days * 86_400_000);
  const client = legacyClient(env, { hub: await c.systems(), connector: DATAVERSE });
  const report = buildRunReport(await fetchRunData(client, since, { maxFlows: 2000, maxLogs: 2000 }), legacyEnv(env), since);
  // Keep only whole UTC days from uncapped reads. Reuse the run history response.
  if (report.flows.available && report.flows.runs.length < 2000 && !report.plugins.error && report.plugins.logs.length < 2000) {
    const store = legacyStore(c.store,c.ctx);
    const collection = "process|"+new URL(env.address).host.toLowerCase();
    for (const day of report.daily) {
      if (day.day > since.toISOString().slice(0,10) && day.day < now.toISOString().slice(0,10))
        await store.putRecord(collection,day.day,day);
    }
  }
  if (days === 7) {
    const groups: Record<string, Record<string, number>> = {};
    if (report.flows.available && report.flows.runs.length < 2000) groups["Cloud flows"] = failureDays(now);
    if (!report.plugins.error && report.plugins.setting !== "off" && report.plugins.logs.length < 2000 &&
        (report.plugins.setting || report.plugins.logs.length)) groups["Plug-ins"] = failureDays(now);
    for (const p of report.daily) {
      if (groups["Cloud flows"] && p.day in groups["Cloud flows"]) groups["Cloud flows"][p.day] = p.flowFailed;
      if (groups["Plug-ins"] && p.day in groups["Plug-ins"]) groups["Plug-ins"][p.day] = p.pluginFailed;
    }
    await c.store.putRecord(`client/${c.ctx.clientId}/run-failures`, env.id, { at: now.toISOString(), groups });
  }
  return { ...report, environment: { id: env.id, name: env.name }, days };
}

/** Failed flow runs and failed plug-in logs as CSV. */
export function runsCsv(r: RunReport): string {
  const head = ["Kind", "Name", "When", "Status", "Error"];
  const rows = [
    ...r.flows.runs.filter((x) => x.status === "failed").map((x) => ["Cloud flow", x.flowName, x.start, x.status, x.errorMessage ?? x.errorCode ?? ""]),
    ...r.plugins.logs.filter((l) => l.failed).map((l) => ["Plug-in", l.typeName, l.at, "failed", (l.exception ?? "").split("\n")[0] ?? ""])
  ];
  return [head, ...rows].map((row) => row.map((x) => csvCell(x)).join(",")).join("\r\n");
}

/** The Run history module's route handlers. */
export const RUNS_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/runs/report": (c) => readRuns(c),
  "GET /api/runs/csv": async (c) => {
    const r = await readRuns(c);
    return { file: runsCsv(r), type: "text/csv", name: `run-history-${r.environment.id}.csv` };
  }
};
