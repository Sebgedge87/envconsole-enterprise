import { test } from "node:test";
import assert from "node:assert/strict";
import { bcReader, BC_RESOURCE } from "../src/core/bcread.js";
import { bcMonthlyAudits, runBcMonthlyAudit } from "../src/core/bcmonthly.js";
import { bcImprovements, improvementsReport } from "../src/core/improvements.js";
import { clientMessage, csmMessage, technicalMessage } from "../src/core/monthlymessage.js";
import { serviceReport } from "../src/core/servicereport.js";
import type { MonthlyAudit } from "../src/core/changes.js";
import type { Store } from "../src/core/store.js";
import { PROD, fakeFetch } from "./helpers.js";

/** The monthly audit's additions: Business Central audits, improvements and Power Pages, and how the messages and service report use them. */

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

const tokens = { token: async (r: string) => (r === BC_RESOURCE ? "bc-token" : "other") };

/** A tenant with one Business Central environment. `fixed` takes away the failed job and most SUPER users. */
function tenant(o: { fixed?: boolean } = {}) {
  return fakeFetch(({ url, method }) => {
    assert.equal(method, "GET", "only reads");
    const u = decodeURIComponent(url);
    if (u.endsWith("/applications/BusinessCentral/environments")) return { body: { value: [{ name: "Production", type: "Production", countryCode: "GB", applicationVersion: "26.0.5", status: "Active" }] } };
    if (u.endsWith("/environments/usedstorage")) return { body: { value: [{ environmentName: "Production", databaseStorageInKilobytes: 20 * 1_048_576 }] } };
    if (u.endsWith("/admin/v2.24/capacity")) return { body: { storageInKilobytes: 100 * 1_048_576 } };
    if (/\/apps(\/availableUpdates)?$/.test(u)) return { body: { value: [] } };
    if (/\/updates$/.test(u)) return { body: { value: [{ targetVersion: "26.2", available: true, selected: true, scheduleDetails: { selectedDateTime: "2027-01-15T22:00:00Z" } }] } };
    if (/settings\/upgrade$/.test(u)) return { body: {} };
    if (u.endsWith("/api/v2.0/companies")) return { body: { value: [{ id: "c1", displayName: "CRONUS UK" }] } };
    if (/\/extensions$/.test(u)) return { body: { value: [{ id: "e1", displayName: "Base Application", publisher: "Microsoft", versionMajor: 26, isInstalled: true, publishedAs: " Global" }] } };
    if (/\/users/.test(u)) return { body: { value: (o.fixed ? ["Sam"] : ["Sam", "Alex", "Jo", "Kim", "Lee", "Max"]).map((n) => ({ userSecurityId: n, userName: `${n}@EXAMPLE.COM`, displayName: `${n} Example`, state: "Enabled", userPermissions: [{ roleId: "SUPER", company: "" }] })) } };
    if (/scheduledJobs$/.test(u)) return { body: { value: o.fixed ? [] : [{ id: "j1", description: "Post sales", objectTypeToRun: "Codeunit", objectIdToRun: 80, status: "Error" }] } };
    return undefined;
  });
}

