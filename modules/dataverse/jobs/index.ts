/**
 * Background jobs (function 14): system jobs that need attention in one environment. These are jobs
 * that failed, are suspended, are waiting to start, or have run for over two hours.
 *
 * This is the worked example of wiring the original console's code through the bridge. The logic is
 * the original's legacy/src/core/jobs.ts, unchanged. This module only adds the manifest, the routes
 * and the client's read-only connection (platform/legacy/bridge.ts). Cancel and Resume are still to
 * come: each will be a change kind on the change route, like modules/dataverse/components.
 */
import { jobsCsv, jobUrl, listProblemJobs, PROBLEM_LABEL, type Job } from "../../../legacy/src/core/jobs.js";
import { legacyClient } from "../../../platform/legacy/bridge.js";
import type { RouteCall, RouteHandler } from "../../../platform/http/server.js";
import { HttpError } from "../../../platform/http/server.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";
import { DATAVERSE } from "../../../connectors/dataverse/index.js";

const F = "jobs";

/** The background jobs module's manifest. */
export const JOBS_MANIFEST: ModuleManifest = {
  id: "jobs",
  version: "1.0.0",
  name: "Background jobs",
  dependsOn: [],
  permissions: [{ id: "jobs.read", name: "Read background jobs", description: "See system jobs that failed, are stuck or are running long." }],
  features: [{ id: F, name: "Background jobs", plan: "essentials", useCases: ["jobs"] }],
  routes: [
    { method: "GET", path: "/api/jobs/list", permission: "jobs.read", feature: F },
    { method: "GET", path: "/api/jobs/csv", permission: "jobs.read", feature: F }
  ],
  pages: [{ route: "#/jobs", title: "Background jobs", group: "Dataverse & Power Platform", permission: "jobs.read", feature: F }],
  jobs: [],
  reports: [],
  mcpTools: [],
  useCases: ["jobs"]
};

/** One job as the page shows it, with its plain-words problem and a link to open it in Dynamics. */
export interface JobRow extends Job {
  problemLabel: string;
  link: string;
}

/** The periods the page offers, in days. */
export const JOB_PERIODS = [1, 7, 30] as const;

/** Reads the jobs needing attention in the environment named in the query, over the period asked for (7 days by default). */
export async function readJobs(c: RouteCall, now = new Date()): Promise<{ environment: { id: string; name: string }; days: number; jobs: JobRow[] }> {
  const env = await c.environment(c.query.get("environment"));
  if (env.kind !== "dataverse") throw new HttpError(400, "Background jobs are for Dataverse environments.");
  const days = Number(c.query.get("days") ?? 7);
  if (!JOB_PERIODS.includes(days as (typeof JOB_PERIODS)[number])) throw new HttpError(400, "The period is 1, 7 or 30 days.");
  const client = legacyClient(env, { hub: await c.systems(), connector: DATAVERSE });
  const jobs = await listProblemJobs(client, new Date(now.getTime() - days * 86_400_000), now);
  return {
    environment: { id: env.id, name: env.name },
    days,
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
  }
};
