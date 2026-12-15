import { test } from "node:test";
import assert from "node:assert/strict";
import { DataverseClient, ReadOnlyError } from "../src/core/dataverse.js";
import { healthCheckList, JS_RULES, pseudonymise, runHealthCheck, stripComments, topRecommendations, type EnvHealthCheck, type HealthProgress } from "../src/core/health.js";
import { renderHealthCsv, renderHealthHtml } from "../src/core/healthreport.js";
import { changeState } from "../src/core/components.js";
import { Workspace } from "../src/core/environments.js";
import { PROD, fakeFetch, fakeTokens, unzipEntry } from "./helpers.js";

import { messyEnvironment, NOW } from "./healthfixture.js";

let cached: { result: EnvHealthCheck; calls: { method: string; url: string }[] } | undefined;
async function run() {
  if (cached) return cached;
  const f = messyEnvironment();
  const client = new DataverseClient(PROD, fakeTokens, { fetchImpl: f.fn, readOnly: true, maxRetries: 0 });
  const result = await runHealthCheck(client, PROD, { days: 30, now: NOW });
  cached = { result, calls: f.calls };
  return cached;
}
const find = (r: EnvHealthCheck, id: string) => r.findings.find((f) => f.id === id)!;

test("a health check only reads", async () => {
  const { calls } = await run();
  assert.ok(calls.length > 10);
  assert.ok(calls.every((c) => c.method === "GET"), "every request is a GET");
});

test("processes: failed and stuck jobs, job history, flow failure rate, plugin errors and slow plugins", async () => {
  const { result: r } = await run();
  assert.equal(find(r, "jobs-failed").rag, "amber");
  assert.equal(find(r, "jobs-stuck").rag, "amber");
  assert.equal(find(r, "jobs-backlog").rag, "red", "1.2 million system jobs");
  assert.equal(find(r, "flow-failures").rag, "red", "2 of 10 runs failed = 20%");
  assert.equal(find(r, "plugin-errors").rag, "amber");
  assert.equal(find(r, "plugin-slow").rag, "red", "a 75-second synchronous plugin");
});

test("process design: classic and real-time workflows, dialogs, slow flows, plugin registrations", async () => {
  const { result: r } = await run();
  assert.equal(find(r, "classic-workflows").rag, "amber");
  assert.equal(find(r, "realtime-workflows").rag, "amber");
  assert.equal(find(r, "dialogs").rag, "red");
  assert.equal(find(r, "flow-slow").rag, "amber", "runs of over 30 minutes");
  assert.equal(find(r, "steps-no-filter").rag, "amber");
  assert.equal(find(r, "steps-retrieve").rag, "amber");
});

test("security: admin sprawl, admin app users, Entra group teams, admin-like roles, risky privileges, auditing", async () => {
  const { result: r } = await run();
  assert.equal(find(r, "admins").rag, "red", "5 of 6 people are admins");
  assert.equal(find(r, "app-admins").rag, "amber");
  assert.equal(find(r, "team-admins").rag, "red", "an Entra group team grants admin");
  assert.equal(find(r, "admin-like-roles").rag, "red", "Super Sales has all of admin's privileges at org level");
  assert.equal(find(r, "risky-privileges").rag, "red", "impersonation");
  assert.equal(find(r, "auditing").rag, "red", "off in a managed environment");
  assert.equal(find(r, "trace-all").rag, "amber");
  assert.equal(find(r, "sharing").rag, "amber");
});

test("ALM, data and JavaScript findings", async () => {
  const { result: r } = await run();
  assert.equal(find(r, "unmanaged-solutions").rag, "red", "unmanaged solutions in a managed environment");
  assert.equal(find(r, "default-publisher").rag, "amber");
  assert.equal(find(r, "env-vars").rag, "amber");
  assert.equal(find(r, "connection-refs").rag, "red");
  assert.equal(find(r, "flow-owners").rag, "red", "owned by a disabled user");
  assert.deepEqual(find(r, "empty-tables").evidence.map((e) => e.label), ["fp_oldthing"], "Microsoft tables are left out");
  for (const id of ["js-xrm-page", "js-odata2011", "js-sync-xhr", "js-secrets", "js-hardcoded-url"]) assert.notEqual(find(r, id).rag, "green", id);
  assert.equal(find(r, "js-dom").rag, "green");
  assert.deepEqual(find(r, "js-xrm-page").evidence.map((e) => e.label), ["fp_/scripts/account.js"], "Microsoft scripts aren't scanned");
});

