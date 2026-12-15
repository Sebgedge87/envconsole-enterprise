import { test } from "node:test";
import assert from "node:assert/strict";
import { checkSettings, fixedBetween, improvementsCsv, improvementsReport, licenceMonths, processByMonth, recordProcessDay, saveLicenceMonth, setImprovementSettings } from "../src/core/improvements.js";
import { requiredRole } from "../src/core/consoleroles.js";
import type { HealthTrendPoint } from "../src/core/healthtrend.js";
import type { Store } from "../src/core/store.js";
import { PROD } from "./helpers.js";

/** Tests for improvement stats: checks fixed, process completion, licences, page load, estimates and the report. */

function memoryStore(): Store {
  const records = new Map<string, Map<string, unknown>>();
  const state = new Map<string, string>();
  return {
    putRecord: async (col: string, id: string, data: unknown) => { if (!records.has(col)) records.set(col, new Map()); records.get(col)!.set(id, structuredClone(data)); },
    getRecord: async <T>(col: string, id: string) => records.get(col)?.get(id) as T | undefined,
    listRecords: async <T>(col: string, limit = 1000) => [...(records.get(col) ?? new Map()).entries()].sort(([a], [b]) => b.localeCompare(a)).slice(0, limit).map(([id, data]) => ({ id, data: data as T })),
    getState: async (k: string) => state.get(k),
    putState: async (k: string, v: string) => { state.set(k, v); }
  } as unknown as Store;
}

const point = (ranAt: string, score: number, findings: [string, string, string][], partial = false): HealthTrendPoint => ({
  ranAt, overall: "amber", days: 30, partial, score, red: findings.filter((f) => f[2] === "red").length, amber: findings.filter((f) => f[2] === "amber").length, green: findings.filter((f) => f[2] === "green").length,
  areas: [], findings: findings.map(([id, area, rag]) => ({ id, area: area as never, title: `Check ${id}`, rag: rag as never }))
});

test("checks fixed and checks that got worse between two runs", () => {
  const a = point("2026-07-01T00:00:00Z", 60, [["a", "processes", "red"], ["b", "design", "amber"], ["c", "alm", "green"], ["d", "data", "amber"]]);
  const b = point("2026-12-01T00:00:00Z", 80, [["a", "processes", "green"], ["b", "design", "green"], ["c", "alm", "amber"], ["d", "data", "red"]]);
  const r = fixedBetween(a, b);
  assert.deepEqual(r.fixed.map((f) => [f.id, f.from]), [["b", "amber"], ["a", "red"]]);
  assert.equal(r.worse, 2);
});

test("process completion by month", () => {
  const m = processByMonth([
    { day: "2026-11-30", flowSucceeded: 90, flowFailed: 10, pluginSucceeded: 0, pluginFailed: 2 },
    { day: "2026-12-01", flowSucceeded: 49, flowFailed: 1, pluginSucceeded: 5, pluginFailed: 0 },
    { day: "2026-12-02", flowSucceeded: 0, flowFailed: 0, pluginSucceeded: 0, pluginFailed: 0 }
  ]);
  assert.deepEqual(m.map((x) => [x.month, x.flowRuns, x.flowRate, x.pluginFailed, x.days]), [["2026-11", 100, 90, 2, 1], ["2026-12", 50, 98, 0, 2]]);
});

test("yesterday's runs are recorded once", async () => {
  const store = memoryStore();
  let reads = 0;
  const client = {
    getAll: async (path: string) => {
      reads++;
      if (path.startsWith("flowruns")) return [
        { flowrunid: "1", status: "Succeeded", starttime: "2026-12-09T10:00:00Z" }, { flowrunid: "2", status: "Failed", starttime: "2026-12-09T11:00:00Z" },
        { flowrunid: "3", status: "Succeeded", starttime: "2026-12-10T01:00:00Z" }];
      if (path.startsWith("plugintracelogs")) return [{ plugintracelogid: "p", typename: "Ex.Plugin", exceptiondetails: "boom", createdon: "2026-12-09T12:00:00Z", mode: 0 }];
      return [];
    },
    get: async () => ({})
  } as never;
  const now = new Date("2026-12-10T06:00:00Z");
  const d = await recordProcessDay(client, store, PROD, now);
  assert.deepEqual(d, { day: "2026-12-09", flowSucceeded: 1, flowFailed: 1, pluginSucceeded: 0, pluginFailed: 1 }, "only yesterday's runs");
  const before = reads;
  await recordProcessDay(client, store, PROD, now);
  assert.equal(reads, before, "kept, not read again");
});

