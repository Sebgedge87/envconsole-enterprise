import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { COMPONENTS_HANDLERS, COMPONENTS_MANIFEST, COMPONENTS_RUNNER, stateRisk } from "../modules/dataverse/components/index.js";
import { LICENCES_HANDLERS, LICENCES_MANIFEST, enough } from "../modules/tenant/licences/index.js";
import { requestApproval } from "../platform/changes/approvals.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

const FLOW = "bbbbbbbb-0000-0000-0000-000000000001";
const MS_FLOW = "bbbbbbbb-0000-0000-0000-000000000002";
const OURS = "cccccccc-0000-0000-0000-000000000001";
const THEIRS = "cccccccc-0000-0000-0000-000000000002";

describe("flows and plug-ins", () => {
  const ms = fakeMicrosoft([
    ["GET", /solutions\?/, 200, { value: [{ solutionid: OURS, friendlyname: "Example Sales", uniquename: "ExampleSales", publisherid: { uniquename: "example", customizationprefix: "ex" } }, { solutionid: THEIRS, friendlyname: "Dynamics 365 Sales", uniquename: "SalesPatch", publisherid: { uniquename: "MicrosoftCorporation", customizationprefix: "msdyn" } }] }],
    ["GET", /workflows\?.*category eq 5/, 200, { value: [{ workflowid: FLOW, name: "Notify the account owner", statecode: 1, primaryentity: "account", solutionid: OURS }, { workflowid: MS_FLOW, name: "Microsoft flow", statecode: 1, solutionid: THEIRS }] }],
    ["PATCH", /workflows\(/, 204, undefined]
  ]);
  let s: Awaited<ReturnType<typeof moduleServer>>;
  before(async () => {
    s = await moduleServer([{ manifest: COMPONENTS_MANIFEST, handlers: COMPONENTS_HANDLERS, runners: { "components.": COMPONENTS_RUNNER } }], ms);
  });
  after(() => s.close());

  it("lists the client's own flows, with whether each is on", async () => {
    const r = await s.call("/api/components/list?environment=dev&kind=flow", "vic");
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.items.map((i: { name: string; on: boolean; solution: string }) => [i.name, i.on, i.solution]), [["Notify the account owner", true, "Example Sales"]]);
  });

  it("refuses a viewer, and too many items for the risk level", async () => {
    const body = { environment: "dev", kind: "flow", on: false, items: [{ id: FLOW, name: "Notify" }] };
    assert.equal((await s.call("/api/components/state", "vic", { method: "POST", body })).status, 403);
    const many = Array.from({ length: 26 }, (_, i) => ({ id: `dddddddd-0000-0000-0000-${String(i).padStart(12, "0")}` }));
    const r = await s.call("/api/components/state", "con", { method: "POST", body: { ...body, items: many } });
    assert.equal(r.status, 400);
    assert.match(r.json.error, /at most 25/);
    assert.equal(ms.sent.filter((x) => x.method !== "GET").length, 0);
  });

  it("turns a flow off in DEV straight away, sending one PATCH", async () => {
    const r = await s.call("/api/components/state", "con", { method: "POST", body: { environment: "dev", kind: "flow", on: false, items: [{ id: FLOW, name: "Notify" }] } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.status, "applied");
    assert.ok(r.json.results.every((x: { ok: boolean }) => x.ok), JSON.stringify(r.json.results));
    const writes = ms.sent.filter((x) => x.method !== "GET");
    assert.equal(writes.length, 1);
    assert.match(writes[0]!.url, new RegExp(`acme-dev\\.crm11\\.dynamics\\.com/api/data/v9\\.2/workflows\\(${FLOW}\\)$`));
    assert.deepEqual(writes[0]!.body, { statecode: 0, statuscode: 1 });
  });

  it("a viewer can see and cancel their own waiting request", async () => {
    const { id } = await requestApproval(s.store, { ...s.ctx, principal: { id: "vic", kind: "staff" } }, {
      environmentId: "prod", kind: "flow", items: [{ id: FLOW }], summary: "Pause notifications"
    });
    const list = await s.call("/api/admin/approvals", "vic");
    assert.equal(list.json.canDecide, false);
    assert.ok(list.json.approvals.some((a: { id: string }) => a.id === id));
    const cancelled = await s.call("/api/admin/approvals/cancel", "vic", { method: "POST", body: { id } });
    assert.equal(cancelled.json.status, "cancelled");
  });

  it("in PROD asks for a reason, then an approval by someone else, and only then changes", async () => {
    const body = { environment: "prod", kind: "flow", on: false, items: [{ id: FLOW, name: "Notify" }] };
    const before = ms.sent.filter((x) => x.method !== "GET").length;
    assert.equal((await s.call("/api/components/state", "con", { method: "POST", body })).status, 400);
    const asked = await s.call("/api/components/state", "con", { method: "POST", body: { ...body, reason: "Duplicate emails to account owners" } });
    assert.equal(asked.json.status, "approval-needed");
    assert.equal(ms.sent.filter((x) => x.method !== "GET").length, before);
    const list = await s.call("/api/admin/approvals", "vic");
    assert.equal(list.json.approvals.find((a: { id: string }) => a.id === asked.json.approval.id).status, "pending");
    assert.equal((await s.call("/api/admin/approvals/decide", "vic", { method: "POST", body: { id: asked.json.approval.id, approve: true } })).status, 403);
    assert.equal(list.json.canDecide, false);
    assert.equal((await s.call("/api/admin/approvals", "alex")).json.canDecide, true);
    const ok = await s.call("/api/admin/approvals/decide", "alex", { method: "POST", body: { id: asked.json.approval.id, approve: true } });
    assert.equal(ok.json.status, "applied", JSON.stringify(ok.json));
    assert.deepEqual(ok.json.parts[0].results.map((x: { ok: boolean }) => x.ok), [true]);
    assert.equal(ms.sent.filter((x) => x.method !== "GET").length, before + 1);
  });

  it("rates plug-in steps medium either way, and turning flows off higher than on", () => {
    assert.equal(stateRisk("flow", true), "low");
    assert.equal(stateRisk("flow", false), "medium");
    assert.equal(stateRisk("plugin", true), "medium");
  });
});

describe("licences", () => {
  const SKU = "eeeeeeee-0000-0000-0000-000000000001";
  const ms = fakeMicrosoft([
    ["GET", /acme-dev.*systemusers.*caltype/, 200, { value: [{ g: 2, n: 1, "g@OData.Community.Display.V1.FormattedValue": "Basic" }] }],
    ["GET", /acme\.crm.*systemusers.*caltype/, 403, {}],
    ["GET", /acme(-dev)?.*systemusers.*accessmode.*%22ne%22/, 200, { value: [{ n: 2 }] }],
    ["GET", /acme(-dev)?.*systemusers.*islicensed/, 200, { value: [{ n: 1 }] }],
    ["GET", /acme(-dev)?.*systemusers/, 200, { value: [{ n: 2 }] }],
    ["GET", /graph\.microsoft\.com\/v1\.0\/subscribedSkus/, 200, { value: [
      { skuId: SKU, skuPartNumber: "DYN365_ENTERPRISE_SALES", prepaidUnits: { enabled: 20, warning: 0 }, consumedUnits: 17, capabilityStatus: "Enabled", appliesTo: "User" },
      { skuId: "eeeeeeee-0000-0000-0000-000000000002", skuPartNumber: "SPE_E3", prepaidUnits: { enabled: 50 }, consumedUnits: 50, appliesTo: "User" },
      { skuId: "eeeeeeee-0000-0000-0000-000000000003", skuPartNumber: "DEVICE_THING", prepaidUnits: { enabled: 5 }, consumedUnits: 0, appliesTo: "Company" }
    ] }],
    ["GET", /graph\.microsoft\.com\/v1\.0\/users\?/, 200, { value: [{ displayName: "Sam Example", userPrincipalName: "Sam@Example.com", accountEnabled: true }] }]
  ]);
  let s: Awaited<ReturnType<typeof moduleServer>>;
  before(async () => {
    s = await moduleServer([{ manifest: LICENCES_MANIFEST, handlers: LICENCES_HANDLERS }], ms);
  });
  after(() => s.close());

  it("separates people and service accounts and keeps partial results", async () => {
    const r = await s.call("/api/licences/environments", "vic");
    const envs = r.json.environments;
    assert.deepEqual(envs.find((e: { id: string }) => e.id === "dev").counts,
      { "Enabled people": 2, "Using a licence": 1, "Other accounts": 2, "Licence: Basic": 1 });
    const prod = envs.find((e: { id: string }) => e.id === "prod");
    assert.equal(prod.typesAvailable, false);
    assert.equal(prod.counts["Using a licence"], 1);
    const xml = ms.sent.map((x) => new URL(x.url).searchParams.get("fetchXml"));
    assert.ok(xml.some((x) => x?.includes('attribute="accessmode" operator="eq" value="0"') && x.includes('attribute="applicationid" operator="null"')));
    assert.ok(ms.sent.every((x) => x.method === "GET"));
  });

  it("reads bought, assigned and spare from Graph, Dynamics first", async () => {
    const r = await s.call("/api/licences/summary", "vic");
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.licences.map((l: { name: string; spare: number }) => [l.name, l.spare]), [["Dynamics 365 Sales Enterprise", 3], ["Microsoft 365 E3", 0]]);
    assert.equal(r.json.spare, 3);
  });

  it("lists who holds a licence, and checks the id", async () => {
    const r = await s.call(`/api/licences/holders?sku=${SKU}`, "vic");
    assert.deepEqual(r.json.holders, [{ name: "Sam Example", login: "sam@example.com", enabled: true }]);
    const users = ms.sent.find((x) => x.url.includes("/users?"))!;
    assert.match(users.url, /assignedLicenses/);
    assert.equal((await s.call("/api/licences/holders?sku=x'", "vic")).status, 400);
    assert.deepEqual([...new Set(ms.sent.map((x) => x.method))], ["GET"]);
  });

  it("says how many are short", () => {
    assert.deepEqual(enough({ spare: 3 }, 5), { ok: false, left: 0, short: 2 });
  });
});
