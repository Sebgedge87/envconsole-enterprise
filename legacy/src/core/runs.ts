import type { EnvConfig } from "./config.js";
import type { DataverseClient } from "./dataverse.js";
import { appendAction } from "./actionLog.js";
import { checkPolicy } from "./components.js";
import { fv } from "./util.js";
import { requireAccess } from "./access.js";

/**
 * Run history: cloud flow runs and plug-in trace logs since a date, summarised (failures by flow and
 * plug-in, slow runs), and the plug-in trace log setting. The Run history page and `pcx runs` use
 * this.
 */

export type RunStatus = "succeeded" | "failed" | "cancelled" | "running" | "other";

export interface FlowRun {
  id: string;
  flowId?: string;
  flowName: string;
  status: RunStatus;
  start: string;
  end?: string;
  durationMs?: number;
  trigger?: string;
  errorCode?: string;
  errorMessage?: string;
  /** Link to the run in Power Automate, when it can be worked out. */
  link?: string;
}

export interface PluginLog {
  id: string;
  typeName: string;
  message: string;
  table?: string;
  at: string;
  durationMs?: number;
  depth?: number;
  mode: "sync" | "async";
  failed: boolean;
  exception?: string;
  trace?: string;
  correlationId?: string;
}

/** organization.plugintracelogsetting */
export type TraceSetting = "off" | "exceptions" | "all";
const TRACE_CODES: Record<TraceSetting, number> = { off: 0, exceptions: 1, all: 2 };

/** Turns the many ways Dataverse and Power Automate write a run's status into one: succeeded, failed, cancelled or running. */
export function runStatus(raw: unknown): RunStatus {
  const s = String(raw ?? "").toLowerCase();
  if (s.includes("fail") || s.includes("fault") || s.includes("timedout")) return "failed";
  if (s.includes("succe")) return "succeeded";
  if (s.includes("cancel") || s.includes("abort") || s.includes("skip")) return "cancelled";
  if (s.includes("run") || s.includes("wait")) return "running";
  return "other";
}

/** The environment's Power Platform ID (for links to the maker portal and the Power Automate API); undefined when it can't be read. */
export async function environmentId(client: DataverseClient): Promise<string | undefined> {
  try {
    const r = await client.get<{ Detail?: { EnvironmentId?: string } }>(
      "RetrieveCurrentOrganization(AccessType=@p)?@p=Microsoft.Dynamics.CRM.EndpointAccessType'Default'"
    );
    return r.Detail?.EnvironmentId;
  } catch {
    return undefined;
  }
}

/**
 * Cloud flow runs from Dataverse's flow run history (the flowrun table).
 * Returns available=false when the environment does not keep run history in Dataverse.
 */
