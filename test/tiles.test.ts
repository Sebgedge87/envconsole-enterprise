/**
 * Overview tiles: modules add tiles filled from what the console has kept. A tile with nothing kept
 * says so, a tile that fails says why without stopping the others, and tiles follow permissions.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { CAPACITY_HANDLERS, CAPACITY_MANIFEST, CAPACITY_TILES, saveReading } from "../modules/dataverse/capacity/index.js";
import { COMPONENTS_HANDLERS, COMPONENTS_MANIFEST } from "../modules/dataverse/components/index.js";
import { HEALTH_HANDLERS, HEALTH_MANIFEST, HEALTH_TILES } from "../modules/dataverse/health/index.js";
import { EXPIRING_HANDLERS, EXPIRING_MANIFEST, EXPIRING_TILES } from "../modules/dataverse/expiring/index.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

describe("overview tiles", () => {
  let s: Awaited<ReturnType<typeof moduleServer>>;
  const ms = fakeMicrosoft([]);
  before(async () => {
    s = await moduleServer([
      { manifest: HEALTH_MANIFEST, handlers: HEALTH_HANDLERS, tiles: HEALTH_TILES },
      { manifest: COMPONENTS_MANIFEST, handlers: COMPONENTS_HANDLERS, tiles: { failures: async () => { throw new Error("The store is unavailable"); } } },
      { manifest: CAPACITY_MANIFEST, handlers: CAPACITY_HANDLERS, tiles: CAPACITY_TILES },
      { manifest: EXPIRING_MANIFEST, handlers: EXPIRING_HANDLERS, tiles: EXPIRING_TILES }
    ], ms);
    const dev = { clientId: "acme", id: "dev" };
    await saveReading(s.store, dev, { date: "2026-12-13", databaseMb: 2048, fileMb: 10, logMb: 1 });
    await saveReading(s.store, dev, { date: "2026-12-14", databaseMb: 3072, fileMb: 10, logMb: 1 });
    await s.store.putState("client/acme/expiring/latest", JSON.stringify({ checkedAt: "2026-12-14T00:00:00Z", errors: [], items: [
      { kind: "secret", name: "Example app secret", status: "expired", detail: "", environment: "dev" },
      { kind: "trial", name: "Trial", status: "soon", detail: "", environment: "" }
    ] }));
  });
  after(() => s.close());

  it("fills kept tiles, marks empty ones and reports a failing one", async () => {
    const r = await s.call("/api/overview/tiles");
    assert.equal(r.status, 200);
    const byId = Object.fromEntries((r.json as { id: string }[]).map((t) => [t.id, t])) as Record<string, any>;
    assert.equal(byId["health/score"].empty, true);
    assert.match(byId["components/failures"].error, /unavailable/);
    assert.equal(byId["capacity/database"].value, "3.0 GB");
    assert.equal(byId["capacity/database"].trend.length, 2);
    assert.equal(byId["expiring/due"].value, 2);
    assert.equal(byId["expiring/due"].tone, "bad");
    assert.equal(ms.sent.length, 0, "tiles read only what the console kept");
  });

  it("shows only the tiles a person may see, and needs a client", async () => {
    const vic = await s.call("/api/overview/tiles", "vic");
    assert.equal(vic.status, 200);
    assert.ok((vic.json as unknown[]).length > 0);
    const nobody = await s.call("/api/overview/tiles", "stranger");
    assert.ok([401, 403].includes(nobody.status));
  });
});
