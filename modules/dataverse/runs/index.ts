import { sinceDate, untilDate } from "../../../legacy/src/core/util.js";
import { changeActivity } from "../activityChanges.js";
import { can } from "../../../platform/identity/permissions.js";
import { legacyClient, legacyEnv } from "../../../platform/legacy/bridge.js";
import { DATAVERSE } from "../../../connectors/dataverse/index.js";
import { POWER_AUTOMATE } from "../../../connectors/power-automate/index.js";
import { recordPluginLogs, runReport, type RunReport } from "../../../legacy/src/core/runs.js";
import { recordRuns, runSteps, type RecordRunsOptions } from "../../../legacy/src/core/recordruns.js";
import { HttpError, type RouteCall, type RouteHandler } from "../../../platform/http/server.js";
import { across, excel, readPage } from "../readPage.js";

export const RUNS_MANIFEST = readPage("runs","Run history",["list","record","steps","workbook"],["runs","recordruns"]);
RUNS_MANIFEST.permissions.push({id:"runs.change", name:"Change plug-in tracing", description:"Change plug-in tracing through the change route."});
RUNS_MANIFEST.routes.push({method:"POST",path:"/api/runs/trace",permission:"runs.change",feature:"runs",changesClientSystem:true});


function period(c: RouteCall) {
  const spec = c.query.get("range");
  if (spec !== null) {
    try {
      const until = untilDate(spec);
      if (!until) throw new Error("Choose a start and end date.");
      return {since:sinceDate(spec),until};
    } catch {
      throw new HttpError(400,"Choose a valid date range of up to two years.");
    }
  }
  const days = Number(c.query.get("days") ?? 7);
  if (![1,7,14,30].includes(days)) throw new HttpError(400,"Choose 1, 7, 14 or 30 days.");
  return {since:sinceDate(days+"d"),until:undefined};
}

// The legacy report groups by component. Support also needs recurring errors and their latest outcome.
function problems(report: RunReport, owners: Map<string,string>) {
  const events = [
    ...report.flows.runs.map(r => ({key:"flow:" + (r.flowId || r.flowName), name:r.flowName, at:r.start,
      error:r.errorMessage || r.errorCode, failed:r.status === "failed", status:r.status, owner:owners.get(r.flowId ?? "")})),
    ...report.plugins.logs.map(r => ({key:"plugin:" + r.typeName, name:r.typeName, at:r.at,
      error:r.exception, failed:r.failed, status:r.failed?"failed":"succeeded", owner:undefined}))
  ].sort((a,b) => a.at.localeCompare(b.at));
  const latest = new Map(events.map(e => [e.key,e.status]));
  const groups = new Map<string,{name:string;owner?:string;error:string;first:string;last:string;count:number;latest:string}>();
  for (const e of events) if (e.failed) {
    const error = e.error?.split(/\r?\n/)[0]?.trim() || "No error message";
    const key = JSON.stringify([e.key,error]);
    const row = groups.get(key) ?? {name:e.name,owner:e.owner,error,first:e.at,last:e.at,count:0,latest:latest.get(e.key)!};
    row.count++;
    row.last = e.at;
    groups.set(key,row);
  }
  return [...groups.values()].sort((a,b) => b.count - a.count);
}

function read(c: RouteCall) {
  const {since,until} = period(c);
  return across(c,async (dv,env) => {
    const report = await runReport(dv,legacyEnv(env),since,until);
    const owners = new Map<string,string>();
    if (report.flows.runs.some(r => r.status === "failed")) {
      const rows = await dv.getAll<{workflowid:string; owninguser?:{fullname:string}; owningteam?:{name:string}}>(
        "workflows?$select=workflowid&$expand=owninguser($select=fullname),owningteam($select=name)&$filter=category eq 5 and type eq 1").catch(() => []);
      for (const r of rows) owners.set(r.workflowid.toLowerCase(),r.owninguser?.fullname || r.owningteam?.name || "");
    }
    return {...report, canChange:can(c.ctx,c.access,"runs.change"), problems:problems(report,owners)};
  });
}