export async function listFlowRuns(client: DataverseClient, since: Date, opts: { failedOnly?: boolean; max?: number } = {}): Promise<{ available: boolean; error?: string; runs: FlowRun[] }> {
  const filter = `starttime ge ${since.toISOString()}`;
  const base = `flowruns?$filter=${filter}&$orderby=starttime desc`;
  let rows: Record<string, unknown>[];
  try {
    rows = await client.getAll<Record<string, unknown>>(
      `flowruns?$select=flowrunid,name,status,starttime,endtime,duration,errorcode,errormessage,triggertype,_workflow_value&$filter=${filter}&$orderby=starttime desc`,
      opts.max ?? 2000
    );
  } catch {
    try {
      rows = await client.getAll<Record<string, unknown>>(base, opts.max ?? 2000);
    } catch (e) {
      return { available: false, error: `Flow run history is not available here: ${(e as Error).message}`, runs: [] };
    }
  }
  // Names and Power Automate IDs for the flows, so runs can be labelled and linked.
  const flows = new Map<string, { name: string; resourceId?: string }>();
  try {
    const wf = await client.getAll<{ workflowid: string; name: string; resourceid?: string }>("workflows?$select=workflowid,name,resourceid&$filter=category eq 5 and type eq 1");
    wf.forEach((w) => flows.set(w.workflowid.toLowerCase(), { name: w.name, resourceId: w.resourceid }));
  } catch {
    /* names fall back to the run's own label */
  }
  const envId = await environmentId(client);
  const runs = rows.map((r) => {
    const flowId = String(r._workflow_value ?? r.workflowid ?? "").toLowerCase() || undefined;
    const flow = flowId ? flows.get(flowId) : undefined;
    const name = String(r.name ?? r.flowrunid ?? "");
    const duration = Number(r.duration);
    const run: FlowRun = {
      id: String(r.flowrunid ?? name),
      flowId,
      flowName: flow?.name ?? fv(r, "_workflow_value") ?? "Unknown flow",
      status: runStatus(fv(r, "status") ?? r.status),
      start: String(r.starttime ?? r.createdon ?? ""),
      end: r.endtime ? String(r.endtime) : undefined,
      durationMs: Number.isFinite(duration) ? duration : undefined,
      trigger: r.triggertype ? String(fv(r, "triggertype") ?? r.triggertype) : undefined,
      errorCode: r.errorcode ? String(r.errorcode) : undefined,
      errorMessage: r.errormessage ? String(r.errormessage) : undefined
    };
    if (envId && flow?.resourceId && name) run.link = `https://make.powerautomate.com/environments/${envId}/flows/${flow.resourceId}/runs/${encodeURIComponent(name)}`;
    return run;
  });
  return { available: true, runs: opts.failedOnly ? runs.filter((r) => r.status === "failed") : runs };
}

/** The plug-in trace log setting (off, exceptions, all). */
export async function getTraceSetting(client: DataverseClient): Promise<{ orgId: string; setting: TraceSetting }> {
  const r = await client.get<{ value: { organizationid: string; plugintracelogsetting: number }[] }>("organizations?$select=organizationid,plugintracelogsetting");
  const org = r.value[0];
  if (!org) throw new Error("Could not read the organization record");
  const setting = (Object.keys(TRACE_CODES) as TraceSetting[]).find((k) => TRACE_CODES[k] === org.plugintracelogsetting) ?? "off";
  return { orgId: org.organizationid, setting };
}

/** Changes the plug-in trace log setting. A change: checks the managed-environment policy (a reason) and the System Administrator role first, and logs it. */
export async function setTraceSetting(client: DataverseClient, setting: TraceSetting, reason: string | undefined, actor: string | undefined, source: "cli" | "dashboard", log = appendAction): Promise<void> {
  checkPolicy(client.env, reason);
  await requireAccess(client, "admin", "change the plugin trace log setting");
  const { orgId, setting: before } = await getTraceSetting(client);
  let ok = true;
  let error: string | undefined;
  try {
    await client.update("organizations", orgId, { plugintracelogsetting: TRACE_CODES[setting] });
  } catch (e) {
    ok = false;
    error = (e as Error).message;
  }
  log({ at: new Date().toISOString(), env: client.env.name, action: `trace-log ${before} → ${setting}`, kind: "setting", id: orgId, name: "Plugin trace log", reason, actor, source, ok, error });
  if (!ok) throw new Error(error);
}

/** Plugin trace log rows. Exceptions are recorded when tracing is "exceptions" or "all"; successes only with "all". */
export async function listPluginLogs(client: DataverseClient, since: Date, opts: { failedOnly?: boolean; max?: number } = {}): Promise<PluginLog[]> {
  let filter = `createdon ge ${since.toISOString()}`;
  if (opts.failedOnly) filter += " and exceptiondetails ne null";
  const rows = await client.getAll<Record<string, unknown>>(
    `plugintracelogs?$select=plugintracelogid,typename,messagename,primaryentity,exceptiondetails,messageblock,createdon,performanceexecutionduration,depth,mode,correlationid&$filter=${filter}&$orderby=createdon desc`,
    opts.max ?? 1000
  );
  return rows.map(toPluginLog);
}

