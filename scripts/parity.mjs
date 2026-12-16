// Parse the original TypeScript as data. Never execute code from the reference repository.
import ts from "typescript";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { CORE_MODULES } from "../dist/apps/modules.js";
import { ADMIN_MANIFEST } from "../dist/platform/admin/admin.js";

const path = resolve(process.argv.slice(2).find(a => !a.startsWith("--")) ?? "legacy", "src/core/usecases.ts");
const file = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest);
const array = file.statements.filter(ts.isVariableStatement).flatMap(s => [...s.declarationList.declarations])
  .find(d => d.name.getText(file) === "USE_CASES")?.initializer;
if (!array || !ts.isArrayLiteralExpression(array) || !array.elements.length) throw Error("Missing USE_CASES array");
function field(row, key) {
  const value = row.properties.find(p => p.name?.getText(file) === key)?.initializer;
  if (!value || !ts.isStringLiteral(value)) throw Error("Missing literal " + key);
  return value.text;
}
const cases = array.elements.map(row => ({ id: field(row, "id"), title: field(row, "feature"), area: field(row, "area") }));
const ids = new Set(cases.map(c => c.id));
if (ids.size !== cases.length) throw Error("Duplicate use case");
const owners = new Map();
for (const m of [ADMIN_MANIFEST, ...CORE_MODULES.map(m => m.manifest)]) {
  for (const id of m.useCases) {
    if (!ids.has(id)) throw Error("Unknown original use case " + id);
    owners.set(id, [...(owners.get(id) ?? []), m.id]);
  }
}
// Stable original IDs in the numbering of the signed-off function review, not USE_CASES array order.
const reviewIds = `components config plugins handover powerpages datamodel drift cascade
solutions appsfeatures envcompare compare checker dependencies readiness baselines layers discovery changes
health risks checklist monthly service digest releasewave runs recordruns jobs healthtrend usage improvements value expiring monitoring azure
overview alerts environments area security rolebuilder usersettings audit auditexplorer useractivity governance licences capacity
bc bchealth bcusers bccompare sp spaccess sphealth reports activity approvals access cli help settings register assistant messagecenter mcp demo pagetest`.split(/\s+/);
const decision = readFileSync(new URL("../docs/design/06-function-review.md", import.meta.url), "utf8");
const destination = new Map();
const outcomes = new Map();
const review = decision.split("| New # | Function | Platform | From original # |");
if (review.length !== 2) throw Error("Review table missing");
for (const [, action, numbers] of review[0].matchAll(/^\| (Keep \(some reshaped\)|Merged into another function|Folded into a health check \(open any time\)|Done elsewhere already|Dropped as a page) \| \d+ \| ([\d, ]+)\|/gm)) {
  for (const n of numbers.trim().split(", ")) outcomes.set(reviewIds[+n - 1], action.split(" ")[0]);
}
for (const [, num, name, platform, from] of review[1].matchAll(/^\| (\d+) \| ([^|]+) \| ([^|]+) \| ([\d, ]+) \|/gm)) {
  for (const n of from.split(", ")) {
    const id = reviewIds[+n - 1];
    destination.set(id, [...(destination.get(id) ?? []), `#${num} ${name} (${platform})`]);
  }
}
const exceptions = {
  monitoring: "Schedules under Settings", area: "Page descriptions", cli: "Local CLI only", register: "Retire old address",
  environments: "Admin → Clients", activity: "Admin → Audit log", access: "Audit log, connection sign-ins and sign-outs",
  settings: "Your settings and Admin, schedules and scoring still needed"
};
function fit(id) {
  const action = outcomes.get(id);
  const target = destination.get(id)?.join(", ") ?? exceptions[id];
  if (!action || !target) throw Error("Missing review decision for " + id);
  return `${action === "Dropped" ? "Drop page" : action === "Done" ? "Elsewhere" : action} · ${target}`;
}
if (reviewIds.some(id => !ids.has(id)) || outcomes.size !== reviewIds.length) throw Error("Function review and original ID list differ");

