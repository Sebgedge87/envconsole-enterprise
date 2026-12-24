/**
 * Background jobs (function 14): system jobs that need attention in one environment. These are jobs
 * that failed, are suspended, are waiting to start, or have run for over two hours.
 *
 * Reads use legacy/src/core/jobs.ts through the read-only bridge. Cancel and Resume go through the
 * guarded change route (permission, reason, risk level, approval in production, audit per item)
 * with JOBS_RUNNER carrying out approved requests once.
 */
import { jobsCsv, jobUrl, listProblemJobs, PROBLEM_LABEL, type Job, type JobAction } from "../../../legacy/src/core/jobs.js";
import { legacyClient } from "../../../platform/legacy/bridge.js";
import type { ChangeKind, Writer } from "../../../platform/changes/changes.js";
import type { ChangeRunner } from "../../../platform/changes/runners.js";
import { assertGuid } from "../../../platform/connect/contract.js";
import type { ConnectorHub } from "../../../platform/connect/hub.js";
import type { Environment } from "../../../platform/directory/directory.js";
import { can } from "../../../platform/identity/permissions.js";
import type { RouteCall, RouteHandler } from "../../../platform/http/server.js";
import { HttpError } from "../../../platform/http/server.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";
import { DATAVERSE, dataverseBase } from "../../../connectors/dataverse/index.js";

import { failureDays, failureTile, type TileWork } from "../../../platform/kernel/tiles.js";

const F = "jobs";
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACTION_BODY: Record<JobAction, { statecode: number; statuscode: number }> = {
  cancel: { statecode: 3, statuscode: 32 },
  resume: { statecode: 0, statuscode: 0 }
};

/** The background jobs module's manifest. */
export const JOBS_MANIFEST: ModuleManifest = {
  id: "jobs",
  version: "1.0.0",
  name: "Background jobs",
  dependsOn: [],
  permissions: [
    { id: "jobs.read", name: "Read background jobs", description: "See system jobs that failed, are stuck or are running long." },
    { id: "jobs.change", name: "Cancel or resume background jobs", description: "Cancel or resume system jobs through the change route." }
  ],
  features: [{ id: F, name: "Background jobs", plan: "essentials", useCases: ["jobs"] }],
  routes: [
    { method: "GET", path: "/api/jobs/list", permission: "jobs.read", feature: F },
    { method: "GET", path: "/api/jobs/csv", permission: "jobs.read", feature: F },
    { method: "POST", path: "/api/jobs/action", permission: "jobs.change", feature: F, changesClientSystem: true }
  ],
  pages: [{ route: "#/jobs", title: "Background jobs", group: "Health & monitoring", permission: "jobs.read", feature: F }],
  tiles: [{ id: "failures", name: "Failed background jobs", route: "#/jobs", permission: "jobs.read", feature: F }],
  jobs: [],
  reports: [{ id: "jobs.csv", name: "Background jobs", audience: "internal", formats: ["csv"], feature: F, description: "System jobs that failed, are stuck or ran long in the last week, with the reason in plain words.", page: "#/jobs", route: "/api/jobs/csv", ask: { environment: "environment" } }],
  mcpTools: [],
  useCases: ["jobs"]
};

/** One job as the page shows it, with its plain-words problem and a link to open it in Dynamics. */
export interface JobRow extends Job {
  problemLabel: string;
  link: string;
}

/** One background job item to cancel or resume. */
export interface JobActionItem {
  id: string;
  name: string;
}

/** The periods the page offers, in days. */
export const JOB_PERIODS = [1, 7, 30] as const;

/** Change kind for cancelling or resuming Dataverse background jobs. */
export function jobChangeKind(action: JobAction): ChangeKind<JobActionItem> {
  return {
    id: `jobs.${action}`,
    name: action === "cancel" ? "Cancel background jobs" : "Resume background jobs",
    risk: action === "cancel" ? "medium" : "low",
    permission: "jobs.change",
    ...(action === "cancel" ? { alwaysReason: true } : {}),
    describe: (item) => `${item.name} (${item.id})`
  };
}

/** Validates one or more job action items. */
export function parseJobItems(input: unknown): JobActionItem[] {
  if (!Array.isArray(input) || !input.length) throw new HttpError(400, "Choose at least one background job.");
  return input.map((raw) => {
    const o = (raw ?? {}) as Record<string, unknown>;
    if (typeof o.id !== "string" || !GUID.test(o.id)) throw new HttpError(400, "Each job needs a valid GUID.");
    const name = typeof o.name === "string" && o.name.trim() ? o.name.trim().slice(0, 200) : o.id;
    return { id: o.id, name };
  });
}

