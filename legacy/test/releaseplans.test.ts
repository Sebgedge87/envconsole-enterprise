import { test } from "node:test";
import assert from "node:assert/strict";
import {
  fetchReleasePlans, impactWorkbook, isAutomatic, loadReleasePlans, nextStage, parseReleasePlans, planDate, releaseImpact, saveReleasePlans, type ReleasePlanItem
} from "../src/core/releaseplans.js";
import { releaseAlerts } from "../src/core/monitoring.js";
import { tablesWorkbook } from "../src/core/sheetexport.js";
import { monthlyAudit } from "../src/core/changes.js";
import { saveDiscovery, type DiscoverySnapshot } from "../src/core/cmdb.js";
import { requiredRole } from "../src/core/consoleroles.js";
import type { Store } from "../src/core/store.js";
import { PROD } from "./helpers.js";

/** Tests for release wave impact: reading the planner's files, dates, matching to an environment, alerts and the audit. */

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

const HEAD = ["Product name", "Feature name", "Investment area", "Enabled for", "Early access date", "Public preview date", "GA date", "GA Release Wave", "Release Plan ID", "Feature details"];
const ROWS = [
  ["Dynamics 365 Customer Service", "Improved case form layout", "Agent experience", "Users, automatically", "", "11/2/2026", "1/15/2027", "2026 release wave 2", "rp-1", "<p>A cleaner case form.</p>"],
  ["Dynamics 365 Sales", "Forecasting for opportunities", "Forecasting", "Users by admins, makers, or analysts", "", "TBD", "Mar 2027", "2027 release wave 1", "rp-2", ""],
  ["Power Automate", "Cloud flows run faster", "Performance", "Admins, makers, marketers, or analysts, automatically", "", "", "12/20/2026", "2026 release wave 2", "rp-3", ""],
  ["Dynamics 365 Field Service", "Work order scheduling board", "Scheduling", "Users, automatically", "", "", "1/10/2027", "2026 release wave 2", "rp-4", ""],
  ["Power Apps", "Old feature", "Maker", "Users, automatically", "", "", "1/10/2025", "2025 release wave 1", "rp-5", ""]
];
const csvText = [HEAD, ...ROWS].map((r) => r.map((c) => `"${c.replace(/"/g, '""')}"`).join(",")).join("\r\n");

test("the planner's download is read from CSV, Excel and JSON alike, whatever the column order", () => {
  const fromCsv = parseReleasePlans(Buffer.from(csvText), "plans.csv");
  assert.equal(fromCsv.length, 5);
  assert.deepEqual(fromCsv[0], { id: "rp-1", product: "Dynamics 365 Customer Service", feature: "Improved case form layout", area: "Agent experience", enabledFor: "Users, automatically",
    earlyAccess: undefined, preview: "11/2/2026", ga: "1/15/2027", wave: "2026 release wave 2", details: "A cleaner case form." });
  assert.equal(fromCsv[1]!.preview, undefined, "TBD is no date");
  const book = tablesWorkbook([{ title: "Release plans", csv: csvText }], "Release planner");
  assert.deepEqual(parseReleasePlans(book, "plans.xlsx").map((x) => x.id), fromCsv.map((x) => x.id));
  const json = { results: [{ "Product name": "Power Apps", "Feature name": "Copilot in forms", "Enabled for": "Users, automatically", "GA date": "2027-02-01", "Release Plan ID": "j1" }] };
  assert.deepEqual(parseReleasePlans(Buffer.from(JSON.stringify(json))).map((x) => [x.id, x.ga]), [["j1", "2027-02-01"]]);
  assert.throws(() => parseReleasePlans(Buffer.from("a,b\n1,2")), /No release plans found/);
});

test("dates in the planner's forms, and the next stage from today", () => {
  assert.equal(planDate("11/2/2026"), "2026-11-02");
  assert.equal(planDate("2026-11-02T00:00:00Z"), "2026-11-02");
  assert.equal(planDate("Mar 2027"), "2027-03-01");
  assert.equal(planDate("October 2026"), "2026-10-01");
  assert.equal(planDate("46000"), "2025-12-09");
  assert.equal(planDate("2026 release wave 2"), undefined);
  const it = { preview: "11/2/2026", ga: "1/15/2027" } as ReleasePlanItem;
  assert.deepEqual(nextStage(it, "2026-10-01"), { stage: "Preview", date: "2026-11-02" });
  assert.deepEqual(nextStage(it, "2026-12-10"), { stage: "Generally available", date: "2027-01-15" });
  assert.deepEqual(nextStage(it, "2027-06-01"), { stage: "Generally available", date: "2027-01-15" }, "past ones give the last stage");
  assert.equal(isAutomatic({ enabledFor: "Admins, makers, marketers, or analysts, automatically" } as ReleasePlanItem), true);
  assert.equal(isAutomatic({ enabledFor: "Users by admins, makers, or analysts" } as ReleasePlanItem), false);
});

