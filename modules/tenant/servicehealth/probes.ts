import { azureSubscriptionId } from "../../../platform/kernel/address.js";
import { GRAPH,graphReader } from "../../../connectors/graph/index.js";
import { DATAVERSE,dataverseReader,whoAmI } from "../../../connectors/dataverse/index.js";
import { POWER_AUTOMATE,adminReader,powerPlatformReader } from "../../../connectors/power-automate/index.js";
import { AZURE,azureReader } from "../../../connectors/azure/index.js";
import { BUSINESS_CENTRAL,bcAdminReader,bcEnvironmentReader } from "../../../connectors/business-central/index.js";
import { SHAREPOINT,siteReader } from "../../../connectors/sharepoint/index.js";
import { APP_INSIGHTS,appInsightsReader } from "../../../connectors/app-insights/index.js";
import { ConnectorError,type ConnectorManifest } from "../../../platform/connect/contract.js";
import { HttpError,type RouteCall } from "../../../platform/http/server.js";

export async function probeConnection(c:RouteCall){
  const id=c.ctx.clientId;
  if(!id)throw new HttpError(400,"Choose a client.");
  const hub=await c.systems();
  const envs=await c.directory.environments(id);
  const use=(m:ConnectorManifest)=>({...hub.use(m),maxRetries:0,timeoutMs:8000});
  const rows:{connector:string;target:string;status:string;reason:string}[]=[];
  const test=async(m:ConnectorManifest,target:string,read?:()=>Promise<unknown>)=>{
    const result=(status:string,reason:string)=>{rows.push({connector:m.name,target,status,reason});};
    if(m.addOn&&!c.entitled.client.addOns.includes(m.addOn))return result("Untested","Add-on disabled");
    if(!read)return result("Untested","No configured target");
    try {
      await read();
      result("Granted","Read succeeded");
    }catch(e){
      if(e instanceof ConnectorError){
        if(e.status===429)return result("Throttled","Try again later");
        if(["permission","consent","sign-in"].includes(e.kind))return result("Denied","Check sign-in and permissions");
        if(e.status===404)return result("Untested","Resource not found");
      }
      result("Untested","Could not verify this read");
    }
  };
  await test(GRAPH,"Organisation",()=>graphReader(use(GRAPH)).get("organization?$select=id"));
  await test(GRAPH,"Service health",()=>graphReader(use(GRAPH)).get("admin/serviceAnnouncement/healthOverviews?$select=id&$top=1"));
  await test(POWER_AUTOMATE,"Power Platform environments",()=>adminReader(use(POWER_AUTOMATE)).get("environments?api-version=2021-04-01&$top=1"));
  await test(POWER_AUTOMATE,"Power Platform API (licensing)",()=>powerPlatformReader(use(POWER_AUTOMATE)).get("licensing/tenantCapacity?api-version=2024-10-01"));
  await test(BUSINESS_CENTRAL,"Admin centre",()=>bcAdminReader(use(BUSINESS_CENTRAL)).get("applications/BusinessCentral/environments"));
  let insights=false;
  for(const env of envs){
    if(env.kind==="dataverse"){
      await test(DATAVERSE,env.name,()=>whoAmI(dataverseReader(env.address,use(DATAVERSE))));
      const app=await c.store.getState("client/"+id+"/usage/appinsights/"+env.id);
      if(app){insights=true;await test(APP_INSIGHTS,env.name,()=>appInsightsReader(app,use(APP_INSIGHTS)).get("query?query=print%201&timespan=PT1H"));}
    }else if(env.kind==="azure")await test(AZURE,env.name,()=>azureReader(azureSubscriptionId(env.address)??env.address,use(AZURE)).get("resources?api-version=2021-04-01&$top=1"));
    else if(env.kind==="sharepoint")await test(SHAREPOINT,env.name,()=>siteReader(env.address,use(SHAREPOINT)).get("web?$select=Id"));
    else if(env.kind==="business-central")await test(BUSINESS_CENTRAL,env.name,()=>bcEnvironmentReader(hub.tenantId()!,env.address,use(BUSINESS_CENTRAL)).get("companies?$select=id&$top=1"));
  }
  if(!insights)await test(APP_INSIGHTS,"Application");
  if(!envs.some(e=>e.kind==="azure"))await test(AZURE,"Subscription");
  if(!envs.some(e=>e.kind==="sharepoint"))await test(SHAREPOINT,"Site");
  if(!envs.some(e=>e.kind==="dataverse"))await test(DATAVERSE,"Environment");
  return {at:new Date().toISOString(),rows};
}