/** Creates the ticketed writer that cancels or resumes system jobs in Dataverse. */
export function jobActionWriter(hub: ConnectorHub, env: Environment, action: JobAction): Writer<JobActionItem> {
  return async (item, _signal, ticket) => {
    await hub.writer(ticket, DATAVERSE, dataverseBase(env.address)).send("PATCH", `asyncoperations(${assertGuid(item.id)})`, ACTION_BODY[action]);
    return { before: { action: "pending" }, after: { action, ...ACTION_BODY[action] } };
  };
}

/** Replays approved background job cancel/resume requests once. */
export const JOBS_RUNNER: ChangeRunner = async (call, kindId, rawItems) => {
  let action: JobAction | undefined;
  if (kindId === "jobs.cancel") action = "cancel";
  else if (kindId === "jobs.resume") action = "resume";
  else action = undefined;
  if (!action) throw new HttpError(400, `Unknown jobs change kind "${kindId}".`);
  const items = parseJobItems(rawItems);
  const hub = await call.systems();
  return {
    kind: jobChangeKind(action) as ChangeKind<unknown>,
    items: items as unknown[],
    writer: jobActionWriter(hub, call.environment, action) as Writer<unknown>
  };
};

/** Reads the jobs needing attention in the environment named in the query, over the period asked for (7 days by default). */
export async function readJobs(c: RouteCall, now = new Date()): Promise<{ environment: { id: string; name: string }; days: number; canChange: boolean; jobs: JobRow[] }> {
  const env = await c.environment(c.query.get("environment"));
  if (env.kind !== "dataverse") throw new HttpError(400, "Background jobs are for Dataverse environments.");
  const days = Number(c.query.get("days") ?? 7);
  if (!JOB_PERIODS.includes(days as (typeof JOB_PERIODS)[number])) throw new HttpError(400, "The period is 1, 7 or 30 days.");
  const client = legacyClient(env, { hub: await c.systems(), connector: DATAVERSE });
  const jobs = await listProblemJobs(client, new Date(now.getTime() - days * 86_400_000), now);
  if (days === 7) {
    const groups = { "Workflows": failureDays(now), "Other jobs": failureDays(now) };
    const failed = jobs.filter(j => j.problem === "failed");
    const complete = jobs.length < 1000 && failed.every(j => Number.isFinite(Date.parse(j.created)));
    if (complete) for (const job of failed) {
      const group = groups[job.operationType === 10 ? "Workflows" : "Other jobs"];
      const day = new Date(job.created).toISOString().slice(0, 10);
      if (day in group) group[day]!++;
    }
    await c.store.putRecord(`client/${c.ctx.clientId}/job-failures`, env.id, { at: now.toISOString(), groups: complete ? groups : null });
  }
  return {
    environment: { id: env.id, name: env.name },
    days,
    canChange: can(c.ctx, c.access, "jobs.change"),
    jobs: jobs.map((j) => ({ ...j, problemLabel: PROBLEM_LABEL[j.problem], link: jobUrl(env.address, j.id) }))
  };
}

/** The background jobs module's route handlers. */
export const JOBS_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/jobs/list": (c) => readJobs(c),
  "GET /api/jobs/csv": async (c) => {
    const r = await readJobs(c);
    const env = await c.environment(r.environment.id);
    return { file: jobsCsv({ [r.environment.name]: { url: env.address, jobs: r.jobs } }), type: "text/csv", name: `background-jobs-${r.environment.id}.csv` };
  },
  "POST /api/jobs/action": async (c) => {
    const env = await c.environment(c.query.get("environment"));
    if (env.kind !== "dataverse") throw new HttpError(400, "Background jobs are for Dataverse environments.");
    const body = (c.body ?? {}) as { action?: unknown; items?: unknown; reason?: unknown };
    const action = body.action === "cancel" || body.action === "resume" ? body.action : undefined;
    if (!action) throw new HttpError(400, 'Action must be "cancel" or "resume".');
    const items = parseJobItems(body.items);
    const reason = typeof body.reason === "string" && body.reason.trim() ? { reason: body.reason.trim() } : {};
    const hub = await c.systems();
    return c.change(jobChangeKind(action), { environmentId: env.id, items, ...reason }, jobActionWriter(hub, env, action));
  }
};


/** Saved job failures, subject to the same access check as Background jobs. */
export const JOBS_TILES: Record<string, TileWork> = { failures: failureTile("job-failures") };
