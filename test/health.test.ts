import { catalogue, legacyIds } from "../modules/dataverse/health/catalogue.js";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { it } from "node:test";
import { HEALTH_MANIFEST, HEALTH_HANDLERS } from "../modules/dataverse/health/index.js";
import { defaultModel, scoreChecks, type CheckResult } from "../platform/health/score.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

const health = { manifest: HEALTH_MANIFEST, handlers: HEALTH_HANDLERS };
const path = "/api/health/run?environment=dev";
const history = "/api/health/history?environment=dev";
// These tests run the same environment several times in one day, so each run gives a reason.
const again = { again: true, reason: "Test run" };
const post = { method: "POST", body: { ...again } };

it("weights only measured areas, caps security reds and requires at least half coverage", () => {
  const rows: CheckResult[] = [
    { id: "a", area: "design", rating: "amber" },
    { id: "b", area: "microsoft", rating: "red" },
    { id: "c", area: "security", rating: "not-run" }
  ];
  assert.deepEqual(scoreChecks(rows, 4), { ran: 2, total: 4, score: 90 });
  assert.equal(scoreChecks(rows, 5).score, null);
  assert.equal(scoreChecks([], 0).score, null);
  assert.throws(() => scoreChecks([...rows, rows[0]!], 4));
  rows[2]!.rating = "red";
  assert.equal(scoreChecks(rows, 4).score, 69);
  assert.equal(scoreChecks(rows, 4, { ...defaultModel, securityCap: 50 }).score, 50);
});

it("runs only for authorised clients, stores no raw evidence and never calls a denied read fixed", async (t) => {
  const rows = [{ workflowid: "private-record" }];
  // Only the dialog probe should see this record.
  const ms = fakeMicrosoft([
    ["GET", /workflows.*mode/, 200, { value: [] }],
    ["GET", /workflows.*category eq 1/, 200, { value: rows }],
    ["GET", /solutions.*publisherid/, 403, {}],
    ["GET", /solutions/, 200, { value: [] }],
    ["GET", /incidents/, 403, { error: { message: "private-failure" } }]
  ]);
  const s = await moduleServer([health], ms);
  t.after(s.close);
  assert.equal((await s.call(path, "vic", post)).status, 403);
  assert.equal((await s.call(path + "x", "con", post)).status, 404);
  assert.equal(ms.sent.length, 0);
  const overview = async () => (await s.call("/api/me?overview=1", "vic")).json[0].environments;
  assert.equal((await overview())[0].health, undefined);
  const run = async () => (await s.call(path, "con", post)).json;
  const first = await run();
  assert.equal(first.checks[0].id, "process-design.deprecated-microsoft-products");
  assert.equal(first.coverage.total, 69);
  assert.equal(first.coverage.ran, first.checks.filter((c: CheckResult) => c.rating !== "not-run").length);
  assert.equal(first.findings[0].change, "New");
  const savedHealth = (await overview()).find((e: { id: string }) => e.id === "dev").health;
  assert.equal(savedHealth.amber, 1);
  assert.equal(savedHealth.missed, first.findings.filter((f: CheckResult) => f.rating === "not-run").length);
  assert.equal(first.findings[1].rating, "not-run");
  assert.equal((await run()).findings[0].change, "Still open");
  rows.length = 0;
  assert.equal((await run()).findings[0].change, "Fixed");
  const saved = (await s.call(history, "vic")).json;
  assert.equal(saved.canRun, false);
  assert.equal(saved.runs.length, 3);
  assert.deepEqual(saved.runs[0].model, defaultModel);
  assert.doesNotMatch(JSON.stringify(saved), /private-/);
  assert.equal((await s.call(history.replace("dev", "prod"))).json.runs.length, 0);
  assert.ok(ms.sent.every((r) => r.method === "GET" && (!r.url.includes("incidents") || r.url.includes("$top=1"))));
});

