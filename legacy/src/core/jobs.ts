import { appendAction } from "./actionLog.js";
import { checkPolicy } from "./components.js";
import { assertGuid, type DataverseClient } from "./dataverse.js";
import { csvCell, fv, mapLimit } from "./util.js";
import { requireAccess } from "./access.js";

/**
 * asyncoperation.statecode: 0 Ready, 1 Suspended, 2 Locked (in progress), 3 Completed.
 * "suspended" is what Dynamics shows as Waiting (statecode 1, e.g. a workflow waiting on a condition or
 * paused after an error); "queued" and "waiting" are jobs not yet started (Waiting For Resources), under
 * and over an hour old. Only "waiting" and older count as a problem: a queued job is normal.
 */
export type JobProblem = "failed" | "suspended" | "queued" | "waiting" | "long-running";

/** Kinds that need someone to look at them (a newly queued job doesn't). */
export const isStuck = (j: { problem: JobProblem }): boolean => j.problem !== "failed" && j.problem !== "queued";

export interface Job {
  id: string;
  name: string;
  type: string;
  status: string;
  problem: JobProblem;
  created: string;
  started?: string;
  message?: string;
  regarding?: string;
  retries?: number;
  /** System job type code (10 = workflow, 1 = system event / async plugin, 13 = bulk delete…). */
  operationType?: number;
  /** The plugin step that ran it (async plugins). */
  stepId?: string;
}

/**
 * Background jobs (system jobs) that need attention: failed, suspended (Waiting in Dynamics), waiting
 * to start, or running for over two hours. Jobs waiting to start are all listed; those under an hour old
 * are marked "queued".
 */
export async function listProblemJobs(client: DataverseClient, since: Date, now = new Date(), max = 1000): Promise<Job[]> {
  const hourAgo = new Date(now.getTime() - 3_600_000).toISOString();
  const twoHoursAgo = new Date(now.getTime() - 7_200_000).toISOString();
  const filter =
    `createdon ge ${since.toISOString()} and (statuscode eq 31 or statecode eq 1 or statecode eq 0` +
    ` or (statuscode eq 20 and startedon le ${twoHoursAgo}))`;
  const rows = await client.getAll<Record<string, unknown>>(
    `asyncoperations?$select=asyncoperationid,name,operationtype,statuscode,statecode,message,friendlymessage,createdon,startedon,retrycount,_regardingobjectid_value,_owningextensionid_value&$filter=${filter}&$orderby=createdon desc`,
    max
  );
  return rows.map((r) => {
    const statuscode = Number(r.statuscode);
    const statecode = Number(r.statecode);
    const problem = classify(statuscode, statecode, String(r.createdon ?? ""), hourAgo);
    return {
      id: String(r.asyncoperationid),
      name: String(r.name ?? ""),
      type: fv(r, "operationtype") ?? String(r.operationtype ?? ""),
      status: fv(r, "statuscode") ?? String(statuscode),
      problem,
      created: String(r.createdon ?? ""),
      started: r.startedon ? String(r.startedon) : undefined,
      message: String(r.friendlymessage || r.message || "") || undefined,
      regarding: fv(r, "_regardingobjectid_value"),
      retries: r.retrycount !== undefined ? Number(r.retrycount) : undefined,
      operationType: r.operationtype !== undefined ? Number(r.operationtype) : undefined,
      stepId: r._owningextensionid_value ? String(r._owningextensionid_value).toLowerCase() : undefined
    };
  });
}

/** Which kind of problem a job is, from its status, state and (for jobs not started) its age. */
function classify(statuscode: number, statecode: number, created: string, hourAgo: string): JobProblem {
  if (statuscode === 31) return "failed";
  if (statecode === 1) return "suspended";
  if (statuscode === 20) return "long-running";
  return Date.parse(created) > Date.parse(hourAgo) ? "queued" : "waiting";
}


/** The order kinds are listed in exports: what needs action first. */
const PROBLEM_ORDER: JobProblem[] = ["failed", "suspended", "waiting", "long-running", "queued"];

/** A link that opens the system job in the environment. */
export const jobUrl = (envUrl: string, id: string) => `${envUrl.endsWith("/") ? envUrl.slice(0, -1) : envUrl}/main.aspx?pagetype=entityrecord&etn=asyncoperation&id=${id}`;

/**
 * Problem jobs as CSV rows for Excel, one per job, across environments: grouped by problem (what needs
 * action first), then job type, job name and environment, newest first within those, each with a link
 * that opens it in Dynamics.
 */
export function jobsCsv(per: Record<string, { url: string; jobs: Job[] }>): string {
  const head = ["Problem", "Type", "Job", "Environment", "Status", "Created", "Started", "Retries", "Regarding", "Message", "Open in Dynamics", "Job ID"];
  const all = Object.entries(per).flatMap(([env, r]) => r.jobs.map((j) => ({ env, url: r.url, j })));
  all.sort((a, b) =>
    PROBLEM_ORDER.indexOf(a.j.problem) - PROBLEM_ORDER.indexOf(b.j.problem) ||
    a.j.type.localeCompare(b.j.type) || a.j.name.localeCompare(b.j.name) || a.env.localeCompare(b.env) || b.j.created.localeCompare(a.j.created)
  );
  const rows = all.map(({ env, url, j }) => [
    PROBLEM_LABEL[j.problem], j.type, j.name, env, j.status, j.created, j.started ?? "", j.retries ?? "", j.regarding ?? "",
    (j.message ?? "").split("\n")[0]!.slice(0, 500), jobUrl(url, j.id), j.id
  ]);
  return [head, ...rows].map((r) => r.map((c) => csvCell(String(c))).join(",")).join("\r\n") + "\r\n";
}

/** What each kind is called on the page and in exports. */
export const PROBLEM_LABEL: Record<JobProblem, string> = {
  failed: "Failed",
  suspended: "Waiting (suspended)",
  queued: "Waiting to start",
  waiting: "Waiting to start over 1 hour",
  "long-running": "Running over 2 hours"
};

export type JobAction = "cancel" | "resume";

const BODY: Record<JobAction, Record<string, number>> = {
  cancel: { statecode: 3, statuscode: 32 },
  resume: { statecode: 0, statuscode: 0 }
};

/** Cancels, pauses, resumes or retries system jobs. A change: checks the managed-environment policy (a reason) and the person's role first, and logs each one. */
export async function changeJobs(
  client: DataverseClient,
  jobs: { id: string; name: string }[],
  action: JobAction,
  opts: { reason?: string; actor?: string; source: "cli" | "dashboard" },
  log = appendAction
): Promise<{ id: string; name: string; ok: boolean; error?: string }[]> {
  checkPolicy(client.env, opts.reason);
  await requireAccess(client, "customize", `${action} background jobs`);
  jobs.forEach((j) => assertGuid(j.id));
  return mapLimit(jobs, 4, async (j) => {
    let ok = true;
    let error: string | undefined;
    try {
      await client.update("asyncoperations", j.id, BODY[action]);
    } catch (e) {
      ok = false;
      error = (e as Error).message;
    }
    log({ at: new Date().toISOString(), env: client.env.name, action: `job ${action}`, kind: "job", id: j.id, name: j.name, reason: opts.reason?.trim() || undefined, actor: opts.actor, source: opts.source, ok, error });
    return { id: j.id, name: j.name, ok, error };
  });
}