/** One plugintracelogs row as a PluginLog. */
function toPluginLog(r: Record<string, unknown>): PluginLog {
  const ex = r.exceptiondetails ? String(r.exceptiondetails) : "";
  const d = Number(r.performanceexecutionduration);
  return {
    id: String(r.plugintracelogid),
    typeName: String(r.typename ?? ""),
    message: String(r.messagename ?? ""),
    table: r.primaryentity ? String(r.primaryentity) : undefined,
    at: String(r.createdon ?? ""),
    durationMs: Number.isFinite(d) ? d : undefined,
    depth: r.depth !== undefined ? Number(r.depth) : undefined,
    mode: Number(r.mode) === 1 ? "async" : "sync",
    failed: ex.trim().length > 0,
    exception: ex || undefined,
    trace: r.messageblock ? String(r.messageblock) : undefined,
    correlationId: r.correlationid ? String(r.correlationid) : undefined
  };
}

/** A system job (asyncoperation) about one record: an async plug-in, classic workflow or other background job. */
export interface RecordJob {
  id: string;
  name: string;
  type: string;
  status: string;
  failed: boolean;
  created: string;
  completed?: string;
  error?: string;
  correlationId?: string;
}

/** What plug-ins and background jobs did to one record. */
export interface RecordPluginLogs {
  recordId: string;
  table?: string;
  since: string;
  jobs: RecordJob[];
  logs: PluginLog[];
  traceSetting?: TraceSetting;
  notes: string[];
}

const TRACE_SELECT = "plugintracelogid,typename,messagename,primaryentity,exceptiondetails,messageblock,createdon,performanceexecutionduration,depth,mode,correlationid";

/**
 * Plug-in trace logs and system jobs for one record. System jobs match exactly (their regarding record);
 * trace logs match when they share a job's correlation ID or their trace or error text holds the record ID.
 * Only reads.
 * @throws Error when the record ID or table name isn't valid.
 */
