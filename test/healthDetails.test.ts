import assert from "node:assert/strict";
import { it } from "node:test";
import { HEALTH_HANDLERS, HEALTH_MANIFEST, HEALTH_RUNNER } from "../modules/dataverse/health/index.js";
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
    assert.deepEqual(list.json.solutions, []);
    assert.equal((await get("layers?environment=dev&solution=bad%20name")).status, 400);
    assert.equal((await get("layers?environment=dev&solution=Missing")).status, 404);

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

it("applies auditing changes through the change route and approval runner", async () => {
  const orgId = "11111111-1111-1111-1111-111111111111";
  const ms = fakeMicrosoft([
    ["GET", /organizations/, 200, { value: [{ organizationid: orgId, isauditenabled: false, isuseraccessauditenabled: false }] }],
    ["PATCH", new RegExp(`organizations\\(${orgId}\\)`), 204, undefined],
    ["GET", /EntityDefinitions\(LogicalName='account'\)$/, 200, { "@odata.type": "#Microsoft.Dynamics.CRM.EntityMetadata", LogicalName: "account", IsAuditEnabled: { Value: false, CanBeChanged: true } }],
    ["PUT", /EntityDefinitions\(LogicalName='account'\)$/, 204, undefined],
    ["POST", /PublishXml/, 204, undefined]
  ]);
  const s = await moduleServer([{ manifest: HEALTH_MANIFEST, handlers: HEALTH_HANDLERS, runners: { "health.": HEALTH_RUNNER } }], ms);
  try {
    // Viewer cannot change auditing.
    assert.equal((await s.call("/api/health/auditing/system?environment=dev", "vic", { method: "POST", body: { auditEnabled: true, reason: "Enable" } })).status, 403);
    assert.equal((await s.call("/api/health/auditing/targets?environment=dev", "vic", { method: "POST", body: { items: [{ table: "account", on: true }], reason: "Enable" } })).status, 403);

    // Reason is required.
    assert.equal((await s.call("/api/health/auditing/system?environment=dev", "con", { method: "POST", body: { auditEnabled: true } })).status, 400);
    assert.equal((await s.call("/api/health/auditing/targets?environment=dev", "con", { method: "POST", body: { items: [{ table: "account", on: true }] } })).status, 400);
    assert.equal(ms.sent.length, 0);

    // Environment-wide auditing always waits for approval, even in DEV.
    const sysReq = await s.call("/api/health/auditing/system?environment=dev", "con", { method: "POST", body: { auditEnabled: true, userAccessAudit: true, reason: "Compliance baseline" } });
    assert.equal(sysReq.status, 200);
    assert.equal(sysReq.json.status, "approval-needed");
    assert.equal(ms.sent.filter((r) => r.method !== "GET").length, 0);

    // Approving carries out the PATCH once via HEALTH_RUNNER.
    const sysApproved = await s.call("/api/admin/approvals/decide", "alex", { method: "POST", body: { id: sysReq.json.approval.id, approve: true } });
    assert.equal(sysApproved.status, 200);
    assert.equal(sysApproved.json.status, "applied");
    assert.equal(sysApproved.json.parts[0].results[0].ok, true);
    assert.equal(ms.sent.filter((r) => r.method === "PATCH").length, 1);

    // Table auditing in DEV applies immediately (GET + PUT + PublishXml).
    const devTarget = await s.call("/api/health/auditing/targets?environment=dev", "con", { method: "POST", body: { items: [{ table: "account", on: true }], reason: "Audit account changes" } });
    assert.equal(devTarget.status, 200);
    assert.equal(devTarget.json.status, "applied");
    assert.equal(devTarget.json.results[0].ok, true);
    assert.equal(ms.sent.filter((r) => r.method === "PUT").length, 1);
    assert.equal(ms.sent.filter((r) => r.method === "POST" && r.url.includes("PublishXml")).length, 1);

    // Table auditing in PROD waits for approval, then applies once when approved.
    const prodTarget = await s.call("/api/health/auditing/targets?environment=prod", "con", { method: "POST", body: { items: [{ table: "account", on: true }], reason: "Enable in PROD" } });
    assert.equal(prodTarget.status, 200);
    assert.equal(prodTarget.json.status, "approval-needed");
    assert.equal(ms.sent.filter((r) => r.method === "PUT").length, 1);
    const prodApproved = await s.call("/api/admin/approvals/decide", "alex", { method: "POST", body: { id: prodTarget.json.approval.id, approve: true } });
    assert.equal(prodApproved.status, 200);
    assert.equal(prodApproved.json.status, "applied");
    assert.equal(prodApproved.json.parts[0].results[0].ok, true);
    assert.equal(ms.sent.filter((r) => r.method === "PUT").length, 2);
  } finally {
    s.close();
  }
});

