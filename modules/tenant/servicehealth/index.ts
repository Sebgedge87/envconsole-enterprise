import { GRAPH, graphReader } from "../../../connectors/graph/index.js";
import type { Alert } from "../../../legacy/src/core/alerts.js";
import type { ConnectorHub } from "../../../platform/connect/hub.js";
import { HttpError, type RouteHandler } from "../../../platform/http/server.js";
import type { JobWork } from "../../../platform/jobs/schedules.js";
import type { OrgStore } from "../../../platform/storage/store.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";
import { probeConnection } from "./probes.js";

const feature="servicehealth",permission="servicehealth.read";
export const SERVICE_HEALTH:ModuleManifest={
  id:feature,name:"Microsoft service health",version:"1.0.0",dependsOn:[],
  permissions:[{id:permission,name:"Read Microsoft service health",description:"Read service status, incidents and known issues affecting the selected tenant."}],
  features:[{id:feature,name:"Microsoft service health",plan:"essentials",useCases:[]}],
  routes:[{method:"GET",path:"/api/servicehealth/status",feature,permission}],
  pages:[{route:"#/servicehealth",title:"Microsoft service health",group:"Tenant",feature,permission}],
  jobs:[{id:"servicehealth.daily",schedule:"daily",name:"Service health: daily check",description:"Reads Microsoft's incidents and known issues, marks what's new and passes open ones on the client's products to Alerts. Reads only.",permission,feature}],
  reports:[],mcpTools:[],useCases:[]
};
export const ACCESS_CHECK:ModuleManifest={
  id:"connectionreview",name:"Connection read access",version:"1.0.0",dependsOn:[],
  permissions:[],features:[{id:"connectionreview",name:"Connection read access",plan:"essentials",useCases:[]}],
  routes:[{method:"GET",path:"/api/connectionreview/check",feature:"connectionreview",permission:"client.manage"}],
  pages:[],jobs:[],reports:[],mcpTools:[],useCases:[]
};
interface Service {id:string;service:string;status:string}
interface Issue {id:string;service:string;title:string;status:string;classification:string;impactDescription?:string;startDateTime:string;lastModifiedDateTime:string;endDateTime?:string;isResolved:boolean}

/** An incident or known issue (advisory) as the page shows it. */
export interface HealthIssue {id:string;service:string;title:string;status:string;impact?:string;start:string;updated:string;end?:string;resolved:boolean;
  /** For the client's products. */ relevant:boolean;
  /** First seen at this check (not there at the one before). */ isNew?:boolean;
  firstSeen:string}

/** What the service health page shows. */
export interface HealthAnswer {at:string;services:(Service&{relevant:boolean})[];incidents:HealthIssue[];knownIssues:HealthIssue[];products:string[]}

const ALWAYS=/dynamics 365 apps|power apps|power automate|power platform|dataverse|copilot studio|power pages|microsoft entra|identity service/i;

/** The products a client uses, from its environments: Power Platform and Dynamics always; Business Central and SharePoint when it has them. Pure. */
export function productsFor(kinds:string[]):string[]{
  return ["Dynamics 365 and Power Platform","Microsoft Entra",...(kinds.includes("business-central")?["Business Central"]:[]),...(kinds.includes("sharepoint")?["SharePoint"]:[])];
}

/** Whether a Microsoft service is one of the client's products. Pure. */
export function relevantService(service:string,kinds:string[]):boolean{
  if(ALWAYS.test(service))return true;
  if(/business central/i.test(service))return kinds.includes("business-central");
  if(/sharepoint/i.test(service))return kinds.includes("sharepoint");
  return false;
}

/** The latest version of each issue, split into incidents and known issues (advisories), newest change first. Pure. */
export function splitIssues(issues:Issue[],kinds:string[],seen:Record<string,string>,now:string,firstCheck:boolean):{incidents:HealthIssue[];knownIssues:HealthIssue[]}{
  const latest=new Map<string,Issue>();
  for(const issue of issues){
    if(!issue.id || (issue.classification!=="incident" && issue.classification!=="advisory"))continue;
    const old=latest.get(issue.id);
    if(!old || old.lastModifiedDateTime<issue.lastModifiedDateTime)latest.set(issue.id,issue);
  }
  const rows=[...latest.values()].sort((a,b)=>b.lastModifiedDateTime.localeCompare(a.lastModifiedDateTime)).map((i):HealthIssue&{kind:string}=>({
    kind:i.classification,id:i.id,service:i.service,title:i.title,status:i.status,...(i.impactDescription?{impact:i.impactDescription}:{}),start:i.startDateTime,updated:i.lastModifiedDateTime,
    ...(i.endDateTime?{end:i.endDateTime}:{}),resolved:i.isResolved,relevant:relevantService(i.service,kinds),firstSeen:seen[i.id]??now,...(!firstCheck&&!seen[i.id]?{isNew:true}:{})
  }));
  const strip=({kind:_,...r}:HealthIssue&{kind:string})=>r;
  return {incidents:rows.filter(r=>r.kind==="incident").map(strip),knownIssues:rows.filter(r=>r.kind==="advisory").map(strip)};
}

