import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { VARIABLES_HANDLERS, VARIABLES_MANIFEST } from "../modules/dataverse/variables/index.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

const DEF = "11111111-aaaa-0000-0000-000000000001";
const DEF2 = "11111111-aaaa-0000-0000-000000000002";
const VAL = "11111111-bbbb-0000-0000-000000000001";

describe("environment variables", () => {
  const ms = fakeMicrosoft([
    ["GET", /environmentvariabledefinitions\?/, 200, { value: [
      { environmentvariabledefinitionid: DEF, schemaname: "ex_ApiUrl", displayname: "API address", type: 100000000, defaultvalue: "https://api.example.com", environmentvariabledefinition_environmentvariablevalue: [{ environmentvariablevalueid: VAL, value: "https://dev.example.com" }] },
      { environmentvariabledefinitionid: DEF2, schemaname: "ex_Region", type: 100000000, defaultvalue: null },
      { environmentvariabledefinitionid: "11111111-aaaa-0000-0000-000000000003", schemaname: "ex_ApiKey", type: 100000005, environmentvariabledefinition_environmentvariablevalue: [{ environmentvariablevalueid: "11111111-bbbb-0000-0000-000000000003", value: "/subscriptions/x/providers/Microsoft.KeyVault/vaults/v/secrets/topsecret" }] }
    ] }],
    ["GET", /connectionreferences\?/, 200, { value: [{ connectionreferenceid: "r1", connectionreferencelogicalname: "ex_sharedoffice365", connectorid: "/providers/Microsoft.PowerApps/apis/shared_office365", connectionid: null }] }],
    ["PATCH", /environmentvariablevalues\(/, 204, undefined],
    ["POST", /environmentvariablevalues$/, 204, undefined]
  ]);
  let s: Awaited<ReturnType<typeof moduleServer>>;
  before(async () => {
    s = await moduleServer([{ manifest: VARIABLES_MANIFEST, handlers: VARIABLES_HANDLERS }], ms);
  });
  after(() => s.close());

  it("shows values and what's missing, and secrets by name only", async () => {
    const r = await s.call("/api/variables/list?environment=dev", "vic");
    assert.equal(r.status, 200);
    const by = (n: string) => r.json.variables.find((v: { schemaName: string }) => v.schemaName === n);
    const [key, url, region] = [by("ex_ApiKey"), by("ex_ApiUrl"), by("ex_Region")];
    assert.deepEqual(key, { definitionId: "11111111-aaaa-0000-0000-000000000003", schemaName: "ex_ApiKey", displayName: "ex_ApiKey", type: "Secret", secret: true, missing: false });
    assert.equal(url.effective, "https://dev.example.com");
    assert.equal(region.missing, true);
    assert.doesNotMatch(JSON.stringify(r.json), /topsecret|KeyVault/);
    const c = await s.call("/api/variables/connections?environment=dev", "vic");
    assert.deepEqual(c.json.connections[0], { id: "r1", logicalName: "ex_sharedoffice365", displayName: "ex_sharedoffice365", connector: "office365", connected: false });
  });

  it("refuses setting a secret, or a name that isn't there, before sending anything", async () => {
    for (const schemaName of ["ex_ApiKey", "ex_Nope"]) {
      const r = await s.call("/api/variables/set", "con", { method: "POST", body: { environment: "dev", items: [{ schemaName, value: "x" }] } });
      assert.equal(r.status, 400);
    }
    assert.equal(ms.sent.filter((x) => x.method !== "GET").length, 0);
  });

  it("sets an existing value with PATCH and a new one with POST, auditing before and after", async () => {
    const r = await s.call("/api/variables/set", "con", { method: "POST", body: { environment: "dev", items: [{ schemaName: "ex_ApiUrl", value: "https://test.example.com" }, { schemaName: "ex_Region", value: "uksouth" }] } });
    assert.equal(r.json.status, "applied", JSON.stringify(r.json));
    assert.ok(r.json.results.every((x: { ok: boolean }) => x.ok), JSON.stringify(r.json.results));
    const writes = ms.sent.filter((x) => x.method !== "GET");
    assert.deepEqual(writes.map((w) => w.method), ["PATCH", "POST"]);
    assert.deepEqual(writes[0]!.body, { value: "https://test.example.com" });
    assert.equal((writes[1]!.body as Record<string, string>)["EnvironmentVariableDefinitionId@odata.bind"], `/environmentvariabledefinitions(${DEF2})`);
    const audit = await s.call(`/api/admin/audit?month=${new Date().toISOString().slice(0, 7).replace("-", "")}`, "alex");
    const entry = audit.json.find((e: { what: string; detail?: { item?: string } }) => e.what === "change.variables.set" && e.detail?.item?.startsWith("ex_ApiUrl"));
    assert.deepEqual([entry.detail.before, entry.detail.after], ["https://dev.example.com", "https://test.example.com"]);
  });

  it("needs an approval in production", async () => {
    const r = await s.call("/api/variables/set", "con", { method: "POST", body: { environment: "prod", reason: "New API address", items: [{ schemaName: "ex_ApiUrl", value: "https://api2.example.com" }] } });
    assert.equal(r.json.status, "approval-needed");
  });
});