export async function recordPluginLogs(client: DataverseClient, recordId: string, since: Date, o: { table?: string; max?: number } = {}): Promise<RecordPluginLogs> {
  const id = recordId.trim().replace(/^\{|\}$/g, "").toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) throw new Error("Not a record ID: paste the record's GUID (from its address, ?id=…)");
  const table = o.table?.trim().toLowerCase() || undefined;
  if (table && !/^[a-z0-9_]{1,128}$/.test(table)) throw new Error(`Not a table name: ${table}`);
  const max = Math.min(o.max ?? 200, 1000);
  const notes: string[] = [];
  const jobRows = await client.getAll<Record<string, unknown>>(
    `asyncoperations?$select=asyncoperationid,name,operationtype,statuscode,statecode,message,friendlymessage,createdon,completedon,correlationid&$filter=_regardingobjectid_value eq ${id} and createdon ge ${since.toISOString()}&$orderby=createdon desc`,
    max
  );
  const jobs: RecordJob[] = jobRows.map((r) => ({
    id: String(r.asyncoperationid),
    name: String(r.name ?? ""),
    type: fv(r, "operationtype") ?? String(r.operationtype ?? ""),
    status: fv(r, "statuscode") ?? String(r.statuscode ?? ""),
    failed: Number(r.statuscode) === 31,
    created: String(r.createdon ?? ""),
    completed: r.completedon ? String(r.completedon) : undefined,
    error: String(r.friendlymessage || r.message || "") || undefined,
    correlationId: r.correlationid ? String(r.correlationid).toLowerCase() : undefined
  }));
  const corr = [...new Set(jobs.map((j) => j.correlationId).filter((c): c is string => !!c && /^[0-9a-f-]{36}$/.test(c)))].slice(0, 20);
  const base = `createdon ge ${since.toISOString()}${table ? ` and primaryentity eq '${table}'` : ""}`;
  const read = (match: string) => client.getAll<Record<string, unknown>>(`plugintracelogs?$select=${TRACE_SELECT}&$filter=${base} and (${match})&$orderby=createdon desc`, max);
  const found = new Map<string, PluginLog>();
  // Two reads: the jobs' correlation IDs (exact), then the record's ID in the trace or error text, so one
  // failing (text search over long columns can be refused or slow) doesn't lose the other.
  if (corr.length) {
    try { for (const r of await read(corr.map((c) => `correlationid eq ${c}`).join(" or "))) found.set(String(r.plugintracelogid), toPluginLog(r)); }
    catch (e) { notes.push(`The plug-in trace log couldn't be read for the record's jobs: ${(e as Error).message}`); }
  }
  try { for (const r of await read(`contains(messageblock,'${id}') or contains(exceptiondetails,'${id}')`)) found.set(String(r.plugintracelogid), toPluginLog(r)); }
  catch (e) { notes.push(`The plug-in trace log couldn't be searched for the record's ID: ${(e as Error).message}`); }
  const logs = [...found.values()].sort((a, b) => b.at.localeCompare(a.at)).slice(0, max);
  let traceSetting: TraceSetting | undefined;
  try {
    traceSetting = (await getTraceSetting(client)).setting;
    if (traceSetting === "off") notes.push("The plug-in trace log is off in this environment, so plug-ins write nothing to it. Turn it on (Exceptions or All) on the Runs page to record future runs.");
    else if (traceSetting === "exceptions") notes.push("The plug-in trace log keeps only errors here, so plug-ins that worked aren't listed.");
  } catch { /* the setting is only a hint */ }
  notes.push("System jobs match the record exactly. Plug-in trace logs match when they belong to one of those jobs or their trace or error mentions the record's ID; a synchronous plug-in that doesn't write the ID to its trace can't be tied to the record.");
  return { recordId: id, table, since: since.toISOString(), jobs, logs, traceSetting, notes };
}

export interface DayPoint {
  day: string;
  flowSucceeded: number;
  flowFailed: number;
  flowOther: number;
  pluginFailed: number;
  pluginSucceeded: number;
}

/** Runs per day (UTC), oldest first, with every day in the range present. */
export function dailySeries(flows: FlowRun[], plugins: PluginLog[], since: Date, now: Date = new Date()): DayPoint[] {
  const days: DayPoint[] = [];
  const index = new Map<string, DayPoint>();
  const start = new Date(Date.UTC(since.getUTCFullYear(), since.getUTCMonth(), since.getUTCDate()));
  for (let d = start; d <= now; d = new Date(d.getTime() + 86_400_000)) {
    const p = { day: d.toISOString().slice(0, 10), flowSucceeded: 0, flowFailed: 0, flowOther: 0, pluginFailed: 0, pluginSucceeded: 0 };
    days.push(p);
    index.set(p.day, p);
  }
  for (const f of flows) {
    const p = index.get(f.start.slice(0, 10));
    if (!p) continue;
    if (f.status === "succeeded") p.flowSucceeded++;
    else if (f.status === "failed") p.flowFailed++;
    else p.flowOther++;
  }
  for (const l of plugins) {
    const p = index.get(l.at.slice(0, 10));
    if (!p) continue;
    if (l.failed) p.pluginFailed++;
    else p.pluginSucceeded++;
  }
  return days;
}

export interface FailureGroup {
  kind: "flow" | "plugin";
  name: string;
  failures: number;
  total: number;
  lastError?: string;
  lastAt?: string;
}

