import { test, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DataverseClient } from "../src/core/dataverse.js";
import { copyChecklist, listChecklists, loadAnswers, loadChecklist, renderChecklistCsv, renderChecklistHtml, runChecklist, saveAnswer, validateChecklist, type Checklist } from "../src/core/checklist.js";
import { normaliseResource } from "../src/core/config.js";
import { DEV, PROD, fakeFetch, fakeTokens } from "./helpers.js";

before(() => {
  process.env.PCX_CHECKLIST_DIR = mkdtempSync(join(tmpdir(), "pcx-checklists-"));
});

const LIST: Checklist = validateChecklist({
  id: "test-build",
  name: "Test build",
  values: { "*": { sub: "00000000-1111-2222-3333-444444444444", rg: "rg-example", kv: "kv-example", appId: "11111111-2222-3333-4444-555555555555" }, PROD: { kv: "kv-example-prod" } },
  sections: [
    {
      title: "Dataverse",
      items: [
        { id: "audit", title: "Auditing on", check: { type: "setting", field: "isauditenabled", equals: true } },
        { id: "trace", title: "Trace exceptions", check: { type: "setting", field: "plugintracelogsetting", equals: 1 } },
        { id: "core", title: "Core solution", check: { type: "solution", uniqueName: "CoreSolution", minVersion: "2.0.0.0", managed: true } },
        { id: "var", title: "API URL set", check: { type: "envvar", schemaName: "fp_ApiUrl" } },
        { id: "role", title: "Sales role", check: { type: "role", name: "Example Sales" } },
        { id: "app", title: "Integration user", check: { type: "appuser", applicationId: "{appId}", roles: ["Integration", "Basic User"] } },
        { id: "flow", title: "Sync flow on", check: { type: "flow", name: "Sync to SAP" } },
        { id: "dupes", title: "Duplicate rules", check: { type: "query", path: "duplicaterules?$select=name&$filter=statecode eq 1", min: 1 } },
        { id: "needs-value", title: "Needs a value", check: { type: "role", name: "{missingRole}" } },
        { id: "prod-only", title: "Only in PROD", only: ["PROD"], check: { type: "manual" } }
      ]
    },
    {
      title: "Azure",
      items: [
        { id: "rg", title: "Resource group", check: { type: "azure", subscriptionId: "{sub}", resourceGroup: "{rg}" } },
        { id: "kv", title: "Key Vault with purge protection", check: { type: "azure", subscriptionId: "{sub}", resourceGroup: "{rg}", resourceType: "Microsoft.KeyVault/vaults", name: "{kv}", apiVersion: "2023-07-01", expect: { "properties.enablePurgeProtection": true } } },
        { id: "fn", title: "Function App", check: { type: "azure", subscriptionId: "{sub}", resourceGroup: "{rg}", resourceType: "Microsoft.Web/sites", name: "fn-example" } },
        { id: "entra", title: "App registration", check: { type: "entraapp", appId: "{appId}" } }
      ]
    },
    { title: "By hand", items: [{ id: "ssis", title: "SSIS packages deployed", guidance: "Check the SSIS catalogue.", check: { type: "manual" } }] }
  ]
});

const dataverse = () =>
  fakeFetch((c) => {
    const u = decodeURIComponent(c.url);
    if (u.includes("organizations?$select=isauditenabled")) return { body: { value: [{ isauditenabled: true }] } };
    if (u.includes("organizations?$select=plugintracelogsetting")) return { body: { value: [{ plugintracelogsetting: 0, "plugintracelogsetting@OData.Community.Display.V1.FormattedValue": "Off" }] } };
    if (u.includes("solutions?")) return { body: { value: [{ solutionid: "s", uniquename: "CoreSolution", friendlyname: "Example Core", version: "1.9.0.0", ismanaged: true, publisherid: { uniquename: "example", friendlyname: "Example", customizationprefix: "fp" } }] } };
    if (u.includes("environmentvariabledefinitions")) return { body: { value: [{ environmentvariabledefinitionid: "d", schemaname: "fp_ApiUrl", type: 100000000, defaultvalue: "https://api.example.com", environmentvariabledefinition_environmentvariablevalue: [] }] } };
    if (u.includes("roles?") && u.includes("Example Sales")) return { body: { value: [{ name: "Example Sales" }] } };
    if (u.includes("systemusers?") && u.includes("applicationid eq 11111111")) return { body: { value: [{ fullname: "# Integration", isdisabled: false, systemuserroles_association: [{ name: "Basic User" }] }] } };
    if (u.includes("workflows?")) return { body: { value: [{ name: "Sync to SAP", statecode: 1 }] } };
    if (u.includes("duplicaterules?")) return { body: { value: [] } };
    return undefined;
  });

