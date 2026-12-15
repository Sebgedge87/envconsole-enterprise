import { CORE_MODULES } from "../apps/modules.js";
import assert from "node:assert/strict";
import { it } from "node:test";
import { SOLUTIONS_HANDLERS, SOLUTIONS_MANIFEST } from "../modules/dataverse/solutions/index.js";
import { APPS_HANDLERS, APPS_MANIFEST } from "../modules/dataverse/appsfeatures/index.js";
import { RUNS_HANDLERS, RUNS_MANIFEST } from "../modules/dataverse/runs/index.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

const modules = [
  {manifest:SOLUTIONS_MANIFEST,handlers:SOLUTIONS_HANDLERS},
  {manifest:APPS_MANIFEST,handlers:APPS_HANDLERS},
  {manifest:RUNS_MANIFEST,handlers:RUNS_HANDLERS}
];
const REC = "bbbbbbbb-0000-0000-0000-000000000001";
const FLOW = "a0000000-0000-0000-0000-00000000000a";
const RUN = "08585000000000000002";
const ago = (min:number) => new Date(Date.now()-min*60000).toISOString();
const solution = {solutionid:"1",uniquename:"msdynce_Sales",friendlyname:"Sales",version:"1.1.0.0",ismanaged:true,
  publisherid:{uniquename:"microsoftcorporation",friendlyname:"Microsoft",customizationprefix:"msdyn"}};

it("lines up solutions by environment, resolves app products and exports the original feature values", async t => {
  const ms = fakeMicrosoft([
    ["GET",/solutions.*modifiedon/,200,{value:[{solutionid:"1",modifiedon:"2026-12-01"}]}],
    ["GET",/acme-dev.*solutions/,200,{value:[solution]}],
    ["GET",/solutions/,200,{value:[{...solution,version:"1.0.0.0"}]}],
    ["GET",/appmodules/,200,{value:[{name:"Sales hub",uniquename:"SalesHub",ismanaged:true}]}],
    ["GET",/organizations/,200,{value:[{isauditenabled:true}]}],
    ["GET",/BooleanAttributeMetadata/,200,{value:[]}]
  ]);
  const s = await moduleServer(modules,ms);
  t.after(s.close);
  const r = await s.call("/api/solutions/list","vic");
  assert.equal(r.status,200);
  assert.equal(r.json.rows[0].differs,true);
  assert.equal(r.json.rows[0].versions.dev.version,"1.1.0.0");
  assert.equal(r.json.rows[0].versions.prod.modified,"2026-12-01");
  assert.equal(r.json.publishers[0].count,1);
  const a = await s.call("/api/appsfeatures/list","vic");
  assert.equal(a.json[0].data.products[0].name,"Dynamics 365 Sales");
  assert.equal(a.json[0].data.apps[0].name,"Sales hub");
  assert.equal(a.json[0].data.features[0].value,true);
  for (const name of ["solutions","appsfeatures"]) {
    const file = await s.call("/api/"+name+"/workbook","vic");
    assert.equal(file.bytes.readUInt32LE(0),0x04034b50);
    assert.ok(file.bytes.includes("msdynce_Sales"));
  }
  assert.ok(ms.sent.every(r=>r.method==="GET"));
});

it("does not report unreadable environments as missing solutions",async t=>{
  const ms = fakeMicrosoft([["GET",/acme-dev.*solutions/,200,{value:[solution]}],["GET",/solutions/,403,{}]]);
  const s = await moduleServer(modules,ms);
  t.after(s.close);
  const {json} = await s.call("/api/solutions/list","vic");
  assert.equal(json.rows[0].differs,false);
  assert.equal(json.rows[0].versions.prod,undefined);
  assert.ok(json.envs.find((e:{id:string})=>e.id==="prod").error);
});

