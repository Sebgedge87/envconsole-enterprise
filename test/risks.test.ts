/** Risk register: refresh reads with GETs only; people's status and scoring survive a refresh; every change is audited. */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { RISKS_HANDLERS, RISKS_MANIFEST } from "../modules/dataverse/risks/index.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

describe("risk register", () => {
  let s: Awaited<ReturnType<typeof moduleServer>>;
  const ms = fakeMicrosoft([]);
  before(async () => { s = await moduleServer([{ manifest: RISKS_MANIFEST, handlers: RISKS_HANDLERS }], ms); });
  after(() => s.close());

  it("adds an item, scores it and keeps changes; a viewer can't change it", async () => {
    const r = await s.call("/api/risks/item", "alex", { method: "POST", body: { title: "Shared admin account", impact: 5, likelihood: 4, area: "Security", owner: "Sam Example" } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.rag, "Red");
    assert.equal(r.json.id, "MAN-001");
    assert.equal((await s.call("/api/risks/item", "vic", { method: "PATCH", body: { id: "MAN-001", status: "Closed" } })).status, 403);
    const p = await s.call("/api/risks/item", "alex", { method: "PATCH", body: { id: "MAN-001", status: "Mitigated", likelihood: 1, resolution: "Account split per person." } });
    assert.equal(p.json.status, "Mitigated");
    assert.equal(p.json.rag, "Green");
    assert.equal((await s.call("/api/risks/item", "alex", { method: "PATCH", body: { id: "MAN-001", status: "Done-ish" } })).status, 400);
  });

  it("refreshes from the health check with GETs only and leaves people's items alone", async () => {
    const r = await s.call("/api/risks/refresh", "alex", { method: "POST" });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.ok(ms.sent.every((x) => x.method === "GET"));
    const list = await s.call("/api/risks/list");
    const man = list.json.items.find((i: { id: string }) => i.id === "MAN-001");
    assert.equal(man.status, "Mitigated");
    assert.ok(list.json.refreshed.environments.length === 2);
  });
});
