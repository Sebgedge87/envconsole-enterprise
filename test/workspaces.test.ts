import assert from "node:assert/strict";
import { it } from "node:test";
import { CORE_MODULES } from "../apps/modules.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

it("gates workspace reads, admin controls and MCP by client and permission", async () => {
  const ms = fakeMicrosoft([
    ["GET", /solutions\?/, 200, { value: [] }],
    ["GET", /applications\/BusinessCentral\/environments/, 200, { value: [{ name: "Demo", applicationVersion: "25.2" }] }],
    ["GET", /sites\?search/, 200, { value: [{ displayName: "Team", webUrl: "https://example.sharepoint.com/sites/team/" },
      { displayName: "Personal", webUrl: "https://example-my.sharepoint.com/personal/demo" }] }]
  ]);
  const s = await moduleServer(CORE_MODULES, ms);
  try {
    const menu = async (who: string) => (await s.call("/api/me", who)).json;
    const before = await menu("vic");
    assert.equal(before.clients[0].tenantId,undefined);
    assert.equal((await menu("alex")).clients[0].tenantId,"11111111-1111-1111-1111-111111111111");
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
    const query = (name:string,args={})=>s.call("/api/assistant/query","vic",{method:"POST",body:{name,arguments:args}});
    const tools = async()=> (await s.call("/api/assistant/tools","vic")).json.map((t:{name:string})=>t.name);
    assert.ok((await tools()).includes("health_summary"));
    const env=JSON.parse((await query("list_environments")).json.text).environments[0].name;
    for (const [name,args] of Object.entries({
      health_summary:{env},health_findings:{env},release_wave:{env},weekly_digest:{},message_center:{},
      expiring:{},changes:{env,from:"2025-01-01",to:"2025-01-02"},page_performance:{name:env},
      improvements:{from:"2025-01",to:"2025-02"}
    })) assert.equal((await query(name,args)).status,200,name);
    if ((await tools()).includes("monthly_audit"))
      assert.match((await query("monthly_audit",{env,month:"2025-04"})).json.text,/2025-04/);
    assert.equal((await query("health_summary",{env:"other.invalid"})).status,400);
    assert.equal((await query("health_summary",{env,client:"other"})).status,400);
    const names=async()=> (await rpc("tools/list")).json.result.tools.map((t:{name:string})=>t.name);
    assert.deepEqual(await names(),["client_overview",...await tools()]);
    assert.equal((await names()).length,13);
    assert.match((await rpc("tools/call",{name:"list_environments"})).json.result.content[0].text,/acme-dev/);
    await enable(["health","business-central"]);
    assert.ok(!(await tools()).includes("health_summary"));
    assert.equal((await query("health_summary",{env})).status,400);
    assert.equal((await query("page_performance",{source:"bc",name:"example"})).status,400);
    assert.equal(ms.sent.length,sent);
    assert.ok(!(await names()).includes("health_summary"));
    assert.equal((await rpc("tools/call",{name:"health_summary",arguments:{env}})).json.error.code,-32602);
    const compare=(b:string)=>rpc("tools/call",{name:"compare_environments",arguments:{a:"dev",b,sections:["solutions"]}});
    assert.equal((await compare("foreign")).json.error.code,-32602);
    assert.equal(ms.sent.length,sent);
    assert.match((await compare("prod")).json.result.content[0].text,/solutions/);
    assert.ok(ms.sent.length>=sent+2);
    await enable(["assistant"]);
    assert.equal((await rpc("tools/list")).status, 403);
    assert.ok(ms.sent.every(r => r.method === "GET"));
  } finally {
    s.close();
  }
});
