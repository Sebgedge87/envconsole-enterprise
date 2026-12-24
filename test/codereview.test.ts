/** Code review: the rules, and the route reading only with GET, limited to a solution when asked. */
import assert from "node:assert/strict";
import { it } from "node:test";
import { CODEREVIEW_HANDLERS, CODEREVIEW_MANIFEST, fromLegacy } from "../modules/dataverse/codereview/index.js";
import { connectorAuth, connectorFindings, customApiFindings, flowFindings, runtimeFinding, runtimeOf } from "../modules/dataverse/codereview/rules.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

const flow = (definition: unknown, refs: unknown = {}) => JSON.stringify({ properties: { connectionReferences: refs, definition } });

it("finds problems in a cloud flow definition", () => {
  const bad = flowFindings("Order sync", flow({
    triggers: { When_a_row_is_modified: { type: "OpenApiConnectionWebhook", inputs: { host: { operationId: "SubscribeWebhookTrigger" }, parameters: { "subscriptionRequest/message": 3, "subscriptionRequest/entityname": "ex_order" } } } },
    actions: {
      Loop: { type: "Foreach", actions: { Call: { type: "Http", inputs: { uri: "https://api.example.com", headers: { "x-api-key": "abc123secret" } } } } },
      Wait: { type: "Until", actions: {} },
      Notify: { type: "OpenApiConnection", inputs: { parameters: { to: "sam@example.com", site: "https://example.sharepoint.com/sites/Orders" } } }
    }
  }, { shared_office365: { api: { name: "shared_office365" }, connection: { connectionName: "x" } } }));
  const rules = bad.map((f) => f.rule).sort();
  assert.deepEqual(rules, ["Connections not through connection references", "Do until without limits", "Fixed addresses", "Fixed email addresses", "HTTP action with a secret", "Loop without a concurrency setting", "No error handling", "Trigger with no filter"].sort());
  assert.equal(bad.find((f) => f.rule === "HTTP action with a secret")!.severity, "high");
  const good = flowFindings("Tidy", flow({
    triggers: { t: { type: "OpenApiConnectionWebhook", inputs: { host: { operationId: "SubscribeWebhookTrigger" }, parameters: { "subscriptionRequest/message": 3, "subscriptionRequest/filteringattributes": "statuscode" } } } },
    actions: { Try: { type: "Scope", actions: { Get: { type: "OpenApiConnection", inputs: { parameters: { id: "@triggerOutputs()?['body/ex_orderid']" } } } } }, Catch: { type: "Scope", runAfter: { Try: ["Failed", "TimedOut"] }, actions: {} } }
  }, { shared_commondataserviceforapps: { connection: { connectionReferenceLogicalName: "ex_dataverse" } } }));
  assert.deepEqual(good, []);
});

it("rates custom APIs, connectors and function app runtimes", () => {
  assert.deepEqual(customApiFindings([{ uniquename: "ex_Approve", executeprivilegename: null, allowedcustomprocessingsteptype: 0 }]).map((f) => f.rule), ["Custom API anyone can call"]);
  assert.equal(connectorAuth('{"token":{"type":"oauthSetting"}}'), "OAuth");
  assert.equal(connectorAuth('{"api_key":{"type":"securestring"}}'), "API key");
  assert.equal(connectorAuth("{}"), "No authentication");
  assert.equal(connectorFindings([{ name: "Legacy ERP", auth: "No authentication" }])[0]!.severity, "high");
  const now = new Date("2026-12-24T00:00:00Z");
  assert.deepEqual(runtimeOf({ linuxFxVersion: "DOTNET-ISOLATED|8.0" }), { stack: ".NET", version: "8.0" });
  assert.equal(runtimeFinding("fn-orders", runtimeOf({ linuxFxVersion: "DOTNET-ISOLATED|8.0" }), now)!.severity, "high");
  assert.equal(runtimeFinding("fn-sync", runtimeOf({ linuxFxVersion: "Node|22" }), now)!.severity, "medium");
  assert.equal(runtimeFinding("fn-new", runtimeOf({ netFrameworkVersion: "v10.0" }), now), null);
  assert.equal(runtimeFinding("fn-win", runtimeOf({ netFrameworkVersion: "v4.0" }), now)!.severity, "info");
});