it("stops between reads and excludes incomplete runs from comparisons", async (t) => {
  const ms = fakeMicrosoft([["GET", /.*/, 200, { value: [{}] }]]);
  let notify!: () => void, release!: () => void;
  const started = new Promise<void>((done) => { notify = done; });
  const resume = new Promise<void>((done) => { release = done; });
  const s = await moduleServer([health], { fetch: async (...args: Parameters<typeof fetch>) => {
    notify();
    await resume;
    return ms.fetch(...args);
  } });
  t.after(s.close);
  const token = "a".repeat(36);
  const pending = s.call(path, "con", { method: "POST", body: { token, ...again } });
  await started;
  try {
    const job = (await s.call(history + "&progress=1")).json.active;
    assert.equal(job.token, token);
    assert.notEqual(job.id, token);
    assert.equal((await s.call(history.replace("dev", "prod"))).json.active, undefined);
    assert.equal((await s.call(path, "con", post)).status, 409);
    const stop = "/api/health/stop?environment=dev&id=" + job.id;
    assert.equal((await s.call(stop, "vic", post)).status, 403);
    assert.equal((await s.call(stop, "con", post)).status, 200);
  } finally {
    release();
  }
  assert.equal((await pending).json.incomplete, true);
  assert.deepEqual((await s.call(history + "&progress=1")).json.runs, []);
  assert.ok(!JSON.stringify((await s.call(history)).json.runs).includes(token));
  assert.equal(ms.sent.length, 1);
  const next = (await s.call(path, "con", post)).json;
  assert.equal(next.findings[0].change, "New");
  assert.equal(next.coverage.ran, next.checks.filter((c: CheckResult) => c.rating !== "not-run").length);
});

it("does not close an earlier finding when the next read fails", async (t) => {
  const ms = fakeMicrosoft([["GET", /.*/, 200, { value: [] }]]);
  let decision = 0;
  const s = await moduleServer([health], { fetch: async (...args: Parameters<typeof fetch>) => {
    if (!String(args[0]).includes("incidents?")) return ms.fetch(...args);
    decision++;
    if (decision === 2) return new Response("Denied", { status: 403 });
    return Response.json({ value: decision === 4 ? [] : [{ incidentid: "case" }] });
  } });
  t.after(s.close);
  const next = async () => (await s.call(path, "con", post)).json.findings[1];
  assert.equal((await next()).change, "New");
  const unavailable = await next();
  assert.equal(unavailable.rating, "not-run");
  assert.equal(unavailable.change, undefined);
  assert.equal((await next()).change, "Still open");
  assert.equal((await next()).change, "Fixed");
});

it("recognises all six retired product families and excludes Microsoft dialogs and default solutions", async (t) => {
  const solutions = [
    { uniquename: "Basic", friendlyname: "Social Engagement" },
    { uniquename: "private-a", friendlyname: "Fundraising & Engagement" },
    { uniquename: "msdyn_voc_private" }, { uniquename: "msdynpsa_private" },
    { uniquename: "msdyncrm_marketing_private" }, { uniquename: "uii_private" }
  ];
  const ms = fakeMicrosoft([
    ["GET", /workflows/, 200, { value: [{ solutionid: "MS" }] }],
    ["GET", /solutions.*publisherid/, 200, { value: [{ solutionid: "ms", publisherid: { customizationprefix: "msdyn" } }] }],
    ["GET", /solutions/, 200, { value: solutions }],
    ["GET", /incidents/, 200, { value: [] }],
    ["GET", /reports\?.*reporttypecode eq 1/, 200, { value: [{ reportid: "r1" }, { reportid: "r2" }] }]
  ]);
  const s = await moduleServer([health], ms);
  t.after(s.close);
  const run = async () => (await s.call(path, "con", post)).json;
  const first = await run();
  assert.equal(first.checks[0].version, 3);
  const reports = first.findings[3];
  assert.equal(reports.id, "classic-reports");
  assert.equal(reports.rating, "amber");
  assert.match(reports.detail, /^2 custom classic reports\. .*XSLT.*temporary workaround/);
  assert.equal(first.findings[0].rating, "green");
  assert.doesNotMatch(decodeURIComponent(ms.sent[0]!.url), /statecode/);
  const products = first.findings[2];
  assert.equal(products.rating, "amber");
  for (const name of ["Fundraising and Engagement", "Voice of the Customer", "Project Service Automation", "Outbound marketing", "Unified Service Desk"])
    assert.ok(products.detail.includes(name));
  assert.doesNotMatch(JSON.stringify(first), /private|Social Engagement/);
  solutions.splice(0, solutions.length, { uniquename: "private-b", friendlyname: "Social Engagement" });
  assert.match((await run()).findings[2].detail, /Social Engagement/);
  solutions.length = 0;
  assert.equal((await run()).findings[2].change, "Fixed");
  assert.ok(ms.sent.every((r) => r.method === "GET"));
});

