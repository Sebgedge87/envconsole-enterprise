/** Fixes from the review of the read-only modules. */
import assert from "node:assert/strict";
import { it } from "node:test";
import { costByResourceGroup, costQueryUrl } from "../connectors/azure/index.js";
import { guestRows } from "../modules/sharepoint/index.js";

const SUB = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

it("reads every page of a Cost Management query, at the same fixed address", async () => {
  const sent: string[] = [];
  const page = (row: unknown[], next?: string) => ({ properties: { columns: [{ name: "Cost" }, { name: "BillingMonth" }, { name: "ResourceGroupName" }, { name: "ResourceType" }, { name: "Currency" }], rows: [row], nextLink: next ?? null } });
  const f = async (url: string) => {
    sent.push(url);
    const body = sent.length === 1
      ? page([10, "2026-11-01T00:00:00", "rg-a", "microsoft.web/sites", "GBP"], "https://elsewhere.example.com/other?$skiptoken=abc%3D")
      : page([5, "2026-11-01T00:00:00", "rg-b", "microsoft.web/sites", "GBP"]);
    return new Response(JSON.stringify(body), { status: 200 });
  };
  const rows = await costByResourceGroup(SUB, "2026-09-01", "2026-12-24", { tokens: { token: async () => "t" }, fetch: f as never });
  assert.deepEqual(rows.map((r) => r.resourceGroup), ["rg-a", "rg-b"]);
  assert.equal(sent[1], `${costQueryUrl(SUB)}&$skiptoken=abc%3D`, "only the token is taken from nextLink, never its address");
});

it("keeps two guests with the same display name apart", () => {
  const rows = guestRows({
    groups: [{ role: "Visitors", people: [{ name: "Sam Example", email: "sam@partner.example.com", login: "i:0#.f|membership|sam_partner.example.com#ext#@example.onmicrosoft.com", guest: true }] }],
    outside: [{ name: "Sam Example", email: "sam@other.example.com", library: "Documents", path: "Budget.xlsx" }]
  }, new Map([["documents", "drive-1"]]));
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((r) => r.email).sort(), ["sam@other.example.com", "sam@partner.example.com"]);
  assert.equal(rows.find((r) => r.email === "sam@other.example.com")!.driveId, "drive-1");
  assert.equal(rows.find((r) => r.email === "sam@partner.example.com")!.driveId, undefined);
});
