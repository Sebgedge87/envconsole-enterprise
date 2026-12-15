import { test } from "node:test";
import assert from "node:assert/strict";
import { activityBetween, monthSpan, type UserActivity } from "../src/core/useractivity.js";

/** Tests for chosen spans of months (User activity, Usage & performance). */

const NOW = new Date("2026-12-10T12:00:00Z");

test("month spans: presets back from this month, or a chosen first and last month", () => {
  assert.deepEqual(monthSpan("6", NOW), { read: 6, from: "2026-07", to: "2026-12" });
  assert.deepEqual(monthSpan(undefined, NOW), { read: 12, from: "2026-01", to: "2026-12" });
  assert.deepEqual(monthSpan("2026-03..2026-05", NOW), { read: 10, from: "2026-03", to: "2026-05" }, "read back to March, show March to May");
  assert.deepEqual(monthSpan("2026-12..2026-12", NOW), { read: 1, from: "2026-12", to: "2026-12" });
  assert.throws(() => monthSpan("2026-05..2026-03", NOW), /on or before/);
  assert.throws(() => monthSpan("2026-11..2027-01", NOW), /future/);
  assert.throws(() => monthSpan("2024-01..2024-03", NOW), /two years/);
  assert.throws(() => monthSpan("30", NOW), /1-24/);
  assert.throws(() => monthSpan("2026-13..2026-14", NOW), /1-24/);
});

test("a report is cut to the chosen months, people and notes alike", () => {
  const a: UserActivity = {
    env: "PROD", url: "https://org.crm11.dynamics.com", months: ["2026-09", "2026-10", "2026-11", "2026-12"], accessLogged: true, capped: ["2026-09", "2026-11"], fromStore: ["2026-10"],
    people: [{ userId: "u1", name: "Sam Example", months: [{ days: 1, signIns: 1 }, { days: 2, signIns: 3 }, { days: 3, signIns: 4 }, { days: 0, signIns: 0 }], avgDays: 2 } as never]
  };
  const r = activityBetween(a, "2026-10", "2026-11");
  assert.deepEqual(r.months, ["2026-10", "2026-11"]);
  assert.deepEqual(r.people[0]!.months, [{ days: 2, signIns: 3 }, { days: 3, signIns: 4 }]);
  assert.deepEqual([r.capped, r.fromStore], [["2026-11"], ["2026-10"]]);
});
