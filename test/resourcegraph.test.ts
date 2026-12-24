/**
 * Azure Resource Graph: one query across a client's subscriptions, sent by POST to the one fixed
 * query address and paged; the inventory uses it and falls back to Resource Manager when it's refused.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { RESOURCE_GRAPH_URL, resourceGraph } from "../connectors/azure/index.js";
import { AZURE_HANDLERS, AZURE_MANIFEST } from "../modules/azure/index.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

const A = "12345678-1234-1234-1234-123456789012";
const B = "abcdef12-1234-1234-1234-123456789012";
const res = (sub: string, name: string, type = "Microsoft.Web/sites") => ({ id: `/subscriptions/${sub}/resourceGroups/rg-${name}/providers/${type}/${name}`, name, type, location: "uksouth", resourceGroup: `rg-${name}`, subscriptionId: sub });

describe("Azure Resource Graph", () => {
  it("queries every subscription at once, pages with the skip token, and posts only to the query address", async () => {
    const ms = fakeMicrosoft([]);
    let page = 0;
    const f = (async (url: string, init: { method: string; body?: string }) => {
      ms.sent.push({ method: init.method, url, ...(init.body ? { body: JSON.parse(init.body) } : {}) });
      page++;
      return Response.json(page === 1 ? { data: [res(A, "one")], $skipToken: "next" } : { data: [res(B, "two")] });
    }) as never;
    const rows = await resourceGraph<{ name: string }>("Resources | project name", [A, B.toUpperCase()], { tokens: { token: async () => "t" }, fetch: f });
    assert.deepEqual(rows.map((r) => r.name), ["one", "two"]);
    assert.ok(ms.sent.every((s) => s.method === "POST" && s.url === RESOURCE_GRAPH_URL));
    const body = ms.sent[1]!.body as { subscriptions: string[]; options: { $skipToken?: string } };
    assert.deepEqual(body.subscriptions, [A, B], "lower-cased, no repeats");
    assert.equal(body.options.$skipToken, "next");
    await assert.rejects(resourceGraph("Resources", ["not-a-sub"], { tokens: { token: async () => "t" }, fetch: f }), /valid subscription/);
  });

  it("lists every subscription's resources for the client, and the inventory falls back to Resource Manager", async () => {
    const ms = fakeMicrosoft([
      ["POST", /ResourceGraph\/resources\?api-version=/, 200, { data: [res(A, "app"), res(B, "bus", "Microsoft.ServiceBus/namespaces"), res(B, "func")] }],
      ["GET", /\/resources\?api-version=2021-04-01/, 200, { value: [res(A, "from-arm")] }]
    ]);
    const s = await moduleServer([{ manifest: AZURE_MANIFEST, handlers: AZURE_HANDLERS }], ms);
    try {
      for (const [id, address] of [["cloud-a", A], ["cloud-b", B]]) await s.call("/api/admin/environments", "alex", { method: "POST", body: { kind: "azure", id, name: id.toUpperCase(), address, production: false } });
      const estate = await s.call("/api/azure/estate", "vic");
      assert.equal(estate.status, 200, JSON.stringify(estate.json));
      assert.equal(estate.json.count, 3);
      assert.deepEqual(estate.json.bySubscription, [{ name: "CLOUD-B", count: 2 }, { name: "CLOUD-A", count: 1 }]);
      assert.equal(estate.json.byType[0].name, "Microsoft.Web/sites");
      const inv = (await s.call("/api/azure/inventory?env=cloud-a", "vic")).json;
      assert.equal(inv.count, 3, "the Resource Graph answer, for this subscription");
      assert.equal(ms.sent.filter((x) => x.method === "GET").length, 0, "no per-subscription read when Resource Graph answers");
    } finally { s.close(); }

    const refused = fakeMicrosoft([
      ["POST", /ResourceGraph/, 403, { error: { message: "no" } }],
      ["GET", /\/resources\?api-version=2021-04-01/, 200, { value: [res(A, "from-arm")] }]
    ]);
    const s2 = await moduleServer([{ manifest: AZURE_MANIFEST, handlers: AZURE_HANDLERS }], refused);
    try {
      await s2.call("/api/admin/environments", "alex", { method: "POST", body: { kind: "azure", id: "cloud-a", name: "A", address: A, production: false } });
      const inv = (await s2.call("/api/azure/inventory?env=cloud-a", "vic")).json;
      assert.deepEqual(inv.resources.map((r: { name: string }) => r.name), ["from-arm"]);
      assert.equal((await s2.call("/api/azure/estate", "vic")).status, 502);
      assert.ok(refused.sent.every((x) => x.method === "GET" || x.url.startsWith("https://management.azure.com/providers/Microsoft.ResourceGraph/resources?")));
    } finally { s2.close(); }
  });
});