it("turns the original's findings into one row per piece of evidence", () => {
  const rows = fromLegacy([
    { id: "js-sync-xhr", area: "code", title: "Synchronous web requests", rag: "red", summary: "Found", criteria: "", recommendation: "Use promises", evidence: [{ label: "ex_/a.js" }, { label: "ex_/b.js" }] },
    { id: "js-xrm-page", area: "code", title: "Deprecated Xrm.Page", rag: "amber", summary: "", criteria: "", evidence: [{ label: "ex_/a.js" }] },
    { id: "ok", area: "code", title: "Fine", rag: "green", summary: "", criteria: "", evidence: [] }
  ], () => "JavaScript");
  assert.deepEqual(rows.map((r) => [r.component, r.severity]), [["ex_/a.js", "high"], ["ex_/b.js", "high"]], "Xrm.Page comes from the line-by-line scan instead");
});

it("reviews an environment with GET only, and limits to one solution", async () => {
  const SOL = "dddddddd-0000-4000-8000-000000000001", FLOW1 = "eeeeeeee-0000-4000-8000-000000000001", FLOW2 = "eeeeeeee-0000-4000-8000-000000000002";
  const ms = fakeMicrosoft([
    ["GET", /solutions\?\$select=solutionid/, 200, { value: [{ solutionid: SOL, friendlyname: "Orders", uniquename: "ExOrders" }] }],
    ["GET", /workflows\?\$select=workflowid,name,clientdata/, 200, { value: [
      { workflowid: FLOW1, name: "Order sync", clientdata: flow({ triggers: {}, actions: { A: { type: "Compose", inputs: "x" } } }) },
      { workflowid: FLOW2, name: "Other flow", clientdata: flow({ triggers: {}, actions: { A: { type: "Compose", inputs: "x" } } }) }
    ] }],
    ["GET", /customapis\?/, 200, { value: [{ customapiid: "c1", uniquename: "ex_Approve" }, { customapiid: "c2", uniquename: "msdyn_Internal" }] }],
    ["GET", /solutioncomponents\?/, 200, { value: [{ objectid: FLOW1, componenttype: 29 }] }]
  ]);
  const s = await moduleServer([{ manifest: CODEREVIEW_MANIFEST, handlers: CODEREVIEW_HANDLERS }], ms);
  try {
    const r = await s.call("/api/codereview/report?environment=dev", "vic");
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const rules = r.json.findings.map((f: { component: string; rule: string }) => `${f.component}: ${f.rule}`);
    assert.ok(rules.includes("Order sync: No error handling"));
    assert.ok(rules.includes("Other flow: No error handling"));
    assert.ok(rules.includes("ex_Approve: Custom API anyone can call"));
    assert.ok(!rules.some((x: string) => x.startsWith("msdyn_")), "Microsoft's custom APIs are left out");
    assert.equal(r.json.notCovered.length, 3);
    const one = await s.call(`/api/codereview/report?environment=dev&solution=${SOL}`, "vic");
    assert.equal(one.status, 200, JSON.stringify(one.json));
    assert.deepEqual(one.json.findings.map((f: { component: string }) => f.component), ["Order sync"]);
    assert.equal(one.json.solution.name, "Orders");
    for (const format of ["xlsx", "docx"]) {
      const x = await s.call(`/api/codereview/report?environment=dev&format=${format}`, "vic");
      assert.equal(x.bytes.subarray(0, 2).toString(), "PK", format);
    }
    assert.ok(ms.sent.every((m) => m.method === "GET"), "reads only");
  } finally { s.close(); }
});