it("removes unmanaged layers through the change route and approval runner", async () => {
  const compId = "22222222-2222-2222-2222-222222222222";
  const ms = fakeMicrosoft([
    ["POST", /RemoveActiveCustomizations/, 204, undefined]
  ]);
  const s = await moduleServer([{ manifest: HEALTH_MANIFEST, handlers: HEALTH_HANDLERS, runners: { "health.": HEALTH_RUNNER } }], ms);
  try {
    // Viewer cannot remove layers; bad GUID and missing reason are refused.
    assert.equal((await s.call("/api/health/layers/remove?environment=dev", "vic", { method: "POST", body: { items: [{ id: compId, typeName: "SystemForm", name: "Account form" }], reason: "Clean up" } })).status, 403);
    assert.equal((await s.call("/api/health/layers/remove?environment=dev", "con", { method: "POST", body: { items: [{ id: "not-a-guid", typeName: "SystemForm", name: "Bad" }], reason: "Clean up" } })).status, 400);
    assert.equal((await s.call("/api/health/layers/remove?environment=dev", "con", { method: "POST", body: { items: [{ id: compId, typeName: "SystemForm", name: "Account form" }] } })).status, 400);
    assert.equal(ms.sent.length, 0);

    // Non-production applies immediately through the ticketed writer.
    const devRes = await s.call("/api/health/layers/remove?environment=dev", "con", { method: "POST", body: { items: [{ id: compId, typeName: "SystemForm", name: "Account form" }], reason: "Remove direct edit" } });
    assert.equal(devRes.status, 200);
    assert.equal(devRes.json.status, "applied");
    assert.equal(devRes.json.results[0].ok, true);
    assert.equal(ms.sent.length, 1);

    // Production waits for approval before sending anything.
    const prodReq = await s.call("/api/health/layers/remove?environment=prod", "con", { method: "POST", body: { items: [{ id: compId, typeName: "SystemForm", name: "Account form" }], reason: "Restore managed form" } });
    assert.equal(prodReq.status, 200);
    assert.equal(prodReq.json.status, "approval-needed");
    assert.equal(ms.sent.length, 1);

    const approved = await s.call("/api/admin/approvals/decide", "alex", { method: "POST", body: { id: prodReq.json.approval.id, approve: true } });
    assert.equal(approved.status, 200);
    assert.equal(approved.json.status, "applied");
    assert.equal(approved.json.parts[0].results[0].ok, true);
    assert.equal(ms.sent.length, 2);
  } finally {
    s.close();
  }
});

