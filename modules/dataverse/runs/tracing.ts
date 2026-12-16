import { getTraceSetting, type TraceSetting } from "../../../legacy/src/core/runs.js";
import { legacyClient } from "../../../platform/legacy/bridge.js";
import { DATAVERSE, dataverseBase } from "../../../connectors/dataverse/index.js";
import { assertGuid } from "../../../platform/connect/contract.js";
import { HttpError, type RouteCall } from "../../../platform/http/server.js";
import type { ChangeKind, Writer } from "../../../platform/changes/changes.js";
import type { ChangeRunner, ReplayCall } from "../../../platform/changes/runners.js";

type Request = {environment?:string; action?:string; reason?:string; before?:string};
type Item = {id:string; name:string; before:string; action:TraceSetting};
const kind:ChangeKind<Item> = {
  id:"runs.trace", name:"Change plug-in tracing", permission:"runs.change",
  risk:"medium", alwaysReason:true, alwaysApproval:true,
  describe:i=>i.name+" ("+i.id+") · "+i.before+" → "+i.action
};

async function inspect(call:ReplayCall,b:Request):Promise<Item>{
  const env=call.environment;
  if(env.kind!=="dataverse")throw new HttpError(400,"Choose a Dataverse environment.");
  const action=b.action;
  if(action!=="off" && action!=="exceptions" && action!=="all")throw new HttpError(400,"Invalid tracing level.");
  const dv=legacyClient(env,{hub:await call.systems(),connector:DATAVERSE});
  const {orgId,setting}=await getTraceSetting(dv);
  if(setting!==b.before || setting===action)throw new HttpError(409,"Refresh and review the current tracing level.");
  return {id:assertGuid(orgId),name:"Plug-in tracing",before:setting,action};
}

function writer(call:ReplayCall):Writer<Item>{
  return async(item,_signal,ticket)=>{
    const current=await inspect(call,item);
    if(current.id!==item.id)throw new Error("The target changed. Review it again.");
    const target=(await call.systems()).writer(ticket,DATAVERSE,dataverseBase(call.environment.address));
    const action=current.action;
    await target.send("PATCH","organizations("+current.id+")",{plugintracelogsetting:{off:0,exceptions:1,all:2}[action]});
    return {before:{state:current.before},after:{action}};
  };
}

export async function changeTracing(c:RouteCall){
  const b=(c.body??{}) as Request;
  const environment=await c.environment(b.environment);
  const call={...c,environment};
  const item=await inspect(call,b);
  return c.change(kind,{environmentId:environment.id,items:[item],...(typeof b.reason==="string"?{reason:b.reason}:{})},writer(call));
}

export const traceRunner:ChangeRunner=async(call,id,items)=>{
  if(kind.id!==id || items.length!==1)throw new HttpError(400,"Unknown tracing change.");
  return {kind:kind as ChangeKind<unknown>,items,writer:writer(call) as Writer<unknown>};
};