const azure = () =>
  fakeFetch((c) => {
    const u = decodeURIComponent(c.url);
    if (u.includes("/resourcegroups/rg-example?")) return { body: { name: "rg-example" } };
    if (u.includes("/providers/Microsoft.KeyVault/vaults/kv-example?")) return { body: { properties: { enableSoftDelete: true, enablePurgeProtection: false } } };
    if (u.includes("/resources?") && u.includes("fn-example")) return { body: { value: [{ id: "/x/fn-example" }] } };
    if (u.includes("graph.microsoft.com/v1.0/servicePrincipals")) return { body: { value: [{ displayName: "Example Integration", accountEnabled: true }] } };
    return undefined;
  });

async function runIt(env = DEV, withAzure = true) {
  const dv = dataverse();
  const az = azure();
  const resources: string[] = [];
  const run = await runChecklist(new DataverseClient(env, fakeTokens, { fetchImpl: dv.fn, readOnly: true, maxRetries: 0 }), env, LIST, withAzure ? { cloudTokens: { token: async (r) => (resources.push(r), "t") }, fetchImpl: az.fn } : {});
  return { run, dv, az, resources };
}
const status = (r: Awaited<ReturnType<typeof runIt>>["run"], id: string) => r.items.find((i) => i.id === id);

test("Dataverse items pass or fail with what was found", async () => {
  const { run } = await runIt();
  assert.equal(status(run, "audit")!.status, "pass");
  assert.equal(status(run, "trace")!.status, "fail");
  assert.match(status(run, "trace")!.detail, /"Off"/);
  assert.equal(status(run, "core")!.status, "fail");
  assert.match(status(run, "core")!.detail, /1\.9\.0\.0 is below 2\.0\.0\.0/);
  assert.equal(status(run, "var")!.status, "pass", "the default value counts");
  assert.equal(status(run, "role")!.status, "pass");
  assert.equal(status(run, "app")!.status, "fail");
  assert.match(status(run, "app")!.detail, /missing roles: Integration/);
  assert.equal(status(run, "flow")!.status, "pass");
  assert.equal(status(run, "dupes")!.status, "fail");
});

test("a missing value, or no Azure access, is skipped with the reason; items for other environments are left out", async () => {
  const { run } = await runIt(DEV, false);
  assert.equal(status(run, "needs-value")!.status, "skipped");
  assert.match(status(run, "needs-value")!.detail, /\{missingRole\}/);
  assert.equal(status(run, "rg")!.status, "skipped");
  assert.match(status(run, "rg")!.detail, /Azure checks need/);
  assert.equal(status(run, "prod-only"), undefined, "PROD-only item isn't in DEV");
});