it("manages custom checklist templates without touching Dataverse", async () => {
  const ms = fakeMicrosoft([]);
  const s = await moduleServer([{ manifest: HEALTH_MANIFEST, handlers: HEALTH_HANDLERS }], ms);
  try {
    const csv = "Section,ID,Title,Guidance\nGo-live,dns-cutover,DNS updated,Confirm CNAME record\n";
    // Viewer can list templates but cannot upload or delete.
    const vList = await s.call("/api/health/checklists", "vic");
    assert.equal(vList.status, 200);
    assert.equal(vList.json.canManage, false);
    assert.equal(vList.json.checklists[0].id, "standard-build");
    assert.equal((await s.call("/api/health/checklists", "vic", { method: "POST", body: { fileName: "go-live.csv", content: csv } })).status, 403);

    // Cannot overwrite or delete the built-in template.
    assert.equal((await s.call("/api/health/checklists", "con", { method: "POST", body: { fileName: "standard-build.csv", content: csv } })).status, 400);
    assert.equal((await s.call("/api/health/checklists?id=standard-build", "con", { method: "DELETE" })).status, 400);

    // Upload a custom CSV checklist, run it and save a manual answer.
    const created = await s.call("/api/health/checklists", "con", { method: "POST", body: { fileName: "go-live.csv", content: csv } });
    assert.equal(created.status, 200);
    assert.equal(created.json.checklist.id, "go-live");
    assert.equal(created.json.checklist.itemCount, 1);

    const run = await s.call("/api/health/checklist?environment=dev&checklist=go-live", "vic");
    assert.equal(run.status, 200);
    assert.equal(run.json.checklist, "go-live");
    assert.equal(run.json.items[0].status, "manual");

    const answered = await s.call("/api/health/checklist?environment=dev&checklist=go-live", "con", { method: "PUT", body: { item: "dns-cutover", status: "done", note: "CNAME live" } });
    assert.equal(answered.status, 200);

    const after = await s.call("/api/health/checklist?environment=dev&checklist=go-live", "vic");
    assert.equal(after.json.items[0].status, "done");
    assert.equal(after.json.items[0].detail, "CNAME live");

    // Delete the custom checklist.
    const del = await s.call("/api/health/checklists?id=go-live", "con", { method: "DELETE" });
    assert.equal(del.status, 200);
    assert.equal((await s.call("/api/health/checklist?environment=dev&checklist=go-live", "vic")).status, 404);
    assert.equal(ms.sent.length, 0);
  } finally {
    s.close();
  }
});

it("exports checklist HTML/CSV and applies automatic checklist fixes only after approval", async () => {
  const orgId = "11111111-1111-1111-1111-111111111111";
  const ms = fakeMicrosoft([
    ["GET", /organizations\?\$select=organizationid,plugintracelogsetting/, 200, { value: [{ organizationid: orgId, plugintracelogsetting: 0 }] }],
    ["PATCH", new RegExp(`organizations\\(${orgId}\\)`), 204, undefined],
    ["GET", /organizations\?\$select=isauditenabled/, 200, { value: [{ isauditenabled: true }] }],
    ["GET", /organizations\?\$select=isuseraccessauditenabled/, 200, { value: [{ isuseraccessauditenabled: true }] }],
    ["GET", /organizations\?\$select=auditretentionperiodv2/, 200, { value: [{ auditretentionperiodv2: 90 }] }],
    ["GET", /organizations\?\$select=plugintracelogsetting/, 200, { value: [{ plugintracelogsetting: 0 }] }],
    ["GET", /organizations\?\$select=sessiontimeoutenabled/, 200, { value: [{ sessiontimeoutenabled: true }] }],
    ["GET", /organizations\?\$select=inactivitytimeoutenabled/, 200, { value: [{ inactivitytimeoutenabled: true }] }],
    ["GET", /EntityDefinitions\(LogicalName='account'\)/, 200, { IsAuditEnabled: { Value: true } }],
    ["GET", /EntityDefinitions\(LogicalName='contact'\)/, 200, { IsAuditEnabled: { Value: true } }],
    ["GET", /connectionreferences/, 200, { value: [] }],
    ["GET", /duplicaterules/, 200, { value: [{ name: "Accounts with same name" }] }],
    ["GET", /asyncoperations/, 200, { value: [] }]
  ]);
  const s = await moduleServer([{ manifest: HEALTH_MANIFEST, handlers: HEALTH_HANDLERS, runners: { "health.": HEALTH_RUNNER } }], ms);
  try {
    // HTML and CSV exports work read-only.
    const html = await s.call("/api/health/checklist?environment=dev&format=html", "vic");
    assert.equal(html.status, 200);
    assert.ok(html.bytes.toString("utf8").includes("Standard environment build"));
    const csv = await s.call("/api/health/checklist?environment=dev&format=csv", "vic");
    assert.equal(csv.status, 200);
    assert.ok(csv.bytes.toString("utf8").includes("environment,section,item"));

    // Consultant sees fix hint on failed fixable item; viewer cannot request a fix.
    const cRead = await s.call("/api/health/checklist?environment=dev", "con");
    assert.equal(cRead.json.canChange, true);
    assert.ok(cRead.json.items.find((i: { id: string }) => i.id === "trace-exceptions")?.fix);
    assert.equal((await s.call("/api/health/checklist/fix?environment=dev", "vic", { method: "POST", body: { items: ["trace-exceptions"], reason: "Enable" } })).status, 403);

    // Manual item and missing reason are rejected.
    assert.equal((await s.call("/api/health/checklist/fix?environment=dev", "con", { method: "POST", body: { items: ["ssis"], reason: "Try" } })).status, 400);
    assert.equal((await s.call("/api/health/checklist/fix?environment=dev", "con", { method: "POST", body: { items: ["trace-exceptions"] } })).status, 400);

    // Checklist fixes always wait for approval before any write is sent.
    const req = await s.call("/api/health/checklist/fix?environment=dev", "con", { method: "POST", body: { items: ["trace-exceptions"], reason: "Log plug-in exceptions" } });
    assert.equal(req.status, 200);
    assert.equal(req.json.status, "approval-needed");
    assert.equal(ms.sent.filter((r) => r.method !== "GET").length, 0);

    // Approving applies the organisation setting PATCH once through HEALTH_RUNNER.
    const approved = await s.call("/api/admin/approvals/decide", "alex", { method: "POST", body: { id: req.json.approval.id, approve: true } });
    assert.equal(approved.status, 200);
    assert.equal(approved.json.status, "applied");
    assert.equal(approved.json.parts[0].results[0].ok, true);
    assert.equal(ms.sent.filter((r) => r.method === "PATCH").length, 1);
  } finally {
    s.close();
  }
});

