/**
 * Run history, Solutions and Apps & features: the original console's code through the bridge.
 * Each reads with GET only; the side-by-side pages keep one environment's error to that column.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { APPS_HANDLERS, APPS_MANIFEST, SOLUTIONS_HANDLERS, SOLUTIONS_MANIFEST } from "../modules/dataverse/solutions/index.js";
import { RUNS_HANDLERS, RUNS_MANIFEST, RUNS_TILES } from "../modules/dataverse/runs/index.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

const sol = (name: string, version: string, managed: boolean, pub = "example") => ({ solutionid: `${name}-id`, uniquename: name, friendlyname: `${name} solution`, version, ismanaged: managed, installedon: "2026-12-01T10:00:00Z", publisherid: { uniquename: pub, friendlyname: pub === "microsoft" ? "Microsoft Corporation" : "Example", customizationprefix: pub === "microsoft" ? "msdyn" : "ex" } });
const now = new Date();
const ago = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString();

describe("Dataverse area 1 through the bridge", () => {
  const ms = fakeMicrosoft([
    ["GET", /acme-dev\.crm11.*solutions\?/, 200, { value: [sol("ExampleSales", "1.0.0.2", false), sol("msdynce_Sales", "9.0.1", true, "microsoft")] }],
    ["GET", /acme\.crm11.*solutions\?/, 500, { error: { message: "PROD is unavailable" } }],
    ["GET", /flowruns\?/, 200, { value: [
      { flowrunid: "r1", name: "r1", status: "Failed", starttime: ago(2), endtime: ago(1.9), errormessage: "The connection is broken", _workflow_value: "w1" },
      { flowrunid: "r2", name: "r2", status: "Succeeded", starttime: ago(3), endtime: ago(2.9), _workflow_value: "w1" }
    ] }],
    ["GET", /workflows\?/, 200, { value: [{ workflowid: "w1", name: "Notify the account owner" }] }],
    ["GET", /plugintracelogs\?/, 200, { value: [{ plugintracelogid: "p1", typename: "Example.Plugins.Validate", messagename: "Create", primaryentity: "account", createdon: ago(4), exceptiondetails: "Name is required\nstack", mode: 0, performanceexecutionduration: 30 }] }],
    ["GET", /\/organizations/, 200, { value: [{ organizationid: "o1", plugintracelogsetting: 1 }] }],
    ["GET", /appmodules/, 200, { value: [{ name: "Sales Hub", uniquename: "saleshub", ismanaged: true }] }],
    ["GET", /RetrieveCurrentOrganization/, 200, { Detail: { EnvironmentId: "env-1" } }],
    ["GET", /./, 200, { value: [] }]
  ] as any);
  let s: Awaited<ReturnType<typeof moduleServer>>;
  before(async () => {
    s = await moduleServer([
      { manifest: RUNS_MANIFEST, handlers: RUNS_HANDLERS, tiles: RUNS_TILES },
      { manifest: SOLUTIONS_MANIFEST, handlers: SOLUTIONS_HANDLERS },
      { manifest: APPS_MANIFEST, handlers: APPS_HANDLERS }
    ], ms);
  });
  after(() => s.close());

  it("lines solutions up across environments, with managed and install date, and keeps PROD's error to PROD", async () => {
    const r = await s.call("/api/solutions/all", "vic");
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual(r.json.environments.map((e: { id: string }) => e.id).sort(), ["dev", "prod"]);
    assert.match(r.json.errors.prod, /unavailable/);
    const row = r.json.rows.find((x: { uniqueName: string }) => x.uniqueName === "ExampleSales");
    assert.deepEqual(row.versions.dev, { version: "1.0.0.2", isManaged: false, installedOn: "2026-12-01T10:00:00Z" });
    assert.equal(r.json.rows.find((x: { uniqueName: string }) => x.uniqueName === "msdynce_Sales").isMicrosoft, true);
    const csv = await s.call("/api/solutions/csv", "vic");
    assert.match(String(csv.json), /ExampleSales.*1\.0\.0\.2 \(unmanaged\)/);
  });

  it("reads run history for one environment: totals, failures and the error behind them", async () => {
    const r = await s.call("/api/runs/report?environment=dev&days=7", "vic");
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual(r.json.totals, { flowRuns: 2, flowFailed: 1, pluginLogged: 1, pluginFailed: 1 });
    assert.deepEqual(r.json.top.map((g: { name: string }) => g.name).sort(), ["Example.Plugins.Validate", "Notify the account owner"]);
    assert.equal(r.json.plugins.setting, "exceptions");
    const before = ms.sent.length;
    const overview = await s.call("/api/overview/tiles", "vic");
    assert.equal(ms.sent.length, before);
    assert.equal(overview.json[0].value, 2);
    assert.equal(overview.json[0].trend.length, 7);
    assert.deepEqual(overview.json[0].failures.map((f: { kind: string }) => f.kind), ["Cloud flows", "Plug-ins"]);
    assert.doesNotMatch(JSON.stringify(overview.json), /Notify the account owner|Name is required/);
    assert.equal((await s.call("/api/runs/report?environment=dev&days=90", "vic")).status, 400);
    assert.match(String((await s.call("/api/runs/csv?environment=dev&days=7", "vic")).json), /The connection is broken/);
  });

  it("reads apps and features in every environment", async () => {
    const r = await s.call("/api/appsfeatures/all", "vic");
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.results.dev.apps[0].name, "Sales Hub");
    assert.ok(r.json.results.dev.products.some((p: { name: string }) => p.name === "Dynamics 365 Sales"));
  });

  it("sends nothing but GET", () => {
    assert.ok(ms.sent.length > 0);
    assert.deepEqual([...new Set(ms.sent.map((x) => x.method))], ["GET"]);
  });
});