it("keeps every legacy selection mapped to its permanent ID and gates nine Power Pages checks", () => {
  assert.equal(catalogue.length, 69);
  assert.equal(new Set(catalogue.map((c) => c.id)).size, 69);
  assert.equal(legacyIds.size, 69);
  for (let i = 0; i < 69; i++) assert.ok(legacyIds.has("c" + i));
  for (const key of ["c8", "c28", "c38"]) assert.equal(legacyIds.get(key), "process-design.deprecated-microsoft-products");
  assert.equal(catalogue.filter((c) => c.plan === "essentials").length, 60);
  assert.ok(catalogue.every((c) => (c.area === "portals") === (c.plan === "professional")));
  // Freeze the original c0–c68 mapping independently of display names and ordering.
  assert.equal(createHash("sha256").update(JSON.stringify([...legacyIds].sort())).digest("hex"),
    "6b4738df45ec4cd9b69fc47d07d5d168c8ca11ffb5bdc86120547e6911e01426");
});

it("rates customer workflows at both thresholds and preserves open findings across denied reads", async (t) => {
  const rows = [
    ...Array(24).fill({ mode: 0, solutionid: "private-workflow-fixture" }),
    ...Array(9).fill({ mode: 1 }),
    { mode: 0, solutionid: "MS" }, { mode: 1, solutionid: "ms" }
  ];
  const ms = fakeMicrosoft([
    ["GET", /workflows.*mode/, 200, { value: rows }],
    ["GET", /solutions.*publisherid/, 200, { value: [{ solutionid: "ms", publisherid: { friendlyname: "Microsoft Dynamics" } }] }],
    ["GET", /.*/, 200, { value: [] }]
  ]);
  let denied = false;
  const s = await moduleServer([health], { fetch: async (...args: Parameters<typeof fetch>) => {
    if (denied && /workflows.*mode/.test(String(args[0]))) return new Response("private-workflow-fixture", { status: 403 });
    return ms.fetch(...args);
  } });
  t.after(s.close);
  const run = async () => (await s.call(path, "con", post)).json;
  const first = await run();
  assert.deepEqual(first.findings.slice(4, 6).map((f: CheckResult) => f.rating), ["amber", "amber"]);
  assert.doesNotMatch(JSON.stringify(first), /private-workflow-fixture/);
  const calls = ms.sent.filter((r) => r.url.includes("workflows") && r.url.includes("mode"));
  assert.equal(calls.length, 1);
  assert.match(decodeURIComponent(calls[0]!.url), /type eq 1 and category eq 0 and statecode eq 1/);
  rows.push({}, { mode: 1 });
  const red = await run();
  assert.deepEqual(red.findings.slice(4, 6).map((f: CheckResult) => f.rating), ["red", "red"]);
  assert.equal(red.findings[4].change, "Still open");
  assert.equal((await s.call("/api/me?overview=1", "vic")).json[0].environments.find((e: { id: string }) => e.id === "dev").health.red, 2);
  denied = true;
  const failed = await run();
  assert.equal(failed.coverage.ran, first.coverage.ran - 2);
  assert.equal(failed.findings[4].rating, "not-run");
  assert.equal(failed.findings[4].change, undefined);
  denied = false;
  rows.length = 0;
  const clear = await run();
  assert.equal(clear.findings[4].change, "Fixed");
  assert.equal(clear.findings[5].change, "Fixed");
  assert.ok(ms.sent.every((r) => r.method === "GET"));
});

