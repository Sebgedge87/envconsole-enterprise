import { test } from "node:test";
import assert from "node:assert/strict";
import {
  byDepartment, DEPARTMENTS, departmentDigest, linkPlans, loadMessageCenter, mcAlerts, readMessageCenter, toMessage, wantedBy, type McMessage
} from "../src/core/messagecenter.js";
import { digestMessage, type WeeklyDigest } from "../src/core/digest.js";
import { releaseReport } from "../src/core/releasereport.js";
import { runMonitoringCycle } from "../src/core/monitoring.js";
import { GraphReadError, type GraphRead } from "../src/core/graphread.js";
import { requiredRole } from "../src/core/consoleroles.js";
import type { ReleasePlanItem, ReleaseImpact } from "../src/core/releaseplans.js";
import type { Store } from "../src/core/store.js";
import { PROD } from "./helpers.js";

/** Tests for Message Center: reading, classifying, linking to release plans, departments, alerts and the digests. */

const raw = (id: string, title: string, o: Record<string, unknown> = {}) => ({
  id, title, services: ["Dynamics 365 Apps"], tags: ["User impact"], category: "planForChange", isMajorChange: false,
  startDateTime: "2026-12-01T00:00:00Z", actionRequiredByDateTime: null, lastModifiedDateTime: "2026-12-08T10:00:00Z",
  body: { content: "<p>Improved case form layout&nbsp;arrives &amp; turns on.</p>" }, ...o
});

test("a post is kept only when it's about the products covered, classified with the digest's areas and flags", () => {
  assert.equal(toMessage(raw("MC1", "Teams meeting recap", { services: ["Microsoft Teams"] })), undefined);
  assert.ok(toMessage(raw("MC1", "Teams meeting recap", { services: ["Microsoft Teams"] }), true), "all keeps it");
  const m = toMessage(raw("MC2", "Retiring the legacy case form", { tags: ["Retirement", "Admin impact"], actionRequiredByDateTime: "2027-01-15T00:00:00Z" }))!;
  assert.equal(m.area, "Dynamics 365");
  assert.ok(m.flags.includes("deprecation"));
  assert.equal(m.actBy, "2027-01-15");
  assert.equal(m.summary, "Improved case form layout arrives & turns on.");
  assert.equal(m.link, "https://admin.microsoft.com/#/MessageCenter/:/messages/MC2");
  assert.equal(toMessage(raw("MC3", "Copilot Studio agents get new triggers", { services: ["Microsoft Copilot Studio"] }))!.area, "Copilot Studio");
  assert.equal(toMessage(raw("MC4", "Business Central 2027 wave 1", { services: ["Dynamics 365 Business Central"] }))!.area, "Business Central");
});

test("reading follows Graph's pages (GET, the host stripped); a 403 names the permission", async () => {
  const paths: string[] = [];
  const graph = (async (path: string) => {
    paths.push(path);
    return paths.length === 1 ? { value: [raw("MC1", "Power Apps update")], "@odata.nextLink": "https://graph.microsoft.com/v1.0/admin/serviceAnnouncement/messages?$skiptoken=x" } : { value: [raw("MC2", "Power Automate update", { lastModifiedDateTime: "2026-12-09T00:00:00Z" })] };
  }) as GraphRead;
  const got = await readMessageCenter(graph, new Date("2026-12-10T00:00:00Z"));
  assert.deepEqual(got.map((m) => m.id), ["MC2", "MC1"], "newest first");
  assert.match(paths[0]!, /^\/v1\.0\/admin\/serviceAnnouncement\/messages\?\$filter=lastModifiedDateTime%20ge%202026-09-11/);
  assert.equal(paths[1], "/v1.0/admin/serviceAnnouncement/messages?$skiptoken=x");
  await assert.rejects(readMessageCenter((async () => { throw new GraphReadError("no", 403); }) as GraphRead), /ServiceMessage\.Read\.All/);
});

const msg = (id: string, o: Partial<McMessage> = {}): McMessage => ({ ...toMessage(raw(id, `Post ${id}`))!, ...o });

test("posts link to the release plan features they announce", () => {
  const plans = [{ id: "rp-1", feature: "Improved case form layout" }, { id: "rp-2", feature: "Short" }] as ReleasePlanItem[];
  const [a] = linkPlans([msg("MC1")], plans);
  assert.deepEqual(a!.plans, ["rp-1"], "named in the body; short names are ignored");
});

test("departments: the digest's role groups; a post goes to each department that covers its area or flags, act-by first", () => {
  assert.ok(DEPARTMENTS.includes("Business Central") && DEPARTMENTS.includes("Consultancy") && DEPARTMENTS.includes("Finance"));
  const bc = msg("BC", { area: "Business Central" });
  const lic = msg("LIC", { area: "Other", flags: ["licensing"] });
  assert.ok(wantedBy("Business Central", bc) && !wantedBy("Architecture", bc));
  assert.ok(wantedBy("Finance", lic) && wantedBy("Commercial", lic) && !wantedBy("Data", lic));
  const late = msg("A", { updated: "2026-12-09" });
  const due = msg("B", { actBy: "2027-01-01", updated: "2026-11-01" });
  const support = byDepartment([late, due, bc]).find((d) => d.department === "Support and operations")!;
  assert.deepEqual(support.messages.map((m) => m.id), ["B", "A"]);
});