/** Open incidents and known issues on the client's products, as alerts. Pure. */
export function healthAlerts(a:HealthAnswer):Alert[]{
  const one=(i:HealthIssue,known:boolean):Alert=>({id:`servicehealth|${i.id}`,env:i.service,severity:known?"info":"warning",kind:"mc",title:`${known?"Known issue":"Incident"} ${i.id}: ${i.title}`,...(i.impact?{detail:i.impact}:{}),route:"#/servicehealth"});
  return [...a.incidents.filter(i=>i.relevant&&!i.resolved).map(i=>one(i,false)),...a.knownIssues.filter(i=>i.relevant&&!i.resolved).map(i=>one(i,true))];
}

/** Reads service health (GET only), marks what's new since the last check, keeps the issue ids seen and passes open issues on the client's products to Alerts. */
export async function checkHealth(hub:ConnectorHub,store:OrgStore,clientId:string,kinds:string[],now=new Date()):Promise<HealthAnswer>{
  const graph=graphReader(hub.use(GRAPH));
  const [services,issues]=await Promise.all([
    graph.all<Service>("admin/serviceAnnouncement/healthOverviews?$select=id,service,status"),
    graph.all<Issue>("admin/serviceAnnouncement/issues?$select=id,service,title,status,classification,impactDescription,startDateTime,lastModifiedDateTime,endDateTime,isResolved")
  ]);
  const key=`client/${clientId}/servicehealth/seen`;
  const kept=await store.getState(key);
  const seen=kept?JSON.parse(kept) as Record<string,string>:{};
  const at=now.toISOString();
  const split=splitIssues(issues,kinds,seen,at,!kept);
  const answer:HealthAnswer={at,services:services.map(({id,service,status})=>({id,service,status,relevant:relevantService(service,kinds)})),...split,products:productsFor(kinds)};
  // Keep what was seen in the last 120 days, so the list doesn't grow for ever.
  const cut=new Date(now.getTime()-120*86_400_000).toISOString();
  const next=Object.fromEntries([...Object.entries(seen).filter(([,d])=>d>=cut),...[...split.incidents,...split.knownIssues].map(i=>[i.id,i.firstSeen] as const)]);
  await store.putState(key,JSON.stringify(next));
  await store.putRecord(`client/${clientId}/alerts/external`,"servicehealth",healthAlerts(answer));
  return answer;
}

const kindsOf=(envs:{kind:string}[])=>[...new Set(envs.map(e=>e.kind))];

export const SERVICE_HANDLERS:Record<string,RouteHandler>={
  "GET /api/servicehealth/status":async c=>{
    if(!c.ctx.clientId)throw new HttpError(400,"Choose a client.");
    const kinds=kindsOf(await c.directory.environments(c.ctx.clientId));
    // Business Central counts as one of the client's products when the add-on is on, even with no environment listed.
    if(c.entitled.client.addOns.includes("business-central")&&!kinds.includes("business-central"))kinds.push("business-central");
    return checkHealth(await c.systems(),c.store,c.ctx.clientId,kinds);
  }
};

/** The daily check, so new incidents and known issues reach Alerts without the page being opened. */
export const SERVICE_JOBS:Record<string,JobWork>={
  "servicehealth.daily":async({ctx,store,environments,systems,now})=>{
    if(!ctx.clientId)return "No client.";
    const a=await checkHealth(await systems(),store,ctx.clientId,kindsOf(environments),now);
    const open=(l:HealthIssue[])=>l.filter(i=>i.relevant&&!i.resolved).length;
    return `${open(a.incidents)} open incidents and ${open(a.knownIssues)} known issues on the client's products; ${[...a.incidents,...a.knownIssues].filter(i=>i.isNew).length} new`;
  }
};
export const ACCESS_HANDLERS:Record<string,RouteHandler>={"GET /api/connectionreview/check":probeConnection};
