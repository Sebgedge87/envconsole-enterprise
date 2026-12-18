import { it } from "node:test";
import assert from "node:assert/strict";
import { CORE_MODULES } from "../apps/modules.js";
import { capacityQuotas, journeyQuotas, levelOf, licenceQuotas, throttleQuotas } from "../modules/dataverse/quotas/index.js";
import { readCalls, recordCalls } from "../platform/connect/meter.js";
import { MemoryBackend, OrgStore } from "../platform/storage/store.js";
import { systemContext } from "../platform/tenancy/context.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

it("rates a share used: amber from 80%, red from 95%", () => {
  assert.deepEqual([undefined, 0, 79.9, 80, 94.9, 95, 140].map(levelOf), ["ok", "ok", "ok", "amber", "amber", "red", "red"]);
});

it("turns tenant capacity into limits: storage in GB, other capacity in units", () => {
  const q = capacityQuotas([
    { capacityType: "Database", capacityUnits: "MB", totalCapacity: 102400, consumption: { actual: 51200 } },
    { capacityType: "Log", capacityUnits: "MB", totalCapacity: 2048, consumption: { rated: 2048 } },
    { capacityType: "PowerAutomatePerProcess", capacityUnits: "Unit", totalCapacity: 5, consumption: { actual: 4 } },
    { capacityType: "File" }
  ]);
  assert.deepEqual(q.map((x) => [x.id, x.area, x.used, x.limit, x.unit, x.pct, x.level]), [
    ["capacity:database", "Dataverse storage", 50, 100, "GB", 50, "ok"],
    ["capacity:log", "Dataverse storage", 2, 2, "GB", 100, "red"],
    ["capacity:powerautomateperprocess", "Power Platform capacity", 4, 5, "units", 80, "amber"]
  ]);
  assert.equal(q[2]!.name, "Power Automate Per Process");
});

it("rates licences by what's spare: over-assigned is red, none spare is amber", () => {
  const sku = (code: string, enabled: number, consumed: number, appliesTo = "User") => ({ skuPartNumber: code, prepaidUnits: { enabled }, consumedUnits: consumed, appliesTo });
  const q = licenceQuotas([sku("SALES", 10, 12), sku("SERVICE", 10, 10), sku("APPS", 100, 96), sku("FLOW", 10, 5), sku("FREE", 0, 3), sku("DEVICE", 5, 5, "Company")]);
  assert.deepEqual(q.map((x) => [x.name, x.level]), [["SALES", "red"], ["SERVICE", "amber"], ["APPS", "amber"], ["FLOW", "ok"]]);
});

it("takes marketing quotas from the last journeys check", () => {
  const q = journeyQuotas({ at: "2026-12-18T00:00:00Z", environments: [{ envId: "prod", env: "PROD", installed: true, findings: [], parts: [{ id: "quota", label: "Quotas", total: 2, byStatus: {}, rows: [{ id: "1", name: "Emails", status: "Active", used: 96, limit: 100 }, { id: "2", name: "No limit", status: "Active", used: 5 }] }] }] });
  assert.deepEqual(q.map((x) => [x.name, x.level]), [["PROD: Emails", "red"]]);
  assert.deepEqual(journeyQuotas(undefined), []);
});

it("counts 429 answers per host through the call meter", async () => {
  const sys = systemContext("org-a", undefined, "test");
  const store = new OrgStore(new MemoryBackend(), sys);
  const hub = { calls: () => new Map([["a.example.com GET x", 3]]), throttles: () => new Map([["a.example.com GET x", 2]]) };
  await recordCalls(store, "acme", { module: "m", key: "m/x" }, [hub]);
  await recordCalls(store, "acme", { module: "m", key: "m/x" }, [hub]);
  const days = await readCalls(store, "acme", 7);
  assert.deepEqual(days[0]!.functions["m/x"]!.throttled, { "a.example.com": 4 });
  assert.deepEqual(throttleQuotas(days).map((x) => [x.name, x.used, x.level, x.limit]), [["a.example.com", 4, "amber", undefined]]);
});

it("checks every limit with GET requests only, keeps it with a trend and passes red and amber to Alerts", async (t) => {
  const ms = fakeMicrosoft([
    ["GET", /licensing\/tenantCapacity/, 200, { tenantCapacities: [{ capacityType: "Database", capacityUnits: "GB", totalCapacity: 10, consumption: { actual: 9.6 } }] }],
    ["GET", /subscribedSkus/, 403, { error: { message: "Insufficient privileges" } }]
  ]);
  const s = await moduleServer(CORE_MODULES, ms);
  t.after(s.close);
  assert.equal((await s.call("/api/quotas/check", "vic", { method: "POST" })).status, 403);
  const r = await s.call("/api/quotas/check", "con", { method: "POST" });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(r.json.check.quotas.map((q: { id: string; level: string }) => [q.id, q.level]), [["capacity:database", "red"]]);
  assert.equal(r.json.check.errors[0].source, "Licences");
  assert.ok(ms.sent.every((x) => x.method === "GET"));
  assert.ok(!ms.sent.some((x) => /businesscentral/.test(x.url)), "no Business Central without the add-on");
  const kept = await s.call("/api/quotas/latest", "vic");
  assert.equal(kept.json.trend["capacity:database"][0].pct, 96);
  assert.equal(kept.json.canCheck, false);
  const alerts = await s.call("/api/alerts/list", "vic");
  assert.ok(alerts.json.check.alerts.some((a: { route: string; severity: string }) => a.route === "#/quotas" && a.severity === "critical"));
});
