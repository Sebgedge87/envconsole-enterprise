/** Alerts centre: the check reads with GETs only and keeps the list; acknowledging and the Teams setting are audited console records. */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { ALERTS_HANDLERS, ALERTS_MANIFEST } from "../modules/dataverse/alerts/index.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

describe("alerts", () => {
  let s: Awaited<ReturnType<typeof moduleServer>>;
  const ms = fakeMicrosoft([
    ["GET", /WhoAmI/, 200, { UserId: "u1" }],
    ["GET", /environmentvariabledefinitions/, 200, { value: [{ schemaname: "new_ApiUrl", displayname: "API", type: 100000000, defaultvalue: null, environmentvariabledefinitionid: "d1", environmentvariablevalues: [] }] }]
  ]);
  before(async () => { s = await moduleServer([{ manifest: ALERTS_MANIFEST, handlers: ALERTS_HANDLERS }], ms); });
  after(() => s.close());

  it("has nothing kept before the first check", async () => {
    const r = await s.call("/api/alerts/list");
    assert.equal(r.status, 200);
    assert.equal(r.json.check, null);
  });

  it("checks with GETs only, keeps the list, and a viewer can't check", async () => {
    assert.equal((await s.call("/api/alerts/check", "vic", { method: "POST", body: {} })).status, 403);
    const r = await s.call("/api/alerts/check", "alex", { method: "POST", body: { hours: 24 } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.ok(ms.sent.length > 0 && ms.sent.every((x) => x.method === "GET"));
    assert.equal(r.json.environments.length, 2);
    const kept = await s.call("/api/alerts/list");
    assert.equal(kept.json.check.alerts.length, r.json.alerts.length);
  });

  it("acknowledges and puts back an alert", async () => {
    await s.call("/api/alerts/ack", "alex", { method: "POST", body: { id: "dev|variable|new_ApiUrl" } });
    assert.equal((await s.call("/api/alerts/list")).json.acks[0].id, "dev|variable|new_ApiUrl");
    await s.call("/api/alerts/ack", "alex", { method: "POST", body: { id: "dev|variable|new_ApiUrl", undo: true } });
    assert.equal((await s.call("/api/alerts/list")).json.acks.length, 0);
  });

  it("only takes a Microsoft webhook address for Teams", async () => {
    assert.equal((await s.call("/api/alerts/settings", "alex", { method: "PUT", body: { webhook: "https://example.com/hook" } })).status, 400);
    const ok = await s.call("/api/alerts/settings", "alex", { method: "PUT", body: { webhook: "https://example.webhook.office.com/webhookb2/x" } });
    assert.equal(ok.json.teams, true);
    assert.equal((await s.call("/api/alerts/list")).json.teams, true);
  });
});