test("the report: health, page load, process, licences, estimates and Excel", async () => {
  const store = memoryStore();
  const host = new URL(PROD.url).hostname;
  await store.putRecord(`healthtrend|${host}`, "1", point("2026-06-20T00:00:00Z", 60, [["a", "processes", "red"], ["b", "design", "amber"]]));
  await store.putRecord(`healthtrend|${host}`, "2", point("2026-09-20T00:00:00Z", 70, [["a", "processes", "amber"], ["b", "design", "amber"]]));
  await store.putRecord(`healthtrend|${host}`, "3", point("2026-11-20T00:00:00Z", 85, [["a", "processes", "green"], ["b", "design", "green"]]));
  await store.putRecord(`healthtrend|${host}`, "4", point("2026-12-02T00:00:00Z", 99, [["a", "processes", "green"]], true));
  await store.putRecord(`perf|${new URL(PROD.url).host}`, "2026-08", { month: "2026-08", views: 100, users: 5, avgMs: 3200, p95Ms: 9000 });
  await store.putRecord(`perf|${new URL(PROD.url).host}`, "2026-11", { month: "2026-11", views: 100, users: 5, avgMs: 2100, p95Ms: 6000 });
  await store.putRecord(`process|${new URL(PROD.url).host}`, "2026-08-01", { day: "2026-08-01", flowSucceeded: 80, flowFailed: 20, pluginSucceeded: 0, pluginFailed: 0 });
  await store.putRecord(`process|${new URL(PROD.url).host}`, "2026-11-01", { day: "2026-11-01", flowSucceeded: 95, flowFailed: 5, pluginSucceeded: 0, pluginFailed: 0 });
  const totals = (holders: number, reclaim: number) => ({ reclaim, check: 1, light: 2, "in-use": holders - reclaim - 3, holders });
  await saveLicenceMonth(store, { ranAt: "2026-08-05T00:00:00Z", environments: [], rows: [], notes: [], totals: totals(40, 6) });
  await saveLicenceMonth(store, { ranAt: "2026-12-05T00:00:00Z", environments: [], rows: [], notes: [], totals: totals(35, 1) });
  assert.equal((await licenceMonths(store)).length, 2);
  await setImprovementSettings(store, { licenceCost: 52.5, minutesPerFix: { processes: 60 } });
  const r = await improvementsReport(store, [PROD], "2026-07", "2026-12");
  const e = r.envs[0]!;
  assert.deepEqual([e.health!.from.score, e.health!.to.score, e.health!.fixed.length], [60, 85, 2], "starts from the last run before the period; partial runs left out");
  assert.equal(e.minutesPerWeek, 60 + 15);
  assert.deepEqual([e.pageLoad!.from.avgMs, e.pageLoad!.to.avgMs], [3200, 2100]);
  assert.deepEqual(e.process.map((m) => m.flowRate), [80, 95]);
  assert.deepEqual([r.licences!.freed, r.licences!.savingPerMonth], [5, 262.5]);
  assert.equal(r.hoursPerMonth, 5.4);
  const csv = improvementsCsv(r);
  assert.match(csv, /Health score,60,85,25/);
  assert.match(csv, /"Saving a month \(GBP, estimate\)",,262.5/);
});

test("estimates are checked, and only an admin changes them", () => {
  assert.throws(() => checkSettings({ licenceCost: -1 }), /0 to 10000/);
  assert.throws(() => checkSettings({ currency: "pounds" }), /three-letter/);
  assert.throws(() => checkSettings({ minutesPerFix: { nope: 1 } }), /isn't an area/);
  assert.equal(requiredRole("POST", "/api/improvements/settings"), "admin");
  assert.equal(requiredRole("GET", "/api/improvements"), "viewer");
});
