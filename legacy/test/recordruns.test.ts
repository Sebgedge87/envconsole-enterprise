import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DataverseClient } from "../src/core/dataverse.js";
import { dataverseTriggers, flowTokenSource, recordRuns, runSteps } from "../src/core/recordruns.js";
import { DEV, fakeFetch, fakeTokens } from "./helpers.js";

const REC = "bbbbbbbb-0000-0000-0000-000000000001";
const OTHER = "cccccccc-0000-0000-0000-000000000002";
const RA = "a0000000-0000-0000-0000-00000000000a";
const RC = "a0000000-0000-0000-0000-00000000000c";
const dv = (entity: string, message: number) => JSON.stringify({ properties: { definition: { triggers: { When_a_row_changes: { type: "OpenApiConnectionWebhook", inputs: { host: { apiId: "/providers/Microsoft.PowerApps/apis/shared_commondataserviceforapps", operationId: "SubscribeWebhookTrigger" }, parameters: { "subscriptionRequest/entityname": entity, "subscriptionRequest/message": message } } } } } } });
const now = Date.now();
const ago = (min: number) => new Date(now - min * 60_000).toISOString();

function env(outputsRead: string[]) {
  return fakeFetch((c) => {
    const u = decodeURIComponent(c.url);
    if (u.includes("RetrieveCurrentOrganization")) return { body: { Detail: { EnvironmentId: "env-1" } } };
    if (u.includes("/workflows?")) return { body: { value: [
      { workflowid: "w1", resourceid: RA, name: "Contact welcome", statecode: 1, clientdata: dv("contact", 1) },
      { workflowid: "w2", resourceid: "a0000000-0000-0000-0000-00000000000b", name: "Account sync", statecode: 1, clientdata: dv("account", 3) },
      { workflowid: "w3", resourceid: RC, name: "Old contact flow", statecode: 0, clientdata: dv("contact", 3) },
      { workflowid: "w4", resourceid: "a0000000-0000-0000-0000-00000000000d", name: "Scheduled", statecode: 1, clientdata: JSON.stringify({ properties: { definition: { triggers: { Recurrence: { type: "Recurrence" } } } } }) }
    ] } };
    if (u.startsWith(`https://api.flow.microsoft.com/providers/Microsoft.ProcessSimple/environments/env-1/flows/${RA}/runs?`)) {
      assert.equal(c.headers.Authorization, "Bearer test-token");
      const run = (name: string, status: string, start: string, extra = {}) => ({ name, properties: { status, startTime: start, endTime: status === "Running" ? undefined : start, trigger: { name: "When_a_row_changes", outputsLink: { uri: `https://prod.example.com/outputs/${name}` } }, ...extra } });
      return { body: { value: [
        run("08585000000000000003", "Running", ago(1)),
        run("08585000000000000002", "Failed", ago(60), { error: { code: "ActionFailed", message: "An action failed." } }),
        run("08585000000000000001", "Succeeded", ago(120)),
        run("08585000000000000000", "Succeeded", ago(180)),
        run("08584999999999999999", "Succeeded", ago(60 * 24 * 10))
      ] } };
    }
    if (u.includes(`/flows/${RC}/runs?`)) return { status: 403, body: { error: { message: "The caller doesn't have permission." } } };
    if (u.startsWith("https://prod.example.com/outputs/")) {
      assert.equal(c.headers.Authorization, undefined, "no sign-in is sent to the outputs link");
      const name = u.split("/").pop()!;
      outputsRead.push(name);
      return { body: { body: { contactid: name.endsWith("0") ? OTHER : REC.toUpperCase(), fullname: "Sam Example" } } };
    }
    return undefined;
  });
}

