/**
 * Monthly service: the audit reads every Dataverse environment with GETs only, keeps a summary per
 * environment, and the service report and workbook are made from it.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { MONTHLY_HANDLERS, MONTHLY_MANIFEST } from "../modules/dataverse/monthly/index.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

describe("monthly service", () => {
  let s: Awaited<ReturnType<typeof moduleServer>>;
  const ms = fakeMicrosoft([]);
  before(async () => { s = await moduleServer([{ manifest: MONTHLY_MANIFEST, handlers: MONTHLY_HANDLERS }], ms); });
  after(() => s.close());

  it("has nothing to download before the audit runs", async () => {
    assert.equal((await s.call("/api/monthly/report?month=2026-11")).status, 404);
    assert.equal((await s.call("/api/monthly/workbook?month=2026-11")).status, 404);
    const r = await s.call("/api/monthly/audits?month=2026-11");
    assert.equal(r.status, 200);
    assert.ok(r.json.environments.every((e: { audit: unknown }) => e.audit === null));
  });

  it("a viewer can't run it", async () => {
    assert.equal((await s.call("/api/monthly/run", "vic", { method: "POST", body: { month: "2026-11" } })).status, 403);
  });

  it("audits each environment with GETs only, then makes the report and workbook", async () => {
    const r = await s.call("/api/monthly/run", "alex", { method: "POST", body: { month: "2026-11" } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.ok(ms.sent.every((x) => x.method === "GET"));
    const list = await s.call("/api/monthly/audits?month=2026-11");
    assert.ok(list.json.environments.every((e: { audit: unknown }) => e.audit));
    assert.equal((await s.call("/api/monthly/report?month=2026-11")).status, 200);
    assert.equal((await s.call("/api/monthly/workbook?month=2026-11")).status, 200);
  });
});
