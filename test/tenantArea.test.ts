import { it } from "node:test";
import assert from "node:assert/strict";
import { CORE_MODULES } from "../apps/modules.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

const environments = {value:[{name:"dev-id",properties:{displayName:"Development",owner:{displayName:"Jo Example"},lastActivityDateTime:"2026-01-05",linkedEnvironmentMetadata:{instanceUrl:"https://acme-dev.crm11.dynamics.com/"}}},
  {name:"trial",properties:{displayName:"Trial",environmentSku:"Trial"}}]};
it("checks applicable blocked connectors only for tracked environments and leaves client systems untouched",async t=>{
  const policy = {name:"all",displayName:"All",connectorGroups:[{classification:"Blocked",connectors:[{id:"/apis/shared_sales"}]}]};
  const ms = fakeMicrosoft([
    ["GET",/admin\/environments/,200,environments],
    ["GET",/v2\/policies/,200,{value:[policy,{...policy,name:"excluded",environmentType:"ExceptEnvironments",environments:[{name:"dev-id"}]}]}],
    ["GET",/connectionreferences/,200,{value:[{connectionreferencelogicalname:"ex_sales",connectorid:"/apis/shared_sales"}]}],
    ["GET",/workflows/,200,{value:[{name:"Daily",statecode:1,clientdata:JSON.stringify({properties:{connectionReferences:{sales:{connection:{connectionReferenceLogicalName:"ex_sales"}}}}})},{name:"Direct",statecode:0,clientdata:JSON.stringify({properties:{connectionReferences:{sales:{api:{name:"shared_sales"}}}}})}]}]
  ]);
  const s = await moduleServer(CORE_MODULES,ms);
  t.after(s.close);
  const path = "/api/governance/";
  assert.equal((await s.call(path+"report","unassigned")).status,403);
  assert.equal(ms.sent.length,0);
  const report = (await s.call(path+"report","vic")).json;
  assert.equal(report.canAdd,false);
  assert.equal(report.environments[0].owner,"Jo Example");
  assert.equal(report.environments[0].lastUsed,"2026-01-05");
  assert.equal(report.environments[1].owner,undefined);
  assert.equal(report.environments[0].localId,"dev");
  assert.deepEqual(report.environments[0].policies,["All"]);
  assert.equal(report.environments[1].inConsole,false);
  assert.equal((await s.call(path+"report","alex")).json.canAdd,true);
  assert.equal((await s.call(path+"flows?environment=prod","vic")).status,400);
  const result = await s.call(path+"flows?environment=dev","vic");
  assert.deepEqual(result.json.matches,[{flow:"Daily",active:true,connector:"sales",policy:"All"},{flow:"Direct",active:false,connector:"sales",policy:"All"}]);
  assert.equal((await s.call(path+"workbook","vic")).bytes.subarray(0,2).toString(),"PK");
  assert.ok(ms.sent.every(r=>r.method==="GET"));
});
it("keeps environments visible when policy access fails",async t=>{
  const ms = fakeMicrosoft([["GET",/admin\/environments/,200,environments],["GET",/policies/,403,{}]]);
  const s = await moduleServer(CORE_MODULES,ms);
  t.after(s.close);
  const r = await s.call("/api/governance/report","vic");
  assert.match(r.json.policiesError,/administrator/);
  assert.equal(r.json.environments.length,2);
  assert.ok(!r.json.findings.some((f:{title:string})=>/no data policy/i.test(f.title)));
});

const id = "bbbbbbbb-0000-0000-0000-000000000001";
it("matches licence holders across environments and avoids recommending removal with incomplete data",async t=>{
  const org = {isauditenabled:true,isuseraccessauditenabled:true};
  const ms = fakeMicrosoft([
    ["GET",/subscribedSkus/,200,{value:[{skuId:id,skuPartNumber:"DYN365_ENTERPRISE_SALES",consumedUnits:1}]}],
    ["GET",/graph.microsoft.com.*users/,200,{value:[{displayName:"Sam",userPrincipalName:"Sam@example.com",accountEnabled:true}]}],
    ["GET",/organizations/,200,{value:[org]}],
    ["GET",/systemusers/,200,{value:[{systemuserid:id,domainname:"sam@example.com",fullname:"Sam",createdon:"2020-01-01"}]}],
    ["GET",/audits/,200,{value:[]}]
  ]);
  const s = await moduleServer(CORE_MODULES,ms);
  t.after(s.close);
  const path = "/api/licences/activity";
  assert.equal((await s.call(path+"?months=300","vic")).status,400);
  const result = await s.call(path,"vic");
  assert.equal(result.json.review.rows[0].verdict,"reclaim",JSON.stringify(result.json));
  assert.equal(result.json.reports[0].months.length,4);
  org.isuseraccessauditenabled=false;
  const incomplete = (await s.call(path,"vic")).json;
  assert.equal(incomplete.review.rows[0].verdict,"check");
  assert.equal(incomplete.review.totals.check,1);
  assert.equal((await s.call(path+"-book","vic")).bytes.subarray(0,2).toString(),"PK");
  assert.ok(ms.sent.every(x=>x.method==="GET"));
});

it("returns expiry metadata and mapped environments, keeping guests visible if sign-ins are unavailable",async t=>{
  const ms = fakeMicrosoft([
    ["GET",/systemusers/,200,{value:[{applicationid:id}]}],
    ["GET",/applications/,200,{value:[{appId:id,displayName:"Example",passwordCredentials:[{keyId:"1",endDateTime:"2020-01-01",secretText:"never-return"}]}]}],
    ["GET",/signInActivity/,403,{}],
    ["GET",/users/,200,{value:[{id,displayName:"Guest Example"}]}]
  ]);
  const s = await moduleServer(CORE_MODULES,ms);
  t.after(s.close);
  const r = await s.call("/api/registrations/expiry","vic");
  assert.equal(r.status,200,JSON.stringify(r.json));
  assert.equal(r.json.items[0].status,"expired");
  assert.deepEqual(r.json.items[0].usedBy.sort(),["DEV","PROD"]);
  assert.ok(!JSON.stringify(r.json).includes("never-return"));
  const guests = (await s.call("/api/registrations/guests","vic")).json;
  assert.equal(guests.audit,false);
  assert.equal(guests.guests[0].usage,"Unknown");
  assert.ok(ms.sent.every(x=>x.method==="GET"));
});
