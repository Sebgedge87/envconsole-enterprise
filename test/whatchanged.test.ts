/**
 * What changed through the bridge: a day's picture and a snapshot read the environment with GET only,
 * are kept in the console's storage, and the second shows what changed since the first.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { WHATCHANGED_HANDLERS, WHATCHANGED_MANIFEST } from "../modules/dataverse/whatchanged/index.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

const sol = (name: string, version: string) => ({ solutionid: `${name}-id`, uniquename: name, friendlyname: name, version, ismanaged: true, installedon: "2026-12-01T10:00:00Z", publisherid: { uniquename: "example", friendlyname: "Example", customizationprefix: "ex" } });

describe("what changed (original code through the bridge)", () => {
  const solutions = { value: [sol("ExampleSales", "1.0.0.0")] };
  const ms = fakeMicrosoft([
    ["GET", /acme\.crm11.*solutions\?/, 200, solutions],
    ["GET", /./, 200, { value: [] }]
  ] as any);
  let s: Awaited<ReturnType<typeof moduleServer>>;
  before(async () => {
    s = await moduleServer([{ manifest: WHATCHANGED_MANIFEST, handlers: WHATCHANGED_HANDLERS }], ms);
  });
  after(() => s.close());

  it("records today's picture, and a second one shows what changed, with GET only towards Microsoft", async () => {
    const first = await s.call("/api/whatchanged/record", "con", { method: "POST", body: { environment: "prod" } });
    assert.equal(first.status, 200, JSON.stringify(first.json));
    assert.equal(first.json.since, undefined);
    solutions.value.push(sol("ExampleService", "2.0.0.0"));
    const second = await s.call("/api/whatchanged/record", "con", { method: "POST", body: { environment: "prod" } });
    assert.equal(second.status, 200, JSON.stringify(second.json));
    assert.ok(second.json.changes.some((c: { change: string; name: string }) => c.change === "Added" && /ExampleService/.test(c.name)), JSON.stringify(second.json.changes));
    const month = await s.call(`/api/whatchanged/month?env=prod&month=${new Date().toISOString().slice(0, 7)}`, "vic");
    assert.equal(month.json.days.length, 1);
    assert.ok(month.json.summary.counts.total >= 1);
    const xlsx = await s.call(`/api/whatchanged/xlsx?env=prod&month=${new Date().toISOString().slice(0, 7)}`, "vic");
    assert.equal(xlsx.status, 200);
    assert.equal(xlsx.bytes.subarray(0, 2).toString(), "PK");
    assert.deepEqual([...new Set(ms.sent.map((x) => x.method))], ["GET"]);
  });

  it("keeps snapshots as a timeline with what changed at each step", async () => {
    assert.equal((await s.call("/api/whatchanged/snapshot", "con", { method: "POST", body: { environment: "prod" } })).json.first, true);
    solutions.value[0] = sol("ExampleSales", "1.1.0.0");
    const second = await s.call("/api/whatchanged/snapshot", "con", { method: "POST", body: { environment: "prod" } });
    assert.deepEqual(second.json.changes.map((d: { kind: string; name: string }) => `${d.kind}:${d.name}`), ["changed:ExampleSales"]);
    const t = await s.call("/api/whatchanged/snapshots?env=prod", "vic");
    assert.equal(t.json.timeline.length, 2);
    assert.deepEqual([...new Set(ms.sent.map((x) => x.method))], ["GET"]);
  });

  it("lets a viewer read but not record, and refuses a bad month", async () => {
    assert.equal((await s.call("/api/whatchanged/record", "vic", { method: "POST", body: { environment: "prod" } })).status, 403);
    assert.equal((await s.call("/api/whatchanged/month?env=prod&month=2026-13", "vic")).status, 400);
  });
});
