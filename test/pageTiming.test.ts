import assert from "node:assert/strict";
import { it } from "node:test";
import { USAGE_HANDLERS, USAGE_MANIFEST } from "../modules/dataverse/usage/index.js";
import { pageTestHandlers } from "../modules/dataverse/usage/pageTest.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

it("runs Edge timing locally only and keeps scoped timings without record IDs or diagnostics",async()=>{
  const ms=fakeMicrosoft([]);
  const post="/api/usage/test?environment=dev";
  const req={method:"POST",body:{table:"contact",record:"11111111-1111-1111-1111-111111111111",runs:2}};
  const remote=await moduleServer([{manifest:USAGE_MANIFEST,handlers:USAGE_HANDLERS}],ms);
  try {assert.equal((await remote.call(post,"alex",req)).status,403);} finally {remote.close();}
  let closed=0;
  const opened:string[]=[];
  const handlers={...USAGE_HANDLERS,...pageTestHandlers(".data",async()=>({
    async open(t){opened.push(t.url);return t.kind==="form"?{error:"private diagnostics"}:{ms:420,dataMs:90};},
    async close(){closed++;}
  }))};
  const local=await moduleServer([{manifest:USAGE_MANIFEST,handlers}],ms,{selfApprove:true});
  try {
    assert.equal((await local.call(post,"vic",req)).status,403);
    for(const body of [{urls:["https://outside.invalid"]},{table:"contact",runs:11},{record:"bad"}])
      assert.equal((await local.call(post,"alex",{method:"POST",body})).status,400);
    assert.equal(opened.length,0);
    assert.equal((await local.call(post,"alex",req)).status,200);
    assert.equal(closed,1);
    assert.equal(opened.length,3);
    const history=async(env:string)=>(await local.call("/api/usage/tests?environment="+env,"vic")).json;
    const saved=await history("dev");
    assert.equal(saved.canRun,false);
    assert.equal(saved.tests[0].results[1].medianMs,420);
    assert.doesNotMatch(JSON.stringify(saved),/private diagnostics|11111111/);
    assert.deepEqual((await history("prod")).tests,[]);
    assert.equal(ms.sent.length,0);
  } finally {local.close();}
});
