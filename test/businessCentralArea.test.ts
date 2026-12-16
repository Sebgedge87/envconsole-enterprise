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

it("reports per-user Business Central sign-ins and deployment blocker evidence", async (t) => {
  const ms = fakeMicrosoft([
    ["GET", /BusinessCentral\/environments$/, 200, { value: [
      { name: "Test", type: "Sandbox", status: "Active", applicationVersion: "26.2" },
      { name: "Prod", type: "Production", status: "Active", applicationVersion: "26.1" }
    ] }],
    ["GET", /\/Test\/apps$/, 200, { value: [{ id: "a", name: "Core App", publisher: "Example Ltd", version: "2.0" }] }],
    ["GET", /\/Prod\/apps$/, 200, { value: [{ id: "a", name: "Core App", publisher: "Example Ltd", version: "1.0" }] }],
    ["GET", /\/Test\/.*\/companies$/, 200, { value: [{ id: "c1", name: "Example Ltd" }] }],
    ["GET", /\/Prod\/.*\/companies$/, 200, { value: [{ id: "c1", name: "Example Ltd" }] }],
    ["GET", /\/Test\/.*\/extensions/, 200, { value: [{ id: "e1", displayName: "Dev Customisation", publisher: "Example Ltd", versionMajor: 1, versionMinor: 0, publishedAs: "Dev", isInstalled: true }] }],
    ["GET", /\/Prod\/.*\/extensions/, 200, { value: [{ id: "e2", displayName: "Stale Extension", publisher: "Example Ltd", versionMajor: 1, versionMinor: 0, publishedAs: "PTE", isInstalled: false }] }],
    ["GET", /auditLogs\/signIns/, 200, { value: [{ userPrincipalName: "sam@example.com", createdDateTime: "2026-12-15T10:15:00Z" }] }],
    ["GET", /graph\.microsoft\.com\/v1\.0\/users/, 200, { value: [{ userPrincipalName: "sam@example.com", accountEnabled: true, signInActivity: { lastSuccessfulSignInDateTime: "2026-12-16T08:00:00Z" } }] }],
    ["GET", /users\?/, 200, { value: [{ userName: "Sam@example.com", fullName: "Sam Example", state: "Enabled", userPermissions: [{ roleId: "SUPER", company: "Example Ltd" }] }] }],
    ["GET", /.*/, 200, { value: [] }]
  ]);
  const s = await moduleServer(CORE_MODULES, ms);
  t.after(s.close);
  await s.call("/api/admin/entitlement", "alex", { method: "PUT", body: { addOns: ["business-central"], modulesOff: [] } });

  const users = await s.call("/api/business-central/users?environment=Prod", "vic");
  assert.equal(users.status, 200);
  assert.equal(users.json.users[0].lastBcSignIn, "2026-12-15T10:15:00Z");
  assert.equal(users.json.users[0].last, "2026-12-16T08:00:00Z");

  // Promoting from Test (26.2) -> Prod (26.1) flags version blocker, Dev extension warning, uninstalled target extension blocker and app version skew.
  const cmp = await s.call("/api/business-central/compare?environment=Test&target=Prod", "vic");
  assert.equal(cmp.status, 200);
  const areas = cmp.json.blockers.map((b: { area: string }) => b.area);
  assert.ok(areas.includes("Application version"), JSON.stringify(cmp.json.blockers));
  assert.ok(areas.includes("App version skew"), JSON.stringify(cmp.json.blockers));
  assert.ok(cmp.json.rows.some((r: { name: string; blocker?: boolean }) => r.name === "Version" && r.blocker === true));
  assert.ok(ms.sent.every((r) => r.method === "GET"));
});

