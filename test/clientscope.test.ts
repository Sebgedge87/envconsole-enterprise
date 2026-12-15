/**
 * The store is the organisation's and environment ids are only unique within a client, so what a
 * module keeps for an environment must be kept under its client. Two clients each with a "dev"
 * environment must not see each other's readings, history or checks.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { capacityHistory, saveReading } from "../modules/dataverse/capacity/index.js";
import { switchOffHistory } from "../modules/dataverse/components/index.js";
import { loadReport } from "../modules/dataverse/expiring/index.js";
import { listHandovers } from "../modules/dataverse/handover/index.js";
import { MemoryBackend, OrgStore } from "../platform/storage/store.js";
import { systemContext } from "../platform/tenancy/context.js";

describe("client scope of kept data", () => {
  const store = new OrgStore(new MemoryBackend(), systemContext("org-a", undefined, "test"));
  const a = { clientId: "alpha", id: "dev" };
  const b = { clientId: "beta", id: "dev" };

  it("keeps capacity readings per client", async () => {
    await saveReading(store, a, { date: "2026-12-14", databaseMb: 100, fileMb: 10, logMb: 1 });
    assert.equal((await capacityHistory(store, a)).length, 1);
    assert.equal((await capacityHistory(store, b)).length, 0);
  });

  it("keeps switch-offs, handovers and expiring checks per client", async () => {
    await store.putRecord(`client/alpha/components-switchoff/dev`, "s1", { id: "s1", at: "2026-12-14T00:00:00Z", by: "x", items: [] });
    await store.putRecord(`client/alpha/handover/dev`, "h1", { id: "h1", at: "2026-12-14T00:00:00Z" });
    await store.putState(`client/alpha/expiring/latest`, JSON.stringify({ checkedAt: "2026-12-14T00:00:00Z", items: [], errors: [] }));
    assert.equal((await switchOffHistory(store, a)).length, 1);
    assert.equal((await switchOffHistory(store, b)).length, 0);
    assert.equal((await listHandovers(store, a)).length, 1);
    assert.equal((await listHandovers(store, b)).length, 0);
    assert.ok(await loadReport(store, "alpha"));
    assert.equal(await loadReport(store, "beta"), undefined);
  });
});
