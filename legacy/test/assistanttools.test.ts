import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRecord, recordTools } from "../src/core/assistanttools.js";
import { recordPluginLogs } from "../src/core/runs.js";
import { askAssistant, checkAssistantSettings } from "../src/core/assistant.js";
import { MCP_TOOLS } from "../src/mcp/server.js";
import type { PcxConfig } from "../src/core/config.js";
import type { Store } from "../src/core/store.js";
import { DEV, PROD, fakeTokens } from "./helpers.js";

/** The assistant's live record tools: flow runs and plug-in logs for one record. */

const ID = "11111111-2222-3333-4444-555555555555";
const CORR = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const config: PcxConfig = { auth: { provider: "azps" }, environments: [DEV, PROD] };

/** A stand-in Dataverse client that records each read and answers system jobs, trace logs and the trace setting. */
function fakeClient(o: { traceSetting?: number; traceFails?: boolean; textSearchFails?: boolean } = {}) {
  const reads: string[] = [];
  const client = {
    env: PROD,
    async get(path: string) {
      reads.push(path);
      return { value: [{ organizationid: "o1", plugintracelogsetting: o.traceSetting ?? 1 }] };
    },
    async getAll(path: string) {
      reads.push(path);
      if (path.startsWith("asyncoperations")) return [
        { asyncoperationid: "j1", name: "Sam's sync job", operationtype: 1, "operationtype@OData.Community.Display.V1.FormattedValue": "Plug-in", statuscode: 31, "statuscode@OData.Community.Display.V1.FormattedValue": "Failed", createdon: "2026-12-09T10:00:00Z", friendlymessage: "Credit limit exceeded", correlationid: CORR.toUpperCase() }
      ];
      if (path.startsWith("plugintracelogs")) {
        if (o.traceFails) throw new Error("403 Forbidden");
        if (o.textSearchFails && path.includes("contains(")) throw new Error("400 contains isn't supported here");
        return [{ plugintracelogid: "p1", typename: "Example.Plugins.CreditCheck", messagename: "Update", primaryentity: "account", exceptiondetails: "Credit limit exceeded", messageblock: `Checking ${ID}`, createdon: "2026-12-09T10:00:00Z", performanceexecutionduration: 120, depth: 1, mode: 0, correlationid: CORR }];
      }
      return [];
    },
    async update() { throw new Error("no writes"); }
  };
  return { reads, client: client as never };
}