it("reads Power Platform Advisor and Managed Environments governance (gap G) with GET only", async () => {
  const ms = fakeMicrosoft([
    ["GET", /api\.bap\.microsoft\.com.*\/environments\?/, 200, {
      value: [{
        name: "bap-dev-1",
        properties: {
          linkedEnvironmentMetadata: { instanceUrl: "https://acme-dev.crm11.dynamics.com" },
          governanceConfiguration: { protectionLevel: "Standard", settings: { extendedSettings: { solutionCheckerMode: "Warn", isWeeklyDigestEnabled: true } } }
        }
      }]
    }],
    ["GET", /api\.bap\.microsoft\.com.*\/environments\/bap-dev-1\/recommendations/, 200, {
      value: [{
        id: "rec-1",
        properties: { title: "Review high-risk flows", category: "Reliability", severity: "High", status: "Active", description: "Two flows failed repeatedly." }
      }]
    }]
  ]);
  const s = await moduleServer([{ manifest: HEALTH_MANIFEST, handlers: HEALTH_HANDLERS }], ms);
  try {
    const view = await s.call("/api/health/advisor?environment=dev", "vic");
    assert.equal(view.status, 200);
    assert.equal(view.json.governance.managed, true);
    assert.equal(view.json.governance.solutionCheckerMode, "Warn");
    assert.equal(view.json.recommendations.length, 1);
    assert.equal(view.json.recommendations[0].severity, "high");

    const run = await s.call("/api/health/run?environment=dev", "con", {
      method: "POST",
      body: { checks: ["microsoft.advisor-and-managed-environments"] }
    });
    assert.equal(run.status, 200);
    assert.equal(run.json.findings[0].rating, "red");
    assert.ok(ms.sent.every((r) => r.method === "GET"));
  } finally {
    s.close();
  }
});

it("runs multi-environment health checks on a server-side queue", async () => {
  const ms = fakeMicrosoft([
    ["GET", /\/organizations/, 200, { value: [{ name: "Org" }] }],
    ["GET", /\/workflows/, 200, { value: [] }],
    ["GET", /./, 200, { value: [] }]
  ]);
  const s = await moduleServer([{ manifest: HEALTH_MANIFEST, handlers: HEALTH_HANDLERS }], ms);
  try {
    assert.equal((await s.call("/api/health/batch", "vic", { method: "POST", body: { environments: ["dev", "prod"] } })).status, 403);
    const queued = await s.call("/api/health/batch", "con", {
      method: "POST",
      body: { environments: ["dev", "prod"], checks: ["design.classic-workflows"] }
    });
    assert.equal(queued.status, 200);
    assert.equal(queued.json.batch.items.length, 2);

    // Poll until server-side queue completes.
    let batch = queued.json.batch;
    for (let i = 0; i < 40 && batch.status === "running"; i++) {
      await new Promise((r) => setTimeout(r, 25));
      batch = (await s.call("/api/health/batch", "vic")).json.batch;
    }
    assert.equal(batch.status, "completed");
    assert.equal(batch.items[0].status, "done");
    assert.equal(batch.items[1].status, "done");
    assert.ok(batch.items[0].runId);
    assert.ok(batch.items[1].runId);
    assert.ok(ms.sent.every((r) => r.method === "GET"));
  } finally {
    s.close();
  }
});

