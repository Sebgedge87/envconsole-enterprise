import assert from "node:assert/strict";
import { it } from "node:test";
import { HEALTH_HANDLERS, HEALTH_MANIFEST } from "../modules/dataverse/health/index.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

it("opens existing checker jobs, severity counts and audit metadata using client reads only",async()=>{
  const run="11111111-1111-1111-1111-111111111111";
  const ms=fakeMicrosoft([
    ["GET",/msdyn_analysisjobs/ ,200,{value:[run,run.replace(/^1/,"2")].map(msdyn_analysisjobid=>({msdyn_analysisjobid,msdyn_solutionname:"Sales"}))}],
    ["GET",/msdyn_analysisresults/,200,{value:[{msdyn_severity:"High",msdyn_rule:"Rule one",msdyn_message:"Check this"}]}],
    ["GET",/organizations/,200,{value:[{organizationid:run,isauditenabled:true,auditretentionperiodv2:90}]}],
    ["GET",/Attributes/,200,{value:[{LogicalName:"firstname",IsAuditEnabled:{Value:false}}]}],
    ["GET",/EntityDefinitions/,200,{value:[{LogicalName:"contact",IsAuditEnabled:{Value:true}},{LogicalName:"private",IsPrivate:true}]}]
  ]);
  const s=await moduleServer([{manifest:HEALTH_MANIFEST,handlers:HEALTH_HANDLERS}],ms);
  try {
    const get=(path:string)=>s.call("/api/health/"+path,"vic");
    const checker="checker?environment=dev",audit="auditing?environment=dev";
    assert.equal((await get(checker+"&run=bad")).status,400);
    assert.equal((await get(audit+"&table=bad%27")).status,400);
    assert.equal((await get("checker?environment=foreign")).status,404);
    assert.equal(ms.sent.length,0);
    const jobs=(await get(checker)).json;
    assert.equal(jobs.runs.length,2);
    assert.equal(jobs.latest.length,1);
    assert.equal((await get(checker+"&run="+run)).json.counts.High,1);
    const review=(await get(audit)).json;
    assert.equal(review.system.retentionDays,90);
    assert.equal(review.tables.length,1);
    assert.equal((await get(audit+"&table=contact")).json[0].auditEnabled,false);
    assert.ok(ms.sent.every(r=>r.method==="GET"&&new URL(r.url).hostname==="acme-dev.crm11.dynamics.com"));
  } finally {s.close();}
});

it("reads live component layers and keeps manual build answers in the selected environment",async()=>{
  const id="22222222-2222-2222-2222-222222222222";
  const ms=fakeMicrosoft([
    ["GET",/solutions\?/,200,{value:[{solutionid:id,uniquename:"Default"}]}],
    ["GET",/msdyn_solutioncomponentsummaries/,200,{value:[{msdyn_objectid:id,msdyn_componenttype:1,msdyn_name:"contact"}]}],
    ["GET",/msdyn_componentlayers/,200,{value:[{msdyn_solutionname:"Sales",msdyn_order:1},{msdyn_solutionname:"Active",msdyn_order:2}]}],
    ["GET",/./,200,{value:[]}]
  ]);
  const s=await moduleServer([{manifest:HEALTH_MANIFEST,handlers:HEALTH_HANDLERS}],ms);
  try {
    const path="/api/health/layers?environment=dev";
    assert.equal((await s.call(path+"&component=bad&type=Entity")).status,400);
    assert.equal(ms.sent.length,0);
    assert.equal((await s.call(path)).json.layers[0].name,"contact");
    const layers=(await s.call(path+"&component="+id+"&type=Entity")).json;
    assert.equal(layers[0].managed,false);
    assert.equal(layers[1].solution,"Sales");
    const answer=(user:string,item:string)=>s.call("/api/health/checklist/answer?environment=dev",user,
      {method:"PUT",body:{item,status:"done",note:"Reviewed"}});
    assert.equal((await answer("vic","dlp")).status,403);
    assert.equal((await answer("alex","audit-on")).status,400);
    assert.equal((await answer("alex","dlp")).status,200);
    const manual=async(env:string)=>(await s.call("/api/health/checklist?environment="+env,"vic")).json.items.find((i:{id:string})=>i.id==="dlp");
    assert.equal((await manual("dev")).answer.by,"alex");
    assert.equal((await manual("prod")).status,"manual");
    assert.ok(ms.sent.every(r=>r.method==="GET"));
  } finally {s.close();}
});
