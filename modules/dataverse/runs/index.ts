/**
 * Run history (function 13): cloud flow runs and plug-in trace logs in one environment, with
 * failures by day, the components failing most, and each failure's error. The logic is the original
 * console's legacy/src/core/runs.ts, unchanged, read through the bridge. Trace settings go through the approval route.
 */
import { buildRunReport, fetchRunData, type RunReport } from "../../../legacy/src/core/runs.js";
import { buildXlsx, type XSheet } from "../../../platform/documents/xlsx.js";
import { changeTracing } from "./tracing.js";
import { can } from "../../../platform/identity/permissions.js";
import { csvCell, sinceDate, untilDate } from "../../../legacy/src/core/util.js";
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
    { method: "GET", path: "/api/runs/workbook", permission: "runs.read", feature: F },
    { method: "GET", path: "/api/runs/csv", permission: "runs.read", feature: F }
  ],
  pages: [{ route: "#/runs", title: "Run history", group: "Health & monitoring", permission: "runs.read", feature: F }],
  tiles: [{ id: "failures", name: "Run history failures", route: "#/runs", permission: "runs.read", feature: F }],
  jobs: [],
  reports: [{ id: "runs.workbook", name: "Run history", audience: "both", formats: ["xlsx"], feature: F, description: "Cloud flow runs and plug-in errors in the last week for every environment, with the error behind each failure.", page: "#/runs", route: "/api/runs/workbook" }],
  mcpTools: [],
  useCases: ["runs"]
};

RUNS_MANIFEST.permissions.push({id:"runs.change", name:"Change plug-in tracing", description:"Change plug-in tracing through the change route."});
RUNS_MANIFEST.routes.push({method:"POST",path:"/api/runs/trace",permission:"runs.change",feature:"runs",changesClientSystem:true});

/** The periods the page offers, in days. */
export const RUN_PERIODS = [1, 7, 14, 30] as const;

function period(c: RouteCall, now:Date) {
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
  if (!RUN_PERIODS.some(n=>n===days)) throw new HttpError(400,"Choose 1, 7, 14 or 30 days.");
  return {since:sinceDate(days+"d",now.getTime()),until:undefined};
}

// The legacy report groups by component. Support also needs recurring errors and their latest outcome.
function problems(report: RunReport, owners: Map<string,string>) {
  const events = [
    ...report.flows.runs.map(r => ({key:"flow:" + (r.flowId || r.flowName), name:r.flowName, at:r.start,
      error:r.errorMessage || r.errorCode, failed:r.status === "failed", status:r.status, owner:owners.get(r.flowId?.toLowerCase() ?? "")})),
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

/** The run report for the environment and period in the query (7 days by default). */
export async function readRuns(c: RouteCall, now = new Date()): Promise<RunReport & { environment: { id: string; name: string }; days: number; problems:ReturnType<typeof problems> }> {
  const env = await c.environment(c.query.get("environment"));
  if (env.kind !== "dataverse") throw new HttpError(400, "Run history is for Dataverse environments.");
  const {since,until}=period(c,now);
  const days=Math.ceil(((until??now).getTime()-since.getTime())/86400000);
  const client = legacyClient(env, { hub: await c.systems(), connector: DATAVERSE });
  // Limit the source query before paging so newer runs cannot crowd older dates out.
  if(until){
    const read=client.getAll.bind(client);
    client.getAll=<T>(path:string,max?:number,onPage?:(count:number)=>void)=>{
      let field;
      if (path.startsWith("flowruns?")) field = "starttime";
      else if (path.startsWith("plugintracelogs?")) field = "createdon";
      else field = null;
      return read<T>(field?path.replace("$filter=","$filter="+field+" lt "+until.toISOString()+" and "):path,max,onPage);
    };
  }
  const report = buildRunReport(await fetchRunData(client, since, { maxFlows: 2000, maxLogs: 2000 }), legacyEnv(env), since, until);
  // Keep only whole UTC days from uncapped reads. Reuse the run history response.
  if (!until && report.flows.available && report.flows.runs.length < 2000 && !report.plugins.error && report.plugins.logs.length < 2000) {
    const store = legacyStore(c.store,c.ctx);
    const collection = "process|"+new URL(env.address).host.toLowerCase();
    for (const day of report.daily) {
      if (day.day > since.toISOString().slice(0,10) && day.day < now.toISOString().slice(0,10))
        await store.putRecord(collection,day.day,day);
    }
  }
  if (!until && days === 7) {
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
    const owners = new Map<string,string>();
    if (report.flows.runs.some(r => r.status === "failed")) {
      const rows = await client.getAll<{workflowid:string; owninguser?:{fullname:string}; owningteam?:{name:string}}>(
        "workflows?$select=workflowid&$expand=owninguser($select=fullname),owningteam($select=name)&$filter=category eq 5 and type eq 1").catch(() => []);
      for (const r of rows) owners.set(String(r.workflowid).toLowerCase(),r.owninguser?.fullname || r.owningteam?.name || "");
    }
  return { ...report, problems:problems(report,owners), environment: { id: env.id, name: env.name }, days };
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
  "POST /api/runs/trace": changeTracing,
  "GET /api/runs/report": async c=>({...await readRuns(c),canChange:can(c.ctx,c.access,"runs.change")}),
  "GET /api/runs/workbook":async c=>{
    if(!c.ctx.clientId)throw new HttpError(400,"Choose a client.");
    const now=new Date();
    period(c,now);
    const reports:{name:string;data?:Awaited<ReturnType<typeof readRuns>>;error?:string}[]=[];
    for(const env of await c.directory.environments(c.ctx.clientId)){
      if(env.kind!=="dataverse")continue;
      const query=new URLSearchParams(c.query);
      query.set("environment",env.id);
      try{reports.push({name:env.name,data:await readRuns({...c,query},now)});}
      catch{reports.push({name:env.name,error:"Read failed. Check access and retry."});}
    }
    const sheets:XSheet[]=[
      {name:"Recurring errors",freezeRow:2,rows:[["Environment","Component","Owner","Error","Count","First","Last","Latest status"],
        ...reports.flatMap(e => e.data?.problems.map(p => [e.name,p.name,p.owner,p.error,p.count,p.first,p.last,p.latest]) ?? [])]},
      {name:"Flow runs",freezeRow:2,rows:[["Environment","Flow","Started","Status","Duration (ms)","Error"],
        ...reports.flatMap(e => e.data?.flows.runs.map(r => [e.name,r.flowName,r.start,r.status,r.durationMs,r.errorMessage]) ?? [])]},
      {name:"Plug-in logs",freezeRow:2,rows:[["Environment","Plug-in","Time","Table","Message","Duration (ms)","Exception"],
        ...reports.flatMap(e => e.data?.plugins.logs.map(r => [e.name,r.typeName,r.at,r.table,r.message,r.durationMs,r.exception]) ?? [])]},
      {name:"Read status",rows:[["Environment","Status"],...reports.map(e => [e.name,e.error || e.data?.flows.error || e.data?.plugins.error || "Read"])]}
    ];
    return {file:buildXlsx(sheets,{title:"Run history",brand:(await c.directory.branding()).textColour!}),
      name:"run-history.xlsx",type:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"};
  },
  "GET /api/runs/csv": async (c) => {
    const r = await readRuns(c);
    return { file: runsCsv(r), type: "text/csv", name: `run-history-${r.environment.id}.csv` };
  }
};