it("groups repeated errors and shows the owner and latest outcome after recovery",async t=>{
  const value = ["Succeeded","Failed","Failed"].map((status,i)=>({flowrunid:String(i),_workflow_value:FLOW,
    status,starttime:ago(i+2),errormessage:i?"Connection failed":undefined}));
  const ms = fakeMicrosoft([
    ["GET",/flowruns/,200,{value}],
    ["GET",/workflows/,200,{value:[{workflowid:FLOW,name:"Service",owninguser:{fullname:"Sam Example"}}]}],
    ["GET",/organizations/,200,{value:[{plugintracelogsetting:1}]}],
    ["GET",/plugintracelogs/,200,{value:[]}],
    ["GET",/RetrieveCurrentOrganization/,200,{Detail:{EnvironmentId:"env-1"}}]
  ]);
  const s = await moduleServer(modules,ms);
  t.after(s.close);
  assert.equal((await s.call("/api/runs/list?days=-1","vic")).status,400);
  assert.equal((await s.call("/api/runs/list","unassigned")).status,403);
  assert.equal(ms.sent.length,0);
  const {json} = await s.call("/api/runs/list","vic");
  assert.equal(json[0].data.totals.flowFailed,2);
  assert.deepEqual(json[0].data.problems,[{name:"Service",owner:"Sam Example",error:"Connection failed",count:2,
    first:value[2]!.starttime,last:value[1]!.starttime,latest:"succeeded"}]);
  const book = await s.call("/api/runs/workbook","vic");
  assert.ok(book.bytes.includes("Recurring errors"));
  assert.ok(ms.sent.every(r=>r.method==="GET"));
});

it("matches a pasted record link, flow trigger, actions and record jobs through the client connection",async t=>{
  const clientdata = JSON.stringify({properties:{definition:{triggers:{Change:{type:"OpenApiConnectionWebhook",
    inputs:{host:{apiId:"/providers/Microsoft.PowerApps/apis/shared_commondataserviceforapps",operationId:"SubscribeWebhookTrigger"},
      parameters:{"subscriptionRequest/entityname":"contact","subscriptionRequest/message":1}}}}}}});
  const ms = fakeMicrosoft([
    ["GET",/RetrieveCurrentOrganization/,200,{Detail:{EnvironmentId:"env-1"}}],
    ["GET",/workflows/,200,{value:[{workflowid:FLOW,resourceid:FLOW,statecode:1,name:"Welcome",clientdata}]}],
    ["GET",/asyncoperations/,200,{value:[{name:"Welcome job",asyncoperationid:"job",createdon:ago(3),statecode:3,statuscode:31}]}],
    ["GET",/organizations/,200,{value:[{plugintracelogsetting:1}]}],
    ["GET",/plugintracelogs/,200,{value:[]}],
    ["GET",/api.flow.microsoft.com.*\/runs\?/,200,{value:[{name:RUN,properties:{status:"Failed",startTime:ago(4),
      trigger:{outputsLink:{uri:"https://prod.logic.azure.com/outputs"}}}}]}],
    ["GET",/prod.logic.azure.com/,200,{body:{contactid:REC,fullname:"Hidden Example"}}],
    ["GET",/\/actions\?/,200,{value:[{name:"Email",properties:{status:"Failed"}}]}]
  ]);
  const s = await moduleServer(modules,ms);
  t.after(s.close);
  const base = "/api/runs/record?environment=dev&record=";
  const link = "https://acme-dev.crm11.dynamics.com/main.aspx?etn=contact&id=%7B"+REC+"%7D";
  assert.equal((await s.call(base+"bad","vic")).status,400);
  assert.equal((await s.call(base+encodeURIComponent(link.replace("acme-dev","other")),"vic")).status,400);
  assert.equal(ms.sent.length,0);
  const {json} = await s.call(base+encodeURIComponent(link),"vic");
  assert.equal(json.logs.jobs[0].name,"Welcome job");
  assert.equal(json.flows.runs[0].runId,RUN);
  assert.doesNotMatch(JSON.stringify(json),/Hidden Example/);
  const steps = await s.call("/api/runs/steps?environment=dev&flow="+FLOW+"&run="+RUN,"vic");
  assert.equal(steps.json[0].name,"Email");
  assert.ok(ms.sent.every(r=>r.method==="GET"));
});

