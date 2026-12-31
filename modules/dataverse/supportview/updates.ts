import { GRAPH } from "../../../connectors/graph/index.js";
import { listDiscoveries } from "../../../legacy/src/core/cmdb.js";
import { graphReader } from "../../../legacy/src/core/graphread.js";
import { collectDigest, DEFAULT_DIGEST_SOURCES, DIGEST_ROLES, digestMessage, clientDigestMessage, listDigests, saveDigest } from "../../../legacy/src/core/digest.js";
import { DEPARTMENTS, departmentDigest, readMessageCenter, saveMessageCenter, loadMessageCenter, linkPlans } from "../../../legacy/src/core/messagecenter.js";
import { messageDocx, messageMarkdown } from "../../../legacy/src/core/monthlymessage.js";
import { fetchRoadmap, parseRoadmap } from "./aiatwork.js";
import { featureItems, messageItems, timelineSection } from "./roadmap.js";
import { saveReleasePlans, loadReleasePlans, releaseImpact, snapshotProducts, impactWorkbook } from "../../../legacy/src/core/releaseplans.js";
import { releaseReport, releaseReportDocx } from "../../../legacy/src/core/releasereport.js";
import { HttpError, type RouteCall, type RouteHandler } from "../../../platform/http/server.js";
import { can } from "../../../platform/identity/permissions.js";
import { legacyStore, legacyEnv } from "../../../platform/legacy/bridge.js";
import { writeAudit } from "../../../platform/audit/audit.js";

function context(c:RouteCall) {
  if (!c.ctx.clientId) throw new HttpError(400,"Choose a client.");
  return legacyStore(c.store,c.ctx);
}
async function discovery(c:RouteCall) {
  const env=await c.environment(c.query.get("env"));
  if(env.kind!=="dataverse") throw new HttpError(400,"Choose a Dataverse environment.");
  const [snap]=await listDiscoveries(context(c),legacyEnv(env).url,1);
  return {env,snap};
}
const word=(file:Buffer,name:string)=>({file,name:name+".docx",type:"application/vnd.openxmlformats-officedocument.wordprocessingml.document"});
const audit=(c:RouteCall,what:string,count:number)=>writeAudit(c.store,c.ctx,{what,clientId:c.ctx.clientId,result:"ok",detail:{count}});

