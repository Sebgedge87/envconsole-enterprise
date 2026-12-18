import { it } from "node:test";
import assert from "node:assert/strict";
import { CORE_MODULES } from "../apps/modules.js";
import { fromRoadmapCsv, fromRoadmapJson, parseRoadmap, roadmapDate } from "../modules/dataverse/supportview/aiatwork.js";
import { featureItems, isRetirement, messageItems, retiredItems, timeline } from "../modules/dataverse/supportview/roadmap.js";
import { planDate } from "../legacy/src/core/releaseplans.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

it("reads AI at Work roadmap items, business applications only, from the feed and the CSV export", () => {
  assert.equal(planDate(roadmapDate("December CY2026")), "2026-12-01");
  assert.equal(planDate(roadmapDate("Q2 CY2027")), "2027-04-01");
  assert.equal(roadmapDate("TBD"), undefined);
  const json = [
    { id: 501, title: "Copilot summaries on opportunities", description: "<p>Summaries</p>", status: "Rolling out", publicDisclosureAvailabilityDate: "January CY2027", tagsContainer: { products: [{ tagName: "Dynamics 365 Sales" }], releasePhase: [{ tagName: "General Availability" }] } },
    { id: 502, title: "Inline grid editing", status: "In development", publicDisclosureAvailabilityDate: "March CY2027", tagsContainer: { products: [{ tagName: "Power Apps" }] } },
    { id: 503, title: "Teams meeting recap", status: "Launched", publicDisclosureAvailabilityDate: "December CY2026", tagsContainer: { products: [{ tagName: "Microsoft Teams" }] } }
  ];
  const items = fromRoadmapJson(json);
  assert.deepEqual(items.map((i) => [i.id, i.product, i.ga ?? "", i.preview ?? "", i.wave]), [
    ["aiatwork-501", "Dynamics 365 Sales", "January 2027", "", "Rolling out"],
    ["aiatwork-502", "Power Apps", "", "March 2027", "In development"]
  ], "Teams is left out; in development is a preview");
  assert.equal(items[0]!.details, "Summaries");
  const csv = 'Feature ID,Description,Details,Status,More Info,Tags,Release,Preview\n601,"Case grid editing","Edit cases in the grid",In development,,"Dynamics 365 Customer Service, Web",February CY2027,January CY2027\n602,Outlook thing,,Launched,,Outlook,December CY2026,\n';
  assert.deepEqual(fromRoadmapCsv(csv).map((i) => [i.id, i.product, i.preview, i.ga]), [["aiatwork-601", "Dynamics 365 Customer Service", "January 2027", "February 2027"]]);
  assert.equal(parseRoadmap(Buffer.from(csv), "roadmap.csv").length, 1);
  assert.equal(parseRoadmap(Buffer.from("Product name,Feature name,GA date\nPower Apps,Old plan,10/1/2026\n"), "plans.csv")[0]!.feature, "Old plan", "old planner downloads still import");
  assert.throws(() => parseRoadmap(Buffer.from("a,b\n1,2\n"), "x.csv"), /AI at Work/);
});

it("builds the timeline: features once with every environment, retirements, changes, and retired products now", () => {
  const plan = { id: "p1", product: "Power Apps", feature: "Modern controls", enabledFor: "Users, automatically", ga: "2027-01-15", wave: "Rolling out" };
  const impact = { item: plan, because: "Power Apps (every environment)", automatic: true, next: { stage: "Generally available", date: "2027-01-15" }, components: [], more: 0 };
  const f = featureItems([{ env: "UAT", impacts: [impact] }, { env: "PROD", impacts: [impact] }]);
  assert.deepEqual(f.map((i) => [i.month, i.date, i.envs, i.stage]), [["2027-01", "2027-01-15", ["UAT", "PROD"], "Rolling out"]]);
  assert.equal(featureItems([{ env: "UAT", impacts: [{ ...impact, item: { ...plan, ga: "January 2027" }, next: { stage: "Generally available", date: "2027-01-01" } }] }])[0]!.date, undefined, "a month alone has no day");
  const mc = (id: string, title: string, category: string, actBy?: string, tags: string[] = []) => ({ id, title, services: ["Power Automate"], tags, category, isMajorChange: false, updated: "2026-12-01", summary: "", link: "", area: "", flags: [], ...(actBy ? { actBy } : {}) });
  assert.ok(isRetirement(mc("a", "Classic workflows will be retired", "planForChange")));
  assert.ok(isRetirement(mc("b", "Something", "stayInformed", undefined, ["Retirement"])));
  const m = messageItems([mc("r", "Real-time workflows retire", "planForChange", "2027-02-01"), mc("c", "New look on by default", "planForChange", "2027-01-10"), mc("i", "Just so you know", "stayInformed"), mc("d", "Turn on a setting", "stayInformed", "2027-01-20"), mc("late", "Far away change", "planForChange", "2029-01-01")], "2026-12-18", "2027-12-31");
  assert.deepEqual(m.map((i) => `${i.kind}|${i.id}`), ["retirement|mc|r", "change|mc|c", "change|mc|d"]);
  const r = retiredItems([{ env: "PROD", solutions: [{ uniquename: "msdyn_PSA", friendlyname: "Project Service Automation" }, { uniquename: "Default" }] }]);
  assert.deepEqual(r.map((i) => [i.month, i.envs]), [["now", ["PROD"]]]);
  assert.deepEqual(timeline([...f, ...m, ...r]).map((i) => i.month), ["now", "2027-01", "2027-01", "2027-01", "2027-02"]);
});

it("serves the roadmap from what's kept, with GET only, and says which environments need discovery", async (t) => {
  const ms = fakeMicrosoft([]);
  const s = await moduleServer(CORE_MODULES, ms);
  t.after(s.close);
  assert.equal((await s.call("/api/supportview/updates/roadmap?months=0", "vic")).status, 400);
  const r = await s.call("/api/supportview/updates/roadmap?months=12", "vic");
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.missing.length, 2, "no discovery snapshots yet");
  assert.deepEqual(r.json.items, []);
  assert.equal((await s.call("/api/supportview/updates/roadmap?months=12&format=xlsx", "vic")).bytes.subarray(0, 2).toString(), "PK");
  assert.equal(ms.sent.length, 0, "reads only what the console has kept");
});
