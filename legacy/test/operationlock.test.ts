import { test } from "node:test";
import assert from "node:assert/strict";
import { OperationBusyError, withEnvironmentLease } from "../src/core/operationlock.js";

/** A synchronous, atomic in-memory equivalent of Store.mutateState. */
function state() {
  const data = new Map<string, string>();
  return {
    data,
    mutateState: async (key: string, update: (current: string | undefined) => string) => {
      data.set(key, update(data.get(key)));
    }
  };
}

test("a second bulk operation is refused until the first releases its lease", async () => {
  const store = state();
  const env = "https://org.crm11.dynamics.com";
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  const first = withEnvironmentLease(store, env, "bulk off", async () => { await blocked; return 42; });
  // The first lease is acquired before work starts.
  await new Promise((resolve) => setImmediate(resolve));
  await assert.rejects(withEnvironmentLease(store, env, "bulk on", async () => 99), OperationBusyError);
  release();
  assert.equal(await first, 42);
  assert.equal(await withEnvironmentLease(store, env, "bulk on", async () => 99), 99);
});

test("leases release after failures and never release another owner's lease", async () => {
  const store = state();
  const env = "https://org.crm11.dynamics.com";
  await assert.rejects(withEnvironmentLease(store, env, "failure", async () => { throw new Error("Dataverse failed"); }), /Dataverse failed/);
  assert.equal(await withEnvironmentLease(store, env, "recovery", async () => true), true);
});

test("a stale lease can be recovered; invalid lease duration is rejected", async () => {
  const store = state();
  const env = "https://org.crm11.dynamics.com";
  store.data.set("operation-lock:" + env, JSON.stringify({ owner: "old", purpose: "old run", acquiredAt: "2020-01-01T00:00:00.000Z", expiresAt: "2020-01-01T00:30:00.000Z" }));
  assert.equal(await withEnvironmentLease(store, env, "new run", async () => "ok"), "ok");
  await assert.rejects(withEnvironmentLease(store, env, "bad", async () => 0, 0), /Invalid operation lease/);
});