it("rates every check (35 rewritten, the rest through the original code), excluding platform activity and retaining only summaries", async (t) => {
  const admin = { _roletemplateid_value: "627090FF-40A3-4053-8790-584EDC5BE201" };
  const roles = { systemuserroles_association: [admin, {}, {}, {}, {}] };
  const privateId = "private-sample";
  const flow = { workflowid: privateId, owninguser: { isdisabled: true } };
  const ms = fakeMicrosoft([
    ["GET", /systemusers.*isdisabled eq true/, 200, { value: [{ systemuserid: privateId }] }],
    ["GET", /systemusers.*expand/, 200, { value: [...Array(4).fill(roles), { ...roles, applicationid: privateId }] }],
    ["GET", /systemusers|usersettingscollection/, 200, { value: [{ systemuserid: privateId }] }],
    ["GET", /teams\?/, 200, { value: [{ teamtype: 2, teamroles_association: [admin] }] }],
    ["GET", /RetrieveTotalRecordCount/, 200, { EntityRecordCountCollection: {
      Keys: ["principalobjectaccess", "asyncoperation", "incident", "ex_item"], Values: [1000000, 1000000, 2000000, 1]
    } }],
    ["GET", /sdkmessageprocessingsteps/, 200, { value: [
      ...Array(9).fill({ sdkmessageid: { name: "Update" } }),
      { sdkmessageid: { name: "Update" }, plugintypeid: { typename: "Microsoft.Test" } },
      { sdkmessageid: { name: "RetrieveMultiple" }, mode: 0 }
    ] }],
    ["GET", /organizations.*quickfind/, 200, { value: [{ quickfindrecordlimitenabled: false }] }],
    ["GET", /solutions.*uniquename.*publisherid/, 200, { value: [{ uniquename: "private-sample", publisherid: { customizationprefix: "new" } }] }],
    ["GET", /environmentvariabledefinitions/, 200, { value: [
      { schemaname: "msdyn_example", type: 1 }, { schemaname: "private-sample", type: 100000005 },
      { schemaname: "ex_a", defaultvalue: "private-sample", type: 1 }
    ] }],
    ["GET", /connectionreferences/, 200, { value: [{ connectionreferencelogicalname: "ex_custom", owninguser: { isdisabled: true, fullname: privateId } }] }],
    ["GET", /IsCustomEntity/, 200, { value: [{ LogicalName: "ex_item" }, { LogicalName: "msdyn_test" }] }],
    ["GET", /Attributes\?/, 200, { value: Array(40).fill({ AttributeType: "Lookup" }) }],
    ["GET", /PrimaryNameAttribute/, 200, { PrimaryNameAttribute: "ex_name", EntitySetName: "ex_items" }],
    ["GET", /ex_items/, 200, { value: [{ ex_name: null }] }],
    ["GET", /systemforms\?/, 200, { value: [
      { formid: "00000000-0000-0000-0000-000000000001", ismanaged: false },
      { formid: "excluded", ismanaged: true, solutionid: "ms", objecttypecode: "account" }
    ] }],
    ["GET", /systemforms/, 200, { formxml: '<event name="onload">' + '<Handler name="private-sample" />'.repeat(21) + '</event>' }],
    ["GET", /EntityDefinitions/, 200, { value: [{ Keys: [{ EntityKeyIndexStatus: "Failed" }] }] }],
    ["GET", /userqueries/, 200, { value: [{ fetchxml: '<condition operator="like" value="%private-sample"/>' }] }],
    ["GET", /organizations/, 200, { value: [{ plugintracelogsetting: 2 }] }],
    ["GET", /plugintracelogs/, 200, { value: [
      ...Array(49).fill({ exceptiondetails: privateId, mode: 0, performanceexecutionduration: 60000 }),
      { typename: "Mscrm.Test", exceptiondetails: privateId }
    ] }],
    ["GET", /importjobs/, 200, { value: Array(2).fill({ solutionname: privateId, completedon: "today", progress: 90 }) }],
    ["GET", /mailboxes/, 200, { value: Array(10).fill({ incomingemaildeliverymethod: 2, incomingemailstatus: 2 }) }],
    ["GET", /asyncoperations/, 200, { value: [
      ...Array(20).fill({ operationtype: 2, statuscode: 31 }),
      ...Array(19).fill({ operationtype: 2, statecode: 1 }),
      { operationtype: 2, statecode: 0, createdon: new Date().toISOString() },
      { operationtype: 999, statecode: 1 }
    ] }],
    ["GET", /workflows.*category eq 5/, 200, { value: [flow, { workflowid: "ms", solutionid: "ms" }] }],
    ["GET", /solutions.*publisherid/, 200, { value: [{ solutionid: "ms", publisherid: { customizationprefix: "msdyn" } }] }],
    ["GET", /flowruns/, 200, { value: [
      ...Array.from({ length: 500 }, (_, i) => ({ status: i < 50 ? "Failed" : "Succeeded", duration: 300000, _workflow_value: privateId })),
      { _workflow_value: "ms", status: "Failed" }
    ] }],
    ["GET", /.*/, 200, { value: [] }]
  ]);
  const s = await moduleServer([health], ms);
  t.after(s.close);
  const run = (await s.call(path, "con", post)).json;
  assert.equal(run.coverage.ran, 68);
  assert.equal(run.coverage.total, 69);
  assert.equal(typeof run.coverage.score, "number");
  const ratings = new Map(run.checks.map((c: CheckResult) => [c.id, c.rating]));
  for (const [rating, keys] of Object.entries({
    red: [0, 2, 5, 13, 15, 26, 37, 39, 40, 53, 52, 55],
    amber: [1, 3, 4, 9, 10, 11, 12, 14, 18, 20, 21, 23, 36, 42, 43, 57, 58, 31, 56],
    green: [6, 7, 24, 28]
  })) for (const key of keys) assert.equal(ratings.get(legacyIds.get("c" + key)), rating, "c" + key);
  assert.doesNotMatch(JSON.stringify((await s.call(history, "vic")).json), /private-sample/);
  assert.ok(ms.sent.every((r) => r.method === "GET"));
  assert.equal(ms.sent.filter((r) => r.url.includes("flowruns?")).length, 1);
  const select = async (n: number) => (await s.call(path, "con", { method: "POST",
    body: { checks: run.checks.slice(0, n).map((c: CheckResult) => c.id), ...again } })).json;
  assert.equal((await select(34)).coverage.score, null);
  assert.equal(typeof (await select(35)).coverage.score, "number");
  await s.store.putState("plan", JSON.stringify({ plan: "essentials" }));
  assert.deepEqual((await select(29)).coverage, { ran: 29, total: 60, score: null });
  const scored = await select(30);
  assert.equal(scored.coverage.ran, 30);
  assert.equal(typeof scored.coverage.score, "number");
  assert.ok(scored.coverage.score <= 69);
  const points = (await s.call("/api/health/trend?environment=dev", "vic")).json.points;
  assert.equal(points.length, 1);
  assert.equal(points[0].score, run.coverage.score);
  assert.equal(points[0].total, 69);
});