const gaps = cases.filter(c => !owners.has(c.id));
const partial = new Map([
  ["demo","Standalone npm run demo with synthetic services across platforms. No production module is registered."],
  ["pagetest","Local Edge only. Automated timings verified with a stand-in browser. Signed-in Microsoft pages still need a Windows trial."],
  ["assistant","Local topics, structured queries and a link to record investigation. Model-backed conversation remains."],
  ["mcp","All twelve original tools plus client overview. External client interoperability still needs live verification."],
  ["access","Delegated events and first hosted token use. Verify live Entra sessions."],
  ["reports","Module catalogue and downloads. Check remaining client-facing packs."],
  ["digest","Manual collection and audience exports. Custom feed settings remain."],
  ["releasewave","Snapshot matching and combined Excel export. Verify against the live planner."],
  ["value","Health, licence, BC, flow and performance comparisons. Validate estimates with client billing."],
  ["improvements","Recorded days only. Historical imports remain."],
  ["azure","Live subscription checks and resource counts. Client Word summary available. Full inventory, history and score remain."],
  ["sp","Site and library storage, growth and nested folder navigation."],
  ["spaccess","Sampled links, guests and permission reads. Creator attribution and guarded removals outstanding."],
  ["sphealth","Live checks and internal workbook. Daily score history and client Word summary available."],
  ["bc","App inventory and update window available. Verify update blockers and support dates."],
  ["bcusers","Permissions by company, Entra status and tenant sign-in. Per-user BC usage remains."],
  ["bchealth","Live score, evidence, monthly progress and internal workbook. Client Word summary available."],
  ["bccompare","Differences by area. Confirm deployment blockers separately."],
  ["governance", "Environment inventory, policy scope, blocked flow references and Excel. Validate optional owner and activity metadata with a test tenant."],
  ["healthtrend", "Trend tab uses saved runs. Historical imports and real-tenant verification remain."],
  ["overview", "Module tiles available. Verify coverage for each workspace."],
  ["capacity","Tenant discovery, environment storage, table counts and optional measured-size CSV. Word, Excel and static Power BI exports. Verify against a live tenant."],
  ["checker","Existing jobs grouped by solution, severity counts and rule guidance. Read only."],
  ["audit","Live environment, table and column settings, plus guarded environment, table and column auditing changes through the change route and approval runner."],
  ["layers","Live unmanaged layers, component solution stack, Excel export and guarded layer removal through the change route and approval runner."],
  ["checklist","Standard build checklist, custom JSON/CSV templates, HTML/CSV exports, scoped manual answers and approval-gated automatic fixes through the change route."],
  ["plugins","All seven review checks selectable together in the Health check picker."],
  ["health", "All 67 checks run: 35 rewritten, 32 through the original code (read-only bridge). Multi-environment runs, comparisons, score model editor, Word, Excel and Power BI exports."],
  ["licences", "Counts, planning, activity and reclaim review available. Validate real audit coverage."]
]);
console.log("# Original console comparison\n");
console.log(`Compared ${cases.length} original use cases with enterprise module manifests. ${gaps.length} have no declared owner. A manifest match alone does not prove functional parity.\n`);
console.log("Original logic and core tests are in `legacy/`. A missing owner means the Enterprise wiring remains to be reviewed. See [HANDOFF](HANDOFF.md).\n");
console.log("See the [function review](design/06-function-review.md) for each decision. An unmapped use case may be merged, covered elsewhere, or deliberately dropped. Keep those decisions visible until reviewed. Additional functions 49–54 and gaps F–H are listed separately in the review.\n");
console.log("Do not retire the original console until all gaps are closed and the owner signs off. The use-case inventory and the 54-function design review group features differently.\n");
for (const [heading, rows] of [["Unmapped use cases", gaps], ["Declared in Enterprise", cases.filter(c => owners.has(c.id))]]) {
  console.log("## " + heading + "\n\n| Area | Original feature | ID | Agreed destination | Module or review note |\n|---|---|---|---|---|");
  for (const c of rows) console.log(`| ${c.area} | ${c.title} | \`${c.id}\` | ${fit(c.id)} | ${[owners.get(c.id)?.join(", ") ?? "Unmapped", partial.get(c.id)].filter(Boolean).join(" · ")} |`);
  if (rows === gaps) console.log();
}
if (process.argv.includes("--strict") && (gaps.length || partial.size)) process.exitCode = 1;
