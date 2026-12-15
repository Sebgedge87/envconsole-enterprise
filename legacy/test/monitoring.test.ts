import { test } from "node:test";
import assert from "node:assert/strict";
import { driftAlerts, latestMonitorResult, runMonitoringCycle, notifyNew } from "../src/core/monitoring.js";
import { Workspace } from "../src/core/environments.js";
import type { Store } from "../src/core/store.js";
import { DEV, PROD, fakeFetch, fakeTokens } from "./helpers.js";

/** Atomic stand-in for the shared Store; no real Azure or Dataverse involved. */
function memoryStore(): Store {
  const state = new Map<string, string>();
  return {
    kind: "azure table", where: "memory",
    appendAction: async () => {}, readActions: async () => [],
    appendAccess: async () => {}, readAccess: async () => [],
    getProfile: async () => undefined, putProfile: async () => {},
    getSession: async () => undefined, putSession: async () => {},
    deleteSession: async () => {},
    getState: async (key) => state.get(key),
    putState: async (key, value) => { state.set(key, value); },
    mutateState: async (key, update) => { state.set(key, update(state.get(key))); },
    putRecord: async () => {}, getRecord: async () => undefined, listRecords: async () => []
  };
}

test("drift produces stable, actionable alert identities", () => {
  const changes = [
    { category: "solution" as const, key: "core", name: "Core", kind: "changed" as const, before: "1.0", after: "1.1" },
    { category: "component" as const, key: "flow:123", name: "Welcome", kind: "removed" as const, before: "enabled" }
  ];
  const first = driftAlerts("UAT", changes);
  assert.deepEqual(first.map((a) => a.severity), ["warning", "critical"]);
  assert.deepEqual(first.map((a) => a.route), ["#/baselines", "#/baselines"]);
  assert.deepEqual(driftAlerts("UAT", changes).map((a) => a.id), first.map((a) => a.id));
});

test("monitoring requires a read-only workspace", async () => {
  const workspace = new Workspace({ auth: { provider: "builtin" }, environments: [DEV] }, fakeTokens);
  await assert.rejects(runMonitoringCycle(workspace, memoryStore(), [DEV]), /read-only Workspace/);
});

test("failed environment reads are retained per environment without skipping the next", async () => {
  const store = memoryStore();
  const f = fakeFetch(() => ({ status: 403, body: { error: { message: "Access denied" } } }));
  const config = { auth: { provider: "builtin" as const }, environments: [DEV, PROD], readOnly: true };
  const ws = new Workspace(config, fakeTokens, { readOnly: true, fetchImpl: f.fn });
  const results = await runMonitoringCycle(ws, store, config.environments, { now: new Date("2026-11-19T18:00:00Z") });
  assert.equal(results.length, 2);
  assert.deepEqual(results.map((r) => r.status), ["failed", "failed"]);
  assert.equal((await latestMonitorResult(store, DEV.url))?.environment, "DEV");
  assert.equal((await latestMonitorResult(store, PROD.url))?.environment, "PROD");
  assert.equal(await latestMonitorResult(store, "https://other.crm11.dynamics.com"), undefined);
  assert.ok(f.calls.every((c) => c.method === "GET"), "monitoring must not write to Dataverse");
});

test("notification outbox sends once, retries failures, and reclaims abandoned claims", async () => {
  const store = memoryStore();
  const alerts = driftAlerts("DEV", [
    { category: "component", key: "flow:1", name: "Welcome", kind: "changed", before: "enabled", after: "disabled" }
  ]);
  const now = new Date("2026-11-19T19:00:00Z");
  let sent = 0;
  const deliver = async () => { sent++; };
  await notifyNew(store, DEV, alerts, { notify: deliver }, now);
  await notifyNew(store, DEV, alerts, { notify: deliver }, now);
  assert.equal(sent, 1, "same alert is not posted twice");
  const more = alerts.map((a) => ({ ...a, id: a.id + "-retry" }));
  await assert.rejects(notifyNew(store, DEV, more, { notify: async () => { throw new Error("Teams down"); } }, now), /Teams down/);
  await notifyNew(store, DEV, more, { notify: deliver }, now);
  assert.equal(sent, 2, "failed delivery can retry");
  const stale = more.map((a) => ({ ...a, id: a.id + "-stale" }));
  const key = "monitor-notified:" + DEV.url;
  await store.mutateState(key, (raw) => JSON.stringify({
    ...(raw ? JSON.parse(raw) : {}),
    [stale[0]!.id]: { status: "sending", owner: "dead-worker", at: "2026-11-19T18:30:00Z" }
  }));
  await notifyNew(store, DEV, stale, { notify: deliver }, now);
  assert.equal(sent, 3, "expired delivery claims are retried after a crash");
});
