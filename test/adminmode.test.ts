/** Administration mode: state read with GET; on and off only through the change route; an alert when left on. */
import assert from "node:assert/strict";
import { it } from "node:test";
import { ADMINMODE_HANDLERS, ADMINMODE_JOBS, ADMINMODE_MANIFEST, ADMINMODE_RUNNER, leftOnAlerts, modeBody } from "../modules/dataverse/adminmode/index.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

const DEV = "11111111-0000-4000-8000-000000000001", PROD = "11111111-0000-4000-8000-000000000002";
const list = (prodMode: string) => ({ value: [
  { name: DEV, properties: { linkedEnvironmentMetadata: { instanceUrl: "https://acme-dev.crm11.dynamics.com/", backgroundOperationsState: "Enabled" }, states: { runtime: { id: "Enabled" } } } },
  { name: PROD, properties: { linkedEnvironmentMetadata: { instanceUrl: "https://acme.crm11.dynamics.com/", backgroundOperationsState: "Disabled" }, states: { runtime: { id: prodMode } } } }
] });
const module = { manifest: ADMINMODE_MANIFEST, handlers: ADMINMODE_HANDLERS, jobs: ADMINMODE_JOBS, runners: { "adminmode.": ADMINMODE_RUNNER } };

it("reads each environment's mode, and changes it only through the change route", async () => {
  const ms = fakeMicrosoft([["GET", /scopes\/admin\/environments\?api-version/, 200, list("AdminMode")], ["PATCH", /environments\/[0-9a-f-]+\?api-version/, 202, {}]]);
  const s = await moduleServer([module], ms);
  try {
    const r = await s.call("/api/adminmode/status", "vic");
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const prod = r.json.environments.find((e: { id: string }) => e.id === "prod");
    assert.equal(prod.adminMode, true);
    assert.equal(prod.background, false);
    assert.ok(prod.since);
    assert.equal((await s.call("/api/adminmode/status", "vic", { method: "POST", body: { environment: "dev", on: true } })).status, 403);
    assert.equal((await s.call("/api/adminmode/status", "con", { method: "POST", body: { environment: "dev", on: true } })).status, 400, "turning it on needs a reason");
    const dev = await s.call("/api/adminmode/status", "con", { method: "POST", body: { environment: "dev", on: true, stopBackground: true, reason: "Deploying release 4.2" } });
    assert.equal(dev.json.status, "applied", JSON.stringify(dev.json));
    const patch = ms.sent.find((m) => m.method === "PATCH")!;
    assert.match(patch.url, new RegExp(`environments/${DEV}\\?`));
    assert.deepEqual(patch.body, modeBody({ on: true, stopBackground: true }));
    const prodOn = await s.call("/api/adminmode/status", "con", { method: "POST", body: { environment: "prod", on: true, reason: "Deploying release 4.2" } });
    assert.equal(prodOn.json.status, "approval-needed", "production waits for approval");
    const off = await s.call("/api/adminmode/status", "con", { method: "POST", body: { environment: "prod", on: false, reason: "Release done" } });
    assert.equal(off.json.status, "applied", "turning it off is low risk: no approval");
    assert.deepEqual(ms.sent.filter((m) => m.method === "PATCH").at(-1)!.body, { properties: { states: { runtime: { id: "Enabled" } }, linkedEnvironmentMetadata: { backgroundOperationsState: "Enabled" } } });
  } finally { s.close(); }
});

it("alerts when an environment is left in administration mode", () => {
  const now = new Date("2026-12-24T12:00:00Z");
  const rows = [
    { id: "prod", name: "PROD", production: true, adminMode: true, background: false, since: "2026-12-24T06:00:00Z" },
    { id: "dev", name: "DEV", production: false, adminMode: true, background: true, since: "2026-12-24T10:00:00Z" },
    { id: "uat", name: "UAT", production: false, adminMode: false, background: true }
  ];
  const alerts = leftOnAlerts(rows, now);
  assert.deepEqual(alerts.map((a) => [a.env, a.severity]), [["PROD", "critical"]]);
  assert.match(alerts[0]!.detail, /6 hours, with background operations stopped/);
});