test("alerts: act-by within 30, 14 and 7 days (once each), retirements once, on the first environment only", () => {
  const now = new Date("2026-12-10T08:00:00Z");
  const r = { checkedAt: now.toISOString(), messages: [msg("MC1", { actBy: "2026-12-15" }), msg("MC2", { actBy: "2027-01-05" }), msg("MC3", { actBy: "2027-03-01" }), msg("MC4", { flags: ["deprecation"], updated: "2026-12-08" })] };
  const a = mcAlerts(r, PROD, true, now);
  assert.deepEqual(a.map((x) => [x.id, x.severity]), [["PROD|mc|MC1|7", "critical"], ["PROD|mc|MC2|30", "warning"], ["PROD|mc|MC4|retirement", "warning"]]);
  assert.deepEqual(mcAlerts(r, PROD, false, now), []);
});

const WEEK: WeeklyDigest = { id: "2026-12-07", from: "2026-12-07", to: "2026-12-13", createdAt: "2026-12-11T08:00:00Z", errors: [],
  items: [{ title: "Business Central news", link: "https://example.com/bc", date: "2026-12-08", summary: "", source: "Example", kind: "bc", area: "Business Central", flags: [] }] };

test("a department's digest: act by, retirements, new features, other changes, the news and who it's for", () => {
  const posts = [msg("MC1", { area: "Business Central", actBy: "2027-01-10" }), msg("MC2", { area: "Business Central", flags: ["deprecation"] }), msg("MC3", { area: "Business Central", tags: ["New feature"] }), msg("MC4", { area: "Business Central" }), msg("MC9", { area: "Power BI and Fabric" })];
  const m = departmentDigest("Business Central", posts, { from: WEEK.from, to: WEEK.to, digest: WEEK });
  assert.equal(m.kind, "weekly-department");
  const sec = (h: string) => m.sections.find((s) => s.heading === h)!.lines;
  assert.match(sec("Act by")[0]!, /^MC1: .*Act by 10 January 2027/);
  assert.match(sec("Retirements")[0]!, /^MC2/);
  assert.match(sec("New features")[0]!, /^MC3: .*\[New feature\]/);
  assert.match(sec("Other changes")[0]!, /^MC4/);
  assert.ok(!JSON.stringify(m).includes("MC9"), "not this department's");
  assert.match(sec("In the news")[0]!, /Business Central news/);
  assert.ok(sec("Who it's for").some((l) => l.startsWith("Business Central Developer")));
  assert.throws(() => departmentDigest("Nobody", posts, WEEK), /Unknown department/);
});

test("the team digest gains Act by and the week's posts in each area; the client report shows what Microsoft has confirmed", () => {
  const posts = [msg("MC1", { area: "Power Apps", actBy: "2027-01-10", updated: "2026-12-08" })];
  const m = digestMessage(WEEK, [], { mc: posts });
  assert.match(m.sections.find((s) => s.heading === "Act by (Message Center)")!.lines[0]!, /^MC1/);
  assert.match(m.sections.find((s) => s.heading === "Power Apps")!.lines.join("\n"), /Message Center: MC1/);
  const role = digestMessage(WEEK, [], { mc: posts, role: "Business Central Developer" });
  assert.ok(!role.sections.some((s) => s.heading === "Act by (Message Center)"), "not this role's");
  const impact = { item: { id: "rp-1", product: "Power Apps", feature: "X", enabledFor: "Users, automatically" }, because: "", automatic: true, next: { stage: "Generally available", date: "2027-01-15" }, components: [], more: 0 } as ReleaseImpact;
  const rep = releaseReport({ env: "Example Live", impacts: [impact], today: "2026-12-10", days: 90, mc: [{ ...posts[0]!, plans: ["rp-1"] }] });
  const auto = rep.sections.find((s) => s.heading === "Turns on by itself")!.table!;
  assert.equal(auto.header.at(-1), "Microsoft has confirmed");
  assert.equal(auto.rows[0]!.at(-1), "MC1, act by 10 January 2027");
});

function memoryStore(): Store {
  const state = new Map<string, string>();
  return {
    putRecord: async () => {}, getRecord: async () => undefined, listRecords: async () => [],
    getState: async (k: string) => state.get(k), putState: async (k: string, v: string) => { state.set(k, v); }
  } as unknown as Store;
}

test("the scheduled run reads Message Center once a day and keeps a failed read with its error", async () => {
  const store = memoryStore();
  let reads = 0;
  const opts = { messageCenter: { read: async () => { reads++; return [msg("MC1")]; } } };
  await runMonitoringCycle({ readOnly: true } as never, store, [], { ...opts, now: new Date("2026-12-10T08:00:00Z") });
  await runMonitoringCycle({ readOnly: true } as never, store, [], { ...opts, now: new Date("2026-12-10T09:00:00Z") });
  assert.equal(reads, 1);
  assert.deepEqual((await loadMessageCenter(store))!.messages.map((m) => m.id), ["MC1"]);
  await runMonitoringCycle({ readOnly: true } as never, store, [], { messageCenter: { read: async () => { throw new Error("Graph down"); } }, now: new Date("2026-12-11T08:00:00Z") });
  const kept = (await loadMessageCenter(store))!;
  assert.equal(kept.error, "Graph down");
  assert.deepEqual(kept.messages.map((m) => m.id), ["MC1"], "the last posts are kept");
  assert.equal(requiredRole("GET", "/api/messagecenter"), "viewer");
  assert.equal(requiredRole("POST", "/api/messagecenter/run"), "viewer");
});