test("parseRecord: a GUID, braces, or a record link with its table", () => {
  assert.deepEqual(parseRecord(ID), { id: ID, table: undefined });
  assert.deepEqual(parseRecord(`{${ID.toUpperCase()}}`), { id: ID, table: undefined });
  assert.deepEqual(parseRecord(`https://example.crm.dynamics.com/main.aspx?appid=x&pagetype=entityrecord&etn=contact&id=${ID}`), { id: ID, table: "contact" });
  assert.deepEqual(parseRecord(`https://example.crm.dynamics.com/main.aspx?etn=contact&id=${ID}`, "Account"), { id: ID, table: "account" }, "a table given wins");
  assert.throws(() => parseRecord("Sam Example"), /isn't a record ID/);
  assert.throws(() => parseRecord(`https://example.crm.dynamics.com/main.aspx?appid=${ID}&pagetype=entityrecord&etn=contact`), /isn't to a saved record/, "an app's ID in a link isn't the record");
});

test("recordPluginLogs: system jobs by regarding record, trace logs by correlation or the ID, only reads", async () => {
  const { reads, client } = fakeClient();
  const r = await recordPluginLogs(client, ID, new Date("2026-12-03T00:00:00Z"), { table: "account" });
  assert.equal(r.jobs.length, 1);
  assert.equal(r.jobs[0]!.failed, true);
  assert.equal(r.jobs[0]!.status, "Failed");
  assert.equal(r.jobs[0]!.error, "Credit limit exceeded");
  assert.equal(r.logs.length, 1);
  assert.equal(r.logs[0]!.failed, true);
  assert.match(reads[0]!, /_regardingobjectid_value eq 11111111-2222-3333-4444-555555555555/);
  const traces = reads.filter((p) => p.startsWith("plugintracelogs"));
  assert.equal(traces.length, 2, "by the jobs' correlation IDs, then by the record's ID");
  assert.ok(traces.every((t) => /primaryentity eq 'account'/.test(t)));
  assert.match(traces[0]!, new RegExp(`correlationid eq ${CORR}`), "matched by the job's correlation ID (lower case)");
  assert.match(traces[1]!, new RegExp(`contains\\(messageblock,'${ID}'\\)`));
  assert.equal(r.logs.length, 1, "the same row found twice is listed once");
  assert.equal(r.traceSetting, "exceptions");
  assert.ok(r.notes.some((n) => /keeps only errors/.test(n)));
  await assert.rejects(recordPluginLogs(client, "nope", new Date()), /Not a record ID/);
  await assert.rejects(recordPluginLogs(client, ID, new Date(), { table: "account'; drop" }), /Not a table name/);
});

test("recordPluginLogs: the trace log turned off or unreadable is said, the jobs still come back", async () => {
  const off = await recordPluginLogs(fakeClient({ traceSetting: 0 }).client, ID, new Date());
  assert.ok(off.notes.some((n) => /is off/.test(n)));
  const denied = await recordPluginLogs(fakeClient({ traceFails: true }).client, ID, new Date());
  assert.equal(denied.jobs.length, 1);
  assert.equal(denied.logs.length, 0);
  assert.ok(denied.notes.some((n) => /couldn't be read for the record's jobs: 403/.test(n)));
  const noText = await recordPluginLogs(fakeClient({ textSearchFails: true }).client, ID, new Date());
  assert.equal(noText.logs.length, 1, "the correlation match survives a refused text search");
  assert.ok(noText.notes.some((n) => /couldn't be searched for the record's ID/.test(n)));
});

test("the record tools are only the console's: not in the MCP tools", () => {
  const names = recordTools({ config, client: () => fakeClient().client, flowTokens: fakeTokens }).map((t) => t.name);
  assert.deepEqual(names, ["record_flow_runs", "flow_run_steps", "record_plugin_logs"]);
  for (const n of names) assert.ok(!MCP_TOOLS.some((t) => t.name === n), `${n} isn't served over MCP`);
});

test("the assistant reads a record's plug-in logs straight away (no Run click), then answers", async () => {
  const { reads, client } = fakeClient();
  const sent: any[] = [];
  const fetchImpl = async (_url: string, init: { body?: string }) => {
    const body = JSON.parse(init.body!);
    sent.push(body);
    const reply = (x: unknown) => ({ status: 200, ok: true, text: async () => JSON.stringify(x) });
    const result = body.messages.at(-1).content.find?.((b: any) => b.type === "tool_result");
    if (!result) return reply({ content: [{ type: "tool_use", id: "t1", name: "record_plugin_logs", input: { env: "PROD", record: `https://example.crm.dynamics.com/main.aspx?etn=account&id=${ID}` } }], stop_reason: "tool_use" });
    return reply({ content: [{ type: "text", text: /CreditCheck/.test(result.content) ? "Example.Plugins.CreditCheck failed: credit limit exceeded." : "Nothing found." }], stop_reason: "end_turn" });
  };
  const live = recordTools({ config, client: () => client, flowTokens: fakeTokens });
  const r = await askAssistant("Why did saving this account fail?", { settings: checkAssistantSettings({ provider: "anthropic", auth: "key" }), deps: { config, store: {} as Store }, provider: { key: async () => "k", fetchImpl }, live, runs: { user: "sam@example.com" } });
  assert.match(r.answer, /CreditCheck failed/);
  assert.equal(r.pending, undefined, "no Run offer: it only reads");
  assert.deepEqual(r.steps.map((s) => [s.tool, s.ok, s.title]), [["record_plugin_logs", true, "Plug-in logs for a record"]]);
  assert.ok(sent[0].tools.some((t: any) => t.name === "record_flow_runs"));
  assert.ok(reads.some((p) => p.includes("primaryentity eq 'account'")), "the table came from the link");
  // A bad record is an error the model can explain, not a crash.
  const bad = async (_u: string, init: { body?: string }) => {
    const body = JSON.parse(init.body!);
    const res = body.messages.at(-1).content.find?.((b: any) => b.type === "tool_result");
    return { status: 200, ok: true, text: async () => JSON.stringify(res ? { content: [{ type: "text", text: String(res.content) }], stop_reason: "end_turn" } : { content: [{ type: "tool_use", id: "t", name: "record_plugin_logs", input: { env: "PROD", record: "Sam" } }], stop_reason: "tool_use" }) };
  };
  const b = await askAssistant("x", { settings: checkAssistantSettings({ provider: "anthropic", auth: "key" }), deps: { config, store: {} as Store }, provider: { key: async () => "k", fetchImpl: bad }, live });
  assert.match(b.answer, /isn't a record ID/);
  assert.equal(b.steps[0]!.ok, false);
});