test("areas roll up to the worst finding, and recommendations lead with red quick wins", async () => {
  const { result: r } = await run();
  assert.equal(r.overall, "red");
  assert.ok(r.areas.every((a) => ["red", "amber", "green", "info"].includes(a.rag)));
  assert.equal(r.areas.find((a) => a.id === "security")!.rag, "red");
  const top = topRecommendations([r]);
  assert.equal(top.length, 10);
  assert.equal(top[0]!.finding.rag, "red");
  assert.ok(top[0]!.finding.quickWin);
  assert.ok(r.inventory.some((i) => i.label === "Enabled users"));
});

test("a check that can't run is reported, not fatal", async () => {
  const f = fakeFetch(() => ({ status: 403, body: { error: { message: "no privilege" } } }));
  const r = await runHealthCheck(new DataverseClient(PROD, fakeTokens, { fetchImpl: f.fn, maxRetries: 0 }), PROD, { now: NOW });
  assert.ok(r.findings.length > 10);
  assert.ok(r.findings.filter((x) => x.error).length > 5);
  assert.match(r.findings.find((x) => x.error)!.error!, /no privilege/);
});

test("the report: branded HTML with the summary, recommendations and evidence; CSV; names hidden on request", async () => {
  const { result: r } = await run();
  const html = renderHealthHtml([r], { client: "Example <Ltd>", preparedBy: "FormusPro" });
  assert.match(html, /Example &lt;Ltd&gt;/, "escaped");
  assert.match(html, /Top recommendations/);
  assert.match(html, /Admin 0/);
  const csv = renderHealthCsv([r]);
  assert.match(csv.split("\r\n")[0]!, /^environment,area,check,rating/);
  const hidden = pseudonymise([r]);
  const admins = hidden[0]!.findings.find((x) => x.id === "admins")!.evidence;
  assert.deepEqual(admins.map((e) => e.label).slice(0, 2), ["Person 1", "Person 2"]);
  assert.ok(!JSON.stringify(hidden).includes("admin0@example.com"));
  assert.ok(!JSON.stringify(hidden).includes("Leaver Larry"));
});

test("JavaScript rules ignore commented-out code and keep URLs", () => {
  assert.equal(stripComments("// Xrm.Page.ui\nvar a = 1; /* Xrm.Page */"), "\nvar a = 1; ");
  assert.equal(stripComments('var u = "https://x.crm.dynamics.com";'), 'var u = "https://x.crm.dynamics.com";');
  const sync = JS_RULES.find((r) => r.id === "sync-xhr")!;
  assert.ok(sync.test('x.open("GET", url, false)', { name: "a.js", size: 1, text: "" }));
  assert.ok(!sync.test('x.open("GET", url, true)', { name: "a.js", size: 1, text: "" }));
});

test("read-only mode refuses every change before anything is sent", async () => {
  const f = fakeFetch(() => ({ status: 204 }));
  const client = new DataverseClient(PROD, fakeTokens, { fetchImpl: f.fn, readOnly: true });
  await assert.rejects(client.update("workflows", "11111111-1111-1111-1111-111111111111", { statecode: 0 }), ReadOnlyError);
  await assert.rejects(client.request("POST", "PublishXml", {}), /Read-only mode/);
  assert.equal(f.calls.length, 0);
  // Through a workspace in read-only mode, the normal change path is refused too.
  const ws = new Workspace({ auth: { provider: "azps" }, environments: [PROD], readOnly: true }, fakeTokens, { fetchImpl: f.fn });
  await assert.rejects(changeState(ws.client(PROD), { kind: "flow", items: [{ id: "11111111-1111-1111-1111-111111111111", name: "A" }], on: false, reason: "test", source: "cli" }, () => {}), ReadOnlyError);
  assert.equal(f.calls.filter((c) => c.method !== "GET").length, 0);
});

test("Microsoft's own flows, workflows, plugins, jobs and variables are left out, and counted", async () => {
  const { result: r } = await run();
  assert.deepEqual(r.excluded, { workflows: 1, flows: 1, steps: 1, flowRuns: 30, pluginLogs: 1, jobs: 2, variables: 1, connections: 0 });
  const all = JSON.stringify(r.findings);
  for (const ms of ["Customer Service: route cases", "Case routing (Microsoft)", "Microsoft.Dynamics.Service.Plugins", "msdyn_CopilotEndpoint", "Calculate rollup", "Microsoft step"]) assert.ok(!all.includes(ms), `${ms} isn't in any finding`);
  assert.equal(find(r, "flow-failures").summary, "20.0% of 10 flow runs failed in the last 7 days.", "the 30 Microsoft runs don't count");
  assert.equal(find(r, "jobs-failed").evidence.length, 1, "only the custom workflow's failure");
  assert.match(renderHealthHtml([r]), /left out of this review: 1 cloud flow, 1 workflow or business rule, 1 plugin step, 30 flow runs/);
});

