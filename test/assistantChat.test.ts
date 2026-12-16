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
