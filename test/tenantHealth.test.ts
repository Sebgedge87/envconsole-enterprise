import { it } from "node:test";
import assert from "node:assert/strict";
import { SERVICE_HEALTH,SERVICE_HANDLERS,ACCESS_CHECK,ACCESS_HANDLERS } from "../modules/tenant/servicehealth/index.js";
import { moduleServer,fakeMicrosoft } from "./modulekit.js";

it("shows current incidents and limits read probes to client managers without echoing returned data",async()=>{
  const incident={id:"I1",classification:"incident",service:"Power Platform",title:"Delays",lastModifiedDateTime:"2026-04-01",posts:["private"]};
  const ms=fakeMicrosoft([
    ["GET",/healthOverviews/,200,{value:[{service:"Power Platform",status:"serviceDegradation"}]}],
    ["GET",/serviceAnnouncement\/issues/,200,{value:[incident,{...incident,lastModifiedDateTime:"2026-04-02",isResolved:true},{...incident,id:"A",classification:"advisory"}]}],
    ["GET",/organization/,403,{error:{message:"private"}}],
    ["GET",/environments/,429,{}],
    ["GET",/WhoAmI/,200,{UserId:"private"}]
  ]);
  const s=await moduleServer([{manifest:SERVICE_HEALTH,handlers:SERVICE_HANDLERS},{manifest:ACCESS_CHECK,handlers:ACCESS_HANDLERS}],ms);
  try{
    assert.equal((await s.call("/api/connectionreview/check","vic")).status,403);
    assert.equal(ms.sent.length,0);
    const health=(await s.call("/api/servicehealth/status","vic")).json;
    assert.equal(health.incidents.length,1);
    assert.equal(health.incidents[0].resolved,true);
    assert.doesNotMatch(JSON.stringify(health),/private/);
    const probes=(await s.call("/api/connectionreview/check","alex")).json;
    for(const status of ["Granted","Denied","Throttled","Untested"])assert.ok(probes.rows.some((r:{status:string})=>r.status===status),status);
    assert.doesNotMatch(JSON.stringify(probes),/private/);
    assert.ok(ms.sent.every(r=>r.method==="GET"));
    assert.equal(ms.sent.filter(r=>r.url.includes("admin/environments")).length,1);
  }finally{s.close();}
});

import { AZURE_MANIFEST, AZURE_HANDLERS } from "../modules/azure/index.js";
it("limits integration reads to the subscription, excludes payloads and keeps unknown counts distinct",async()=>{
  const address="12345678-1234-1234-1234-123456789012";
  const root="/subscriptions/"+address+"/resourceGroups/demo/providers/";
  const ms=fakeMicrosoft([
    ["GET",/workflows\/flow\/runs/,200,{value:[{name:"one",properties:{status:"Failed",inputs:"private"}}]}],
    ["GET",/Logic\/workflows/,200,{value:[{id:root+"Microsoft.Logic/workflows/flow",name:"flow"},{id:"/subscriptions/other/resourceGroups/rg/providers/Microsoft.Logic/workflows/no",name:"no"}]}],
    ["GET",/namespaces\/bus\/queues/,200,{value:[{name:"out",properties:{countDetails:{deadLetterMessageCount:5}}},{name:"in",properties:{}}]}],
    ["GET",/namespaces\/bus\/topics/,200,{value:[]}],
    ["GET",/ServiceBus\/namespaces/,200,{value:[{id:root+"Microsoft.ServiceBus/namespaces/bus",name:"bus"}]}],
    ["GET",/Insights\/components/,200,{value:[{id:root+"Microsoft.Insights/components/ai",name:"ai",properties:{AppId:address}}]}],
    ["GET",/applicationinsights.io/,200,{tables:[{rows:[["app","send",9,3]]}]}]
  ]);
  const s=await moduleServer([{manifest:AZURE_MANIFEST,handlers:AZURE_HANDLERS}],ms);
  try {
    await s.call("/api/admin/environments","alex",{method:"POST",body:{kind:"azure",id:"cloud",name:"Cloud",address,production:false}});
    const r=(await s.call("/api/azure/integrations?env=cloud","vic")).json;
    assert.equal(r.runs[0].status,"Failed");
    assert.equal(r.functions[0].failures,3);
    assert.deepEqual(r.queues.map((q:{deadLetters:number|null})=>q.deadLetters),[5,null]);
    assert.doesNotMatch(JSON.stringify(r),/private/);
    assert.ok(ms.sent.every(x=>x.method==="GET"&&!x.url.includes("/other/")));
  }finally{s.close();}
});
