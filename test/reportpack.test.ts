/** The client report pack: summary first, every report with something to report on, then what was left out and why. */
import assert from "node:assert/strict";
import { it } from "node:test";
import { zipFiles } from "../platform/documents/zip.js";
import { packFormat, reportPath, summarySections } from "../platform/legacy/pack.js";
import { HttpError, type RouteHandler } from "../platform/http/server.js";
import type { ModuleManifest } from "../platform/kernel/manifest.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

const F = "packtest";
const manifest: ModuleManifest = {
  id: "packtest", version: "1.0.0", name: "Pack test", dependsOn: [],
  permissions: [{ id: "packtest.read", name: "Read", description: "Read." }, { id: "packtest.secret", name: "Secret", description: "Org admins only." }],
  features: [{ id: F, name: "Pack test", plan: "essentials", useCases: [] }],
  routes: [
    { method: "GET", path: "/api/packtest/env", permission: "packtest.read", feature: F },
    { method: "GET", path: "/api/packtest/month", permission: "packtest.read", feature: F },
    { method: "GET", path: "/api/packtest/empty", permission: "packtest.read", feature: F },
    { method: "GET", path: "/api/packtest/internal", permission: "packtest.read", feature: F }
  ],
  pages: [{ route: "#/packtest", title: "Pack test", group: "Data", permission: "packtest.read", feature: F }],
  tiles: [{ id: "score", name: "Health score", route: "#/packtest", permission: "packtest.read", feature: F }],
  jobs: [],
  reports: [
    { id: "t.env", name: "Per environment", audience: "client", formats: ["csv", "xlsx"], feature: F, description: "d", page: "#/packtest", route: "/api/packtest/env", ask: { environment: "env" } },
    { id: "t.month", name: "Monthly", audience: "both", formats: ["docx"], feature: F, description: "d", page: "#/packtest", route: "/api/packtest/month", ask: { month: "month" } },
    { id: "t.empty", name: "Not run yet", audience: "both", formats: ["xlsx"], feature: F, description: "d", page: "#/packtest", route: "/api/packtest/empty" },
    { id: "t.internal", name: "Team only", audience: "internal", formats: ["xlsx"], feature: F, description: "d", page: "#/packtest", route: "/api/packtest/internal" },
    { id: "t.page", name: "On its page", audience: "both", formats: ["xlsx"], feature: F, description: "d", page: "#/packtest" }
  ],
  mcpTools: [], useCases: []
};
const asked: string[] = [];
const handlers: Record<string, RouteHandler> = {
  "GET /api/packtest/env": async (c) => { asked.push(`env ${c.query.get("env")} ${c.query.get("format")}`); return { file: `rows for ${c.query.get("env")}`, type: "text/plain", name: "env.xlsx" }; },
  "GET /api/packtest/month": async (c) => { asked.push(`month ${c.query.get("month")}`); return { file: Buffer.from("PK-not-really-word"), type: "application/octet-stream", name: "monthly.docx" }; },
  "GET /api/packtest/empty": async () => { throw new HttpError(404, "There's no check yet."); },
  "GET /api/packtest/internal": async () => ({ file: "team", type: "text/plain", name: "team.xlsx" })
};
const tiles = { score: async () => ({ value: 71, sub: "Across 2 environments", tone: "warn" as const, trend: [{ at: "2026-11-01", v: 64 }, { at: "2026-12-01", v: 71 }], parts: [{ name: "PROD", v: 9 }, { name: "DEV", v: 3 }], partsLabel: "Findings by environment" }) };

it("makes the pack: summary first, each report through its route with the person's choices, left-out list last", async () => {
  const ms = fakeMicrosoft([]);
  const s = await moduleServer([{ manifest, handlers, tiles }], ms);
  try {
    const list = await s.call("/api/overview/reports", "vic");
    assert.ok((list.json.reports as { id: string }[]).some((r) => r.id === "platform.pack"), "the pack is listed, so Report delivery can make it monthly");

    const r = await s.call("/api/reports/pack?format=zip&month=2026-11&environments=prod", "vic");
    assert.equal(r.status, 200, r.bytes.toString());
    const names = zipFiles(r.bytes, () => true).map((f) => f.name);
    assert.equal(names[0], "01 Executive summary and contents.docx");
    assert.match(names.at(-1)!, /Left out and why\.txt$/);
    assert.ok(names.some((n) => /Per environment - PROD\.xlsx$/.test(n)), names.join("|"));
    assert.ok(names.some((n) => /Monthly\.docx$/.test(n)));
    assert.ok(!names.some((n) => /Team only/.test(n)), "client pack leaves out team-only reports");
    assert.deepEqual(asked.splice(0), ["env prod xlsx", "month 2026-11"]);
    const left = zipFiles(r.bytes, (n) => n.endsWith(".txt"))[0]!.data.toString();
    assert.match(left, /Not run yet: Nothing to report on yet: There's no check yet\./);
    assert.match(left, /On its page: Made on its page/);

    const team = await s.call("/api/reports/pack?format=zip&month=2026-11&audience=internal", "vic");
    const teamNames = zipFiles(team.bytes, () => true).map((f) => f.name);
    assert.ok(teamNames.some((n) => /Team only/.test(n)));
    assert.equal(teamNames.filter((n) => /Per environment/.test(n)).length, 2, "every environment by default");
    asked.length = 0;

    assert.equal((await s.call("/api/reports/pack?month=2026-13", "vic")).status, 400);
    assert.equal((await s.call("/api/reports/pack?month=2026-11&environments=elsewhere", "vic")).status, 404);
    assert.equal(ms.sent.length, 0, "the pack and its summary read nothing from Microsoft here");
  } finally { s.close(); }
});

it("summary sections: health score with trend, what needs attention, contents and left out", () => {
  const sections = summarySections([
    { id: "a/score", name: "Health score", route: "#/", value: 71, sub: "Across 2", tone: "warn", trend: [{ at: "x", v: 64 }, { at: "y", v: 71 }] },
    { id: "a/q", name: "Quotas & limits", route: "#/", empty: true }
  ], [{ report: "Monthly", file: "02 Monthly.docx" }, { report: "Not run", leftOut: "Nothing to report on yet" }], "client");
  assert.match(sections[0]!.text[0]!, /^Health score 71, up from 64\./);
  assert.deepEqual(sections.map((x) => x.heading), ["Summary", "At a glance", "Health score", "Contents", "Left out, and why"]);
  assert.equal(packFormat(["html", "xlsx"]), "xlsx");
  assert.equal(reportPath({ id: "x", name: "x", audience: "both", formats: ["xlsx"], feature: "f", description: "d", page: "#/x", route: "/api/x", ask: { environment: "env", month: "m" } }, "xlsx", "2026-11", "dev"), "/api/x?format=xlsx&env=dev&m=2026-11");
});
