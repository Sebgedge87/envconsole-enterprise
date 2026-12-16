import { it } from "node:test";
import assert from "node:assert/strict";
import { CORE_MODULES } from "../apps/modules.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

it("requires run access, compares complete captures and refuses incomplete updates",async t=>{
  const env={name:"Prod",applicationVersion:"26.1"};
  const extension={id:"app",displayName:"Example",versionMajor:1,isInstalled:true};
  const roles=[{Member:{Email:"user@example.org"},RoleDefinitionBindings:[{Name:"Read"}]}];
  const ms=fakeMicrosoft([
    ["GET",/BusinessCentral\/environments$/,200,{value:[env]}],
    ["GET",/\/companies$/,200,{value:[{id:"c1",name:"Example"}]}],
    ["GET",/\/extensions$/,200,{value:[extension]}],
    ["GET",/\/scheduledJobs$/,200,{value:[{id:"job",status:"Error",lastRunDateTime:"2026-04-01T10:00:00Z"}]}],
    ["GET",/sites\?search/,200,{value:[{id:"team",displayName:"Team",webUrl:"https://example.sharepoint.com/sites/team"}]}],
    ["GET",/RoleAssignments/,200,{value:roles}],
    ["GET",/\/site$/,200,{GroupId:"00000000-0000-0000-0000-000000000000"}],
    ["GET",/\/site\/usage/,200,{Storage:20}],
    ["GET",/.*/,200,{value:[]}]
  ]);
  const s=await moduleServer(CORE_MODULES,ms);
  t.after(s.close);
  await s.call("/api/admin/entitlement","alex",{method:"PUT",body:{addOns:["business-central","sharepoint"],modulesOff:[]}});
  const bc="/api/business-central/snapshots?environment=Prod";
  const sp="/api/sharepoint/snapshots?site=team";
  const q=await s.call(bc.replace("snapshots","queues"),"vic");
  assert.equal(q.json.jobs[0].stopped,true);
  assert.equal(q.json.jobs[0].last,"2026-04-01T10:00:00Z");
  for(const path of [bc,sp]){
    const capture=(user:string)=>s.call(path,user,{method:"POST",body:{}});
    assert.equal((await capture("vic")).status,403);
    const first=await capture("con");
    assert.equal(first.status,200,JSON.stringify(first.json));
    if(path===bc){env.applicationVersion="27.0";extension.versionMajor++;}
    else roles.push({Member:{Email:"new@example.org"},RoleDefinitionBindings:[{Name:"Edit"}]});
    const next=await capture("con");
    assert.equal(next.status,200,JSON.stringify(next.json));
    const result=await s.call(path+"&from="+first.json.id+"&to="+next.json.id,"vic");
    assert.deepEqual(result.json.changes.map((r:{change:string})=>r.change),path===bc?["Changed","Changed"]:["Added"]);
    extension.id="";
    if(path===sp)roles[0]!.Member.Email="";
    assert.equal((await capture("con")).status,422);
    assert.equal((await s.call(path,"vic")).json.list.length,2);
  }
});
