import assert from "node:assert/strict";
import { it } from "node:test";
import { CORE_MODULES } from "../apps/modules.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

it("gates workspace reads, admin controls and MCP by client and permission", async () => {
  const ms = fakeMicrosoft([
    ["GET", /applications\/BusinessCentral\/environments/, 200, { value: [{ name: "Demo", applicationVersion: "25.2" }] }],
    ["GET", /sites\?search/, 200, { value: [{ displayName: "Team", webUrl: "https://example.sharepoint.com/sites/team/" },
      { displayName: "Personal", webUrl: "https://example-my.sharepoint.com/personal/demo" }] }]
  ]);
  const s = await moduleServer(CORE_MODULES, ms);
  try {
    const menu = async (who: string) => (await s.call("/api/me", who)).json;
    const before = await menu("vic");
    assert.equal(before.isAdmin, false);
    assert.equal((await menu("alex")).isAdmin, true);
    assert.equal(before.menu.find((p: { route: string }) => p.route === "#/capacity").group, "Tenant");
    const paths = ["/api/business-central/environments", "/api/sharepoint/sites", "/api/assistant/readings"];
    for (const path of paths) assert.equal((await s.call(path, "vic")).status, 403);
    assert.equal(ms.sent.length, 0);
    const enable = (modulesOff: string[]) => s.call("/api/admin/entitlement", "alex", { method: "PUT",
      body: { addOns: ["sharepoint", "business-central", "assistant-mcp"], modulesOff } });
    assert.equal((await enable([])).status, 200);
    const routes = (await menu("vic")).menu.map((p: { route: string }) => p.route);
    for (const route of ["#/bc", "#/sharepoint", "#/assistant", "#/mcp"]) assert.ok(routes.includes(route));
    assert.equal((await s.call(paths[0]!, "vic")).json[0].version, "25.2");
    assert.equal((await s.call(paths[1]!, "vic")).json.length, 1);
    const sent = ms.sent.length;
    const rpc = (method: string, params = {}) => s.call("/api/assistant/mcp", "vic", { method: "POST",
      body: { jsonrpc: "2.0", id: 1, method, params } });
    assert.equal((await rpc("tools/list")).json.result.tools[0].name, "client_overview");
    assert.equal((await rpc("tools/call", { name: "client_overview", arguments: { client: "other" } })).json.error.code, -32602);
    assert.equal((await rpc("tools/call", { name: "client_overview" })).json.result.content[0].type, "text");
    assert.equal(ms.sent.length, sent);
    await enable(["assistant"]);
    assert.equal((await rpc("tools/list")).status, 403);
    assert.ok(ms.sent.every(r => r.method === "GET"));
  } finally {
    s.close();
  }
});