/** Components ranked by number of failures. */
export function topFailures(flows: FlowRun[], plugins: PluginLog[]): FailureGroup[] {
  const m = new Map<string, FailureGroup>();
  const add = (kind: "flow" | "plugin", name: string, failed: boolean, err: string | undefined, at: string) => {
    const k = `${kind}:${name}`;
    const g = m.get(k) ?? { kind, name, failures: 0, total: 0 };
    g.total++;
    if (failed) {
      g.failures++;
      if (!g.lastAt || at > g.lastAt) {
        g.lastAt = at;
        g.lastError = err;
      }
    }
    m.set(k, g);
  };
  flows.forEach((f) => add("flow", f.flowName, f.status === "failed", f.errorMessage ?? f.errorCode, f.start));
  plugins.forEach((l) => add("plugin", l.typeName, l.failed, l.exception?.split("\n")[0], l.at));
  return [...m.values()].filter((g) => g.failures > 0).sort((a, b) => b.failures - a.failures || a.name.localeCompare(b.name));
}

export interface RunReport {
  env: string;
  since: string;
  /** The end of a chosen date range (not included); absent when the report runs up to now. */
  until?: string;
  flows: { available: boolean; error?: string; runs: FlowRun[] };
  plugins: { setting?: TraceSetting; error?: string; logs: PluginLog[] };
  daily: DayPoint[];
  top: FailureGroup[];
  totals: { flowRuns: number; flowFailed: number; pluginLogged: number; pluginFailed: number };
}

/** The raw history behind a run report, so it can be fetched once (30 days) and cut to any shorter range. */
export interface RunData {
  since: string;
  flows: { available: boolean; error?: string; runs: FlowRun[] };
  plugins: { setting?: TraceSetting; error?: string; logs: PluginLog[] };
}

/** Flow runs, plug-in trace logs and the trace setting since a date, read together for the Run history page. */
export async function fetchRunData(client: DataverseClient, since: Date, opts: { maxFlows?: number; maxLogs?: number } = {}): Promise<RunData> {
  const [flows, trace, plugins] = await Promise.all([
    listFlowRuns(client, since, { max: opts.maxFlows }),
    getTraceSetting(client).catch((e: Error) => ({ error: e.message })),
    listPluginLogs(client, since, { max: opts.maxLogs }).then(
      (logs) => ({ logs }),
      (e: Error) => ({ logs: [] as PluginLog[], error: e.message })
    )
  ]);
  const pluginInfo: RunData["plugins"] = { logs: plugins.logs };
  if ("setting" in trace) pluginInfo.setting = trace.setting;
  if ("error" in plugins && plugins.error) pluginInfo.error = plugins.error;
  return { since: since.toISOString(), flows, plugins: pluginInfo };
}

/** A run report from raw history, keeping only what happened since `since` (and before `until`, for a date range). */
export function buildRunReport(data: RunData, env: EnvConfig, since: Date, until?: Date): RunReport {
  const from = since.getTime();
  const to = until?.getTime() ?? Infinity;
  const inRange = (at: string) => { const t = Date.parse(at); return t >= from && t < to; };
  const runs = data.flows.runs.filter((r) => inRange(r.start));
  const logs = data.plugins.logs.filter((l) => inRange(l.at));
  return {
    env: env.name,
    since: since.toISOString(),
    ...(until ? { until: until.toISOString() } : {}),
    flows: { ...data.flows, runs },
    plugins: { ...data.plugins, logs },
    daily: dailySeries(runs, logs, since, until ? new Date(until.getTime() - 1) : undefined),
    top: topFailures(runs, logs),
    totals: {
      flowRuns: runs.length,
      flowFailed: runs.filter((r) => r.status === "failed").length,
      pluginLogged: logs.length,
      pluginFailed: logs.filter((l) => l.failed).length
    }
  };
}

/** Run history for one environment since a date (and before `until`), summarised: failures by flow and plug-in, slow runs, totals. */
export async function runReport(client: DataverseClient, env: EnvConfig, since: Date, until?: Date): Promise<RunReport> {
  return buildRunReport(await fetchRunData(client, since), env, since, until);
}