export const updates:Record<string,RouteHandler>={
  "POST /api/supportview/updates/collect":async c=>{
    const store=context(c);
    const d=await collectDigest(DEFAULT_DIGEST_SOURCES);
    if(d.errors.length===DEFAULT_DIGEST_SOURCES.length) throw new HttpError(502,"No feed could be read. Saved editions are unchanged.");
    await saveDigest(store,d);
    await audit(c,"digest.collected",d.items.length);
    return {week:d.id};
  },
  "POST /api/supportview/updates/messages":async c=>{
    const store=context(c);
    const reader=(await c.systems()).use(GRAPH);
    let messages;
    try { messages=await readMessageCenter(graphReader(reader.tokens,reader.fetch)); }
    catch { throw new HttpError(502,"Could not read Message Center. Check ServiceMessage.Read.All on this client’s connection."); }
    await saveMessageCenter(store,{checkedAt:new Date().toISOString(),messages});
    await audit(c,"messages.read",messages.length);
    return {count:messages.length};
  },
  "GET /api/supportview/updates/digest":async c=>{
    const store=context(c);
    const [all,mc,plans]=await Promise.all([listDigests(store),loadMessageCenter(store),loadReleasePlans(store)]);
    const roles=DIGEST_ROLES.map(x=>x.name);
    const week=c.query.get("week"), role=c.query.get("role"), dept=c.query.get("department");
    if ((role && !roles.includes(role)) || (dept && !DEPARTMENTS.includes(dept))) throw new HttpError(400,"Unknown audience.");
    const d=week?all.find(x=>x.id===week):all[0];
    if(week && !d) throw new HttpError(404,"No saved edition for that week.");
    const messages=linkPlans(mc?.messages??[],plans.items);
    let message;
    if(d) {
      if(c.query.get("env")) {
        const {env,snap}=await discovery(c);
        if(!snap) throw new HttpError(409,"Run discovery in Support view for this environment first.");
        message=clientDigestMessage(d,plans.items,snap,env.name);
      } else message=dept?departmentDigest(dept,messages,{from:d.from,to:d.to,digest:d}):
        digestMessage(d,plans.items,{...(role?{role}:{}),mc:messages});
    }
    const format=c.query.get("format");
    if(format) {
      if(!message || !d) throw new HttpError(404,"Collect an edition first.");
      if(format==="docx") return word(messageDocx(message),"digest-"+d.id);
      if(format==="md") return {file:Buffer.from(messageMarkdown(message)),type:"text/markdown",name:"digest-"+d.id+".md"};
      throw new HttpError(400,"Choose Word or Markdown.");
    }
    return {weeks:all.map(x=>x.id),roles,departments:DEPARTMENTS,errors:d?.errors??[],message,messages,
      checkedAt:mc?.checkedAt,canRun:can(c.ctx,c.access,"supportview.run")};
  },
  "POST /api/supportview/updates/plans":async c=>{
    const store=context(c);
    const remote=c.query.get("fetch")==="1";
    if(!remote && !Buffer.isBuffer(c.body)) throw new HttpError(400,"Choose the planner workbook or CSV.");
    let items;
    // Microsoft's AI at Work roadmap replaced the release planner (retired 15 November 2026); old planner downloads still import.
    try {items=remote?await fetchRoadmap():parseRoadmap(c.body as Buffer,c.query.get("name")??"");}
    catch (e) {throw new HttpError(remote?502:400,(e as Error).message||"Could not load the roadmap. Export the AI at Work roadmap as CSV and import it.");}
    const meta=await saveReleasePlans(store,items,remote?"AI at Work roadmap":"Imported file");
    await audit(c,"release.imported",items.length);
    return meta;
  },
  "GET /api/supportview/updates/wave":async c=>{
    const store=context(c);
    const days=Number(c.query.get("days")??180);
    if(!Number.isInteger(days)||days<7||days>730) throw new HttpError(400,"Choose 7 to 730 days.");
    const {items,meta}=await loadReleasePlans(store);
    const today=new Date().toISOString().slice(0,10);
    if (c.query.get("all")==="1") {
      if (!meta || c.query.get("format")!=="xlsx") throw new HttpError(400,"Load plans and select Excel first.");
      const rows=[];
      for (const env of await c.directory.environments(c.ctx.clientId!)) {
        if (env.kind!=="dataverse") continue;
        const [snap]=await listDiscoveries(store,legacyEnv(env).url,1);
        if (!snap || Object.keys(snap.errors??{}).length)
          throw new HttpError(409,"Complete discovery in Support view for "+env.name+" before exporting all environments.");
        rows.push({env:env.name,impacts:releaseImpact(items,snap,today,{horizonDays:days})});
      }
      if (!rows.length) throw new HttpError(400,"Add a Dataverse environment first.");
      return {file:impactWorkbook(rows),name:"release-wave-all.xlsx",type:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"};
    }
    const {env,snap}=await discovery(c);
    const impacts=snap?releaseImpact(items,snap,today,{horizonDays:days}):[];
    const ids=new Set(impacts.map(x=>x.item.id));
    const mc=linkPlans((await loadMessageCenter(store))?.messages??[],items).filter(m=>m.plans?.some(id=>ids.has(id)));
    const products=snap?snapshotProducts(snap):[];
    const format=c.query.get("format");
    if(format) {
      if(!snap || !meta) throw new HttpError(409,"Load release plans and take a discovery snapshot first.");
      if(format==="xlsx") return {file:impactWorkbook([{env:env.name,impacts}]),name:"release-wave.xlsx",type:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"};
      if(format==="docx") {
        const rep=releaseReport({env:env.name,impacts,today,days,meta,snapshotAt:snap.capturedAt,products,mc});
        // The Roadmap page's timeline for this environment, after the summary.
        const until=new Date(Date.parse(today+"T00:00:00Z")+days*86_400_000).toISOString().slice(0,10);
        const all=(await loadMessageCenter(store))?.messages??[];
        rep.sections.splice(1,0,timelineSection([...featureItems([{env:env.name,impacts}]),...messageItems(all,today,until)]));
        return word(releaseReportDocx(rep),"release-wave");
      }
      throw new HttpError(400,"Choose Word or Excel.");
    }
    return {meta,impacts,mc,products,snapshotAt:snap?.capturedAt,missing:Object.keys(snap?.errors??{}),canRun:can(c.ctx,c.access,"supportview.run")};
  }
};
