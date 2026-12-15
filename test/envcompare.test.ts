import assert from "node:assert/strict";
import { it } from "node:test";
import { CORE_MODULES } from "../apps/modules.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

const path = "/api/envcompare/review?a=dev&b=prod";
const reference = {connectionreferencelogicalname:"sales",connectionreferencedisplayname:"Sales"};
it("limits comparisons to selected sections, separates errors and exports an Excel review",async t=>{
  const ms = fakeMicrosoft([
    ["GET",/acme-dev.*connectionreferences/,200,{value:[{...reference,connectionid:"123"}]}],
    ["GET",/connectionreferences/,200,{value:[reference]}],
    ["GET",/environmentvariabledefinitions/,403,{}]
  ]);
  const s = await moduleServer(CORE_MODULES,ms);
  t.after(s.close);
  const query = path+"&sections=connections,variables";
  const report = await s.call(query,"vic");
  assert.equal(report.status,200);
  const [variables,connections] = report.json.parts;
  assert.ok(variables.error);
  assert.equal(connections.rows[0].impact,"Blocker");
  assert.equal(connections.rows[0].target,"Not connected");
  assert.equal(connections.rows[0].source,"Connected");
  const book = await s.call(query.replace("review","workbook"),"vic");
  assert.equal(book.bytes.subarray(0,2).toString(),"PK");
  assert.ok(ms.sent.every(r=>r.method==="GET" && /connectionreferences|environmentvariabledefinitions/.test(r.url)));
});

it("checks release prerequisites on the target and compares one solution and model independently",async t=>{
  const ms = fakeMicrosoft([
    ["GET",/connectionreferences/,200,{value:[reference]}],
    ["GET",/solutions\?/,200,{value:[{solutionid:"bbbbbbbb-0000-0000-0000-000000000001",uniquename:"Example",version:"1.0",ismanaged:true}]}],
    ["GET",/.*/,200,{value:[]}]
  ]);
  const s = await moduleServer(CORE_MODULES,ms);
  t.after(s.close);
  const release = await s.call(path+"&mode=release","vic");
  assert.equal(release.json.parts[0].name,"Not ready");
  assert.ok(ms.sent.every(r=>!r.url.includes("acme-dev")));
  const solution = await s.call(path+"&mode=solution&solution=Example","vic");
  assert.equal(solution.status,200,JSON.stringify(solution.json));
  assert.match(solution.json.parts[0].summary,/1.0/);
  const drift = await s.call(path+"&mode=model&prefix=ex","vic");
  assert.equal(drift.json.parts[0].id,"model");
  assert.equal(drift.json.parts[0].error,undefined);
  assert.ok(ms.sent.every(r=>r.method==="GET"));
});

it("checks client, permission, scope and inputs before contacting either environment",async t=>{
  const ms = fakeMicrosoft([]);
  const s = await moduleServer(CORE_MODULES,ms);
  t.after(s.close);
  assert.equal((await s.call(path,"unassigned")).status,403);
  for (const url of [path.replace("prod","dev"),path.replace("prod","other"),path+"&mode=bad",path+"&sections=unknown",path+"&mode=solution&solution=a%27"])
    assert.ok((await s.call(url,"vic")).status>=400);
  assert.equal(ms.sent.length,0);
});

it("shows line changes only for components matched in the requested solution",async t=>{
  const id = "bbbbbbbb-0000-0000-0000-000000000001";
  const ms = fakeMicrosoft([
    ["GET",/solutions\?/,200,{value:[{solutionid:id,version:"1",ismanaged:true}]}],
    ["GET",/msdyn_solutioncomponentsummaries/,200,{value:[{msdyn_objectid:id,msdyn_componenttype:60,msdyn_name:"Main"}]}],
    ["GET",/acme-dev.*systemforms/,200,{formxml:"<form>Source</form>"}],
    ["GET",/systemforms/,200,{formxml:"<form>Target</form>"}]
  ]);
  const s = await moduleServer(CORE_MODULES,ms);
  t.after(s.close);
  const q = path+"&mode=solution&solution=Example";
  const report = await s.call(q,"vic");
  const row = report.json.parts[0].rows[0];
  assert.equal(row.result,"Different");
  const url = q.replace("review","definition")+"&"+row.definition;
  const diff = await s.call(url,"vic");
  assert.ok(diff.json.lines.some((line:{t:string})=>line.t==="add"));
  assert.equal((await s.call(url.replace("type=60","type=62"),"vic")).status,409);
  assert.ok(ms.sent.every(r=>r.method==="GET"));
});
