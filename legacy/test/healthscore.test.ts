import { test } from "node:test";
import assert from "node:assert/strict";
import { bandOf, healthScore, scoreModel } from "../src/core/healthscore.js";
import { trendPointOf } from "../src/core/healthtrend.js";
import { renderHealthHtml } from "../src/core/healthreport.js";
import type { EnvHealthCheck } from "../src/core/health.js";

/** Tests for the health score: area scores, weights, the security cap, bands, areas not run, and where it's shown. */

const area = (id: string, red = 0, amber = 0, notRun = false) => ({ id, name: id, red, amber, ...(notRun ? { notRun: true } : {}) });
const ALL = ["security", "processes", "alm", "integration", "design", "data", "powerpages", "code"];

test("a clean run scores 100, Good", () => {
  const s = healthScore(ALL.map((id) => area(id)));
  assert.equal(s.value, 100);
  assert.equal(s.label, "Good");
});

test("each red costs 15 and each amber 5 in its area, weighted across areas", () => {
  // Failures area (weight 20 of 110 with every area run): 2 red + 2 amber = 60. Overall = 100 - 20/110 * 40 ≈ 93.
  const s = healthScore(ALL.map((id) => (id === "processes" ? area(id, 2, 2) : area(id))));
  assert.equal(s.areas.find((a) => a.id === "processes")!.score, 60);
  assert.equal(s.value, Math.round(100 - (20 / 110) * 40));
  assert.equal(healthScore([area("data", 10)]).areas[0]!.score, 0, "never below 0");
});

test("a red security finding caps the score at 69", () => {
  const s = healthScore(ALL.map((id) => (id === "security" ? area(id, 1) : area(id))));
  assert.equal(s.value, 69);
  assert.equal(s.capped, true);
  assert.equal(s.label, "Needs attention");
});

test("areas not run don't count, Microsoft's rule sets never do, and nothing run means no score", () => {
  assert.equal(healthScore([area("code", 2), area("security", 0, 0, true), area("rulesets", 5)]).value, 70);
  assert.equal(healthScore([area("rulesets", 1)]).value, null);
});

test("bands", () => {
  assert.deepEqual([85, 84, 70, 69, 50, 49].map(bandOf), ["good", "fair", "fair", "attention", "attention", "poor"]);
});

test("the trend point and the HTML report carry the score", () => {
  const check = { env: "DEV", label: "DEV", url: "https://x.crm.dynamics.com", managed: false, ranAt: "2026-12-01T00:00:00Z", days: 30, overall: "amber", areas: [...ALL, "rulesets"].map((id) => ({ ...area(id, 0, id === "alm" ? 2 : 0), rag: id === "alm" ? "amber" : "green", green: 1 })), findings: [], inventory: [] } as unknown as EnvHealthCheck;
  assert.equal(trendPointOf(check).score, 99);
  assert.match(renderHealthHtml([check]), /Health score<\/div><div class="v sv">99<span> \/100 · Good/);
});

test("a changed model: weights (0 leaves an area out), points per finding and no security cap", () => {
  const areas = [area("security", 1), area("code", 0, 4)];
  assert.equal(healthScore(areas).value, Math.min(69, Math.round((85 * 25 + 80 * 5) / 30)));
  const m = scoreModel({ weights: { code: 0 }, red: 30, securityCap: null });
  const s = healthScore(areas, m);
  assert.deepEqual([s.value, s.capped, s.areas.map((a) => a.id)], [70, false, ["security"]]);
  assert.throws(() => scoreModel({ weights: Object.fromEntries(ALL.map((id) => [id, 0])) }), /above 0/);
  assert.throws(() => scoreModel({ amber: -1 }), /0 to 100/);
});

test("each check can have its own points, or be turned off (left out of the score, and of the security cap)", () => {
  const areas = [area("security", 1, 1), area("alm", 0, 2)];
  const findings = [
    { area: "security", rag: "red", check: "c13" }, { area: "security", rag: "amber", check: "c14" },
    { area: "alm", rag: "amber", check: "c22" }, { area: "alm", rag: "amber", check: "c23" },
    { area: "alm", rag: "red", check: "c24", error: "couldn't run" }
  ];
  // The defaults with findings give the same as the counts.
  assert.equal(healthScore(areas, scoreModel(), findings).value, healthScore(areas).value);
  const m = scoreModel({ checks: { c13: { off: true }, c22: { amber: 20 }, c23: { amber: "" } } });
  assert.deepEqual(m.checks, { c13: { off: true }, c22: { amber: 20 } });
  const s = healthScore(areas, m, findings);
  assert.deepEqual(s.areas.map((a) => [a.id, a.score]), [["security", 95], ["alm", 75]]);
  assert.equal(s.capped, false, "the red security finding's check is off");
  assert.deepEqual(s.turnedOff, ["c13"]);
  assert.throws(() => scoreModel({ checks: { nope: { off: true } } }), /isn't a check/);
  assert.throws(() => scoreModel({ checks: { c1: { red: 101 } } }), /0 to 100/);
});

test("each run keeps its model, the trend keeps each area's score, and findings are grouped by component", async () => {
  const { findingsByComponent } = await import("../src/core/health.js");
  const model = scoreModel({ checks: { c2: { off: true } } });
  const ev = (group: string) => ({ label: "x", group });
  const findings = [
    { id: "a", area: "alm", title: "Unmanaged changes", rag: "red", check: "c1", summary: "", criteria: "", evidence: [ev("ex"), ev("ex"), ev("ab")] },
    { id: "b", area: "design", title: "Classic workflows", rag: "amber", check: "c3", summary: "", criteria: "", evidence: [ev("ab")] },
    { id: "c", area: "design", title: "Turned off one", rag: "red", check: "c2", summary: "", criteria: "", evidence: [ev("zz")] },
    { id: "d", area: "design", title: "Passed", rag: "green", check: "c4", summary: "", criteria: "", evidence: [ev("ok")] }
  ] as never;
  const comps = findingsByComponent(findings, model);
  assert.deepEqual(comps.map((c) => [c.name, c.red, c.amber, c.items]), [["ab", 1, 1, 2], ["ex", 1, 0, 2]]);
  assert.deepEqual(comps[0]!.findings.map((f) => f.title), ["Unmanaged changes", "Classic workflows"]);
  const check = { env: "DEV", label: "DEV", url: "https://x.crm.dynamics.com", managed: false, ranAt: "2026-12-01T00:00:00Z", days: 30, overall: "red",
    areas: [{ ...area("alm", 1), rag: "red", green: 0 }, { ...area("design", 1, 1), rag: "red", green: 1 }], findings, inventory: [], scoreModel: model } as unknown as EnvHealthCheck;
  const p = trendPointOf(check);
  assert.deepEqual(p.areas.map((a) => [a.id, a.score]), [["alm", 85], ["design", 95]]);
  assert.deepEqual(p.turnedOff, ["c2"]);
});