const snapshot = (): DiscoverySnapshot => ({
  id: "0000000000000001", capturedAt: "2026-12-09T06:30:00Z", since: "2026-12-08T06:30:00Z", env: { name: "PROD", url: PROD.url, managed: true }, incidents: [], errors: {},
  solutions: [
    { id: "s1", uniqueName: "msdynce_Service", name: "Customer Service", version: "9.2", managed: true, publisher: "microsoftdynamics", publisherName: "Microsoft", microsoft: true },
    { id: "s2", uniqueName: "msdynce_Sales", name: "Sales", version: "9.2", managed: true, publisher: "microsoftdynamics", publisherName: "Microsoft", microsoft: true },
    { id: "s3", uniqueName: "ex_core", name: "Example Core", version: "1.0", managed: true, publisher: "examplepartner", publisherName: "Example Partner", microsoft: false }
  ],
  components: [
    { key: "60:f1", id: "f1", type: 60, typeName: "Form", name: "Case main (Example)", table: "incident", solutions: ["ex_core"] },
    { key: "26:v1", id: "v1", type: 26, typeName: "View", name: "My open cases", table: "incident", solutions: ["ex_core"] },
    { key: "29:w1", id: "w1", type: 29, typeName: "Process / flow", name: "Send invoice", solutions: ["ex_core"] },
    { key: "60:f2", id: "f2", type: 60, typeName: "Form", name: "Account main", table: "account", solutions: ["ex_core"] }
  ]
});

test("matching: only products the environment has (and the platform), from today, with your components on the tables named", () => {
  const items = parseReleasePlans(Buffer.from(csvText), "plans.csv");
  const r = releaseImpact(items, snapshot(), "2026-12-10");
  assert.deepEqual(r.map((x) => x.item.id), ["rp-3", "rp-1", "rp-2"], "automatic and touching yours first, soonest first; Field Service isn't installed; old ones left out");
  const caseForm = r[1]!;
  assert.deepEqual(caseForm.components.map((c) => c.name), ["Case main (Example)"], "the case table's forms only, as the feature names a form");
  assert.match(caseForm.because, /Customer Service is installed; 1 of your components on incident/);
  assert.deepEqual(caseForm.next, { stage: "Generally available", date: "2027-01-15" });
  assert.deepEqual(r[0]!.components.map((c) => c.name), ["Send invoice"], "a flows feature names your flows");
  assert.match(r[0]!.because, /every environment/);
  assert.deepEqual(r[2]!.components, []);
  assert.deepEqual(releaseImpact(items, snapshot(), "2026-12-10", { horizonDays: 30 }).map((x) => x.item.id), ["rp-3"], "a 30-day window");
  assert.ok(impactWorkbook([{ env: "PROD", impacts: r }]).length > 1000);
});

test("alerts: automatic changes touching your components within 30 days, one each", () => {
  const items = parseReleasePlans(Buffer.from(csvText), "plans.csv");
  const a = releaseAlerts(items, snapshot(), PROD, new Date("2026-12-10T08:00:00Z"));
  assert.deepEqual(a.map((x) => [x.id, x.kind, x.route]), [["PROD|release|rp-3|Generally available", "release", "#/releasewave"]]);
  assert.match(a[0]!.title, /turns on automatically \(Generally available, 2026-12-20\)/);
  assert.deepEqual(releaseAlerts([], snapshot(), PROD, new Date()), []);
});

test("saving replaces the plans before; the monthly audit counts what's coming", async () => {
  const store = memoryStore();
  assert.deepEqual(await loadReleasePlans(store), { items: [] });
  const items = parseReleasePlans(Buffer.from(csvText), "plans.csv");
  await saveReleasePlans(store, items, "Imported from plans.csv", new Date("2026-12-01T00:00:00Z"));
  await saveReleasePlans(store, items.slice(0, 2), "Imported from plans.csv", new Date("2026-12-02T00:00:00Z"));
  const kept = await loadReleasePlans(store);
  assert.deepEqual(kept.items.map((x) => x.id), ["rp-1", "rp-2"]);
  assert.equal(kept.meta?.count, 2);
  await saveDiscovery(store, snapshot());
  const audit = await monthlyAudit(store, PROD, "2026-11", {}, { now: new Date("2026-11-25T05:00:00Z") });
  assert.deepEqual(audit.releases && [audit.releases.coming, audit.releases.automatic, audit.releases.touchYours], [1, 1, 1], "within 90 days: the case form (Sales' is in March)");
});

test("fetching from Microsoft: a plain message when it isn't release plans", async () => {
  const ok = (body: string) => (async () => ({ ok: true, status: 200, text: async () => body })) as unknown as typeof fetch;
  const got = await fetchReleasePlans(ok(JSON.stringify({ results: [{ "Product name": "Power Apps", "Feature name": "X", "Release Plan ID": "a" }] })));
  assert.equal(got.length, 1);
  await assert.rejects(fetchReleasePlans(ok("<html>sign in</html>")), /import the file instead/);
  await assert.rejects(fetchReleasePlans((async () => { throw new Error("getaddrinfo ENOTFOUND"); }) as unknown as typeof fetch), /Couldn't reach/);
});

test("roles: anyone can see the impact; importing changes the console's data", () => {
  assert.equal(requiredRole("GET", "/api/releaseplans"), "viewer");
  assert.equal(requiredRole("POST", "/api/releaseplans/import"), "operator");
});
