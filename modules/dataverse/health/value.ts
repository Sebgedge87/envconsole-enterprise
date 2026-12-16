import { improvementsReport, improvementsCsv, checkSettings, setImprovementSettings } from "../../../legacy/src/core/improvements.js";
import { valueDelivered, valueDocx, valueXlsx } from "../../../legacy/src/core/valuereport.js";
import type { HealthTrendPoint } from "../../../legacy/src/core/healthtrend.js";
import type { AreaId } from "../../../legacy/src/core/health.js";
import { legacyEnv, legacyStore } from "../../../platform/legacy/bridge.js";
import { HttpError, type RouteCall } from "../../../platform/http/server.js";
import { catalogue } from "./catalogue.js";
import type { Run } from "./index.js";

const categories:Record<string,AreaId> = {processes:"processes",design:"design",integrations:"integration",
  security:"security",configuration:"alm",storage:"data",scripts:"code",portals:"powerpages",microsoft:"rulesets"};
const areas = new Map(catalogue.map(x=>[x.id,x.area]));

function point(run:Run):HealthTrendPoint {
  const findings:HealthTrendPoint["findings"] = [];
  for (const f of run.findings) {
    const area = areas.get(f.id);
    if (!area || f.rating==="not-run") continue;
    findings.push({id:f.id,title:f.title,area:categories[area]!,rag:f.rating});
  }
  const count = (rag:string)=>findings.filter(f=>f.rag===rag).length;
  const red=count("red"), amber=count("amber");
  return {ranAt:run.at,overall:red?"red":amber?"amber":"green",days:0,partial:false,red,amber,
    green:count("green"),score:run.coverage.score,areas:[],findings};
}

export async function settings(c:RouteCall) {
  if (!c.ctx.clientId) throw new HttpError(400,"Choose a client.");
  let input;
  try { input=checkSettings(c.body); } catch(e) { throw new HttpError(400,(e as Error).message); }
  return setImprovementSettings(legacyStore(c.store,c.ctx),input);
}

export async function valueReport(c:RouteCall,canEdit:boolean) {
  const client = c.ctx.clientId;
  if (!client) throw new HttpError(400,"Choose a client.");
  const from=c.query.get("from"), to=c.query.get("to");
  const month=/^\d{4}-(0[1-9]|1[0-2])$/;
  if (!from || !to || !month.test(from) || !month.test(to) || from>to)
    throw new HttpError(400,"Choose a valid start and end month in order.");
  const envs=(await c.directory.environments(client)).filter(e=>e.kind==="dataverse");
  const store=legacyStore(c.store,c.ctx);
  // Overlay enterprise readings in memory. Never rewrite historical runs or expose evidence.
  const trends=new Map<string,{id:string;data:HealthTrendPoint}[]>();
  for (const env of envs) {
    const key="healthtrend|"+new URL(env.address).hostname.toLowerCase();
    if (trends.has(key)) throw new HttpError(409,"Two Dataverse environments share a hostname. Review the client directory.");
    const runs=await c.store.listRecords<Run>("client/"+client+"/health/dataverse/"+env.id,100);
    trends.set(key,runs.filter(({data:r})=>!r.incomplete && !r.subset && r.coverage.ran>0)
      .map(({id,data})=>({id,data:point(data)})));
  }
  const imp=await improvementsReport({...store,listRecords:async <T>(key:string,limit?:number)=>
    trends.has(key)?trends.get(key) as {id:string;data:T}[]:store.listRecords<T>(key,limit)},envs.map(legacyEnv),from,to);
  const v=valueDelivered(imp,{client:(await c.directory.client(client))!.name});
  const name="value-"+from+"-"+to;
  switch(c.query.get("format")) {
    case "docx":return {file:valueDocx(v,{today:new Date().toISOString().slice(0,10)}),name:name+".docx",type:"application/vnd.openxmlformats-officedocument.wordprocessingml.document"};
    case "xlsx":return {file:valueXlsx(v),name:name+".xlsx",type:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"};
    case "csv":return {file:Buffer.from(improvementsCsv(imp)),name:name+".csv",type:"text/csv"};
    case null:return {value:v,canEdit,settings:imp.settings,envs:imp.envs.map(e=>({name:e.env,health:e.health}))};
    default:throw new HttpError(400,"Unknown export format.");
  }
}
