import { test } from "node:test";
import assert from "node:assert/strict";
import { compareSnapshots, snapshotTimeline, SNAPSHOTS_KEPT, SnapshotRepository, type EnvironmentSnapshot } from "../src/core/baselines.js";

const url = "https://org-uat.crm11.dynamics.com";
const base: EnvironmentSnapshot = {
  id: "one", capturedAt: "2026-11-19T10:00:00Z", environmentUrl: url, environmentName: "UAT",
  solutions: [{ name: "custom_solution", version: "1.0.0.0", managed: true }],
  components: [{ key: "flow:123", name: "Welcome flow", kind: "flow", enabled: true }]
};

test("snapshot drift detects versions, component state and additions", () => {
  const next: EnvironmentSnapshot = { ...base, id: "two",
    solutions: [{ name: "custom_solution", version: "1.1.0.0", managed: true }, { name: "new", version: "1.0", managed: false }],
    components: [{ ...base.components[0]!, enabled: false }]
  };
  const changes = compareSnapshots(base, next);
  assert.deepEqual(changes.map((c) => [c.category, c.key, c.kind]), [
    ["component", "flow:123", "changed"],
    ["solution", "custom_solution", "changed"],
    ["solution", "new", "added"]
  ]);
  assert.throws(() => compareSnapshots(base, { ...next, environmentUrl: "https://another.crm11.dynamics.com" }), /different environments/);
});

test("snapshots are scoped to environment and survive new repository instances", async () => {
  const values = new Map<string, string>();
  const store = {
    getState: async (k: string) => values.get(k),
    putState: async (k: string, v: string) => { values.set(k, v); },
    mutateState: async (k: string, update: (old: string | undefined) => string) => { values.set(k, update(values.get(k))); }
  };
  const repo = new SnapshotRepository(store);
  assert.equal((await repo.save(base)).changes.length, 0);
  const next = { ...base, id: "two", components: [{ ...base.components[0]!, enabled: false }] };
  assert.equal((await repo.save(next)).changes.length, 1);
  const afterRestart = new SnapshotRepository(store);
  assert.equal((await afterRestart.latest(url)).changes[0]?.after, "disabled");
  assert.equal((await afterRestart.latest("https://other.crm11.dynamics.com")).current, undefined);
});

test("the configuration timeline: counts at each capture and what changed since the one before, oldest first", () => {
  const two: EnvironmentSnapshot = { ...base, id: "two", capturedAt: "2026-11-20T10:00:00Z",
    solutions: [...base.solutions, { name: "extra", version: "1.0", managed: false }],
    components: [{ ...base.components[0]!, enabled: false }, { key: "plugin:9", name: "Audit step", kind: "plugin", enabled: true }] };
  const three: EnvironmentSnapshot = { ...two, id: "three", capturedAt: "2026-11-21T10:00:00Z" };
  const t = snapshotTimeline([three, two, base]);
  assert.deepEqual(t.map((p) => p.capturedAt), [base.capturedAt, two.capturedAt, three.capturedAt]);
  assert.deepEqual(t[0]!.changes, []);
  assert.deepEqual(t[1]!.solutions, { total: 2, managed: 1, unmanaged: 1 });
  assert.deepEqual([t[1]!.components.flow, t[1]!.components.plugin, t[1]!.components.rule], [{ total: 1, off: 1 }, { total: 1, off: 0 }, { total: 0, off: 0 }]);
  assert.deepEqual(t[1]!.changeCounts, { added: 2, removed: 0, changed: 1 });
  assert.deepEqual(t[2]!.changeCounts, { added: 0, removed: 0, changed: 0 });
  assert.equal(SNAPSHOTS_KEPT, 30);
});
