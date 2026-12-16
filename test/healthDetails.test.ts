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

it("lists unmanaged layers, inspects component history and exports Excel with GET only", async () => {
  const defId = "11111111-1111-1111-1111-111111111110";
  const compId = "22222222-2222-2222-2222-222222222222";
  const ms = fakeMicrosoft([
    ["GET", /\/solutions\?/, 200, { value: [{ solutionid: defId, uniquename: "Default", friendlyname: "Default Solution", ismanaged: false }] }],
    ["GET", /msdyn_solutioncomponentsummaries/, 200, { value: [{ msdyn_objectid: compId, msdyn_componenttype: 60, msdyn_componenttypename: "Form", msdyn_name: "Information", msdyn_displayname: "Account main form", msdyn_primaryentityname: "account" }] }],
    ["GET", /msdyn_componentlayers/, 200, { value: [
      { msdyn_solutionname: "ExampleCore", msdyn_publishername: "Example Publisher", msdyn_order: 1, msdyn_overwritetime: "2026-10-01T09:00:00Z" },
      { msdyn_solutionname: "Active", msdyn_publishername: "Default Publisher", msdyn_order: 2, msdyn_overwritetime: "2026-12-10T11:30:00Z" }
    ] }]
  ]);
  const s = await moduleServer([{ manifest: HEALTH_MANIFEST, handlers: HEALTH_HANDLERS }], ms);
  try {
    const get = (path: string) => s.call("/api/health/" + path, "vic");
    assert.equal((await get("layers?environment=dev&component=not-a-guid&type=SystemForm")).status, 400);
    assert.equal((await get(`layers?environment=dev&component=${compId}&type=bad%20type`)).status, 400);
    assert.equal((await get("layers?environment=foreign")).status, 404);
    assert.equal(ms.sent.length, 0);

    const list = await get("layers?environment=dev");
    assert.equal(list.status, 200);
    assert.equal(list.json.method, "summary");
    assert.equal(list.json.layers.length, 1);
    assert.equal(list.json.layers[0].displayName, "Account main form");
    assert.equal(list.json.layers[0].typeName, "SystemForm");

    const stack = await get(`layers?environment=dev&component=${compId}&type=SystemForm`);
    assert.equal(stack.status, 200);
    assert.equal(stack.json.layers.length, 2);
    assert.equal(stack.json.layers[0].solution, "Active");
    assert.equal(stack.json.layers[0].managed, false);
    assert.equal(stack.json.layers[1].solution, "ExampleCore");
    assert.equal(stack.json.layers[1].managed, true);

    const xlsx = await get("layers?environment=dev&format=xlsx");
    assert.equal(xlsx.status, 200);
    assert.equal(xlsx.bytes.subarray(0, 2).toString("utf8"), "PK");

    assert.ok(ms.sent.length > 0);
    assert.ok(ms.sent.every((r) => r.method === "GET" && new URL(r.url).hostname === "acme-dev.crm11.dynamics.com"));
  } finally {
    s.close();
  }
});

