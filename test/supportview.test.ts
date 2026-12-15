/**
 * Support view through the bridge: discovery reads the environment with GET only and keeps the
 * snapshot in the console; the second snapshot shows what changed; the approved list flags the rest
 * and is kept for client admins; reports download as Excel and zip; the daily job runs.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { SUPPORTVIEW_HANDLERS, SUPPORTVIEW_JOBS, SUPPORTVIEW_MANIFEST } from "../modules/dataverse/supportview/index.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

const sol = (name: string, version: string, publisher = "example") => ({ solutionid: `${name.toLowerCase()}-id`, uniquename: name, friendlyname: name, version, ismanaged: true, installedon: "2026-12-01T10:00:00Z", publisherid: { uniquename: publisher, friendlyname: publisher === "example" ? "Example" : "Partner", customizationprefix: "ex" } });

describe("support view (original code through the bridge)", () => {
  const solutions = { value: [sol("ExampleSales", "1.0.0.0"), sol("PartnerTools", "3.1.0.0", "partner")] };
  const ms = fakeMicrosoft([
    ["GET", /acme\.crm11.*solutions\?\$select=solutionid,uniquename/, 200, solutions],
    ["GET", /./, 200, { value: [] }]
  ] as any);
  let s: Awaited<ReturnType<typeof moduleServer>>;
  before(async () => {
    s = await moduleServer([{ manifest: SUPPORTVIEW_MANIFEST, handlers: SUPPORTVIEW_HANDLERS, jobs: SUPPORTVIEW_JOBS }], ms);
  });
  after(() => s.close());

  it("discovers with GET only, and the second snapshot shows what changed", async () => {
    const empty = await s.call("/api/supportview/state?env=prod", "vic");
    assert.equal(empty.status, 200, JSON.stringify(empty.json));
    assert.equal(empty.json.latest, null);
    const first = await s.call("/api/supportview/discover", "con", { method: "POST", body: { environment: "prod" } });
    assert.equal(first.status, 200, JSON.stringify(first.json));
    assert.equal(first.json.counts.solutions, 2);
    assert.equal(first.json.previousAt, undefined);
    solutions.value[0] = sol("ExampleSales", "1.1.0.0");
    const second = await s.call("/api/supportview/discover", "con", { method: "POST", body: { environment: "prod" } });
    assert.ok(second.json.changes.some((c: { area: string; name: string }) => c.area === "Solution" && /ExampleSales/.test(c.name)), JSON.stringify(second.json.changes));
    const state = await s.call("/api/supportview/state?env=prod", "vic");
    assert.equal(state.json.snapshots.length, 2);
    assert.equal(state.json.canApprove, false);
    assert.deepEqual([...new Set(ms.sent.map((x) => x.method))], ["GET"]);
  });

  it("flags solutions not on the approved list, and only a client admin can change the list", async () => {
    const before = await s.call("/api/supportview/state?env=prod", "con");
    assert.equal(before.json.latest.flags.length, 0, "nothing is flagged with no rules");
    assert.equal((await s.call("/api/supportview/approved?env=prod", "con", { method: "PUT", body: { solutions: [], publishers: ["example"] } })).status, 403);
    const saved = await s.call("/api/supportview/approved?env=prod", "alex", { method: "PUT", body: { solutions: [], publishers: ["example"], baselineId: "latest" } });
    assert.equal(saved.status, 200, JSON.stringify(saved.json));
    assert.ok(saved.json.baselineId);
    const after = await s.call("/api/supportview/state?env=prod", "alex");
    assert.equal(after.json.canApprove, true);
    assert.ok(after.json.latest.flags.some((f: { name: string }) => /PartnerTools/.test(f.name)), JSON.stringify(after.json.latest.flags));
    assert.ok(!after.json.latest.flags.some((f: { name: string; rule: string }) => /ExampleSales/.test(f.name) && /approved/i.test(f.rule)));
    assert.equal((await s.call("/api/supportview/approved?env=prod", "alex", { method: "PUT", body: { solutions: "all" } })).status, 400);
    assert.equal((await s.call("/api/supportview/approved?env=prod", "alex", { method: "PUT", body: { solutions: [], publishers: [], baselineId: "nope" } })).status, 400);
  });

  it("downloads reports as Excel and zip, and refuses a bad period or range", async () => {
    const x = await s.call("/api/supportview/report?env=prod&period=week", "vic");
    assert.equal(x.status, 200);
    assert.equal(x.bytes.subarray(0, 2).toString(), "PK");
    const z = await s.call("/api/supportview/report?env=prod&period=month&format=zip", "vic");
    assert.equal(z.status, 200);
    assert.equal(z.bytes.subarray(0, 2).toString(), "PK");
    assert.equal((await s.call("/api/supportview/report?env=prod&period=year", "vic")).status, 400);
    assert.equal((await s.call("/api/supportview/report?env=prod&period=custom&range=nonsense", "vic")).status, 400);
    assert.equal((await s.call("/api/supportview/report?env=dev&period=day", "vic")).status, 404);
  });

  it("lets a viewer read but not discover, and refuses bad days", async () => {
    assert.equal((await s.call("/api/supportview/discover", "vic", { method: "POST", body: { environment: "prod" } })).status, 403);
    assert.equal((await s.call("/api/supportview/discover", "con", { method: "POST", body: { environment: "prod", days: 90 } })).status, 400);
  });

  it("the daily job takes a snapshot of each environment", async () => {
    const run = await s.call("/api/admin/schedules/run", "alex", { method: "POST", body: { key: "supportview/supportview.daily" } });
    assert.equal(run.status, 200, JSON.stringify(run.json));
    assert.equal(run.json.ok, true, JSON.stringify(run.json));
    assert.match(run.json.summary, /PROD: \d+ components/);
    assert.equal((await s.call("/api/supportview/state?env=dev", "vic")).json.snapshots.length, 1);
  });
});
