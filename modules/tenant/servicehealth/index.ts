import { GRAPH, graphReader } from "../../../connectors/graph/index.js";
import { HttpError, type RouteHandler } from "../../../platform/http/server.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";
import { probeConnection } from "./probes.js";

const feature="servicehealth",permission="servicehealth.read";
export const SERVICE_HEALTH:ModuleManifest={
  id:feature,name:"Microsoft service health",version:"1.0.0",dependsOn:[],
  permissions:[{id:permission,name:"Read Microsoft service health",description:"Read service status and incidents affecting the selected tenant."}],
  features:[{id:feature,name:"Microsoft service health",plan:"essentials",useCases:[]}],
  routes:[{method:"GET",path:"/api/servicehealth/status",feature,permission}],
  pages:[{route:"#/servicehealth",title:"Microsoft service health",group:"Tenant",feature,permission}],
  jobs:[],reports:[],mcpTools:[],useCases:[]
};
export const ACCESS_CHECK:ModuleManifest={
  id:"connectionreview",name:"Connection read access",version:"1.0.0",dependsOn:[],
  permissions:[],features:[{id:"connectionreview",name:"Connection read access",plan:"essentials",useCases:[]}],
  routes:[{method:"GET",path:"/api/connectionreview/check",feature:"connectionreview",permission:"client.manage"}],
  pages:[],jobs:[],reports:[],mcpTools:[],useCases:[]
};
interface Service {id:string;service:string;status:string}
interface Incident {id:string;service:string;title:string;status:string;classification:string;impactDescription?:string;startDateTime:string;lastModifiedDateTime:string;endDateTime?:string;isResolved:boolean}
export const SERVICE_HANDLERS:Record<string,RouteHandler>={
  "GET /api/servicehealth/status":async c=>{
    if(!c.ctx.clientId)throw new HttpError(400,"Choose a client.");
    const graph=graphReader((await c.systems()).use(GRAPH));
    const [services,issues]=await Promise.all([
      graph.all<Service>("admin/serviceAnnouncement/healthOverviews?$select=id,service,status"),
      graph.all<Incident>("admin/serviceAnnouncement/issues?$select=id,service,title,status,classification,impactDescription,startDateTime,lastModifiedDateTime,endDateTime,isResolved")
    ]);
    const latest=new Map<string,Incident>();
    for(const issue of issues) {
      if(!issue.id || issue.classification!=="incident") continue;
      const old=latest.get(issue.id);
      if(!old || old.lastModifiedDateTime<issue.lastModifiedDateTime)latest.set(issue.id,issue);
    }
    const incidents=[...latest.values()].sort((a,b)=>b.lastModifiedDateTime.localeCompare(a.lastModifiedDateTime))
      .map(({id,service,title,status,impactDescription,startDateTime,lastModifiedDateTime,endDateTime,isResolved})=>
        ({id,service,title,status,impact:impactDescription,start:startDateTime,updated:lastModifiedDateTime,end:endDateTime,resolved:isResolved}));
    return {at:new Date().toISOString(),services:services.map(({id,service,status})=>({id,service,status})),incidents};
  }
};
export const ACCESS_HANDLERS:Record<string,RouteHandler>={"GET /api/connectionreview/check":probeConnection};