for (const [path,body,patch] of [
  ["/api/jobs/state",{environment:"prod",id:REC,before:"suspended",action:"resume"},{statecode:0,statuscode:0}],
  ["/api/jobs/state",{environment:"prod",id:REC,before:"suspended",action:"cancel"},{statecode:3,statuscode:32}],
  ["/api/runs/trace",{environment:"dev",before:"exceptions",action:"all"},{plugintracelogsetting:2}]
] as const) {
  it("guards "+body.action+" and executes the approved request only once",async t=>{
    const ms = fakeMicrosoft([
      ["GET",/organizations/,200,{value:[{organizationid:REC,plugintracelogsetting:1}]}],
      ["GET",/asyncoperations/,200,{value:[{asyncoperationid:REC,name:"Queued workflow",createdon:ago(120),statecode:1,statuscode:10}]}],
      ["PATCH",/asyncoperations|organizations/,204,undefined]
    ]);
    const s = await moduleServer(CORE_MODULES,ms);
    t.after(s.close);
    const request = {method:"POST",body:{...body,reason:"Review delayed workflow"}};
    assert.equal((await s.call(path,"vic",request)).status,403);
    assert.equal((await s.call(path,"con",{method:"POST",body})).status,400);
    const asked = await s.call(path,"con",request);
    assert.equal(asked.json.status,"approval-needed",JSON.stringify(asked.json));
    const writes = ()=>ms.sent.filter(r=>r.method!=="GET");
    assert.deepEqual(writes(),[]);
    const approve = ()=>s.call("/api/admin/approvals/decide","alex",{method:"POST",body:{id:asked.json.approval.id,approve:true}});
    const ok = await approve();
    assert.equal(ok.json.parts[0].results[0].ok,true,JSON.stringify(ok.json));
    await approve();
    assert.deepEqual(writes().map(r=>r.body),[patch]);
  });
}

it("shows all job environments and refuses stale approval after a job completes",async t=>{
  const job = {asyncoperationid:REC,name:"Workflow",createdon:ago(90),statecode:1,statuscode:10};
  const ms = fakeMicrosoft([["GET",/asyncoperations/,200,{value:[job]}]]);
  const s = await moduleServer(CORE_MODULES,ms);
  t.after(s.close);
  const list = await s.call("/api/jobs/all","vic");
  assert.equal(list.json.canChange,false);
  assert.equal(list.json.envs.length,2);
  assert.equal((await s.call("/api/jobs/workbook","vic")).status,200);
  const asked = await s.call("/api/jobs/state","con",{method:"POST",body:{environment:"prod",id:REC,action:"cancel",before:"suspended",reason:"Duplicate workflow"}});
  job.statecode = 3;
  job.statuscode = 31;
  const result = await s.call("/api/admin/approvals/decide","alex",{method:"POST",body:{id:asked.json.approval.id,approve:true}});
  assert.equal(result.json.parts[0].results[0].ok,false);
  assert.ok(ms.sent.every(r=>r.method==="GET"));
});

it("validates custom run periods and excludes the upper boundary",async t=>{
  const ms = fakeMicrosoft([
    ["GET",/flowruns/,200,{value:["2026-11-02","2026-11-03"].map((d,i)=>({flowrunid:String(i),_workflow_value:FLOW,status:"Failed",starttime:d+"T00:00:00Z"}))}],
    ["GET",/workflows/,200,{value:[{workflowid:FLOW,name:"Service"}]}],
    ["GET",/organizations/,200,{value:[{plugintracelogsetting:1}]}],
    ["GET",/.*/,200,{value:[]}]
  ]);
  const s = await moduleServer(modules,ms);
  t.after(s.close);
  for (const range of ["bad","2026-11-03..2026-11-02","2021-01-01..2026-01-01"])
    assert.equal((await s.call("/api/runs/list?range="+range,"vic")).status,400);
  assert.equal(ms.sent.length,0);
  const r = await s.call("/api/runs/list?range=2026-11-02..2026-11-03","vic");
  assert.equal(r.json[0].data.totals.flowFailed,1);
  assert.equal(r.json[0].data.daily.length,1);
});