test("Alerts leave Microsoft's own flows, plugins, jobs and variables out too", async () => {
  const { evaluateAlerts } = await import("../src/core/alerts.js");
  const f = messyEnvironment();
  const ws = new Workspace({ auth: { provider: "azps" }, environments: [PROD] }, fakeTokens, { fetchImpl: f.fn, maxRetries: 0 });
  const alerts = await evaluateAlerts(ws, [PROD], new Date(NOW.getTime() - 7 * 86_400_000), NOW);
  const text = JSON.stringify(alerts);
  assert.ok(alerts.some((a) => a.kind === "flow"), "custom flow failures still alert");
  for (const ms of ["Customer Service: route cases", "Microsoft.Dynamics.Service.Plugins", "msdyn_CopilotEndpoint"]) assert.ok(!text.includes(ms), `${ms} doesn't alert`);
});

import { renderHealthDocx } from "../src/core/healthdoc.js";
test("written health check: solutions, deprecated products, no-name records, knowledge, apps, roles and Microsoft rule sets", async () => {
  const { result: r } = await run();
  assert.equal(find(r, "deprecated-products").rag, "amber");
  assert.match(find(r, "deprecated-products").evidence[0]!.detail!, /Fundraising and Engagement/);
  assert.ok(find(r, "installed-solutions").evidence.some((e) => /Loqate/.test(e.detail!)));
  assert.equal(find(r, "no-name-records").rag, "amber");
  assert.match(find(r, "no-name-records").evidence[0]!.detail!, /37 of 1,200 records/);
  assert.equal(find(r, "knowledge").rag, "amber", "articles exist, none published");
  assert.match(find(r, "apps").summary, /3 model-driven apps, 1 of them custom/);
  assert.match(find(r, "security-roles").summary, /Super Sales/);
  const ms = find(r, "ms-rulesets");
  assert.equal(ms.rag, "amber");
  assert.deepEqual(ms.evidence.map((e) => e.label), ["CheckIfSdkMessageProcessingStepsAreActive", "SalesFormsInActiveLayer"], "latest result per rule, failures and warnings only");
  assert.ok(r.currentState!.roles.includes("Super Sales"));
  assert.ok(r.currentState!.solutions.some((x) => x.name === "Loqate Dynamics 365 Integration" && x.daysSinceUpdate === 32));
});

test("the Word document follows the CE Health Check layout and is filled in", async () => {
  const { result: r } = await run();
  const doc = renderHealthDocx([r], { client: "Felix", preparedBy: "Matthew Hockaday" });
  assert.equal(doc.readUInt32LE(0), 0x04034b50, "a zip (docx) file");
  const xml = unzipEntry(doc, "word/document.xml");
  for (const heading of ["Dynamics 365 CE Health Check", "Introduction", "CE Current State", "Environment Review", "Solutions", "Health Check rule set output", "Data", "Assumptions", "Suggestions", "Appendix A: all findings"]) assert.ok(xml.includes(heading), heading);
  assert.ok(xml.includes("Felix") && xml.includes("Matthew Hockaday"));
  assert.ok(xml.includes("CheckIfSdkMessageProcessingStepsAreActive"), "Microsoft rule set output");
  assert.ok(xml.includes("Fundraising and Engagement"), "deprecated product");
  assert.ok(xml.includes("Super Sales"), "security roles");
  assert.ok(xml.includes("Placeholder"), "placeholders left to write");
  assert.ok(xml.includes('w:fill="FDECEC"'), "red ratings as coloured cells");
  for (const t of ["Executive Summary", "Overall ratings by area", "Custom security roles", "Installed solutions", "Recommended next steps", "Commercial suggestions", "Microsoft rule set results"]) assert.ok(xml.includes(t), t);
  assert.ok(xml.includes("Table 1: "), "numbered table captions");
  assert.ok(xml.includes("[What it&apos;s for]") || xml.includes("[What it's for]"), "a column for the consultant to fill in");
  assert.ok(xml.includes("<w:tblHeader/>"), "header rows repeat across pages");
  const footer = unzipEntry(doc, "word/footer1.xml");
  assert.ok(footer.includes("Felix · Dynamics 365 CE Health Check") && footer.includes("NUMPAGES"), "footer with page numbers");
  assert.ok(!xml.includes("Customer Service: route cases"), "Microsoft components left out");
});