it("reads Synapse Link profiles and table sync status (gap H), publishes alerts, and stays GET-only", async () => {
  const oldSync = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();
  const recentSync = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  const ms = fakeMicrosoft([
    ["GET", /synapselinkprofiles\?/, 200, {
      value: [
        { synapselinkprofileid: "prof-1", name: "Finance Lakehouse", uniquename: "fin_lake", profilestate: 1, profiletype: 0, destinationsyncstate: 2, profileupdatedtime: recentSync, statecode: 0 },
        { synapselinkprofileid: "prof-2", name: "Legacy Analytics", uniquename: "leg_an", profilestate: 2, profiletype: 0, destinationsyncstate: 1, profileupdatedtime: oldSync, statecode: 0 }
      ]
    }],
    ["GET", /synapselinkprofileentitystates\?/, 200, {
      value: [
        { synapselinkprofileentitystateid: "ent-1", entityname: "account", _profile_value: "prof-1", syncstate: 4, metadatastate: 8, lastsynceddatatime: recentSync, crmrecordcount: 1200, lakerecordcount: 1200, statecode: 0 },
        { synapselinkprofileentitystateid: "ent-2", entityname: "contact", _profile_value: "prof-1", syncstate: 8, metadatastate: 8, lastsynceddatatime: recentSync, crmrecordcount: 5000, lakerecordcount: 4950, statecode: 0 },
        { synapselinkprofileentitystateid: "ent-3", entityname: "incident", _profile_value: "prof-1", syncstate: 4, metadatastate: 8, lastsynceddatatime: oldSync, crmrecordcount: 300, lakerecordcount: 300, statecode: 0 }
      ]
    }],
    ["GET", /synapselinkexternaltablestates\?/, 404, { error: "not enabled" }]
  ]);
  const s = await moduleServer([{ manifest: HEALTH_MANIFEST, handlers: HEALTH_HANDLERS }], ms);
  try {
    const view = await s.call("/api/health/synapse?environment=dev", "vic");
    assert.equal(view.status, 200);
    assert.equal(view.json.summary.profiles, 2);
    assert.equal(view.json.summary.failedProfiles, 1);
    assert.equal(view.json.summary.tables, 3);
    assert.equal(view.json.summary.failedTables, 1);
    assert.equal(view.json.summary.staleTables, 1);
    assert.equal(view.json.summary.lastSyncAt, recentSync);

    const savedAlerts = await s.store.getRecord<{ severity: string; title: string }[]>("client/acme/alerts/external", "synapse-link-dev");
    assert.ok(savedAlerts && savedAlerts.length === 3);
    assert.equal(savedAlerts.filter((a) => a.severity === "critical").length, 2);
    assert.equal(savedAlerts.filter((a) => a.severity === "warning").length, 1);

    const run = await s.call("/api/health/run?environment=dev", "con", {
      method: "POST",
      body: { checks: ["integrations.synapse-link-and-data-export"] }
    });
    assert.equal(run.status, 200);
    assert.equal(run.json.findings[0].rating, "red");
    assert.ok(ms.sent.every((r) => r.method === "GET"));
  } finally {
    s.close();
  }
});

it("marks Synapse Link check as not-run when Synapse Link tables are unavailable", async () => {
  const ms = fakeMicrosoft([
    ["GET", /synapselink/, 404, { error: "missing" }]
  ]);
  const s = await moduleServer([{ manifest: HEALTH_MANIFEST, handlers: HEALTH_HANDLERS }], ms);
  try {
    const run = await s.call("/api/health/run?environment=dev", "con", {
      method: "POST",
      body: { checks: ["integrations.synapse-link-and-data-export"] }
    });
    assert.equal(run.status, 200);
    assert.equal(run.json.findings[0].rating, "not-run");
    assert.ok(ms.sent.every((r) => r.method === "GET"));
  } finally {
    s.close();
  }
});




