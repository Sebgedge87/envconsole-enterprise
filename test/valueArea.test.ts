import { it } from "node:test";
import assert from "node:assert/strict";
import { CORE_MODULES } from "../apps/modules.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

it("compares complete client health reviews, excludes unreadable checks and exports estimates",async t=>{
  const ms=fakeMicrosoft([]);
  const s=await moduleServer(CORE_MODULES,ms);
  t.after(s.close);
  const path="/api/health/value?from=2026-02&to=2026-03";
  const settings="/api/health/value-settings";
  const edit={method:"PUT",body:{hourlyRate:100}};
  assert.equal((await s.call(settings,"vic",edit)).status,403);
  assert.equal((await s.call(settings,"alex",edit)).status,200);
  assert.equal((await s.call(path.replace("02","04"),"vic")).status,400);
  for (const d of [1,2,3,4]) {
    await s.store.putRecord("client/acme/health/dataverse/dev",String(d),{
      at:"2026-0"+(d===1?1:2)+"-0"+d+"T00:00:00Z",coverage:{ran:2,score:80},incomplete:d===3,subset:d===4,
      findings:["failed-system-jobs","stuck-system-jobs"].map((name,i)=>({id:"processes."+name,title:name,detail:"private",
        rating:d===1?"red":d===2 && i===1?"not-run":d===2?"green":"red"}))
    });
  }
  const r=await s.call(path,"vic");
  assert.equal(r.status,200,JSON.stringify(r.json));
  assert.equal(r.json.value.risk.fixed,1);
  assert.equal(r.json.value.money[0].perMonth,220);
  assert.equal(r.json.canEdit,false);
  assert.ok(!JSON.stringify(r.json).includes("private"));
  for(const format of ["xlsx","docx"]) assert.equal((await s.call(path+"&format="+format,"vic")).bytes.subarray(0,2).toString(),"PK");
  assert.equal((await s.call(path+"&format=csv","vic")).status,200);
  assert.equal(ms.sent.length,0);
});
