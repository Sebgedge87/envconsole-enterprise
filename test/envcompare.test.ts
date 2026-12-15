/**
 * Environment compare through the bridge: the original's compareEnvironments reads both
 * environments with GET only, one section failing doesn't stop the others, and bad input is refused.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { ENVCOMPARE_HANDLERS, ENVCOMPARE_MANIFEST } from "../modules/dataverse/envcompare/index.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

const sol = (name: string, version: string) => ({ solutionid: `${name}-id`, uniquename: name, friendlyname: name, version, ismanaged: true, publisherid: { uniquename: "example", friendlyname: "Example", customizationprefix: "ex" } });

describe("environment compare (original code through the bridge)", () => {
  const ms = fakeMicrosoft([
    ["GET", /acme-dev\.crm11.*solutions\?/, 200, { value: [sol("ExampleSales", "1.1.0.0"), sol("ExampleOnlyDev", "1.0.0.0")] }],
    ["GET", /acme\.crm11.*solutions\?/, 200, { value: [sol("ExampleSales", "1.0.0.0")] }],
    ["GET", /acme-dev\.crm11.*environmentvariabledefinitions/, 500, { error: { message: "DEV variables unavailable" } }],
    ["GET", /./, 200, { value: [] }]
  ] as any);
  let s: Awaited<ReturnType<typeof moduleServer>>;
  before(async () => {
    s = await moduleServer([{ manifest: ENVCOMPARE_MANIFEST, handlers: ENVCOMPARE_HANDLERS }], ms);
  });
  after(() => s.close());

  it("lists the sections", async () => {
    const r = await s.call("/api/envcompare/sections", "vic");
    assert.ok(r.json.sections.some((x: { id: string }) => x.id === "model"));
  });

  it("compares solutions and keeps a failing section to itself, with GET only", async () => {
    const r = await s.call("/api/envcompare/run?a=dev&b=prod&sections=solutions,variables", "vic");
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual([r.json.a, r.json.b], ["DEV", "PROD"]);
    const sols = r.json.sections.find((x: { id: string }) => x.id === "solutions");
    assert.deepEqual(sols.differences.map((d: { kind: string; name: string }) => `${d.kind}:${d.name}`).sort(), ["different:ExampleSales", "onlyA:ExampleOnlyDev"]);
    assert.match(r.json.sections.find((x: { id: string }) => x.id === "variables").error, /unavailable/);
    assert.deepEqual([...new Set(ms.sent.map((x) => x.method))], ["GET"]);
    const csv = await s.call("/api/envcompare/csv?a=dev&b=prod&sections=solutions", "vic");
    assert.match(String(csv.json), /ExampleOnlyDev/);
  });

  it("refuses the same environment twice and an unknown section", async () => {
    assert.equal((await s.call("/api/envcompare/run?a=dev&b=dev", "vic")).status, 400);
    assert.equal((await s.call("/api/envcompare/run?a=dev&b=prod&sections=nonsense", "vic")).status, 400);
  });
});
