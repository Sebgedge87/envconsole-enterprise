/**
 * Solution compare and Deployment readiness through the bridge: the original's compareSolution,
 * diffComponent and deploymentReadiness read with GET only, and bad input is refused.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { READINESS_HANDLERS, READINESS_MANIFEST, SOLUTIONCOMPARE_HANDLERS, SOLUTIONCOMPARE_MANIFEST } from "../modules/dataverse/solutioncompare/index.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

const FORM = "11111111-1111-1111-1111-111111111111";
const VIEW = "22222222-2222-2222-2222-222222222222";
const comp = (id: string, type: number, typeName: string, name: string) => ({ msdyn_objectid: id, msdyn_componenttype: type, msdyn_componenttypename: typeName, msdyn_name: name, msdyn_displayname: name, msdyn_schemaname: name, msdyn_primaryentityname: "account", msdyn_iscustomized: false, msdyn_ismanaged: true });
const sol = (name: string, version: string) => ({ solutionid: `${name}-id`, uniquename: name, friendlyname: name, version, ismanaged: true, publisherid: { uniquename: "example", friendlyname: "Example", customizationprefix: "ex" } });

describe("solution compare and deployment readiness (original code through the bridge)", () => {
  const ms = fakeMicrosoft([
    ["GET", /acme-dev\.crm11.*solutions\?.*select=solutionid,version/, 200, { value: [{ solutionid: "aaaaaaaa-0000-0000-0000-000000000001", version: "1.1.0.0", ismanaged: false }] }],
    ["GET", /acme\.crm11.*solutions\?.*select=solutionid,version/, 200, { value: [{ solutionid: "bbbbbbbb-0000-0000-0000-000000000001", version: "1.0.0.0", ismanaged: true }] }],
    ["GET", /acme-dev\.crm11.*msdyn_solutioncomponentsummaries/, 200, { value: [comp(FORM, 60, "Form", "Account main"), comp(VIEW, 26, "View", "Active accounts")] }],
    ["GET", /acme\.crm11.*msdyn_solutioncomponentsummaries/, 200, { value: [comp(FORM, 60, "Form", "Account main")] }],
    ["GET", /acme-dev\.crm11.*systemforms\(/, 200, { formxml: "<form><tab name=\"one\"/><tab name=\"two\"/></form>" }],
    ["GET", /acme\.crm11.*systemforms\(/, 200, { formxml: "<form><tab name=\"one\"/></form>" }],
    ["GET", /acme-dev\.crm11.*solutions\?/, 200, { value: [sol("ExampleSales", "1.1.0.0")] }],
    ["GET", /acme\.crm11.*connectionreferences/, 200, { value: [{ connectionreferenceid: "c1", connectionreferencelogicalname: "ex_sharepoint", connectionreferencedisplayname: "SharePoint", connectionid: null }] }],
    ["GET", /./, 200, { value: [] }]
  ] as any);
  let s: Awaited<ReturnType<typeof moduleServer>>;
  before(async () => {
    s = await moduleServer([
      { manifest: SOLUTIONCOMPARE_MANIFEST, handlers: SOLUTIONCOMPARE_HANDLERS },
      { manifest: READINESS_MANIFEST, handlers: READINESS_HANDLERS }
    ], ms);
  });
  after(() => s.close());

  it("lists the solutions for the pickers", async () => {
    const r = await s.call("/api/solutioncompare/solutions?a=dev&b=prod", "vic");
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual(r.json.solutions.map((x: { uniqueName: string; microsoft: boolean }) => [x.uniqueName, x.microsoft]), [["ExampleSales", false]]);
  });

  it("compares a solution component by component, and diffs one, with GET only", async () => {
    const r = await s.call("/api/solutioncompare/run?a=dev&b=prod&solution=ExampleSales", "vic");
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual([r.json.a.version, r.json.b.version], ["1.1.0.0", "1.0.0.0"]);
    assert.equal(r.json.counts.different, 1);
    assert.equal(r.json.counts.onlyA, 1);
    const form = r.json.rows.find((x: { type: number }) => x.type === 60);
    assert.equal(form.status, "different");
    const d = await s.call(`/api/solutioncompare/diff?a=dev&b=prod&type=60&id=${FORM}`, "vic");
    assert.equal(d.json.changed, true);
    assert.ok(d.json.lines.some((l: { t: string; text: string }) => l.t === "del" && /two/.test(l.text)));
    const csv = await s.call("/api/solutioncompare/csv?a=dev&b=prod&solution=ExampleSales", "vic");
    assert.match(String(csv.json), /Only in DEV.*Active accounts/);
    assert.deepEqual([...new Set(ms.sent.map((x) => x.method))], ["GET"]);
  });

  it("refuses bad input", async () => {
    assert.equal((await s.call("/api/solutioncompare/run?a=dev&b=dev&solution=ExampleSales", "vic")).status, 400);
    assert.equal((await s.call("/api/solutioncompare/run?a=dev&b=prod&solution=bad'name", "vic")).status, 400);
    assert.equal((await s.call("/api/solutioncompare/diff?a=dev&b=prod&type=60&id=not-an-id", "vic")).status, 400);
    assert.equal((await s.call("/api/readiness/check?env=prod&source=dev", "vic")).status, 400);
    assert.equal((await s.call("/api/readiness/check?env=prod&source=prod&solution=ExampleSales", "vic")).status, 400);
  });

  it("checks deployment readiness, blocked by a connection with nothing behind it", async () => {
    const r = await s.call("/api/readiness/check?env=prod&source=dev&solution=ExampleSales", "vic");
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.status, "blocked");
    assert.ok(r.json.findings.some((f: { category: string; name: string }) => f.category === "connections" && f.name === "ex_sharepoint"));
    assert.equal(r.json.source.solution, "ExampleSales");
    assert.deepEqual([...new Set(ms.sent.map((x) => x.method))], ["GET"]);
  });
});
