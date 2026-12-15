import { test } from "node:test";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { checkArgs, handleMcp, MAX_RESULT, MCP_PROTOCOL, MCP_TOOLS, resultText, serveMcp, type McpDeps } from "../src/mcp/server.js";
import { saveMessageCenter, toMessage } from "../src/core/messagecenter.js";
import { saveExpiring } from "../src/core/expiring.js";
import type { Store } from "../src/core/store.js";
import { PROD, DEV } from "./helpers.js";

/** Tests for the read-only MCP server: the protocol, each tool against stand-in data, checks on input and size. */

function memoryStore(): Store {
  const records = new Map<string, Map<string, unknown>>();
  const state = new Map<string, string>();
  return {
    putRecord: async (col: string, id: string, data: unknown) => { if (!records.has(col)) records.set(col, new Map()); records.get(col)!.set(id, structuredClone(data)); },
    getRecord: async <T>(col: string, id: string) => records.get(col)?.get(id) as T | undefined,
    listRecords: async <T>(col: string, limit = 1000) => [...(records.get(col) ?? new Map()).entries()].sort(([a], [b]) => b.localeCompare(a)).slice(0, limit).map(([id, data]) => ({ id, data: data as T })),
    getState: async (k: string) => state.get(k),
    putState: async (k: string, v: string) => { state.set(k, v); }
  } as unknown as Store;
}

async function deps(): Promise<McpDeps> {
  const store = memoryStore();
  const point = (ranAt: string, score: number) => ({ ranAt, overall: "amber", days: 30, partial: false, red: 1, amber: 1, green: 5, score,
    areas: [{ id: "security", name: "Security", rag: "red", red: 1, amber: 0, green: 2, score: 60 }],
    findings: [{ id: "c1", area: "security", title: "Too many System Administrators", rag: "red" }, { id: "c2", area: "processes", title: "Failing flows", rag: "amber" }, { id: "c3", area: "data", title: "Audit is on", rag: "green" }] });
  await store.putRecord("healthtrend|org.crm11.dynamics.com", "1", point("2026-11-01T06:00:00Z", 70));
  await store.putRecord("healthtrend|org.crm11.dynamics.com", "2", point("2026-12-01T06:00:00Z", 74));
  const raw = (id: string, title: string, o = {}) => toMessage({ id, title, services: ["Dynamics 365 Apps"], tags: ["Admin impact"], lastModifiedDateTime: "2026-12-08T00:00:00Z", ...o })!;
  await saveMessageCenter(store, { checkedAt: "2026-12-10T06:00:00Z", messages: [raw("MC1", "Case form update", { actionRequiredByDateTime: "2027-01-10T00:00:00Z" }), raw("MC2", "Business Central change", { services: ["Dynamics 365 Business Central"] })] });
  await saveExpiring(store, { checkedAt: "2026-12-10T06:00:00Z", errors: [], items: [
    { key: "a", kind: "App secret", name: "Integration", owner: "Example app", date: "2026-12-20", days: 10, status: "soon", usedBy: ["PROD"], fix: { label: "Certificates & secrets", url: "https://portal.azure.com/" } },
    { key: "b", kind: "App secret", name: "Later", owner: "Example app", date: "2027-09-01", days: 265, status: "later", usedBy: [], fix: { label: "x", url: "https://portal.azure.com/" } }] } as never);
  return { config: { environments: [PROD, DEV] } as never, store, now: () => new Date("2026-12-10T08:00:00Z") };
}

const call = async (d: McpDeps, name: string, args: unknown = {}) => {
  const r = (await handleMcp({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args as Record<string, unknown> } }, d)) as { result?: { content: { text: string }[]; isError: boolean }; error?: { code: number; message: string } };
  return r;
};
const json = (r: Awaited<ReturnType<typeof call>>) => JSON.parse(r.result!.content[0]!.text);

test("the protocol: initialize, tools/list (every tool read only), ping, notifications get no answer, unknown methods fail", async () => {
  const d = await deps();
  const init = (await handleMcp({ jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: MCP_PROTOCOL, capabilities: {}, clientInfo: { name: "test", version: "1" } } }, d)) as { result: { protocolVersion: string; capabilities: { tools: object } } };
  assert.equal(init.result.protocolVersion, MCP_PROTOCOL);
  assert.ok(init.result.capabilities.tools);
  assert.equal(await handleMcp({ jsonrpc: "2.0", method: "notifications/initialized" }, d), undefined);
  const list = (await handleMcp({ jsonrpc: "2.0", id: 2, method: "tools/list" }, d)) as { result: { tools: { name: string; annotations: { readOnlyHint: boolean; destructiveHint: boolean } }[] } };
  assert.equal(list.result.tools.length, MCP_TOOLS.length);
  assert.ok(list.result.tools.every((t) => t.annotations.readOnlyHint && !t.annotations.destructiveHint));
  assert.deepEqual(await handleMcp({ jsonrpc: "2.0", id: 3, method: "ping" }, d), { jsonrpc: "2.0", id: 3, result: {} });
  assert.equal(((await handleMcp({ jsonrpc: "2.0", id: 4, method: "resources/list" }, d)) as { error: { code: number } }).error.code, -32601);
  assert.equal(((await handleMcp({ id: 5, method: "ping" } as never, d)) as { error: { code: number } }).error.code, -32600, "jsonrpc 2.0 is required");
});

