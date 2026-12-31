import { legacyStore } from "../platform/legacy/bridge.js";
import { it } from "node:test";
import assert from "node:assert/strict";
import { CORE_MODULES } from "../apps/modules.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

it("builds saved editions, links client posts to release impacts and gates imports",async t=>{
  const feature="Modern form controls";
  const ms=fakeMicrosoft([["GET",/serviceAnnouncement\/messages/,200,{value:[{id:"MC1",title:feature,services:["Power Apps"],lastModifiedDateTime:"2026-05-04T00:00:00Z"}]}]]);
  const s=await moduleServer(CORE_MODULES,ms);
  t.after(s.close);
  const store=legacyStore(s.store,s.ctx);
  const post={method:"POST"};
  for (const op of ["messages","plans","collect"]) assert.equal((await s.call("/api/supportview/updates/"+op,"vic",post)).status,403);
  assert.equal(ms.sent.length,0);
  const digest="/api/supportview/updates/digest?week=2026-05-04";
  assert.equal((await s.call(digest,"vic")).status,404);
  await store.putRecord("digest|all","2026-05-04",{id:"2026-05-04",from:"2026-05-04",to:"2026-05-10",items:[],errors:[],createdAt:"2026-05-10T00:00:00Z"});
  assert.equal((await s.call(digest+"&env=dev","vic")).status,409);
  assert.equal((await s.call(digest+"&role=bad","vic")).status,400);
  assert.equal((await s.call("/api/supportview/updates/messages","con",post)).status,200);
  const plans=await s.call("/api/supportview/updates/plans","con",{...post,body:Buffer.from("Product name,Feature name\nPower Apps,"+feature)});
  assert.equal(plans.status,200,JSON.stringify(plans.json));
  await store.putRecord("cmdb:https://acme-dev.crm11.dynamics.com","1",{capturedAt:"2026-05-01",solutions:[],components:[],errors:{}});
  const wave="/api/supportview/updates/wave?env=dev";
  assert.equal((await s.call(wave+"&days=1","vic")).status,400);
  assert.equal((await s.call(wave.replace("dev","other"),"vic")).status,404);
  const r=await s.call(wave,"vic");
  assert.equal(r.json.impacts[0].item.feature,feature);
  assert.equal(r.json.mc[0].id,"MC1");
  assert.equal(r.json.canRun,false);
  assert.equal((await s.call(wave+"&all=1&format=xlsx","vic")).status,409);
  await store.putRecord("cmdb:https://acme.crm11.dynamics.com","1",{capturedAt:"2026-05-01",solutions:[],components:[],errors:{}});
  for(const path of [wave+"&all=1&format=xlsx",wave+"&format=xlsx",wave+"&format=docx",digest+"&format=docx",digest+"&env=dev&format=docx"])
    assert.equal((await s.call(path,"vic")).bytes.subarray(0,2).toString(),"PK",path);
  assert.equal((await s.call(digest+"&format=md","vic")).status,200);
  // The Word report carries the Roadmap timeline, with the feature on it.
  const { zipFiles } = await import("../platform/documents/zip.js");
  const xml=zipFiles((await s.call(wave+"&format=docx","vic")).bytes,(n)=>n==="word/document.xml")[0]!.data.toString();
  assert.match(xml,/Timeline/);
  assert.ok(xml.includes(feature),"the timeline lists the feature");
  assert.equal(ms.sent.length,1);
  assert.equal(ms.sent[0]!.method,"GET");
});
