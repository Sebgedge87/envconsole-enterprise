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
