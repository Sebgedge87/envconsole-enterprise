/** Adapt the original synthetic Microsoft services for an isolated Enterprise demo. */
import { collectDigest, DEFAULT_DIGEST_SOURCES, saveDigest } from "../../legacy/src/core/digest.js";
import { saveReleasePlans } from "../../legacy/src/core/releaseplans.js";
import { readMessageCenter, saveMessageCenter } from "../../legacy/src/core/messagecenter.js";
import { graphReader } from "../../legacy/src/core/graphread.js";
import { demoEnvironment, demoFetch } from "../../legacy/src/demo/demofetch.js";
import type { FetchLike } from "../connect/contract.js";
import type { OrgStore } from "../storage/store.js";
import type { TenantContext } from "../tenancy/context.js";
import { legacyStore } from "./bridge.js";

export const demoKinds=["dev","uat","prod"] as const;

/** The regular connector checks the address before this in-memory transport maps it to a fixture. */
export function demoTransport():FetchLike {
  const {fn,calls}=demoFetch();
  for(const kind of demoKinds) demoEnvironment("example-"+kind+".example.invalid","Example Manufacturing",kind);
  return async (url,options)=>{
    if(options.method!=="GET") return new Response("Read-only demo",{status:405});
    const u=new URL(url);
    if(u.hostname==="example.sharepoint.com" && u.pathname.endsWith("/_api/web/RoleAssignments"))return Response.json({value:[{Member:{Title:"Example Owners"},RoleDefinitionBindings:[{Name:"Full Control"}]}]});
    if(u.hostname==="graph.microsoft.com" && u.pathname==="/v1.0/admin/serviceAnnouncement/healthOverviews")return Response.json({value:[{id:"power",service:"Power Platform",status:"serviceDegradation"}]});
    if(u.hostname==="graph.microsoft.com" && u.pathname==="/v1.0/admin/serviceAnnouncement/issues")return Response.json({value:[{id:"DEMO-01",classification:"incident",title:"Delayed cloud flows",impactDescription:"Some flows may start late.",service:"Power Platform",status:"investigating",isResolved:false,startDateTime:new Date(Date.now()-3600000).toISOString(),lastModifiedDateTime:new Date().toISOString()}]});
    const match=/^example-(dev|uat|prod)\.crm11\.dynamics\.com$/.exec(u.hostname);
    if(match) u.hostname="example-"+match[1]+".example.invalid";
    try {
      const response=await fn(u,options);
      if (u.hostname==="graph.microsoft.com" && u.pathname==="/v1.0/subscribedSkus") {
        const {value}=await response.json() as {value:{consumedUnits:number}[]};
        return Response.json({value:value.map((sku,index)=>({...sku,skuId:"00000000-0000-4000-8000-"+String(index+1).padStart(12)}))});
      }
      if (u.hostname==="graph.microsoft.com" && u.pathname==="/v1.0/users" && u.searchParams.get("$filter")?.includes("assignedLicenses/any")) {
        const index=Number(u.searchParams.get("$filter")?.match(/(\d{12})/)?.[1]);
        const count=[38,22,9][index-1]??0;
        return Response.json({value:Array.from({length:count},(_,i)=>({userPrincipalName:"user"+(i+1)+"@example.com",displayName:"Example user "+(i+1),accountEnabled:true}))});
      }
      return response;
    }
    finally { calls.length=0; }
  };
}

/** Give the demo client historical figures and an edition without collecting external feeds. */
export async function seedDemo(store:OrgStore,ctx:TenantContext) {
  const kept=legacyStore(store,ctx);
  const now=new Date();
  for(let i=0;i<6;i++){
    const month=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth()-6+i,1)).toISOString().slice(0,7);
    await kept.putRecord("licences|all",month,{month,holders:125-i*2,reclaim:12-i,light:4,check:1,at:month+"-01"});
    await store.putRecord("client/example/usage-perf/prod",month,{month,avgMs:2650-i*175,p95Ms:4020-i*200,views:1800+i*125,users:95+i});
  }
  await kept.putState("improvements:settings",JSON.stringify({licenceCost:40,currency:"GBP",hourlyRate:65}));
  const {fn}=demoFetch();
  await saveDigest(kept,await collectDigest(DEFAULT_DIGEST_SOURCES,{fetchImpl:fn}));
  const graph=graphReader({token:async()=>"fictional"},fn);
  await saveMessageCenter(kept,{checkedAt:now.toISOString(),messages:await readMessageCenter(graph)});
  await saveReleasePlans(kept,[{id:"example-controls",product:"Power Apps",feature:"Modern form controls for accounts",enabledFor:"Users, automatically",
    ga:new Date(now.getTime()+21*86400000).toISOString().slice(0,10)}],"Fictional demo");
}