it("keeps unavailable telemetry separate from clean results", async (t) => {
  const ms = fakeMicrosoft([
    ["GET", /organizations/, 200, { value: [{ plugintracelogsetting: 0 }] }],
    ["GET", /flowruns/, 403, { error: "private" }],
    ["GET", /RetrieveTotalRecordCount/, 200, { EntityRecordCountCollection: { Keys: ["asyncoperation"], Values: [0] } }],
    ["GET", /.*/, 200, { value: [] }]
  ]);
  const s = await moduleServer([health], ms);
  t.after(s.close);
  const run = (await s.call(path, "con", post)).json;
  const rating = (i: number) => run.checks.find((c: CheckResult) => c.id === legacyIds.get("c" + i)).rating;
  for (const i of [3, 4, 5, 9, 10, 21, 53]) assert.equal(rating(i), "not-run");
  assert.equal(rating(2), "green");
  assert.equal(rating(20), "green");
  assert.ok(!ms.sent.some((r) => r.url.includes("/plugintracelogs?")));
});

it("runs only selected sources and prevents partial reviews from replacing overview results", async (t) => {
  const ms = fakeMicrosoft([["GET", /.*/, 200, { value: [] }]]);
  const s = await moduleServer([health], ms);
  t.after(s.close);
  const choose = (checks: string[]) => s.call(path, "con", { method: "POST", body: { checks, ...again } });
  assert.equal((await s.call(history, "con")).json.available.length, 69);
  assert.equal((await choose([])).status, 400);
  assert.equal((await choose(["unknown"])).status, 400);
  assert.equal(ms.sent.length, 0);
  const run = (await choose(["security.system-admins"])).json;
  assert.equal(run.subset, true);
  assert.equal(run.findings.length, 1);
  assert.equal(run.coverage.ran, 1);
  assert.equal(ms.sent.length, 1);
  assert.match(ms.sent[0]!.url, /systemusers/);
  const envs = (await s.call("/api/me?overview=1", "vic")).json[0].environments;
  assert.equal(envs.find((e: { id: string }) => e.id === "dev").health, undefined);
});

