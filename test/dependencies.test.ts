/**
 * Dependency impact through the bridge: what a solution needs, what stops it being removed and what
 * uses one component, read with GET only through Dataverse's dependency functions; bad input refused.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { DEPENDENCIES_HANDLERS, DEPENDENCIES_MANIFEST } from "../modules/dataverse/dependencies/index.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

const SALES = "aaaaaaaa-0000-0000-0000-000000000001";
const CORE = "cccccccc-0000-0000-0000-000000000001";
const OTHER = "dddddddd-0000-0000-0000-000000000001";
const FORM = "11111111-1111-1111-1111-111111111111";
const COLUMN = "22222222-2222-2222-2222-222222222222";
const VIEW = "33333333-3333-3333-3333-333333333333";
const pub = { uniquename: "example", friendlyname: "Example", customizationprefix: "ex" };
const row = (dep: string, depType: number, depBase: string, req: string, reqType: number, reqBase: string) => ({
  dependentcomponentobjectid: dep, dependentcomponenttype: depType, _dependentcomponentbasesolutionid_value: depBase,
  requiredcomponentobjectid: req, requiredcomponenttype: reqType, _requiredcomponentbasesolutionid_value: reqBase
});

describe("dependency impact (original code through the bridge)", () => {
  const ms = fakeMicrosoft([
    ["GET", /solutions\?\$select=solutionid,version,ismanaged&\$filter=uniquename eq 'ExampleSales'/, 200, { value: [{ solutionid: SALES, version: "1.2.0.0", ismanaged: true }] }],
    ["GET", /solutions\?\$select=solutionid,version,ismanaged/, 200, { value: [] }],
    ["GET", /msdyn_solutioncomponentsummaries/, 200, { value: [{ msdyn_objectid: FORM, msdyn_componenttype: 60, msdyn_componenttypename: "Form", msdyn_name: "Account main", msdyn_displayname: "Account main", msdyn_schemaname: "Account main", msdyn_primaryentityname: "account" }] }],
    ["GET", /RetrieveRequiredComponents\(/, 200, { value: [row(FORM, 60, SALES, COLUMN, 2, CORE)] }],
    ["GET", /RetrieveDependentComponents\(/, 200, { value: [row(VIEW, 26, OTHER, FORM, 60, SALES)] }],
    ["GET", /RetrieveDependenciesForUninstall\(/, 200, { value: [row(VIEW, 26, OTHER, FORM, 60, SALES)] }],
    ["GET", /solutions\?\$select=solutionid,friendlyname,uniquename/, 200, { value: [
      { solutionid: SALES, friendlyname: "Example Sales", uniquename: "ExampleSales" },
      { solutionid: CORE, friendlyname: "Example Core", uniquename: "ExampleCore" },
      { solutionid: OTHER, friendlyname: "Example Other", uniquename: "ExampleOther" }] }],
    ["GET", /solutions\?/, 200, { value: [
      { solutionid: SALES, uniquename: "ExampleSales", friendlyname: "Example Sales", version: "1.2.0.0", ismanaged: true, publisherid: pub },
      { solutionid: CORE, uniquename: "ExampleCore", friendlyname: "Example Core", version: "3.0.0.0", ismanaged: true, publisherid: pub }] }],
    ["GET", /./, 200, { value: [] }]
  ] as any);
  let s: Awaited<ReturnType<typeof moduleServer>>;
  before(async () => {
    s = await moduleServer([{ manifest: DEPENDENCIES_MANIFEST, handlers: DEPENDENCIES_HANDLERS }], ms);
  });
  after(() => s.close());

  it("lists the environment's solutions", async () => {
    const r = await s.call("/api/dependencies/solutions?env=prod", "vic");
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual(r.json.solutions.map((x: { uniqueName: string }) => x.uniqueName), ["ExampleCore", "ExampleSales"]);
  });

  it("shows what a solution needs and what stops it being removed, with GET only", async () => {
    const r = await s.call("/api/dependencies/solution?env=prod&solution=ExampleSales", "vic");
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.total, 1);
    assert.deepEqual(r.json.needs.map((g: { solution: string; microsoft: boolean }) => `${g.solution}:${g.microsoft}`), ["ExampleCore:false"]);
    assert.equal(r.json.blocksRemoval.length, 1);
    assert.equal(r.json.blocksRemoval[0].dependent.solution, "ExampleOther");
    assert.deepEqual([...new Set(ms.sent.map((x) => x.method))], ["GET"]);
  });

  it("shows what uses one component and what it uses", async () => {
    const r = await s.call(`/api/dependencies/component?env=prod&id=${FORM}&type=60`, "vic");
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.usedBy.length, 1);
    assert.equal(r.json.uses.length, 1);
    assert.equal(r.json.uses[0].required.solution, "ExampleCore");
  });

  it("refuses bad input and a solution that isn't there", async () => {
    assert.equal((await s.call("/api/dependencies/solution?env=prod&solution=bad name", "vic")).status, 400);
    assert.equal((await s.call("/api/dependencies/solution?env=prod&solution=Missing", "vic")).status, 404);
    assert.equal((await s.call("/api/dependencies/component?env=prod&id=nope&type=60", "vic")).status, 400);
    assert.equal((await s.call(`/api/dependencies/component?env=prod&id=${FORM}&type=0`, "vic")).status, 400);
    assert.equal((await s.call("/api/dependencies/solutions", "vic")).status, 400);
  });
});
