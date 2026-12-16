import { it } from "node:test";
import assert from "node:assert/strict";
import { CORE_MODULES } from "../apps/modules.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

it("scopes Business Central health, comparison, user and usage reads to an enabled client",async t=>{
  const ms = fakeMicrosoft([
    ["GET",/BusinessCentral\/environments$/,200,{value:[{name:"Prod",type:"Production",applicationVersion:"26.1"},{name:"Test",type:"Sandbox",applicationVersion:"26.2"}]}],
    ["GET",/\/apps$/,200,{value:[{id:"a",name:"Example",publisher:"Example Ltd",version:"1"}]}],
    ["GET",/\/companies$/,200,{value:[{id:"123",name:"Example Ltd"}]}],
    ["GET",/graph.microsoft.com/,200,{value:[{userPrincipalName:"sam@example.com",accountEnabled:false}]}],
    ["GET",/users\?/,200,{value:[{userName:"Sam@example.com",userPermissions:[{roleId:"SUPER",company:"Example Ltd"}]}]}],
    ["GET",/applicationinsights/,200,{tables:[]}],
    ["GET",/.*/,200,{value:[]}]
  ]);
  const s = await moduleServer(CORE_MODULES,ms);
  t.after(s.close);
  const path = (op:string)=>"/api/business-central/"+op+"?environment=Prod";
  assert.equal((await s.call(path("report"),"vic")).status,403);
  assert.equal(ms.sent.length,0);
  await s.call("/api/admin/entitlement","alex",{method:"PUT",body:{addOns:["business-central"],modulesOff:[]}});
  assert.equal((await s.call(path("compare")+"&target=Other","vic")).status,400);
  assert.equal((await s.call(path("capture"),"vic",{method:"POST",body:{}})).status,403);
  const save = await s.call(path("capture"),"con",{method:"POST",body:{}});
  assert.equal(save.status,200,JSON.stringify(save.json));
  const r = await s.call(path("report"),"vic");
  assert.equal(r.json.apps[0].publisher,"Example Ltd");
  assert.equal(r.json.history.length,1);
  assert.ok(r.json.checks.length);
  assert.equal((await s.call(path("client"),"vic")).bytes.subarray(0,2).toString(),"PK");
  assert.equal((await s.call(path("workbook"),"vic")).bytes.subarray(0,2).toString(),"PK");
  const u = (await s.call(path("users"),"vic")).json.users[0];
  assert.equal(u.entraEnabled,false);
  assert.equal(u.permissions[0].company,"Example Ltd");
  const diff = await s.call(path("compare")+"&target=Test","vic");
  assert.ok(diff.json.rows.some((x:{name:string})=>x.name==="Version"));
  assert.equal((await s.call(path("usage"),"vic")).json.connected,false);
  const connect = {method:"PUT",body:{appId:"bbbbbbbb-0000-0000-0000-000000000001"}};
  assert.equal((await s.call(path("insights"),"vic",connect)).status,403);
  assert.equal((await s.call(path("insights"),"alex",connect)).status,200);
  assert.equal((await s.call(path("usage"),"vic")).json.connected,true);
  assert.ok(ms.sent.every(x=>x.method==="GET" && !x.url.includes("/Other/")));
});