it("compares stored ratings only, excluding stopped, targeted and unreadable runs", async () => {
  const { healthTrend } = await import("../modules/dataverse/health/trend.js");
  const point = (id: string, ratings: CheckResult["rating"][]) => ({
    id, at: id, incomplete: false, coverage: { ran: ratings.length, total: 58, score: null },
    findings: ratings.map((rating, i) => ({ id: "f" + i, title: "Feature " + i, rating }))
  });
  const latest = point("latest", ["red", "green", "not-run", "amber", "green"]);
  const prior = point("prior", ["amber", "red", "red", "not-run"]);
  const trend = healthTrend([
    { ...latest, incomplete: true }, { ...latest, subset: true }, point("empty", []),
    latest, { ...prior, coverage: { ran: 45, total: 58, score: 73 } }
  ]);
  assert.deepEqual(trend.points.map((p) => p.score), [null, 73]);
  assert.deepEqual(trend.changes.map((c) => [c.id, c.change]), [
    ["f0", "Worse"], ["f3", "Not checked before"], ["f1", "Better"]
  ]);
});

it("allows viewers to read their environment trend without contacting Dataverse", async (t) => {
  const ms = fakeMicrosoft([["GET", /.*/, 200, { value: [] }]]);
  const s = await moduleServer([health], ms);
  t.after(s.close);
  await s.call(path, "con", post);
  const before = ms.sent.length;
  const read = async (env: string) => s.call("/api/health/trend?environment=" + env, "vic");
  assert.equal((await read("dev")).json.points.length, 1);
  assert.equal((await read("prod")).json.points.length, 0);
  assert.equal((await read("missing")).status, 404);
  assert.equal(ms.sent.length, before);
});

