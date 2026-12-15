import { test } from "node:test";
import assert from "node:assert/strict";
import { getAppInsights, keptPageLoads, loginSummary, monthlyKql, pageLoads, setAppInsights, slowestKql, usageWorkbook } from "../src/core/usage.js";
import { monthlyAudit } from "../src/core/changes.js";
import { requiredRole } from "../src/core/consoleroles.js";
import type { Store } from "../src/core/store.js";
import { PROD } from "./helpers.js";

/** Tests for usage and performance: sign-ins by month, page loads from Application Insights, kept months. */

function memoryStore(): Store {
  const records = new Map<string, Map<string, unknown>>();
  const state = new Map<string, string>();
  return {
    putRecord: async (col: string, id: string, data: unknown) => {
      if (!records.has(col)) records.set(col, new Map());
      records.get(col)!.set(id, structuredClone(data));
    },
    getRecord: async <T>(col: string, id: string) => records.get(col)?.get(id) as T | undefined,
    listRecords: async <T>(col: string, limit = 1000) =>
      [...(records.get(col) ?? new Map()).entries()].sort(([a], [b]) => a.localeCompare(b)).slice(0, limit).map(([id, data]) => ({ id, data: data as T })),
    getState: async (k: string) => state.get(k),
    putState: async (k: string, v: string) => { state.set(k, v); }
  } as unknown as Store;
}

const APP = "11111111-2222-3333-4444-555555555555";

test("sign-ins by month: people who signed in, sign-ins and days active", () => {
  const s = loginSummary({ months: ["2026-11", "2026-12"], people: [
    { months: [{ days: 3, signIns: 5 }, { days: 0, signIns: 0 }] }, { months: [{ days: 10, signIns: 12 }, { days: 2, signIns: 2 }] }
  ] as never });
  assert.deepEqual(s, [{ month: "2026-11", activeUsers: 2, signIns: 17, daysActive: 13 }, { month: "2026-12", activeUsers: 1, signIns: 2, daysActive: 2 }]);
});

test("the Application ID: only a GUID, and can be cleared", async () => {
  const store = memoryStore();
  await assert.rejects(setAppInsights(store, PROD.url, "my-app"), /isn't an Application ID/);
  await setAppInsights(store, PROD.url, APP);
  assert.equal(await getAppInsights(store, PROD.url), APP);
  await setAppInsights(store, PROD.url, "");
  assert.equal(await getAppInsights(store, PROD.url), undefined);
});

test("page loads: read with GET queries, finished months kept, current month not", async () => {
  const store = memoryStore();
  const calls: { url: string; method: string }[] = [];
  const answer = (cols: string[], rows: unknown[][]) => ({ ok: true, status: 200, text: async () => JSON.stringify({ tables: [{ columns: cols.map((name) => ({ name })), rows }] }) });
  const fetchImpl = async (url: string, init: { method: string }) => {
    calls.push({ url, method: init.method });
    const q = decodeURIComponent(new URL(url).searchParams.get("query") ?? "");
    if (q.includes("by month")) return answer(["month", "views", "users", "avgMs", "p95Ms"], [["2026-11-01T00:00:00Z", 900, 40, 1820.4, 4100], ["2026-12-01T00:00:00Z", 300, 30, 1500, 3500]]);
    return answer(["page", "tbl", "views", "avgMs", "p95Ms"], [["Case main", "incident", 120, 3100, 7000]]);
  };
  const p = await pageLoads(store, PROD.url, APP, { now: new Date("2026-12-10T08:00:00Z"), months: 3, fetchImpl, token: async () => "t" });
  assert.deepEqual(p.map((m) => [m.month, m.avgMs, m.p95Ms]), [["2026-11", 1820, 4100], ["2026-12", 1500, 3500]]);
  assert.deepEqual(p.at(-1)!.slowest, [{ page: "Case main", table: "incident", views: 120, avgMs: 3100, p95Ms: 7000 }]);
  assert.ok(calls.every((c) => c.method === "GET" && c.url.startsWith(`https://api.applicationinsights.io/v1/apps/${APP}/query`)));
  assert.deepEqual((await keptPageLoads(store, PROD.url)).map((m) => m.month), ["2026-11"], "the current month isn't kept");
  assert.match(monthlyKql("2026-10-01"), /^pageViews \| where timestamp >= datetime\(2026-10-01\)/);
  assert.match(slowestKql("2026-12-01", "2027-01-01"), /top 10 by p95Ms desc/);
  assert.ok(usageWorkbook([{ env: "PROD", signIns: [], pages: p }]).length > 1000);
  await assert.rejects(pageLoads(store, PROD.url, "nope"), /isn't set or isn't valid/);

  const audit = await monthlyAudit(store, PROD, "2026-11", {}, { now: new Date("2026-12-01T05:00:00Z") });
  assert.deepEqual(audit.pageLoad, { avgMs: 1820, p95Ms: 4100, views: 900 });
});

test("roles: anyone can see usage; connecting Application Insights is admin only", () => {
  assert.equal(requiredRole("GET", "/api/usage"), "viewer");
  assert.equal(requiredRole("POST", "/api/usage/appinsights"), "admin");
});