test("flow runs for a record: matches the record in each run's trigger outputs", async () => {
  const read: string[] = [];
  const f = env(read);
  const cacheDir = mkdtempSync(join(tmpdir(), "pcx-rr-"));
  const client = new DataverseClient(DEV, fakeTokens, { fetchImpl: f.fn });
  const r = await recordRuns(client, `{${REC.toUpperCase()}}`, { table: "contact", since: new Date(now - 7 * 86_400_000), tokens: fakeTokens, fetchImpl: f.fn, cacheDir });
  assert.deepEqual(r.runs.map((x) => `${x.flowName}|${x.status}`), ["Contact welcome|running", "Contact welcome|failed", "Contact welcome|succeeded"]);
  assert.deepEqual(r.totals, { succeeded: 1, failed: 1, running: 1, cancelled: 0, other: 0 });
  assert.equal(r.runs[1]!.errorMessage, "An action failed.");
  assert.equal(r.runs[1]!.link, `https://make.powerautomate.com/environments/env-1/flows/${RA}/runs/08585000000000000002`);
  // Only flows started by contact; the one that can't be read says why.
  assert.deepEqual(r.flows.map((x) => `${x.name}|${x.runsChecked}|${x.matched}`), ["Contact welcome|4|3", "Old contact flow|0|0"]);
  assert.match(r.flows[1]!.error!, /co-own/);
  assert.ok(r.notes.some((n) => /couldn't be read/.test(n)));
  assert.equal(read.length, 4, "the run older than the period isn't read");

  // A second look: finished runs come from the saved copy; only the running one is read again.
  read.length = 0;
  const again = await recordRuns(client, REC, { table: "contact", since: new Date(now - 7 * 86_400_000), tokens: fakeTokens, fetchImpl: f.fn, cacheDir });
  assert.deepEqual(read, ["08585000000000000003"]);
  assert.equal(again.runs.length, 3);
  assert.equal(again.flows[0]!.fromSaved, 3);
});

test("flow runs for a record: any table, and bad input", async () => {
  const f = env([]);
  const client = new DataverseClient(DEV, fakeTokens, { fetchImpl: f.fn });
  const r = await recordRuns(client, REC, { since: new Date(now - 86_400_000), tokens: fakeTokens, fetchImpl: f.fn, maxRunsPerFlow: 2 });
  assert.deepEqual(r.flows.map((x) => x.name).sort(), ["Account sync", "Contact welcome", "Old contact flow"], "every flow with a Dataverse trigger, none without");
  assert.equal(r.flows.find((x) => x.name === "Contact welcome")!.more, true);
  assert.equal(r.flows.find((x) => x.name === "Contact welcome")!.trigger, "Added (contact)");
  await assert.rejects(recordRuns(client, "not-a-guid", { since: new Date(), tokens: fakeTokens, fetchImpl: f.fn }), /Not a record ID/);
  await assert.rejects(recordRuns(client, REC, { table: "x;drop", since: new Date(), tokens: fakeTokens, fetchImpl: f.fn }), /Not a table name/);
});

test("the steps of one run, in the order they started", async () => {
  const f = fakeFetch((c) => {
    const u = decodeURIComponent(c.url);
    if (u.includes("RetrieveCurrentOrganization")) return { body: { Detail: { EnvironmentId: "env-1" } } };
    if (u.includes(`/flows/${RA}/runs/08585000000000000002/actions?`)) return { body: { value: [
      { name: "Send_an_email", properties: { status: "Failed", startTime: "2026-11-12T10:00:02Z", endTime: "2026-11-12T10:00:03Z", error: { code: "Unauthorized", message: "The connection isn't signed in." } } },
      { name: "Get_a_row_by_ID", properties: { status: "Succeeded", startTime: "2026-11-12T10:00:01Z", endTime: "2026-11-12T10:00:02Z" } }
    ] } };
    return undefined;
  });
  const steps = await runSteps(new DataverseClient(DEV, fakeTokens, { fetchImpl: f.fn }), RA, "08585000000000000002", { tokens: fakeTokens, fetchImpl: f.fn });
  assert.deepEqual(steps.map((s) => `${s.name}|${s.status}|${s.errorCode ?? ""}`), ["Get a row by ID|Succeeded|", "Send an email|Failed|Unauthorized"]);
});

test("Dataverse triggers are read from a flow's definition", () => {
  assert.deepEqual(dataverseTriggers(dv("contact", 4)), [{ table: "contact", what: "Added or modified" }]);
  assert.deepEqual(dataverseTriggers("not json"), []);
  assert.deepEqual(dataverseTriggers(JSON.stringify({ properties: { definition: { triggers: { manual: { type: "Request" } } } } })), []);
});

test("a token can be asked for Power Automate (not only Dataverse hosts)", async () => {
  const { normaliseResource } = await import("../src/core/config.js");
  assert.equal(normaliseResource("https://service.flow.microsoft.com/"), "https://service.flow.microsoft.com/");
  assert.throws(() => normaliseResource("https://service.flow.example.com/"), /not a Dataverse host/);
});

test("Power Automate tokens: falls back to the Azure CLI when the sign-in app isn't allowed, and stops asking it", async () => {
  let signinAsked = 0, cliAsked = 0;
  const src = flowTokenSource([
    { label: "your sign-in", tokens: { token: async () => { signinAsked++; throw new Error("AADSTS65002: Consent between first party application and first party resource must be configured via preauthorization"); } } },
    { label: "Azure CLI", tokens: { token: async () => { cliAsked++; return "cli-token"; } } }
  ]);
  assert.equal(await src.token("https://service.flow.microsoft.com/"), "cli-token");
  assert.equal(await src.token("https://service.flow.microsoft.com/"), "cli-token");
  assert.deepEqual([signinAsked, cliAsked], [1, 2]);
  const none = flowTokenSource([
    { label: "your sign-in", tokens: { token: async () => { throw new Error("AADSTS65002: preauthorization"); } } },
    { label: "Azure CLI", tokens: { token: async () => { throw new Error("Not signed in to the Azure CLI. Run: az login"); } } }
  ]);
  await assert.rejects(none.token("x"), /Tried: your sign-in: Microsoft doesn't allow it for Power Automate \| Azure CLI: not signed in \(run az login\)/);
});