test("the Word document lists every item, in Appendix B, for findings cut short in the sections", async () => {
  const { result: r } = await run();
  const f = r.findings.find((x) => x.id === "flow-owners") ?? r.findings[0]!;
  f.evidence = Array.from({ length: 12 }, (_, i) => ({ label: `Example flow ${i + 1}`, detail: "owned by a disabled user" }));
  const xml = unzipEntry(renderHealthDocx([r], { client: "Example" }), "word/document.xml");
  assert.ok(xml.includes("Appendix B: full evidence"));
  assert.ok(xml.includes("listed in full in Appendix B"));
  assert.ok(!xml.includes("CSV export)"), "doesn't send the reader to a file they don't have");
  for (let i = 1; i <= 12; i++) assert.ok(xml.includes(`Example flow ${i}<`), `item ${i}`);
});

test("the HTML report has every item, the rest folded away and opened for printing", async () => {
  const { result: r } = await run();
  const f = r.findings[0]!;
  f.evidence = Array.from({ length: 40 }, (_, i) => ({ label: `Example item ${i + 1}` }));
  const html = renderHealthHtml([r]);
  assert.ok(html.includes("Show all 40"));
  assert.ok(html.includes("Example item 40<"));
  assert.ok(!html.includes("full list in the CSV"));
  assert.ok(html.includes('addEventListener("beforeprint"'));
});

test("a health check says where it's got, check by check", async () => {
  const steps: HealthProgress[] = [];
  const f = messyEnvironment();
  await runHealthCheck(new DataverseClient(PROD, fakeTokens, { fetchImpl: f.fn, readOnly: true, maxRetries: 0 }), PROD, { days: 30, now: NOW, onStep: (p) => steps.push(p) });
  const list = healthCheckList();
  assert.ok(list.length > 30 && list.every((c) => c.name && !/^Check \d/.test(c.name)), "every check has a name");
  assert.deepEqual(steps[0]!.checks.map((c) => c.state), list.map(() => "waiting"), "starts with all waiting");
  assert.ok(steps.some((p) => p.checks.some((c) => c.state === "running")), "shows what's running");
  assert.ok(steps.some((p) => p.phase === "summary"));
  const last = steps.at(-1)!;
  assert.equal(last.phase, "finished");
  assert.equal(last.done, last.total);
  assert.equal(last.total, last.reads.length + list.length + 1);
  assert.ok(steps.some((p) => p.reads.some((r) => r.state === "running")), "shows what it's reading");
  assert.ok(steps.some((p) => p.done > 0 && p.reads.some((r) => r.state === "done") && p.checks.some((c) => c.state === "waiting")), "shared reads count towards progress before the checks are all done");
  assert.ok(last.checks.every((c) => c.state === "done" || c.state === "failed"));
  assert.ok(last.checks.some((c) => c.rag === "red"), "each finished check carries its rating");
  for (let i = 1; i < steps.length; i++) assert.ok(steps[i]!.done >= steps[i - 1]!.done, "never goes backwards");
});

test("only the chosen checks run, and every check says what it does", async () => {
  const list = healthCheckList();
  assert.ok(list.every((c) => c.what && c.returns && c.rating), "every check describes what it reads, returns and how it's rated");
  const steps: HealthProgress[] = [];
  const f = messyEnvironment();
  const admins = list.find((c) => c.name === "System Administrators")!.id;
  const audit = list.find((c) => c.name === "Auditing")!.id;
  const r = await runHealthCheck(new DataverseClient(PROD, fakeTokens, { fetchImpl: f.fn, readOnly: true, maxRetries: 0 }), PROD, { days: 30, now: NOW, only: [admins, audit], onStep: (p) => steps.push(p) });
  assert.deepEqual(r.findings.map((x) => x.id).sort(), ["admins", "auditing"]);
  assert.deepEqual([r.checksRun, r.checksTotal], [2, list.length]);
  assert.deepEqual(steps[0]!.checks.map((c) => c.name).sort(), ["Auditing", "System Administrators"], "the progress list shows only the chosen checks");
  assert.equal(steps.at(-1)!.done, steps.at(-1)!.total);
});
