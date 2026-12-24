/** Standalone demo. No file store, authentication provider, schedules or change runners. */
import { request } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";
import { CORE_MODULES, tilesOf } from "../modules.js";
import { ADMIN_HANDLERS, ADMIN_MANIFEST } from "../../platform/admin/admin.js";
import { ConnectorHub } from "../../platform/connect/hub.js";
import { TokenCache } from "../../platform/connect/tokens.js";
import { Directory } from "../../platform/directory/directory.js";
import { createApiServer, HttpError, type RouteHandler } from "../../platform/http/server.js";
import { ModuleRegistry } from "../../platform/kernel/registry.js";
import { demoTransport, demoKinds, seedDemo } from "../../platform/legacy/demo.js";
import { MemoryBackend, OrgStore } from "../../platform/storage/store.js";
import { systemContext } from "../../platform/tenancy/context.js";

/** Start a disposable demo on the local loopback interface. */
export async function startDemo(port=4851) {
  const backend=new MemoryBackend();
  const orgId="demo", clientId="example", tenantId="00000000-0000-4000-8000-000000000001";
  const ctx=systemContext(orgId,undefined,"demo-setup");
  const store=new OrgStore(backend,ctx);
  const dir=new Directory(store,ctx);
  await dir.assign({principal:"demo-user",roleId:"consultant"});
  await dir.setBranding({...await dir.branding(),productName:"Admin Console · Demo"});
  await dir.setPlan({...await dir.plan(),plan:"professional"});
  await dir.createClient({id:clientId,name:"Example Manufacturing · Demo",tenantId,isTest:true});
  await dir.setEntitlement({clientId,addOns:["business-central","sharepoint","assistant-mcp"]});
  for(const id of demoKinds) await dir.addEnvironment({clientId,id,name:id.toUpperCase(),kind:"dataverse",production:id==="prod",address:"https://example-"+id+".crm11.dynamics.com"});
  await dir.addEnvironment({clientId,id:"azure",name:"Integration",kind:"azure",production:false,address:"00000000-0000-4000-8000-00000000a2b3"});
  await seedDemo(store,{...ctx,clientId});
  const transport=demoTransport(), cache=new TokenCache();
  const modules=[{manifest:ADMIN_MANIFEST,handlers:ADMIN_HANDLERS},...CORE_MODULES];
  const handlers:Record<string,RouteHandler>=Object.assign({},...modules.map(m=>m.handlers));
  const allowed=new Set(["POST /api/health/batch","POST /api/health/batch/stop","POST /api/sharepoint/snapshots","POST /api/business-central/snapshots","POST /api/capacity/tenant","PUT /api/health/checklist","POST /api/health/run","POST /api/health/stop","POST /api/health/report",
    "POST /api/supportview/discover","POST /api/forget/preview","POST /api/datacheck/run","POST /api/datacheck/compare","POST /api/datacheck/checks","POST /api/datacheck/checks/delete","POST /api/assistant/query","POST /api/assistant/mcp","POST /api/business-central/capture","POST /api/journeys/check","POST /api/quotas/check","POST /api/versions/updates/check",
    ...["check","xlsx","mermaid","sheets","apps/model","apps/explorer","apps/xlsx","apps/mermaid"].map(op=>"POST /api/datamodel/"+op)]);
  for(const route of Object.keys(handlers)) {
    if(!route.startsWith("GET ") && !allowed.has(route))
      handlers[route]=async()=>{throw new HttpError(403,"This action is unavailable in the read-only demo.");};
  }
  const server=createApiServer({
    backend,registry:new ModuleRegistry(modules.map(m=>m.manifest)),handlers,tiles:tilesOf(CORE_MODULES),
    staticDir:resolve(fileURLToPath(import.meta.url),"../../../web"),
    authenticate:async req=>req.headers.host==="127.0.0.1:"+port?
      {orgId,principal:{id:"demo-user",name:"Sam Example · Demo",kind:"staff"}}:undefined,
    connect:async (user,_store,entitlement)=>new ConnectorHub(user,entitlement,{clientId,tenantId,route:"partner-app"},cache,
      {id:"demo",acquire:async()=>({token:"fictional",expiresAt:Date.now()+3600000})},transport)
  });
  await new Promise<void>((done,reject)=>{server.once("error",reject);server.listen(port,"127.0.0.1",done);});
  port=(server.address() as AddressInfo).port;
  // Exercise the same authorised handlers used by the UI. Only this loopback server is contacted.
  const warm=async(path:string,environment:string)=>new Promise<void>((done,reject)=>{
    const req=request({hostname:"127.0.0.1",port,path,method:"POST",headers:{"x-client":clientId,"content-type":"application/json"}},res=>{
      res.resume();
      res.once("end",()=>res.statusCode===200?done():reject(new Error("Demo setup failed for "+path+" ("+res.statusCode+")")));
    });
    req.on("error",reject);
    req.end(JSON.stringify({environment}));
  });
  try {
    for(const id of demoKinds) {
      await warm("/api/supportview/discover",id);
      await warm("/api/health/run?environment="+id,id);
    }
    await warm("/api/journeys/check","");
    await warm("/api/quotas/check","");
    await warm("/api/versions/updates/check","");
  } catch(e) { server.close(); throw e; }
  return {server,url:"http://127.0.0.1:"+port};
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  // This dedicated process must never fall back to a live service.
  globalThis.fetch=async()=>new Response("Offline demo",{status:403});
  const {url}=await startDemo(Number(process.argv[2]??4851));
  console.log("Admin Console · fictional demo on "+url);
}
