import assert from "node:assert/strict";
import { it } from "node:test";
import { ASSISTANT_HANDLERS, ASSISTANT_MANIFEST } from "../modules/shared/assistant/index.js";
import { point } from "../modules/dataverse/health/value.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

it("configures an AI provider without leaking keys and answers chat questions via permission-filtered tools", async (t) => {
  let turn = 0;
  const aiCalls: { url: string; body: unknown }[] = [];
  const fakeAiFetch = (async (url: string, init?: { body?: string }) => {
    const body = init?.body ? JSON.parse(init.body) : {};
    aiCalls.push({ url, body });
    turn++;
    if (turn === 1) {
      return new Response(JSON.stringify({
        choices: [{
          message: {
            role: "assistant",
            content: null,
            tool_calls: [{ id: "call_1", type: "function", function: { name: "client_overview", arguments: "{}" } }]
          }
        }]
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({
      choices: [{ message: { role: "assistant", content: "All readings checked for Example Manufacturing." } }]
    }), { status: 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;

  const ms = fakeMicrosoft([]);
  const s = await moduleServer([{ manifest: ASSISTANT_MANIFEST, handlers: ASSISTANT_HANDLERS(point, { fetchImpl: fakeAiFetch }) }], ms);
  t.after(s.close);
  await s.call("/api/admin/entitlement", "alex", { method: "PUT", body: { addOns: ["assistant-mcp"], modulesOff: [] } });

  // Viewer sees unconfigured status and cannot change provider config.
  const c0 = await s.call("/api/assistant/config", "vic");
  assert.equal(c0.status, 200);
  assert.equal(c0.json.configured, false);
  assert.equal(c0.json.canManage, false);
  assert.equal((await s.call("/api/assistant/config", "vic", { method: "PUT", body: { settings: { provider: "openai", model: "gpt-4o", auth: "key" }, key: "sk-test" } })).status, 403);

  // Admin configures OpenAI with an API key; GET never returns the secret key.
  const saved = await s.call("/api/assistant/config", "alex", {
    method: "PUT",
    body: { settings: { provider: "openai", baseUrl: "https://api.openai.com/v1", model: "gpt-4o", auth: "key" }, key: "sk-secret-key" }
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.json.configured, true);
  assert.equal(saved.json.keySaved, true);
  const c1 = await s.call("/api/assistant/config", "vic");
  assert.ok(!JSON.stringify(c1.json).includes("sk-secret-key"));

  // Chat runs a tool call through Enterprise's client-scoped read tools and returns the model's answer.
  const chat = await s.call("/api/assistant/chat", "vic", { method: "POST", body: { question: "What needs attention?" } });
  assert.equal(chat.status, 200, JSON.stringify(chat.json));
  assert.equal(chat.json.answer, "All readings checked for Example Manufacturing.");
  assert.equal(chat.json.steps.length, 1);
  assert.equal(chat.json.steps[0].tool, "client_overview");
  assert.equal(chat.json.steps[0].ok, true);
  assert.equal(aiCalls.length, 2);
  assert.equal(ms.sent.length, 0);
});

it("exposes Enterprise read-only tools in Assistant and MCP and enforces module entitlements and client scope", async (t) => {
  const ms = fakeMicrosoft([]);
  const s = await moduleServer([{ manifest: ASSISTANT_MANIFEST, handlers: ASSISTANT_HANDLERS(point) }], ms);
  t.after(s.close);
  await s.call("/api/admin/entitlement", "alex", { method: "PUT", body: { addOns: ["assistant-mcp"], modulesOff: [] } });

  // Seed client-scoped records for acme and a second unrelated client.
  await s.store.putRecord("client/acme/alerts/external", "synapse-link-dev", [
    { id: "a1", env: "DEV", severity: "critical", category: "Dataverse · Synapse Link", title: "Failed sync", detail: "contact failed", at: "2026-12-16T10:00:00Z" },
    { id: "a2", env: "DEV", severity: "warning", category: "Dataverse · Synapse Link", title: "Stale sync", detail: "incident stale", at: "2026-12-16T10:00:00Z" }
  ]);
  await s.store.putRecord("client/other/alerts/external", "other-1", [
    { id: "o1", env: "OTHER", severity: "critical", category: "Other", title: "Secret other client alert", detail: "", at: "2026-12-16T10:00:00Z" }
  ]);
  await s.store.putRecord("client/acme/vulnerabilities/disclosures", "disc-1", {
    id: "disc-1", cve: "CVE-2026-1001", title: "Authorised item", severity: "Critical", status: "investigating", authorisedBy: "Sam Example"
  });
  await s.store.putRecord("client/acme/capacity/dev", "2026-12-16", { date: "2026-12-16", databaseMb: 512, fileMb: 64, logMb: 12 });
  await s.store.putRecord("client/acme/risks", "r1", { id: "r1", title: "Legacy workflow", status: "open" });

  const rpc = (method: string, params = {}) =>
    s.call("/api/assistant/mcp", "vic", { method: "POST", body: { jsonrpc: "2.0", id: 1, method, params } });

  const listed = (await rpc("tools/list")).json.result.tools.map((x: { name: string }) => x.name);
  for (const name of ["client_alerts", "security_advisories", "capacity_summary", "risk_register"]) {
    assert.ok(listed.includes(name), `expected ${name} in tools/list`);
  }

  // Call client_alerts filtered by critical — sees acme only, never other client.
  const alertsRes = await rpc("tools/call", { name: "client_alerts", arguments: { severity: "critical" } });
  const alertsText = alertsRes.json.result.content[0].text;
  assert.match(alertsText, /Failed sync/);
  assert.doesNotMatch(alertsText, /Stale sync/);
  assert.doesNotMatch(alertsText, /Secret other client alert/);

  // Call security_advisories, capacity_summary, risk_register via MCP.
  assert.match((await rpc("tools/call", { name: "security_advisories", arguments: {} })).json.result.content[0].text, /CVE-2026-1001/);
  assert.match((await rpc("tools/call", { name: "capacity_summary", arguments: {} })).json.result.content[0].text, /512/);
  assert.match((await rpc("tools/call", { name: "risk_register", arguments: {} })).json.result.content[0].text, /Legacy workflow/);

  // Turning off vulnerabilities module removes security_advisories from both tools/list and tools/call.
  await s.call("/api/admin/entitlement", "alex", { method: "PUT", body: { addOns: ["assistant-mcp"], modulesOff: ["vulnerabilities"] } });
  const afterOff = (await rpc("tools/list")).json.result.tools.map((x: { name: string }) => x.name);
  assert.ok(!afterOff.includes("security_advisories"));
  assert.equal((await rpc("tools/call", { name: "security_advisories", arguments: {} })).json.error.code, -32602);
  assert.equal(ms.sent.length, 0);
});