test("Azure and Entra items are read from Azure Resource Manager and Graph, with values per environment", async () => {
  const { run, az, resources } = await runIt();
  assert.equal(status(run, "rg")!.status, "pass");
  assert.equal(status(run, "kv")!.status, "fail");
  assert.match(status(run, "kv")!.detail, /enablePurgeProtection is false/);
  assert.equal(status(run, "fn")!.status, "pass");
  assert.equal(status(run, "entra")!.status, "pass");
  assert.ok(az.calls.every((c) => c.method === "GET" && /^https:\/\/(management\.azure\.com|graph\.microsoft\.com)\//.test(c.url)));
  assert.deepEqual([...new Set(resources)].sort(), ["https://graph.microsoft.com/", "https://management.azure.com/"]);
  const prod = await runIt(PROD);
  assert.ok(prod.az.calls.some((c) => c.url.includes("kv-example-prod")), "PROD uses its own Key Vault name");
  assert.ok(prod.run.items.some((i) => i.id === "prod-only"));
});

test("the checklist only reads", async () => {
  const { dv } = await runIt();
  assert.ok(dv.calls.every((c) => c.method === "GET"));
});

test("manual items are confirmed by hand, with who and when, and remembered per environment", async () => {
  const store = new FileStore();
  let { run } = await runIt();
  assert.equal(status(run, "ssis")!.status, "manual");
  await saveAnswer(store, LIST, DEV, "ssis", { status: "done", note: "Checked SSISDB on INT01", by: "sam@example.com" });
  ({ run } = await runIt());
  assert.equal(status(run, "ssis")!.status, "done");
  assert.equal(status(run, "ssis")!.detail, "Checked SSISDB on INT01");
  assert.equal(status(run, "ssis")!.answer!.by, "sam@example.com");
  assert.deepEqual(await loadAnswers(store, LIST, PROD), {}, "other environments are separate");
  // Another client's environment with the same short name (DEV) has its own answers: environments are known by address.
  assert.deepEqual(await loadAnswers(store, LIST, { url: "https://other-client-dev.crm4.dynamics.com" }), {});
  assert.deepEqual(await loadAnswers(store, { ...LIST, version: "2.0" }, DEV), {}, "a new version of the checklist starts fresh");
  await assert.rejects(saveAnswer(store, LIST, DEV, "ssis", { status: "maybe" as never }), /status must be/);
});

test("checklist files are checked when loaded, and the shipped template is valid", () => {
  assert.throws(() => validateChecklist({ name: "x", sections: [{ title: "a", items: [{ id: "a", title: "A", check: { type: "teleport" } }] }] }), /unknown check type "teleport"/);
  assert.throws(() => validateChecklist({ name: "x", sections: [{ title: "a", items: [{ id: "a", title: "A", check: { type: "manual" } }, { id: "a", title: "B", check: { type: "manual" } }] }] }), /Duplicate item id/);
  const { lists, errors } = listChecklists();
  assert.deepEqual(errors, []);
  const std = lists.find((l) => l.id === "standard-build")!;
  assert.ok(std.sections.flatMap((s) => s.items).length >= 25);
  const file = copyChecklist(std, "client-build", "Client build");
  assert.equal(loadChecklist("client-build").name, "Client build");
  assert.match(file, /client-build\.json$/);
});

test("the report shows completeness per environment and every item", async () => {
  const { run } = await runIt();
  const html = renderChecklistHtml([run], { client: "Example" });
  assert.match(html, /Environment build checklist/);
  assert.match(html, /SSIS packages deployed/);
  assert.match(html, /\d+%/);
  assert.match(renderChecklistCsv([run]).split("\r\n")[0]!, /^environment,section,item,title,type,status/);
});

test("Azure and Graph tokens are allowed, but only for those exact APIs", () => {
  assert.equal(normaliseResource("https://management.azure.com/"), "https://management.azure.com/");
  assert.equal(normaliseResource("https://graph.microsoft.com/"), "https://graph.microsoft.com/");
  assert.throws(() => normaliseResource("https://evil.azure.com/"));
});

import { writeFileSync as writeFile, mkdirSync as makeDir } from "node:fs";
import { checklistFromCsv, importChecklist, parseCsv } from "../src/core/checklist.js";

test("a spreadsheet saved as CSV becomes a checklist; rows without a check are manual", () => {
  const csv = '﻿Section,Title,Guidance,Only,Check JSON\r\nPlatform,Auditing is on,Admin centre,,"{""type"":""setting"",""field"":""isauditenabled"",""equals"":true}"\r\nIntegration,"SSIS packages deployed, scheduled","Line one\nline two",UAT; PROD,\r\n,,,,\r\n';
  const c = checklistFromCsv(csv, "Client build.csv");
  assert.equal(c.name, "Client build");
  assert.equal(c.id, "client-build");
  assert.deepEqual(c.sections.map((s) => s.title), ["Platform", "Integration"]);
  const [audit] = c.sections[0]!.items;
  assert.deepEqual(audit!.check, { type: "setting", field: "isauditenabled", equals: true });
  const ssis = c.sections[1]!.items[0]!;
  assert.equal(ssis.title, "SSIS packages deployed, scheduled");
  assert.equal(ssis.guidance, "Line one\nline two");
  assert.deepEqual(ssis.only, ["UAT", "PROD"]);
  assert.equal(ssis.check.type, "manual");
  assert.equal(ssis.id, "ssis-packages-deployed-scheduled");
  // Semicolons (Excel in some regions) work too.
  assert.deepEqual(parseCsv("Section;Title\nA;B"), [["Section", "Title"], ["A", "B"]]);
  assert.throws(() => checklistFromCsv("Owner,Due date\nx,y"), /needs a "Title"/);
  assert.throws(() => checklistFromCsv('Title,Check JSON\nX,{not json}'), /isn't valid JSON/);
});

test("checklists can be uploaded (replace asks first) and read from other folders or files", () => {
  const r = importChecklist(JSON.stringify({ id: "uploaded", name: "Uploaded", sections: [{ title: "A", items: [{ id: "a", title: "A", check: { type: "manual" } }] }] }), "uploaded.json");
  assert.equal(r.replaced, false);
  assert.equal(loadChecklist("uploaded").name, "Uploaded");
  assert.throws(() => importChecklist(JSON.stringify({ id: "uploaded", name: "Again", sections: [{ title: "A", items: [{ id: "a", title: "A", check: { type: "manual" } }] }] }), "uploaded.json"), /already exists/);
  assert.equal(importChecklist(JSON.stringify({ id: "uploaded", name: "Again", sections: [{ title: "A", items: [{ id: "a", title: "A", check: { type: "manual" } }] }] }), "uploaded.json", { replace: true }).replaced, true);
  assert.throws(() => importChecklist("{ nope", "bad.json"), /isn't a valid checklist/);

  const shared = mkdtempSync(join(tmpdir(), "pcx-shared-"));
  writeFile(join(shared, "team-build.csv"), "Section,Title\nGo-live,DNS record created\n");
  makeDir(join(shared, "sub"));
  const single = join(shared, "sub", "one.json");
  writeFile(single, JSON.stringify({ id: "one-off", name: "One-off", sections: [{ title: "A", items: [{ id: "a", title: "A", check: { type: "manual" } }] }] }));
  const { lists, errors } = listChecklists([shared, single, join(shared, "missing")]);
  assert.ok(lists.some((l) => l.id === "team-build" && l.file === join(shared, "team-build.csv")));
  assert.ok(lists.some((l) => l.id === "one-off"));
  assert.match(errors.join(" "), /missing: not found/);
  assert.equal(loadChecklist("team-build", [shared]).sections[0]!.items[0]!.title, "DNS record created");
  assert.equal(loadChecklist(join(shared, "team-build.csv")).name, "team build");
});

import { fixChecklistItems } from "../src/core/checklist.js";
import { PolicyError } from "../src/core/errors.js";
import { ReadOnlyError } from "../src/core/dataverse.js";
import { FileStore } from "../src/core/store.js";

/** A small environment that remembers changes, so a fix can be checked again. */
function fixableEnvironment() {
  const state = { audit: false, trace: 0, contactAudit: false, flowOn: false, apiUrl: "https://old", appRoles: ["Basic User"] };
  const f = fakeFetch((c) => {
    const u = decodeURIComponent(c.url);
    if (c.method === "PATCH" && u.includes("/organizations(")) { Object.assign(state, (b => ({ ...(b.isauditenabled !== undefined ? { audit: b.isauditenabled } : {}), ...(b.plugintracelogsetting !== undefined ? { trace: b.plugintracelogsetting } : {}) }))(JSON.parse(c.body!))); return { status: 204 }; }
    if (u.includes("organizations?$select=organizationid,isauditenabled")) return { body: { value: [{ organizationid: "aaaaaaaa-0000-0000-0000-00000000000a", isauditenabled: state.audit }] } };
    if (u.includes("organizations?$select=organizationid,plugintracelogsetting")) return { body: { value: [{ organizationid: "aaaaaaaa-0000-0000-0000-00000000000a", plugintracelogsetting: state.trace }] } };
    if (u.includes("organizations?$select=isauditenabled")) return { body: { value: [{ isauditenabled: state.audit }] } };
    if (u.includes("organizations?$select=plugintracelogsetting")) return { body: { value: [{ plugintracelogsetting: state.trace }] } };
    if (u.includes("EntityDefinitions(LogicalName='contact')") && c.method === "GET") return { body: { LogicalName: "contact", IsAuditEnabled: { Value: state.contactAudit, CanBeChanged: true } } };
    if (u.includes("EntityDefinitions(LogicalName='contact')") && c.method === "PUT") { state.contactAudit = JSON.parse(c.body!).IsAuditEnabled.Value; return { status: 204 }; }
    if (u.endsWith("PublishXml")) return { status: 204 };
    if (u.includes("workflows?") ) return { body: { value: [{ workflowid: "bbbbbbbb-0000-0000-0000-00000000000b", name: "Sync to SAP", statecode: state.flowOn ? 1 : 0 }] } };
    if (c.method === "PATCH" && u.includes("/workflows(")) { state.flowOn = JSON.parse(c.body!).statecode === 1; return { status: 204 }; }
    if (u.includes("environmentvariabledefinitions")) return { body: { value: [{ environmentvariabledefinitionid: "cccccccc-0000-0000-0000-00000000000c", schemaname: "fp_ApiUrl", type: 100000000, environmentvariabledefinition_environmentvariablevalue: [{ environmentvariablevalueid: "dddddddd-0000-0000-0000-00000000000d", value: state.apiUrl }] }] } };
    if (c.method === "PATCH" && u.includes("/environmentvariablevalues(")) { state.apiUrl = JSON.parse(c.body!).value; return { status: 204 }; }
    if (u.includes("systemusers?") && u.includes("applicationid eq")) return { body: { value: [{ systemuserid: "eeeeeeee-0000-0000-0000-00000000000e", _businessunitid_value: "ffffffff-0000-0000-0000-00000000000f", fullname: "# Integration", isdisabled: false, systemuserroles_association: state.appRoles.map((name) => ({ name })) }] } };
    if (u.includes("roles?") && u.includes("Integration") && u.includes("_businessunitid_value eq ffffffff")) return { body: { value: [{ roleid: "99999999-0000-0000-0000-000000000009" }] } };
    if (u.includes("connectionreferences?")) return { body: { value: [{ connectionreferenceid: "c", connectionreferencelogicalname: "fp_sap", connectionreferencedisplayname: "SAP", connectorid: "/x/shared_sap", connectionid: null }] } };
    if (c.method === "POST" && u.includes("systemuserroles_association/$ref")) { state.appRoles.push("Integration"); return { status: 204 }; }
    return undefined;
  });
  return { f, state };
}

const FIX_LIST: Checklist = validateChecklist({
  id: "fix-test", name: "Fix test",
  sections: [{ title: "S", items: [
    { id: "audit", title: "Auditing on", check: { type: "setting", field: "isauditenabled", equals: true } },
    { id: "trace", title: "Trace exceptions", check: { type: "setting", field: "plugintracelogsetting", equals: 1 } },
    { id: "contact", title: "Contact audited", check: { type: "tableaudit", table: "contact" } },
    { id: "flow", title: "Sync flow on", check: { type: "flow", name: "Sync to SAP" } },
    { id: "api", title: "API URL", check: { type: "envvar", schemaName: "fp_ApiUrl", equals: "https://api.example.com" } },
    { id: "app", title: "Integration roles", check: { type: "appuser", applicationId: "11111111-2222-3333-4444-555555555555", roles: ["Integration"] } },
    { id: "conn", title: "Connections", check: { type: "connref" } }
  ] }]
});

test("failed items say how they'd be fixed; ones that can't be fixed don't offer it", async () => {
  const { f } = fixableEnvironment();
  const run = await runChecklist(new DataverseClient(PROD, fakeTokens, { fetchImpl: f.fn, readOnly: true }), PROD, FIX_LIST);
  const fix = (id: string) => run.items.find((i) => i.id === id)!.fix;
  assert.equal(fix("audit"), "Set the organisation setting isauditenabled to true");
  assert.match(fix("contact")!, /Turn auditing on for the contact table/);
  assert.equal(fix("flow"), "Turn on Sync to SAP");
  assert.match(fix("app")!, /missing roles \(Integration\)/);
  assert.equal(fix("conn"), undefined, "connections can't be made by the console");
});

test("fixing makes each change, logs it, and checks again", async () => {
  const { f, state } = fixableEnvironment();
  const client = new DataverseClient(PROD, fakeTokens, { fetchImpl: f.fn });
  const res = await fixChecklistItems(client, PROD, FIX_LIST, ["audit", "trace", "contact", "flow", "api", "app", "conn"], { reason: "Build review CHG-1", actor: "seb", source: "cli" });
  const by = Object.fromEntries(res.map((r) => [r.id, r]));
  for (const id of ["audit", "trace", "contact", "flow", "api", "app"]) {
    assert.equal(by[id]!.ok, true, `${id}: ${by[id]!.error}`);
    assert.equal(by[id]!.after!.status, "pass");
  }
  assert.equal(by.conn!.ok, false);
  assert.match(by.conn!.error!, /can't be fixed automatically/);
  assert.deepEqual(state, { audit: true, trace: 1, contactAudit: true, flowOn: true, apiUrl: "https://api.example.com", appRoles: ["Basic User", "Integration"] });
  const ref = f.calls.find((c) => c.url.includes("systemuserroles_association/$ref"))!;
  assert.match(JSON.parse(ref.body!)["@odata.id"], /\/roles\(99999999-0000-0000-0000-000000000009\)$/);
});

test("fixing follows the guardrails: a reason in managed environments, and nothing in read-only mode", async () => {
  const { f, state } = fixableEnvironment();
  await assert.rejects(fixChecklistItems(new DataverseClient(PROD, fakeTokens, { fetchImpl: f.fn }), PROD, FIX_LIST, ["audit"], { source: "cli" }), PolicyError);
  await assert.rejects(fixChecklistItems(new DataverseClient(PROD, fakeTokens, { fetchImpl: f.fn, readOnly: true }), PROD, FIX_LIST, ["audit"], { reason: "test", source: "cli" }), ReadOnlyError);
  assert.equal(state.audit, false);
  assert.equal(f.calls.filter((c) => c.method !== "GET").length, 0, "nothing was changed");
});
