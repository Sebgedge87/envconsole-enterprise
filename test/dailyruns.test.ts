/** Health checks and reports run once a day; repeats need a reason, or get today's copy. */
import assert from "node:assert/strict";
import { it } from "node:test";
import { GRAPH, graphReader } from "../connectors/graph/index.js";
import { HEALTH_HANDLERS, HEALTH_MANIFEST, sameDay, ukDay } from "../modules/dataverse/health/index.js";
import type { ModuleManifest } from "../platform/kernel/manifest.js";
import type { RouteHandler } from "../platform/http/server.js";
import { reportCopyKey } from "../platform/http/server.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

it("allows one complete run a day, then only the checks that weren't green", () => {
  const now = new Date("2026-12-29T15:00:00Z");
  const run = { at: "2026-12-29T09:00:00Z", incomplete: false, findings: [{ id: "a", rating: "red" }, { id: "b", rating: "green" }] } as never;
  assert.deepEqual(sameDay([], ["a"], now), { ok: true });
  assert.deepEqual(sameDay([run], ["a"], now), { ok: true }, "rerun after a fix");
  assert.equal(sameDay([run], ["a", "b"], now).ok, false);
  assert.equal(sameDay([{ ...(run as object), incomplete: true } as never], ["a", "b"], now).ok, true, "a stopped run doesn't count");
  assert.equal(sameDay([{ ...(run as object), at: "2026-12-28T09:00:00Z" } as never], ["a", "b"], now).ok, true);
  assert.equal(ukDay(new Date("2026-06-30T23:30:00Z")), "2026-07-01", "the UK day, in summer time");
});

it("refuses a second full health run the same day without a reason, and audits a reason", async () => {
  const s = await moduleServer([{ manifest: HEALTH_MANIFEST, handlers: HEALTH_HANDLERS }], fakeMicrosoft([]));
  try {
    const path = "/api/health/run?environment=dev";
    assert.equal((await s.call(path, "con", { method: "POST", body: {} })).status, 200);
    const second = await s.call(path, "con", { method: "POST", body: {} });
    assert.equal(second.status, 409);
    assert.match(second.json.error, /checked today/);
    assert.equal((await s.call(path, "con", { method: "POST", body: { again: true } })).status, 400, "running again needs a reason");
    assert.equal((await s.call(path, "con", { method: "POST", body: { again: true, reason: "Confirming the release" } })).status, 200);
    const audit = await s.call(`/api/admin/audit?month=${new Date().toISOString().slice(0, 7).replace("-", "")}`, "alex");
    assert.ok(audit.json.some((e: { what: string; detail?: { reason?: string } }) => e.what === "health.run-again" && e.detail?.reason === "Confirming the release"));
  } finally { s.close(); }
});

it("gives today's copy of a report that read Microsoft, unless asked to read again", async () => {
  const F = "reportcopy";
  const manifest: ModuleManifest = {
    id: F, version: "1.0.0", name: "Copy test", dependsOn: [], useCases: [],
    permissions: [{ id: "reportcopy.read", name: "Read", description: "Read." }],
    features: [{ id: F, name: "Copy test", plan: "essentials", useCases: [] }],
    routes: [{ method: "GET", path: "/api/reportcopy/book", permission: "reportcopy.read", feature: F }, { method: "GET", path: "/api/reportcopy/live", permission: "reportcopy.read", feature: F }],
    pages: [{ route: "#/x", title: "Copy test", group: "Tenant", permission: "reportcopy.read", feature: F }], jobs: [], mcpTools: [],
    reports: [{ id: "reportcopy.book", name: "Book", description: "Book.", audience: "internal", formats: ["xlsx"], feature: F, page: "#/x", route: "/api/reportcopy/book" }]
  };
  const handlers: Record<string, RouteHandler> = {
    "GET /api/reportcopy/book": async (c) => {
      const org = await graphReader((await c.systems()).use(GRAPH)).get<{ value: { id: string }[] }>("organization?$select=id");
      return { file: Buffer.from(`made from ${org.value.length}`), type: "application/octet-stream", name: "book.bin", brand: false };
    },
    "GET /api/reportcopy/live": async (c) => graphReader((await c.systems()).use(GRAPH)).get("organization?$select=id")
  };
  const ms = fakeMicrosoft([["GET", /organization/, 200, { value: [{ id: "t" }] }]]);
  const s = await moduleServer([{ manifest, handlers }], ms);
  try {
    const reads = () => ms.sent.filter((m) => m.url.includes("organization")).length;
    const first = await s.call("/api/reportcopy/book", "vic");
    assert.equal(first.status, 200, JSON.stringify(first.json));
    assert.equal(reads(), 1);
    const second = await s.call("/api/reportcopy/book", "vic");
    assert.equal(reads(), 1, "the second download is today's copy");
    assert.ok(second.headers.get("x-report-copy"));
    assert.equal(second.bytes.toString(), "made from 1");
    await s.call("/api/reportcopy/book?refresh=1", "vic");
    assert.equal(reads(), 2, "refresh reads Microsoft again");
    await s.call("/api/reportcopy/live", "vic");
    await s.call("/api/reportcopy/live", "vic");
    assert.equal(reads(), 4, "live pages always read");
    assert.notEqual(reportCopyKey("acme", new URL("http://x/api/a?env=dev")), reportCopyKey("acme", new URL("http://x/api/a?env=prod")));
    assert.equal(reportCopyKey("acme", new URL("http://x/api/a?b=1&a=2&refresh=1")), reportCopyKey("acme", new URL("http://x/api/a?a=2&b=1")));
  } finally { s.close(); }
});