test("tools answer from what the console keeps", async () => {
  const d = await deps();
  assert.deepEqual(json(await call(d, "list_environments")).environments.map((e: { name: string }) => e.name), ["PROD", "DEV"]);
  const h = json(await call(d, "health_summary", { env: "PROD" }));
  assert.equal(h.score, 74);
  assert.equal(h.previous.score, 70);
  assert.deepEqual(h.worst.map((f: { check: string }) => f.check), ["Too many System Administrators", "Failing flows"]);
  assert.match(json(await call(d, "health_summary", { env: "DEV" })).message, /No health check/);
  assert.equal(json(await call(d, "health_findings", { env: "PROD", rating: "green" })).count, 1);
  const mc = json(await call(d, "message_center", { department: "Business Central" }));
  assert.deepEqual(mc.posts.map((p: { id: string }) => p.id), ["MC2"]);
  assert.deepEqual(json(await call(d, "message_center", { actByOnly: true })).posts.map((p: { id: string }) => p.id), ["MC1"]);
  assert.deepEqual(json(await call(d, "expiring", { withinDays: 30 })).items.map((i: { name: string }) => i.name), ["Integration"]);
  assert.match(json(await call(d, "release_wave", { env: "PROD" })).message, /haven't been imported/);
  assert.match(json(await call(d, "weekly_digest")).message, /No weekly digest/);
  assert.equal(json(await call(d, "changes", { env: "PROD", from: "2026-12-01" })).daysRecorded, 0);
  assert.match(json(await call(d, "monthly_audit", { env: "PROD" })).message, /hasn't been audited/);
  const cmp = await call(d, "compare_environments", { a: "PROD", b: "DEV" });
  assert.equal(cmp.result!.isError, true, "no Workspace: an error result, not a crash");
});

test("arguments are checked: unknown tool, missing, unknown or wrong arguments, an unknown environment", async () => {
  const d = await deps();
  assert.equal((await call(d, "drop_tables")).error!.code, -32602);
  assert.match((await call(d, "health_summary", {})).error!.message, /env is required/);
  assert.match((await call(d, "health_summary", { env: "PROD", extra: 1 })).error!.message, /unknown argument: extra/);
  assert.match((await call(d, "health_findings", { env: "PROD", rating: "purple" })).error!.message, /rating must be one of/);
  assert.match((await call(d, "changes", { env: "PROD", from: "1 Dec" })).error!.message, /from isn't in the right form/);
  assert.match((await call(d, "release_wave", { env: "PROD", days: 5 })).error!.message, /days must be 7-730/);
  assert.match((await call(d, "compare_environments", { a: "PROD", b: "DEV", sections: ["nope"] })).error!.message, /nope isn't one of/);
  const unknownEnv = await call(d, "health_summary", { env: "NOPE" });
  assert.equal(unknownEnv.result!.isError, true);
  assert.throws(() => checkArgs(MCP_TOOLS[0]!.inputSchema, [1]), /must be an object/);
});

test("long results are cut with a note", () => {
  const t = resultText({ big: "x".repeat(MAX_RESULT * 2) });
  assert.ok(t.length < MAX_RESULT + 300);
  assert.match(t, /…cut: the full result is \d+ characters/);
  assert.equal(resultText({ a: 1 }), '{\n "a": 1\n}');
});

test("over streams: one JSON message a line in, one answer a line out; bad JSON is a parse error", async () => {
  const d = await deps();
  const input = new PassThrough();
  const output = new PassThrough();
  const got: string[] = [];
  output.on("data", (b: Buffer) => got.push(...b.toString().split("\n").filter(Boolean)));
  const done = serveMcp(input, output, d);
  input.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }) + "\n");
  input.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
  input.write("not json\n");
  input.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "list_environments", arguments: {} } }) + "\n");
  input.end();
  await done;
  const msgs = got.map((l) => JSON.parse(l));
  assert.equal(msgs.length, 3);
  assert.deepEqual(msgs.map((m) => m.id).sort(), [1, 2, null].sort());
  assert.equal(msgs.find((m) => m.id === null).error.code, -32700);
});
