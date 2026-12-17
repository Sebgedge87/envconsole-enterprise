/**
 * Custom health rules: each kind of rule changes ratings and the score as expected, a run with no rules is
 * unchanged, and a preview can score the same run again because each finding keeps its rating before the rule.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseRules, scoreWithRules, unruled, type HealthRule, type RuledFinding } from "../modules/dataverse/health/rules.js";
import { defaultModel } from "../platform/health/score.js";

const findings: RuledFinding[] = [
  { id: "a", title: "A", rating: "green", detail: "ok" },
  { id: "b", title: "B", rating: "amber", detail: "some" },
  { id: "c", title: "C", rating: "green", detail: "few", support: [{ observation: "x", count: 12 }, { observation: "y", count: 3 }] },
  { id: "d", title: "D", rating: "red", detail: "bad" }
];
const checks = [{ id: "a", area: "configuration" as const }, { id: "b", area: "configuration" as const }, { id: "c", area: "design" as const }, { id: "d", area: "storage" as const }];
const sources = (id: string) => [id];
const score = (rules: HealthRule[]) => scoreWithRules({ findings, checks, total: 4, model: defaultModel, rules, sources });

describe("custom health rules", () => {
  it("leaves a run as it is with no rules", () => {
    const r = score([]);
    assert.deepEqual(r.findings.map((f) => f.rating), ["green", "amber", "green", "red"]);
    assert.ok(r.findings.every((f) => !f.rule));
    assert.equal(r.coverage.total, 4);
  });

  it("applies each kind of rule and says so on the finding", () => {
    const base = score([]).coverage.score!;
    const atLeast = score([{ check: "a", kind: "at-least", rating: "red" }]);
    assert.equal(atLeast.findings[0]!.rating, "red");
    assert.equal(atLeast.findings[0]!.ruledFrom, "green");
    assert.match(atLeast.findings[0]!.rule!, /Changed by rule: at least red/);
    assert.ok(atLeast.coverage.score! < base);
    // Never makes a finding better.
    assert.equal(score([{ check: "d", kind: "at-least", rating: "amber" }]).findings[3]!.rating, "red");

    const off = score([{ check: "d", kind: "off" }]);
    assert.equal(off.coverage.total, 3);
    assert.ok(!off.results.some((r) => r.id === "d"));
    assert.ok(off.coverage.score! > base);

    const points = score([{ check: "b", kind: "points", red: 40, amber: 30 }]);
    assert.deepEqual(points.model.overrides?.b, { red: 40, amber: 30 });
    assert.ok(points.coverage.score! < base);

    assert.equal(score([{ check: "c", kind: "count-over", over: 14, rating: "amber" }]).findings[2]!.rating, "amber");
    assert.equal(score([{ check: "c", kind: "count-over", over: 15, rating: "amber" }]).findings[2]!.rating, "green");
  });

  it("scores a ruled run again from the ratings before the rules", () => {
    const ruled = score([{ check: "a", kind: "at-least", rating: "amber" }]).findings;
    assert.deepEqual(unruled(ruled).map((f) => f.rating), ["green", "amber", "green", "red"]);
    const again = scoreWithRules({ findings: ruled, checks, total: 4, model: defaultModel, rules: [], sources });
    assert.equal(again.coverage.score, score([]).coverage.score);
  });

  it("refuses rules for checks that don't exist or with bad values", () => {
    const known = new Set(["a"]);
    assert.throws(() => parseRules([{ check: "zzz", kind: "off" }], known), /no check/);
    assert.throws(() => parseRules([{ check: "a", kind: "at-least", rating: "green" }], known), /amber or red/);
    assert.throws(() => parseRules([{ check: "a", kind: "points", red: 500, amber: 1 }], known), /0 to 100/);
    assert.deepEqual(parseRules([{ check: "a", kind: "count-over", over: 3.4, rating: "red" }], known), [{ check: "a", kind: "count-over", over: 3, rating: "red" }]);
  });
});