test("Business Central monthly audit: kept per month, fixed checks next month, skipped unless forced", async () => {
  const store = memoryStore();
  const first = await runBcMonthlyAudit(store, bcReader(tokens, tenant().fn as never), ["production"], "2026-10", { now: new Date("2026-11-01T05:00:00Z") });
  assert.deepEqual(first.errors, []);
  const oct = first.audits[0]!;
  assert.equal(oct.env.name, "Production");
  assert.equal(oct.superUsers, 6);
  assert.equal(oct.failedJobs, 1);
  assert.equal(oct.users, 6);
  assert.equal(oct.update?.targetVersion, "26.2");
  assert.ok(oct.red >= 1, "six SUPER users is red");
  assert.deepEqual(oct.fixed, [], "nothing to compare with yet");

  const nov = (await runBcMonthlyAudit(store, bcReader(tokens, tenant({ fixed: true }).fn as never), ["Production"], "2026-11", { now: new Date("2026-12-01T05:00:00Z") })).audits[0]!;
  assert.equal(nov.previousScore, oct.score);
  assert.ok(nov.fixed.length >= 1, "the checks red last month and passing now are fixed");
  assert.ok((nov.score ?? 0) > (oct.score ?? 0));

  const again = await runBcMonthlyAudit(store, bcReader(tokens, tenant().fn as never), ["Production"], "2026-11");
  assert.deepEqual(again.skipped, ["Production"]);
  assert.equal((await bcMonthlyAudits(store, "Production")).length, 2);

  const missing = await runBcMonthlyAudit(store, bcReader(tokens, tenant().fn as never), ["Nowhere"], "2026-11");
  assert.match(missing.errors[0]!, /Nowhere: not found/);

  // Improvements: from October to November.
  const imp = bcImprovements("Production", await bcMonthlyAudits(store, "Production"), "2026-11", "2026-11")!;
  assert.equal(imp.from.month, "2026-10");
  assert.equal(imp.to.month, "2026-11");
  assert.deepEqual(imp.fixed, nov.fixed);
  const report = await improvementsReport(store, [], "2026-11", "2026-11", ["Production"]);
  assert.equal(report.bc?.[0]?.env, "Production");

  // The messages and the service report have a Business Central section.
  const tech = technicalMessage("2026-11", [], [nov]);
  assert.equal(tech.sections[0]!.heading, "Business Central: Production");
  assert.match(tech.sections[0]!.lines.join(" "), /fixed/);
  assert.match(clientMessage("2026-11", [], {}, [nov]).sections[0]!.lines.join(" "), /now fixed/);
  assert.match(csmMessage("2026-11", [], [nov]).sections[0]!.heading, /^Business Central Production: /);
  const svc = serviceReport({ month: "2026-11", pairs: [], bc: [nov], today: "2026-12-02" });
  assert.match(svc.sections[0]!.table!.rows[0]![0]!, /Business Central Production/);
  assert.ok(svc.sections.find((s) => s.heading === "What got better")!.table!.rows.some((r) => r[0] === "Business Central Production"));
  assert.match(svc.sections.find((s) => s.heading === "What's coming")!.text.join(" "), /updated to 26\.2/);
});

const audit = (over: Partial<MonthlyAudit>): MonthlyAudit => ({
  id: "2026-11", env: { name: "Example Live", url: PROD.url }, ranAt: "2026-12-01T05:00:00Z", files: [], errors: [],
  changes: { month: "2026-11", days: 30, daysWithChanges: 0, counts: { added: 0, changed: 0, removed: 0, total: 0 } as never, byArea: {}, byPerson: [], bySolution: [], perDay: [] },
  ...over
});

test("improvements and Power Pages in the Dataverse audit reach every message and the service report", () => {
  const a = audit({ improvements: { fixed: 3, worse: 1, titles: ["Audit is on", "Old plugins", "Classic workflows"], minutesPerWeek: 45 }, powerPages: { sites: 2, red: 1, amber: 2, changes: 5 } });
  const tech = technicalMessage("2026-11", [{ audit: a }]).sections[0]!.lines.join(" ");
  assert.match(tech, /Improvements: 3 checks fixed in the month, 1 worse; about 45 minutes a week/);
  assert.match(tech, /Power Pages: 2 sites, 1 red and 2 amber findings, 5 changes/);
  const client = clientMessage("2026-11", [{ audit: a }]).sections[0]!.lines.join(" ");
  assert.match(client, /3 items from the health check were fixed/);
  assert.match(client, /2 websites were checked too: 1 item needs attention/);
  const csm = csmMessage("2026-11", [{ audit: a }]).sections[0]!.lines.join(" ");
  assert.match(csm, /Value: 3 checks fixed/);
  assert.match(csm, /Risk: 1 red Power Pages finding/);
  const svc = serviceReport({ month: "2026-11", pairs: [{ audit: a }], today: "2026-12-02" });
  assert.match(svc.sections.find((s) => s.heading === "Health")!.text.join(" "), /Power Pages\): 2 sites checked/);
});

test("an empty audit no longer promises more next month", () => {
  const client = clientMessage("2026-11", [{ audit: audit({ changes: { month: "2026-11", days: 0, daysWithChanges: 0, counts: { added: 0, changed: 0, removed: 0, total: 0 } as never, byArea: {}, byPerson: [], bySolution: [], perDay: [] } }) }]);
  assert.doesNotMatch(client.sections[0]!.lines.join(" "), /next month/);
});