it("keeps schema reads bounded and excludes incomplete results and system owners", async (t) => {
  const ms = fakeMicrosoft([
    ["GET", /IsCustomEntity/, 200, { value: [{ LogicalName: "ex_item" }] }],
    ["GET", /RetrieveTotalRecordCount/, 200, { EntityRecordCountCollection: { Keys: ["ex_item"], Values: [2] } }],
    ["GET", /PrimaryNameAttribute/, 200, { PrimaryNameAttribute: "name", EntitySetName: "wrong?path" }],
    ["GET", /Attributes/, 200, { value: [...Array(800).fill({ AttributeType: "String" })] }],
    ["GET", /systemforms\?/, 200, { value: [{ formid: "00000000-0000-0000-0000-000000000001", ismanaged: false }] }],
    ["GET", /systemforms/, 403, {}],
    ["GET", /connectionreferences/, 200, { value: [
      { connectionreferencelogicalname: "msdyn_skip", owninguser: { isdisabled: true } },
      { connectionreferencelogicalname: "ex_system", owninguser: { isdisabled: false, fullname: "SYSTEM" } },
      { connectionreferencelogicalname: "ex_service", owninguser: { isdisabled: false, applicationid: "private" } },
      { connectionreferencelogicalname: "ex_person", owninguser: { isdisabled: false, fullname: "Sam Example" } }
    ] }]
  ]);
  const s = await moduleServer([health], ms);
  t.after(s.close);
  const checks = [31, 52, 55, 56].map((i) => legacyIds.get("c" + i));
  const run = (await s.call(path, "con", { method: "POST", body: { checks, ...again } })).json;
  assert.deepEqual(checks.map((id) => run.checks.find((c: CheckResult) => c.id === id).rating), ["not-run", "amber", "not-run", "red"]);
  assert.equal(ms.sent.filter((r) => r.url.includes("IsCustomEntity")).length, 1);
  assert.equal(ms.sent.filter((r) => r.url.includes("/Attributes")).length, 6);
  assert.ok(!ms.sent.some((r) => r.url.includes("wrong")));
  assert.doesNotMatch(JSON.stringify(run), /Sam Example|private|ex_item/);
});

it("keeps the organisation's score model, uses it for later runs, and exports runs as Word, Excel and Power BI", async (t) => {
  const ms = fakeMicrosoft([["GET", /.*/, 200, { value: [] }]]);
  const s = await moduleServer([health], ms);
  t.after(s.close);
  const model = { ...defaultModel, weights: { ...defaultModel.weights, security: 50 }, red: 20 };
  assert.equal((await s.call("/api/health/model", "con", { method: "PUT", body: { model } })).status, 403);
  assert.equal((await s.call("/api/health/model", "alex", { method: "PUT", body: { model: { ...model, red: 101 } } })).status, 400);
  assert.equal((await s.call("/api/health/model", "alex", { method: "PUT", body: { model: { ...model, amber: 30 } } })).status, 400);
  assert.equal((await s.call("/api/health/model", "alex", { method: "PUT", body: { model } })).status, 200);
  const got = (await s.call("/api/health/model", "vic")).json;
  assert.deepEqual([got.model.weights.security, got.model.red, got.canEdit], [50, 20, false]);
  assert.equal((await s.call("/api/health/report?environment=dev&format=xlsx", "vic")).status, 404);
  const run = (await s.call(path, "con", post)).json;
  assert.deepEqual(run.model, model);
  for (const format of ["xlsx", "docx"]) {
    const r = await s.call(`/api/health/report?environment=dev&format=${format}&id=${run.id}`, "vic");
    assert.equal(r.status, 200);
    assert.equal(r.bytes.subarray(0, 2).toString(), "PK");
  }
  const pbi = (await s.call("/api/health/powerbi?format=json", "vic")).json;
  assert.equal(pbi.runs.length, 1);
  assert.equal(pbi.checks.length, run.findings.length);
  assert.equal((await s.call("/api/health/powerbi", "vic")).bytes.subarray(0, 2).toString(), "PK");
  assert.equal((await s.call("/api/health/model", "alex", { method: "PUT", body: { reset: true } })).json.model.red, defaultModel.red);
  assert.ok(ms.sent.every((r) => r.method === "GET"));
});
