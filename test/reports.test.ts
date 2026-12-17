/**
 * Reports: modules declare their reports, and the Reports page lists the ones a person may make for
 * the chosen client, then makes them through the module's own route.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { CORE_MODULES } from "../apps/modules.js";
import { manifestProblems } from "../platform/kernel/manifest.js";
import { CAPACITY_HANDLERS, CAPACITY_MANIFEST } from "../modules/dataverse/capacity/index.js";
import { EXPIRING_HANDLERS, EXPIRING_MANIFEST } from "../modules/dataverse/expiring/index.js";
import { HEALTH_HANDLERS, HEALTH_MANIFEST } from "../modules/dataverse/health/index.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

describe("reports", () => {
  let s: Awaited<ReturnType<typeof moduleServer>>;
  const ms = fakeMicrosoft([]);
  before(async () => {
    s = await moduleServer([
      { manifest: HEALTH_MANIFEST, handlers: HEALTH_HANDLERS },
      { manifest: CAPACITY_MANIFEST, handlers: CAPACITY_HANDLERS },
      { manifest: EXPIRING_MANIFEST, handlers: EXPIRING_HANDLERS }
    ], ms);
  });
  after(() => s.close());

  it("every module's reports name a page of theirs and, if any, a GET route of theirs", () => {
    for (const m of CORE_MODULES) assert.deepEqual(manifestProblems(m.manifest).filter((p) => p.includes("report")), [], m.manifest.id);
    const bad = { ...EXPIRING_MANIFEST, reports: [{ ...EXPIRING_MANIFEST.reports[0]!, route: "/api/expiring/check", page: "#/nowhere" }] };
    const problems = manifestProblems(bad).join("\n");
    assert.match(problems, /isn't one of its pages/);
    assert.match(problems, /isn't one of its GET routes/);
  });

  it("lists the reports a person may make, with the client's environments", async () => {
    const r = await s.call("/api/overview/reports");
    assert.equal(r.status, 200);
    const ids = r.json.reports.map((x: { id: string }) => x.id);
    assert.ok(ids.includes("health.report") && ids.includes("capacity.workbook") && ids.includes("expiring.workbook"));
    assert.equal(r.json.environments.length, 2);
    const vic = await s.call("/api/overview/reports", "vic");
    assert.equal(vic.status, 200);
  });

  it("offers to run a report's function first, only to people allowed to run it", async () => {
    const bad = { ...EXPIRING_MANIFEST, reports: [{ ...EXPIRING_MANIFEST.reports[0]!, run: { route: "/api/expiring/workbook", poll: "/api/expiring/check" } }] };
    const problems = manifestProblems(bad).join("\n");
    assert.match(problems, /isn't one of its POST routes/);
    const alex = await s.call("/api/overview/reports");
    const byId = (j: { reports: { id: string; run?: { route: string } }[] }, id: string) => j.reports.find((x) => x.id === id);
    assert.equal(byId(alex.json, "expiring.workbook")?.run?.route, "/api/expiring/check");
    assert.equal(byId(alex.json, "health.report")?.run?.route, "/api/health/batch");
    const vic = await s.call("/api/overview/reports", "vic");
    for (const r of vic.json.reports as { run?: unknown }[]) assert.equal(r.run, undefined);
  });

  it("makes a report through its route and says when nothing is kept yet", async () => {
    const r = await s.call("/api/expiring/workbook?format=xlsx");
    assert.equal(r.status, 404);
    await s.store.putState("client/acme/expiring/latest", JSON.stringify({ checkedAt: "2026-12-14T00:00:00Z", errors: [], items: [] }));
    const ok = await s.call("/api/expiring/workbook?format=xlsx");
    assert.equal(ok.status, 200);
    assert.equal(ok.bytes.subarray(0, 2).toString(), "PK");
  });

  it("makes the Word health report from a live read-only full check, evidence and all, keeping none of it", async () => {
    await s.store.putRecord("client/acme/health/dataverse/dev", "0001", { id: "run1", at: "2026-12-14T00:00:00Z", incomplete: false, findings: [], coverage: { ran: 0, total: 0, score: null } });
    const before = JSON.stringify(await s.store.listRecords("client/acme/health/dataverse/dev", 50));
    const r = await s.call("/api/health/report?environment=dev&format=docx");
    assert.equal(r.status, 200);
    const { zipFiles } = await import("../platform/documents/zip.js");
    const doc = zipFiles(r.bytes, (n) => n === "word/document.xml")[0]!.data.toString();
    assert.match(doc, /Appendix/);
    assert.match(doc, /Prepared by .* for /, "the report carries the brand band");
    assert.ok(ms.sent.length > 0 && ms.sent.every((x) => x.method === "GET"), "reads only");
    assert.equal(JSON.stringify(await s.store.listRecords("client/acme/health/dataverse/dev", 50)), before, "nothing new kept");
  });
});
