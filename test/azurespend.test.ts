/** Azure cost by resource group (a Cost Management POST read) and the secure score. */
import assert from "node:assert/strict";
import { it } from "node:test";
import { costByResourceGroup, costQueryUrl } from "../connectors/azure/index.js";
import { summarise, window } from "../modules/azure/spend/index.js";

const SUB = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

it("reads cost by POST to the fixed query address only, and maps the columns", async () => {
  const sent: { url: string; method: string; body: string }[] = [];
  const f = async (url: string, init: { method: string; body: string }) => {
    sent.push({ url, method: init.method, body: init.body });
    return new Response(JSON.stringify({ properties: { columns: [{ name: "Cost" }, { name: "BillingMonth" }, { name: "ResourceGroupName" }, { name: "ResourceType" }, { name: "Currency" }], rows: [[12.5, "2026-11-01T00:00:00", "RG-Integration", "microsoft.logic/workflows", "GBP"]] } }), { status: 200 });
  };
  const rows = await costByResourceGroup(SUB, "2026-09-01", "2026-12-24", { tokens: { token: async () => "t" }, fetch: f as never });
  assert.deepEqual(rows, [{ month: "2026-11", resourceGroup: "rg-integration", resourceType: "microsoft.logic/workflows", cost: 12.5, currency: "GBP" }]);
  assert.deepEqual(sent.map((s) => [s.url, s.method]), [[costQueryUrl(SUB), "POST"]]);
  assert.match(sent[0]!.body, /"ResourceGroupName"/);
  await assert.rejects(costByResourceGroup("not-a-sub", "2026-09-01", "2026-12-24", { tokens: { token: async () => "t" }, fetch: f as never }), /valid subscription/);
  await assert.rejects(costByResourceGroup(SUB, "2026-09-01'", "2026-12-24", { tokens: { token: async () => "t" }, fetch: f as never }), /yyyy-mm-dd/);
});

it("works out the window and sums by month and resource group", () => {
  assert.deepEqual(window(new Date("2026-12-24T10:00:00Z"), 3), { from: "2026-09-01", to: "2026-12-24", months: ["2026-09", "2026-10", "2026-11", "2026-12"] });
  const row = (month: string, rg: string, type: string, cost: number) => ({ month, resourceGroup: rg, resourceType: type, cost, currency: "GBP" });
  const s = summarise([
    row("2026-10", "rg-app", "microsoft.web/sites", 100), row("2026-11", "rg-app", "microsoft.web/sites", 150), row("2026-11", "rg-app", "microsoft.storage/storageaccounts", 10),
    row("2026-11", "rg-data", "microsoft.sql/servers", 300), row("2026-12", "rg-data", "microsoft.sql/servers", 90)
  ], ["2026-09", "2026-10", "2026-11", "2026-12"]);
  assert.deepEqual(s.byMonth.map((m) => [m.month, m.total, m.integration]), [["2026-09", 0, 0], ["2026-10", 100, 100], ["2026-11", 460, 150], ["2026-12", 90, 0]]);
  assert.equal(s.lastMonth, "2026-11");
  assert.deepEqual(s.resourceGroups.map((g) => [g.resourceGroup, g.last, g.before, g.change, g.integration]), [["rg-data", 300, 0, null, 0], ["rg-app", 160, 100, 0.6, 150]]);
});
