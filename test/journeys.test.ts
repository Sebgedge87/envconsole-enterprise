import { it } from "node:test";
import assert from "node:assert/strict";
import { CORE_MODULES } from "../apps/modules.js";
import { evaluate, pickTables, toRow, type PartResult } from "../modules/dataverse/journeys/index.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

const FV = "@OData.Community.Display.V1.FormattedValue";
const NOW = new Date("2026-12-18T12:00:00Z");
const part = (id: PartResult["id"], rows: PartResult["rows"], total = rows.length): PartResult => ({ id, label: id, total, byStatus: {}, rows });

it("picks the first marketing table present for each part, and matches quota tables by name", () => {
  const t = (n: string) => ({ LogicalName: n, EntitySetName: n + "s", PrimaryIdAttribute: n + "id", PrimaryNameAttribute: "msdynmkt_name" });
  const found = pickTables([t("account"), t("msdynmkt_journey"), t("msdynmkt_textmessage"), t("msdynmkt_compliancesettings2"), t("msdynmkt_monthlyquotausage"), { LogicalName: "msdynmkt_email" }]);
  assert.equal(found.get("journey")?.LogicalName, "msdynmkt_journey");
  assert.equal(found.get("text")?.LogicalName, "msdynmkt_textmessage");
  assert.equal(found.get("compliance")?.LogicalName, "msdynmkt_compliancesettings2");
  assert.equal(found.get("quota")?.LogicalName, "msdynmkt_monthlyquotausage");
  assert.equal(found.has("email"), false, "a table without an entity set name can't be read");
  assert.equal(found.has("push"), false);
});

it("reads status labels, dates and quota numbers from a row", () => {
  const r = toRow({ x_id: "1", x_name: "Welcome", [`statuscode${FV}`]: "Live", modifiedon: "2026-12-01T00:00:00Z", msdynmkt_enddatetime: "2026-12-20T00:00:00Z", msdynmkt_used: 5, msdynmkt_limit: 10 },
    { LogicalName: "x", PrimaryIdAttribute: "x_id", PrimaryNameAttribute: "x_name" }, ["msdynmkt_enddatetime", "msdynmkt_used", "msdynmkt_limit"]);
  assert.deepEqual(r, { id: "1", name: "Welcome", status: "Live", modified: "2026-12-01T00:00:00Z", end: "2026-12-20T00:00:00Z", used: 5, limit: 10 });
  assert.equal(toRow({}, { LogicalName: "x", PrimaryIdAttribute: "x_id" }, []).status, "Unknown");
});

it("finds errors, journeys ending soon or stopped, unauthenticated domains, quotas near their limit and no compliance profile", () => {
  const f = evaluate([
    part("journey", [
      { id: "1", name: "Broken", status: "Error" },
      { id: "2", name: "Ending", status: "Live", end: "2026-12-21T00:00:00Z" },
      { id: "3", name: "Overdue", status: "Live", end: "2026-12-01T00:00:00Z" },
      { id: "4", name: "Later", status: "Live", end: "2027-03-01T00:00:00Z" },
      { id: "5", name: "Stopped now", status: "Stopped", modified: "2026-12-15T00:00:00Z" },
      { id: "6", name: "Stopped long ago", status: "Stopped", modified: "2026-06-01T00:00:00Z" }
    ]),
    part("segment", [{ id: "7", name: "Failed segment", status: "Failed" }]),
    part("domain", [{ id: "8", name: "news.example.com", status: "Pending" }, { id: "9", name: "mail.example.com", status: "Authenticated" }]),
    part("quota", [{ id: "a", name: "Emails", status: "Active", used: 96, limit: 100 }, { id: "b", name: "Texts", status: "Active", used: 81, limit: 100 }, { id: "c", name: "Push", status: "Active", used: 10, limit: 100 }]),
    part("compliance", []),
    { ...part("email", [{ id: "x", name: "Ignored", status: "Error" }]), missing: true }
  ], NOW);
  const names = f.map((x) => `${x.level}:${x.name}`);
  assert.deepEqual(names.filter((n) => n.startsWith("red")).sort(), ["red:Broken", "red:Emails", "red:Failed segment"]);
  assert.deepEqual(names.filter((n) => n.startsWith("amber")).sort(), ["amber:Compliance profiles", "amber:Ending", "amber:Overdue", "amber:Stopped now", "amber:Texts", "amber:news.example.com"]);
  assert.match(f.find((x) => x.name === "Ending")!.message, /Ends in 3 days/);
  assert.equal(f[0]!.level, "red", "red comes first");
});

it("checks only environments with the journey table, reads only, keeps the result and passes findings to Alerts", async (t) => {
  const tables = { value: [{ LogicalName: "msdynmkt_journey", EntitySetName: "msdynmkt_journeys", PrimaryIdAttribute: "msdynmkt_journeyid", PrimaryNameAttribute: "msdynmkt_journeyname" }] };
  const ms = fakeMicrosoft([
    ["GET", /acme-dev.*EntityDefinitions\?/, 200, { value: [{ LogicalName: "account", EntitySetName: "accounts", PrimaryIdAttribute: "accountid" }] }],
    ["GET", /acme\.crm11.*EntityDefinitions\?/, 200, tables],
    ["GET", /msdynmkt_journey'\)\/Attributes/, 200, { value: [{ LogicalName: "msdynmkt_enddatetime" }] }],
    ["GET", /msdynmkt_journeys\?/, 200, { value: [{ msdynmkt_journeyid: "j1", msdynmkt_journeyname: "Renewals", [`statuscode${FV}`]: "Error", modifiedon: "2026-12-17T00:00:00Z" }] }]
  ]);
  const s = await moduleServer(CORE_MODULES, ms);
  t.after(s.close);
  assert.equal((await s.call("/api/journeys/latest", "vic")).json.check, null);
  assert.equal((await s.call("/api/journeys/check", "vic", { method: "POST" })).status, 403, "a viewer can't run the check");
  const r = await s.call("/api/journeys/check", "con", { method: "POST" });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const [dev, prod] = ["DEV", "PROD"].map((n) => r.json.check.environments.find((e: { env: string }) => e.env === n));
  assert.equal(dev.installed, false);
  assert.equal(prod.installed, true);
  assert.equal(prod.parts.find((p: { id: string }) => p.id === "email").missing, true);
  assert.equal(prod.findings[0].name, "Renewals");
  assert.ok(ms.sent.every((x) => x.method === "GET"));
  const kept = await s.call("/api/journeys/latest", "vic");
  assert.equal(kept.json.check.environments.length, 2);
  assert.equal(kept.json.canCheck, false);
  const alerts = await s.call("/api/alerts/list", "vic");
  assert.ok(alerts.json.check.alerts.some((a: { route: string; severity: string }) => a.route === "#/journeys" && a.severity === "critical"));
});