async function context(c: RouteCall) {
  const env = await c.environment(c.query.get("environment"));
  if (env.kind !== "dataverse") throw new HttpError(400,"Choose a Dataverse environment.");
  const hub = await c.systems();
  const dv = legacyClient(env,{hub,connector:DATAVERSE});
  function flowAccess() {
    const use = hub.use(POWER_AUTOMATE);
    const fetchImpl: NonNullable<RecordRunsOptions["fetchImpl"]> = async (url,init) => {
      const u = new URL(url);
      const api = u.hostname === "api.flow.microsoft.com";
      const output = /\.(logic\.azure\.com|environment\.api\.powerplatform\.com|azure-apihub\.net)$/i.test(u.hostname);
      if (init.method !== "GET" || u.protocol !== "https:" || u.port || u.username || u.password ||
          (!api && (!output || Object.keys(init.headers).some(k => k.toLowerCase() === "authorization"))))
        throw new Error("Power Automate returned an unsupported address.");
      use.onRead?.(POWER_AUTOMATE.id);
      return use.fetch ? use.fetch(url,init) : fetch(url,{...init,redirect:"error"});
    };
    return {tokens:use.tokens,fetchImpl};
  }
  return {env,dv,flowAccess};
}

async function record(c: RouteCall) {
  const {env,dv,flowAccess} = await context(c);
  const {since,until} = period(c);
  let id = c.query.get("record")?.trim() ?? "";
  let table = c.query.get("table")?.trim() || undefined;
  if (/^https?:/i.test(id)) {
    let url: URL;
    try { url = new URL(id); } catch { throw new HttpError(400,"Invalid record link."); }
    if (url.origin !== new URL(env.address).origin) throw new HttpError(400,"Select the environment that owns this record link.");
    id = url.searchParams.get("id") ?? "";
    table = url.searchParams.get("etn") || table;
  }
  id = id.replace(/^\{|\}$/g,"");
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id) || (table && !/^[a-z0-9_]{1,128}$/i.test(table)))
    throw new HttpError(400,"Enter a record GUID or a Dynamics record link and a valid table name.");
  const [flows,logs] = await Promise.allSettled([
    Promise.resolve().then(() => recordRuns(dv,id,{since,until,table,...flowAccess()})),
    recordPluginLogs(dv,id,since,{table})
  ]);
  if (logs.status==="fulfilled" && until) {
    logs.value.logs = logs.value.logs.filter(l=>Date.parse(l.at)<until.getTime());
    logs.value.jobs = logs.value.jobs.filter(j=>Date.parse(j.created)<until.getTime());
  }
  return {
    flows:flows.status === "fulfilled" ? flows.value : undefined,
    logs:logs.status === "fulfilled" ? logs.value : undefined,
    errors:[...(flows.status === "rejected" ? ["Flow history unavailable. Check Power Automate access."] : []),
      ...(logs.status === "rejected" ? ["Record jobs and traces unavailable. Check Dataverse access."] : [])]
  };
}

export const RUNS_HANDLERS: Record<string,RouteHandler> = {
  "POST /api/runs/trace": c=>changeActivity(c,"runs"),
  "GET /api/runs/list": read,
  "GET /api/runs/record": record,
  "GET /api/runs/steps": async c => {
    const {dv,flowAccess} = await context(c);
    try { return await runSteps(dv,c.query.get("flow") ?? "",c.query.get("run") ?? "",flowAccess()); }
    catch(e) {
      if (/^Not a /.test((e as Error).message)) throw new HttpError(400,"Invalid flow or run ID.");
      throw new HttpError(502,"Could not read the steps. Check Power Automate access.");
    }
  },
  "GET /api/runs/workbook": async c => {
    const reports = await read(c);
    return excel(c,"Run history",[
      {name:"Recurring errors",freezeRow:2,rows:[["Environment","Component","Owner","Error","Count","First","Last","Latest status"],
        ...reports.flatMap(e => e.data?.problems.map(p => [e.name,p.name,p.owner,p.error,p.count,p.first,p.last,p.latest]) ?? [])]},
      {name:"Flow runs",freezeRow:2,rows:[["Environment","Flow","Started","Status","Duration (ms)","Error"],
        ...reports.flatMap(e => e.data?.flows.runs.map(r => [e.name,r.flowName,r.start,r.status,r.durationMs,r.errorMessage]) ?? [])]},
      {name:"Plug-in logs",freezeRow:2,rows:[["Environment","Plug-in","Time","Table","Message","Duration (ms)","Exception"],
        ...reports.flatMap(e => e.data?.plugins.logs.map(r => [e.name,r.typeName,r.at,r.table,r.message,r.durationMs,r.exception]) ?? [])]},
      {name:"Read status",rows:[["Environment","Status"],...reports.map(e => [e.name,e.error || e.data?.flows.error || e.data?.plugins.error || "Read"])]}
    ]);
  }
};