it("runs standard build checklist read-only, enforces permissions and isolates answers by client, environment and version", async () => {
  const { loadAnswers } = await import("../legacy/src/core/checklist.js");
  const { legacyStore } = await import("../platform/legacy/bridge.js");
  const ms = fakeMicrosoft([
    ["GET", /organizations\?\$select=isauditenabled/, 200, { value: [{ isauditenabled: true }] }],
    ["GET", /organizations\?\$select=isuseraccessauditenabled/, 200, { value: [{ isuseraccessauditenabled: true }] }],
    ["GET", /organizations\?\$select=auditretentionperiodv2/, 200, { value: [{ auditretentionperiodv2: 90 }] }],
    ["GET", /organizations\?\$select=plugintracelogsetting/, 200, { value: [{ plugintracelogsetting: 0, "plugintracelogsetting@OData.Community.Display.V1.FormattedValue": "Off" }] }],
    ["GET", /organizations\?\$select=sessiontimeoutenabled/, 200, { value: [{ sessiontimeoutenabled: true }] }],
    ["GET", /organizations\?\$select=inactivitytimeoutenabled/, 200, { value: [{ inactivitytimeoutenabled: true }] }],
    ["GET", /EntityDefinitions\(LogicalName='account'\)/, 200, { IsAuditEnabled: { Value: true } }],
    ["GET", /EntityDefinitions\(LogicalName='contact'\)/, 200, { IsAuditEnabled: { Value: false } }],
    ["GET", /connectionreferences/, 200, { value: [] }],
    ["GET", /duplicaterules/, 200, { value: [{ name: "Accounts with same name" }] }],
    ["GET", /asyncoperations/, 200, { value: [] }]
  ]);
  const s = await moduleServer([{ manifest: HEALTH_MANIFEST, handlers: HEALTH_HANDLERS }], ms);
  try {
    // Create a second client with the same environment id and hostname-independent client scope.
    assert.equal((await s.call("/api/admin/clients", "alex", { method: "POST", body: { id: "beta", name: "Beta Example" } })).status, 200);
    const addr = s.server.address() as { port: number };
    const callBeta = async (path: string, who = "alex", init: { method?: string; body?: unknown } = {}) => {
      const r = await fetch(`http://127.0.0.1:${addr.port}${path}`, {
        method: init.method ?? "GET",
        headers: { "x-test-user": who, "x-client": "beta", ...(init.body !== undefined ? { "content-type": "application/json" } : {}) },
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {})
      });
      const text = await r.text();
      return { status: r.status, json: text ? JSON.parse(text) : undefined };
    };
    assert.equal((await callBeta("/api/admin/environments", "alex", { method: "POST", body: { id: "dev", name: "DEV", kind: "dataverse", address: "https://acme-dev.crm11.dynamics.com", production: false } })).status, 200);
    assert.equal((await callBeta("/api/admin/connection", "alex", { method: "PUT", body: { tenantId: "22222222-2222-2222-2222-222222222222", route: "partner-app" } })).status, 200);

    // Viewer can read checklist and sees automatic + manual items, without edit rights.
    const vRead = await s.call("/api/health/checklist?environment=dev", "vic");
    assert.equal(vRead.status, 200);
    assert.equal(vRead.json.checklist, "standard-build");
    assert.equal(vRead.json.version, "1.0");
    assert.equal(vRead.json.canEdit, false);
    assert.equal(vRead.json.items.find((i: { id: string }) => i.id === "audit-on")?.status, "pass");
    assert.equal(vRead.json.items.find((i: { id: string }) => i.id === "trace-exceptions")?.status, "fail");
    assert.equal(vRead.json.items.find((i: { id: string }) => i.id === "ssis")?.status, "manual");
    assert.ok(vRead.json.items.every((i: { fix?: unknown }) => i.fix === undefined));

    // Viewer cannot save manual answers.
    const sentBeforePut = ms.sent.length;
    assert.equal((await s.call("/api/health/checklist?environment=dev", "vic", { method: "PUT", body: { item: "ssis", status: "done", note: "Checked" } })).status, 403);

    // Consultant validation: automatic item, PROD-only item in DEV, bad status all rejected.
    assert.equal((await s.call("/api/health/checklist?environment=dev", "con", { method: "PUT", body: { item: "audit-on", status: "done" } })).status, 400);
    assert.equal((await s.call("/api/health/checklist?environment=dev", "con", { method: "PUT", body: { item: "backup", status: "done" } })).status, 400);
    assert.equal((await s.call("/api/health/checklist?environment=dev", "con", { method: "PUT", body: { item: "ssis", status: "maybe" } })).status, 400);

    // Consultant saves a manual answer in acme/dev without contacting Dataverse.
    const saved = await s.call("/api/health/checklist?environment=dev", "con", { method: "PUT", body: { item: "ssis", status: "done", note: "Verified on INT01" } });
    assert.equal(saved.status, 200);
    assert.equal(saved.json.answer.status, "done");
    assert.equal(saved.json.answer.note, "Verified on INT01");
    assert.equal(ms.sent.length, sentBeforePut, "saving a manual answer never contacts Dataverse");

    // Viewer reads back the saved manual answer in acme/dev.
    const vAfter = await s.call("/api/health/checklist?environment=dev", "vic");
    const ssisDev = vAfter.json.items.find((i: { id: string }) => i.id === "ssis");
    assert.equal(ssisDev.status, "done");
    assert.equal(ssisDev.detail, "Verified on INT01");

    // Different environment (prod) in same client is isolated.
    const prodRead = await s.call("/api/health/checklist?environment=prod", "vic");
    assert.equal(prodRead.status, 200);
    assert.equal(prodRead.json.items.find((i: { id: string }) => i.id === "ssis")?.status, "manual");

    // Different client (beta) with the same environment id and hostname is isolated.
    const betaRead = await callBeta("/api/health/checklist?environment=dev", "vic");
    assert.equal(betaRead.status, 200);
    assert.equal(betaRead.json.items.find((i: { id: string }) => i.id === "ssis")?.status, "manual");

    // Different checklist version starts fresh.
    const v2 = await loadAnswers(legacyStore(s.store, s.ctx), { id: "standard-build", version: "2.0" }, { url: "https://acme-dev.crm11.dynamics.com" });
    assert.deepEqual(v2, {});

    // No checklist action ever sends a write request to Dataverse.
    assert.ok(ms.sent.length > 0);
    assert.ok(ms.sent.every((r) => r.method === "GET"));
  } finally {
    s.close();
  }
});

