import { getTraceSetting, type TraceSetting } from "../../legacy/src/core/runs.js";
import { listProblemJobs } from "../../legacy/src/core/jobs.js";
import { legacyClient } from "../../platform/legacy/bridge.js";
import { DATAVERSE, dataverseBase } from "../../connectors/dataverse/index.js";
import { assertGuid } from "../../platform/connect/contract.js";
import { HttpError, type RouteCall } from "../../platform/http/server.js";
import type { ChangeKind, Writer } from "../../platform/changes/changes.js";
import type { ChangeRunner, ReplayCall } from "../../platform/changes/runners.js";

type Request = {environment?:string; id?:string; action?:string; reason?:string; before?:string};
type Item = {id:string; name:string; before:string; action:"cancel"|"resume"|TraceSetting};
type Area = "runs"|"jobs";

function kind(area:Area): ChangeKind<Item> {
  return {
    id:area === "runs" ? "runs.trace" : "jobs.state",
    name:area === "runs" ? "Change plug-in tracing" : "Change background job",
    permission:area+".change", risk:"medium", alwaysReason:true, alwaysApproval:area==="runs",
    describe:i=>i.name+" ("+i.id+") · "+i.before+" → "+i.action
  };
}

async function inspect(call:ReplayCall, area:Area, b:Request):Promise<Item> {
  const env = call.environment;
  if (env.kind!=="dataverse") throw new HttpError(400,"Choose a Dataverse environment.");
  const dv = legacyClient(env,{hub:await call.systems(),connector:DATAVERSE});
  const action = b.action;
  if (area==="runs") {
    if (action !== "off" && action !== "exceptions" && action !== "all") throw new HttpError(400,"Invalid tracing level.");
    const {orgId,setting} = await getTraceSetting(dv);
    if (setting!==b.before || setting===action) throw new HttpError(409,"Refresh and review the current tracing level.");
    return {id:assertGuid(orgId),name:"Plug-in tracing",before:setting,action};
  }
  if (!b.id || (action!=="cancel" && action!=="resume")) throw new HttpError(400,"Choose a job and action.");
  const id = assertGuid(b.id);
  const jobs = await listProblemJobs(dv,new Date(Date.now()-30*86400000),new Date());
  const job = jobs.find(j=>j.id===id);
  if (!job || job.problem!==b.before || job.problem==="failed" || job.problem==="queued" || (action==="resume" && job.problem!=="suspended"))
    throw new HttpError(409,"This action is unavailable. Refresh and review the job.");
  return {id,name:job.name,before:job.problem,action};
}

function writer(call:ReplayCall, area:Area): Writer<Item> {
  return async (item,_signal,ticket)=>{
    const current = await inspect(call,area,item);
    if (current.id!==item.id) throw new Error("The target changed. Review it again.");
    const hub = await call.systems();
    const target = hub.writer(ticket,DATAVERSE,dataverseBase(call.environment.address));
    const action = current.action;
    if (action==="cancel" || action==="resume") {
      await target.send("PATCH","asyncoperations("+current.id+")",action==="cancel" ? {statecode:3,statuscode:32} : {statecode:0,statuscode:0});
    } else {
      await target.send("PATCH","organizations("+current.id+")",{plugintracelogsetting:{off:0,exceptions:1,all:2}[action]});
    }
    return {before:{state:current.before},after:{action}};
  };
}

/** Submit one reviewed operation with the current environment and server-resolved target. */
export async function changeActivity(c:RouteCall, area:Area) {
  const b = (c.body ?? {}) as Request;
  const environment = await c.environment(b.environment);
  const call = {...c,environment};
  const item = await inspect(call,area,b);
  return c.change(kind(area),{environmentId:environment.id,items:[item],...(typeof b.reason==="string"?{reason:b.reason}:{})},writer(call,area));
}

/** Recheck the target at execution time, including when another person approves later. */
export const activityRunner:ChangeRunner = async (call,id,items)=>{
  const area = id==="jobs.state"?"jobs":"runs";
  if (kind(area).id!==id || items.length!==1) throw new HttpError(400,"Unknown activity change.");
  return {kind:kind(area) as ChangeKind<unknown>,items,writer:writer(call,area) as Writer<unknown>};
};
