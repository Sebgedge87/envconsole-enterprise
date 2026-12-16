/**
 * Background jobs: the worked example of running the original console's code (legacy/) through the
 * bridge. The original's listProblemJobs reads system jobs with the client's own connection, with
 * GET only, and a write through the bridge's client is refused before anything is sent.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { JOBS_HANDLERS, JOBS_MANIFEST, JOBS_RUNNER, JOBS_TILES } from "../modules/dataverse/jobs/index.js";
import { legacyClient, legacyEnv } from "../platform/legacy/bridge.js";
import { DATAVERSE } from "../connectors/dataverse/index.js";
import type { ConnectorHub } from "../platform/connect/hub.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

const FAILED = "11111111-0000-0000-0000-000000000001";
const STUCK = "11111111-0000-0000-0000-000000000002";

describe("background jobs (original code through the bridge)", () => {
  const ms = fakeMicrosoft([
    ["GET", /asyncoperations\?/, 200, { value: [
      { asyncoperationid: FAILED, name: "Send welcome email", operationtype: 10, statuscode: 31, statecode: 3, message: "Plug-in failed\nstack", createdon: new Date().toISOString() },
      { asyncoperationid: STUCK, name: "Recalculate totals", operationtype: 1, statuscode: 10, statecode: 1, createdon: "2026-12-13T09:00:00Z" }
    ] }],
    ["PATCH", /./, 200, {}]
  ] as any);
  let s: Awaited<ReturnType<typeof moduleServer>>;
  before(async () => {
    s = await moduleServer([{ manifest: JOBS_MANIFEST, handlers: JOBS_HANDLERS, tiles: JOBS_TILES, runners: { "jobs.": JOBS_RUNNER } }], ms);
  });
  after(() => s.close());

  it("lists the jobs needing attention with GET only, using the original's logic", async () => {
    const r = await s.call("/api/jobs/list?environment=prod&days=7", "vic");
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual(r.json.jobs.map((j: { problem: string }) => j.problem), ["failed", "suspended"]);
    assert.equal(r.json.jobs[0].problemLabel, "Failed");
    assert.match(r.json.jobs[0].link, new RegExp(`etn=asyncoperation&id=${FAILED}$`));
    assert.ok(ms.sent.length > 0);
    const tile = (await s.call("/api/overview/tiles", "vic")).json[0];
    assert.equal(tile.value, 1);
    assert.equal(tile.failures[0].kind, "Workflows");
    assert.doesNotMatch(JSON.stringify(tile), /welcome email|stack/);
    assert.deepEqual([...new Set(ms.sent.map((x) => x.method))], ["GET"]);
  });

  it("refuses a period it doesn't offer", async () => {
    const r = await s.call("/api/jobs/list?environment=prod&days=400", "vic");
    assert.equal(r.status, 400);
  });

  it("downloads the jobs as CSV", async () => {
    const r = await s.call("/api/jobs/csv?environment=prod&days=7", "vic");
    assert.equal(r.status, 200);
    assert.match(String(r.json), /Send welcome email/);
  });

  it("maps an environment for the original code, and only Dataverse ones", () => {
    const env = legacyEnv({ id: "prod", clientId: "c", name: "Example PROD", kind: "dataverse", address: "https://example.crm11.dynamics.com/", production: true });
    assert.deepEqual(env, { name: "Example-PROD", label: "Example PROD", url: "https://example.crm11.dynamics.com", managed: true });
    assert.throws(() => legacyEnv({ id: "bc", clientId: "c", name: "BC", kind: "business-central", address: "Production", production: true }));
  });

  it("refuses a write through the bridge before anything is sent", async () => {
    const sent: string[] = [];
    const hub = { use: () => ({ tokens: { token: async () => "t" }, fetch: async (url: string, init: { method: string }) => (sent.push(`${init.method} ${url}`), new Response("{}")) }) } as unknown as ConnectorHub;
    const client = legacyClient({ id: "prod", clientId: "c", name: "PROD", kind: "dataverse", address: "https://example.crm11.dynamics.com", production: true }, { hub, connector: DATAVERSE });
    await assert.rejects(() => client.update("asyncoperations", FAILED, { statecode: 3 }));
    assert.deepEqual(sent, []);
  });

  it("cancels and resumes background jobs through the change route and approval runner", async () => {
    const before = ms.sent.filter((x) => x.method === "PATCH").length;
    // Viewer cannot cancel or resume; invalid action and missing cancel reason refused.
    assert.equal((await s.call("/api/jobs/action?environment=dev", "vic", { method: "POST", body: { action: "cancel", items: [{ id: STUCK, name: "Recalculate totals" }], reason: "Stuck" } })).status, 403);
    assert.equal((await s.call("/api/jobs/action?environment=dev", "con", { method: "POST", body: { action: "delete", items: [{ id: STUCK, name: "Recalculate totals" }], reason: "Stuck" } })).status, 400);
    assert.equal((await s.call("/api/jobs/action?environment=dev", "con", { method: "POST", body: { action: "cancel", items: [{ id: STUCK, name: "Recalculate totals" }] } })).status, 400);

    // Resume in DEV applies immediately.
    const resumed = await s.call("/api/jobs/action?environment=dev", "con", { method: "POST", body: { action: "resume", items: [{ id: STUCK, name: "Recalculate totals" }] } });
    assert.equal(resumed.status, 200);
    assert.equal(resumed.json.status, "applied");
    assert.equal(resumed.json.results[0].ok, true);
    assert.equal(ms.sent.filter((x) => x.method === "PATCH").length, before + 1);

    // Cancel in PROD waits for approval, then applies once when approved.
    const cancelProd = await s.call("/api/jobs/action?environment=prod", "con", { method: "POST", body: { action: "cancel", items: [{ id: STUCK, name: "Recalculate totals" }], reason: "Job stuck for hours" } });
    assert.equal(cancelProd.status, 200);
    assert.equal(cancelProd.json.status, "approval-needed");
    assert.equal(ms.sent.filter((x) => x.method === "PATCH").length, before + 1);

    const approved = await s.call("/api/admin/approvals/decide", "alex", { method: "POST", body: { id: cancelProd.json.approval.id, approve: true } });
    assert.equal(approved.status, 200);
    assert.equal(approved.json.status, "applied");
    assert.equal(approved.json.parts[0].results[0].ok, true);
    assert.equal(ms.sent.filter((x) => x.method === "PATCH").length, before + 2);
  });
});
