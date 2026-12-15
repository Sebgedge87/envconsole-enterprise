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
const post = { method: "POST", body: {} };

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
  const requests = ms.sent.length;
  const report = "/api/health/word?environment=dev&run=" + first.id;
  const doc = await s.call(report, "vic");
  assert.equal(doc.status, 200);
  assert.equal(doc.bytes.readUInt32LE(0), 0x04034b50);
  assert.ok(doc.bytes.includes("PNG"));
  assert.ok(doc.bytes.includes("Relative weight"));
  const html = await s.call(report.replace("/word", "/html"), "vic");
  assert.equal(html.status, 200);
  assert.match(html.headers.get("content-disposition")!, /attachment;.*html/);
  assert.match(html.json, /Top recommendations/);
  assert.match(html.json, /How this was rated/);
  assert.doesNotMatch(html.json, /private-record/);
  assert.equal((await s.call(report.replace("/word", "/html").replace("environment=dev", "environment=prod"), "vic")).status, 404);
  const excel = await s.call(report.replace("/word", "/workbook"), "vic");
  assert.equal(excel.status, 200);
  assert.ok(excel.bytes.includes("Findings"));
  assert.ok(excel.bytes.includes("not-run"));
  assert.ok(doc.bytes.includes("Saved score: unavailable"));
  assert.ok(doc.bytes.includes("Not run"));
  assert.ok(!doc.bytes.includes("private-record"));
  assert.equal((await s.call(report + "x", "vic")).status, 404);
  assert.equal(ms.sent.length, requests);
  assert.equal(first.checks[0].id, "process-design.deprecated-microsoft-products");
  assert.deepEqual(first.coverage, { total: 67, ran: 2, score: null });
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
  const pending = s.call(path, "con", { method: "POST", body: { token } });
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
  assert.equal(next.coverage.score, null);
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
    ["GET", /incidents/, 200, { value: [] }]
  ]);
  const s = await moduleServer([health], ms);
  t.after(s.close);
  const run = async () => (await s.call(path, "con", post)).json;
  const first = await run();
  assert.equal(first.checks[0].version, 2);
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
  assert.equal(catalogue.length, 67);
  assert.equal(new Set(catalogue.map((c) => c.id)).size, 67);
  assert.equal(legacyIds.size, 69);
  for (let i = 0; i < 69; i++) assert.ok(legacyIds.has("c" + i));
  for (const key of ["c8", "c28", "c38"]) assert.equal(legacyIds.get(key), "process-design.deprecated-microsoft-products");
  assert.equal(catalogue.filter((c) => c.plan === "essentials").length, 58);
  assert.ok(catalogue.every((c) => (c.area === "portals") === (c.plan === "professional")));
  // Freeze the original c0–c68 mapping independently of display names and ordering.
  assert.equal(createHash("sha256").update(JSON.stringify([...legacyIds].sort())).digest("hex"),
    "6b4738df45ec4cd9b69fc47d07d5d168c8ca11ffb5bdc86120547e6911e01426");
});

it("rates customer workflows at both thresholds and preserves open findings across denied reads", async (t) => {
  const rows = [
    ...Array(24).fill({ mode: 0, solutionid: "private" }),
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
    if (denied && /workflows.*mode/.test(String(args[0]))) return new Response("private", { status: 403 });
    return ms.fetch(...args);
  } });
  t.after(s.close);
  const run = async () => (await s.call(path, "con", post)).json;
  const first = await run();
  assert.deepEqual(first.findings.slice(3, 5).map((f: CheckResult) => f.rating), ["amber", "amber"]);
  assert.doesNotMatch(JSON.stringify(first), /private/);
  const calls = ms.sent.filter((r) => r.url.includes("workflows") && r.url.includes("mode"));
  assert.equal(calls.length, 1);
  assert.match(decodeURIComponent(calls[0]!.url), /type eq 1 and category eq 0 and statecode eq 1/);
  rows.push({}, { mode: 1 });
  const red = await run();
  assert.deepEqual(red.findings.slice(3, 5).map((f: CheckResult) => f.rating), ["red", "red"]);
  assert.equal(red.findings[3].change, "Still open");
  assert.equal((await s.call("/api/me?overview=1", "vic")).json[0].environments.find((e: { id: string }) => e.id === "dev").health.red, 2);
  denied = true;
  const failed = await run();
  assert.equal(failed.coverage.ran, first.coverage.ran - 2);
  assert.equal(failed.findings[3].rating, "not-run");
  assert.equal(failed.findings[3].change, undefined);
  denied = false;
  rows.length = 0;
  const clear = await run();
  assert.equal(clear.findings[3].change, "Fixed");
  assert.equal(clear.findings[4].change, "Fixed");
  assert.ok(ms.sent.every((r) => r.method === "GET"));
});

it("rates all 51 implemented checks, excluding platform activity and retaining only summaries", async (t) => {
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
    ["GET", /sdkmessageprocessingsteps.*asyncautodelete/, 200, {value:[]}],
    ["GET", /sdkmessageprocessingsteps/, 200, { value: [
      ...Array(9).fill({ sdkmessageid: { name: "Update" } }),
      { sdkmessageid: { name: "Update" }, plugintypeid: { typename: "Microsoft.Test" } },
      { sdkmessageid: { name: "RetrieveMultiple" }, mode: 0 }
    ] }],
    ["GET", /organizations.*quickfind/, 200, { value: [{ quickfindrecordlimitenabled: false }] }],
    ["GET", /solutions.*uniquename.*publisherid/, 200, { value: [{ uniquename: "private-sample", ismanaged: true, publisherid: { uniquename: "example", customizationprefix: "new" } }] }],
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
    ["GET", /msdyn_analysisresults/, 200, { value: [{ msdyn_name:"r1", msdyn_resulttype:"Failed" }] }],
    ["GET", /organizations.*isauditenabled/, 200, { value: [{ isauditenabled:true }] }],
    ["GET", /organizations$/, 200, { value: [{ enabletdsendpoint: true }] }],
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
  assert.equal(run.coverage.ran, 51);
  assert.equal(run.coverage.total, 67);
  assert.equal(typeof run.coverage.score, "number");
  const proposed = { ...defaultModel, securityCap: null, red: 0, amber: 0 };
  const reads = ms.sent.length;
  const preview = await s.call("/api/health/preview?environment=dev", "alex", { method: "POST", body: proposed });
  assert.deepEqual(preview.json, { at: run.at, saved: run.coverage.score, preview: 100 });
  assert.equal(ms.sent.length, reads);
  assert.deepEqual((await s.call("/api/health/model")).json.model, defaultModel);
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
    body: { checks: run.checks.slice(0, n).map((c: CheckResult) => c.id) } })).json;
  assert.equal((await select(33)).coverage.score, null);
  assert.equal(typeof (await select(34)).coverage.score, "number");
  await s.store.putState("plan", JSON.stringify({ plan: "essentials" }));
  assert.deepEqual((await select(28)).coverage, { ran: 28, total: 58, score: null });
  const scored = await select(29);
  assert.equal(scored.coverage.ran, 29);
  assert.equal(typeof scored.coverage.score, "number");
  assert.ok(scored.coverage.score <= 69);
  const points = (await s.call("/api/health/trend?environment=dev", "vic")).json.points;
  assert.equal(points.length, 1);
  assert.equal(points[0].score, run.coverage.score);
  assert.equal(points[0].total, 67);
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
  const choose = (checks: string[]) => s.call(path, "con", { method: "POST", body: { checks } });
  assert.equal((await s.call(history, "con")).json.available.length, 51);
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
  const run = (await s.call(path, "con", { method: "POST", body: { checks } })).json;
  assert.deepEqual(checks.map((id) => run.checks.find((c: CheckResult) => c.id === id).rating), ["not-run", "amber", "not-run", "red"]);
  assert.equal(ms.sent.filter((r) => r.url.includes("IsCustomEntity")).length, 1);
  assert.equal(ms.sent.filter((r) => r.url.includes("/Attributes")).length, 6);
  assert.ok(!ms.sent.some((r) => r.url.includes("wrong")));
  assert.doesNotMatch(JSON.stringify(run), /Sam Example|private|ex_item/);
});

it("applies check costs and keeps unscored checks in coverage without applying the security cap", () => {
  const rows: CheckResult[] = [
    {id:"one", area:"security", rating:"red"}, {id:"two", area:"design", rating:"amber"}
  ];
  assert.deepEqual(scoreChecks(rows, 2, {...defaultModel, checks:{one:{off:true}, two:{amber:12}}}), {ran:2,total:2,score:88});
  assert.equal(scoreChecks(rows, 2, {...defaultModel, securityCap:null, red:0, amber:0}).score, 100);
  assert.equal(scoreChecks(rows, 2, {...defaultModel, weights:{...defaultModel.weights, security:0}}).score, 95);
});

it("restricts model changes to organisation managers and preserves previous settings on saved runs", async t => {
  const s = await moduleServer([health], fakeMicrosoft([["GET", /workflows/, 200, {value:[]}]]));
  t.after(s.close);
  const model = "/api/health/model";
  const save = (body: unknown, user = "alex") => s.call(model, user, {method:"PUT", body});
  assert.equal((await save(defaultModel, "vic")).status, 403);
  assert.equal((await save({...defaultModel, red:101})).status, 400);
  assert.equal((await save({...defaultModel, checks:{unknown:{off:true}}})).status, 400);
  const id = legacyIds.get("c28")!;
  const run = () => s.call(path, "con", {method:"POST", body:{checks:[id]}});
  await run();
  const edited = {...defaultModel, red:20, checks:{[id]:{amber:1}}};
  assert.equal((await save(edited)).status, 200);
  assert.deepEqual((await run()).json.model, edited);
  assert.deepEqual((await s.call(history, "vic")).json.runs[1].model, defaultModel);
});

it("uses the latest Solution Health Hub result per rule and never treats missing results as passed", async t => {
  const label = "msdyn_resulttype@OData.Community.Display.V1.FormattedValue";
  const rows = [
    { msdyn_name:"r1", [label]:"Passed", msdyn_message:"private-sample" },
    { msdyn_name:"r2", [label]:"Warning" },
    { msdyn_name:"r1", [label]:"Failed" }
  ];
  const ms = fakeMicrosoft([["GET", /msdyn_analysisresults/, 200, {value:rows}]]);
  const s = await moduleServer([health], ms);
  t.after(s.close);
  const run = async () => (await s.call(path, "con", { method:"POST", body:{checks:[legacyIds.get("c34")]} })).json;
  const first = await run();
  assert.equal(first.findings[0].rating, "info");
  assert.match(first.findings[0].detail, /0 failed and 1/);
  assert.doesNotMatch(JSON.stringify(first), /private-sample/);
  rows[0]![label] = "Failed";
  assert.equal((await run()).findings[0].rating, "amber");
  rows.length = 1;
  rows[0]![label] = "Passed";
  assert.equal((await run()).findings[0].rating, "green");
  rows[0]![label] = "Unknown";
  assert.equal((await run()).coverage.ran, 0);
  rows.length = 0;
  assert.equal((await run()).findings[0].rating, "not-run");
  assert.ok(ms.sent.every(r => r.method === "GET" && r.url.includes("msdyn_analysisresults")));
});

it("counts inventories without awarding points and applies production audit and solution rules", async t => {
  const tables = Array.from({length:10}, (_,i) => "ex_item" + i);
  const ms = fakeMicrosoft([
    ["GET", /IsCustomEntity/, 200, {value:tables.map(LogicalName => ({LogicalName}))}],
    ["GET", /RetrieveTotalRecordCount/, 200, {EntityRecordCountCollection:{Keys:tables,Values:tables.map(() => 0)}}],
    ["GET", /organizations/, 200, {value:[{isauditenabled:false}]}],
    ["GET", /solutions/, 200, {value:[
      {uniquename:"Default"}, {uniquename:"ms",publisherid:{customizationprefix:"msdyn"}},
      {uniquename:"private-sample", publisherid:{uniquename:"private-sample"},ismanaged:false}
    ]}],
    ["GET", /knowledgearticles/, 200, {value:[{statecode:0}]}],
    ["GET", /appmodules/, 200, {value:[{uniquename:"SalesHub"},{uniquename:"private-sample"}]}],
    ["GET", /roles/, 200, {value:[{}, {_roletemplateid_value:"private-sample"}]}]
  ]);
  const s = await moduleServer([health], ms);
  t.after(s.close);
  for (const env of ["prod","dev"]) {
    const checks = [19,22,27,29,30,32,33].map(i => legacyIds.get("c" + i));
    const run = (await s.call("/api/health/run?environment=" + env, "alex", {method:"POST",body:{checks}})).json;
    assert.equal(run.coverage.ran, 7);
    const byId = (n:number) => run.findings.find((f:CheckResult) => f.id === legacyIds.get("c" + n));
    assert.equal(byId(19).rating, env === "prod" ? "red" : "amber");
    assert.equal(byId(22).rating, env === "prod" ? "red" : "info");
    assert.equal(byId(27).rating, "amber");
    assert.equal(byId(32).rating, "amber");
    assert.match(byId(29).detail, /1 non-Microsoft/);
    assert.match(byId(30).detail, /1 custom/);
    assert.match(byId(33).detail, /1 of 2/);
    assert.doesNotMatch(JSON.stringify(run), /private-sample/);
  }
  assert.equal(ms.sent.filter(r => r.url.includes("solutions?")).length, 2);
  assert.deepEqual(scoreChecks([{id:"a",area:"security",rating:"info"}],1), {ran:1,total:1,score:null});
});

it("compares custom roles with the administrator baseline and resolves unnamed privileges once", async t => {
  const admin = "aaaaaaaa-0000-0000-0000-000000000001";
  const custom = "aaaaaaaa-0000-0000-0000-000000000002";
  const grants = Array.from({length:8}, (_, i) => ({ PrivilegeId:"p"+i, Depth:i < 4 ? 3 : 0 }));
  const names = grants.map((g,i) => ({privilegeid:g.PrivilegeId, name:"prvThing"+i}));
  names[0]!.name = "prvActOnBehalfOfAnotherUser";
  const ms = fakeMicrosoft([
    ["GET", /roles\?/, 200, {value:[{roleid:admin,_roletemplateid_value:"627090ff-40a3-4053-8790-584edc5be201"}, {roleid:custom}]}],
    ["GET", /RetrieveRolePrivilegesRole.*000001/, 200, {RolePrivileges:Array.from({length:10}, (_,i) => ({PrivilegeId:"p"+i, Depth:"Global"}))}],
    ["GET", /RetrieveRolePrivilegesRole.*000002/, 200, {RolePrivileges:grants}],
    ["GET", /privileges\?/, 200, {value:names}]
  ]);
  const s = await moduleServer([health], ms);
  t.after(s.close);
  const run = async (...ids:number[]) => (await s.call(path, "con", {method:"POST", body:{checks:ids.map(i => legacyIds.get("c"+i))}})).json;
  const first = await run(16,17,33);
  assert.deepEqual(first.findings.map((f:CheckResult) => f.rating), ["info","red","red"]);
  assert.equal(ms.sent.filter(r => r.url.includes("roles?")).length, 1);
  assert.equal(ms.sent.filter(r => r.url.includes("privileges?")).length, 1);
  assert.ok(!JSON.stringify(first).includes(custom));
  grants[3]!.Depth = 0;
  names[0]!.name = "prvDeleteAccount";
  const second = await run(16,17);
  assert.deepEqual(second.findings.map((f:CheckResult) => f.rating), ["green","amber"]);
  names.length = 0;
  const third = await run(17);
  assert.equal(third.findings[0].rating, "not-run");
  assert.equal(ms.sent.filter(r => r.url.includes(admin)).length, 2);
});

it("summarises endpoint, API and security settings without retaining addresses or client names", async t => {
  const endpoint = {name:"private-sample", authtype:6, url:"https://example.com/private-sample"};
  const settings = {orgdborgsettings:"<EnableTDSEndpoint>false</EnableTDSEndpoint>", blockedattachments:"exe;js;vbs;ps1;bat;cmd;hta;msi;scr;jar;dll", inactivitytimeoutenabled:false};
  const ms = fakeMicrosoft([
    ["GET", /serviceendpoints/, 200, {value:[endpoint,{name:"Microsoft.Example",authtype:1},{name:"other",solutionid:"ms",authtype:1}]}],
    ["GET", /solutions/, 200, {value:[{solutionid:"ms",publisherid:{customizationprefix:"msdyn"}}]}],
    ["GET", /customapis/, 200, {value:[{uniquename:"ex_test",isprivate:false},{uniquename:"ex_private",isprivate:true},{uniquename:"msdyn_other"}]}],
    ["GET", /organizations/, 200, {value:[settings]}]
  ]);
  const s = await moduleServer([health], ms);
  t.after(s.close);
  const run = async (env:string) => (await s.call("/api/health/run?environment="+env,"alex",{method:"POST",body:{checks:[48,49,54].map(i => legacyIds.get("c"+i))}})).json;
  const dev = await run("dev");
  assert.deepEqual(dev.findings.map((f:CheckResult) => f.rating), ["amber","amber","green"]);
  assert.match(dev.findings[1].detail, /1 of 2/);
  assert.doesNotMatch(JSON.stringify(dev), /private-sample|example\.com/);
  endpoint.authtype = 1;
  const prod = await run("prod");
  assert.deepEqual(prod.findings.map((f:CheckResult) => f.rating), ["red","amber","amber"]);
  assert.ok(ms.sent.every(r => r.method === "GET"));
});

it("keeps independent role checks usable without a baseline and avoids scoring a truncated role list", async t => {
  const role = {roleid:"aaaaaaaa-0000-0000-0000-000000000002"};
  const roots = [role];
  const ms = fakeMicrosoft([
    ["GET", /roles\?/, 200, {value:roots}],
    ["GET", /RetrieveRolePrivilegesRole/, 200, {RolePrivileges:[{PrivilegeId:"p1",PrivilegeName:"prvBulkDelete",Depth:0}]}]
  ]);
  const s = await moduleServer([health], ms);
  t.after(s.close);
  const run = async () => (await s.call(path,"con",{method:"POST",body:{checks:[16,17].map(i => legacyIds.get("c"+i))}})).json;
  const missing = await run();
  assert.deepEqual(missing.findings.map((f:CheckResult) => f.rating), ["not-run","amber"]);
  roots.push(...Array(60).fill(role));
  const limited = await run();
  assert.equal(limited.coverage.ran, 0);
  assert.match(limited.findings[0].detail, /60 custom roles/);
  assert.equal(ms.sent.filter(r => r.url.includes("RetrieveRolePrivilegesRole")).length, 1);
});

it("does not award a pass when organisation settings are incomplete", async t => {
  const ms = fakeMicrosoft([["GET", /organizations$/, 200, {value:[{inactivitytimeoutenabled:true}]}]]);
  const s = await moduleServer([health], ms);
  t.after(s.close);
  const review = (await s.call(path,"con",{method:"POST",body:{checks:[legacyIds.get("c54")]}})).json;
  assert.equal(review.findings[0].rating, "not-run");
  assert.equal(review.coverage.ran, 0);
  assert.equal(ms.sent.length, 1);
});

it("rates only custom cross-table cascades and never reports missing counts as green", async t => {
  const link = {ReferencedEntity:"ex_member", ReferencingEntity:"ex_payment", IsCustomRelationship:true, CascadeConfiguration:{Delete:"Cascade"}};
  const counts = {Keys:["ex_payment"], Values:[6_000_000]};
  const ms = fakeMicrosoft([
    ["GET", /RelationshipDefinitions/, 200, {value:[link,
      {...link, ReferencingEntity:"ex_note", CascadeConfiguration:{Delete:"RemoveLink"}},
      {...link, ReferencingEntity:"ex_member"}, {...link, ReferencingEntity:"excluded", IsCustomRelationship:false}]}],
    ["GET", /RetrieveTotalRecordCount/, 200, {EntityRecordCountCollection:counts}]
  ]);
  const s = await moduleServer([health], ms);
  t.after(s.close);
  const run = async () => (await s.call(path,"con",{method:"POST",body:{checks:[legacyIds.get("c41")]}})).json.findings[0];
  for (const [size, rating] of [[6_000_000,"red"], [5_000_000,"red"], [1_000_000,"amber"], [999_999,"green"]] as const) {
    counts.Values[0] = size;
    assert.equal((await run()).rating, rating);
  }
  counts.Values.length = 0;
  assert.equal((await run()).rating, "not-run");
  assert.ok(ms.sent.every(r => r.method === "GET" && !/ex_note|excluded|ex_member/.test(r.url)));
});

it("reviews plug-in registrations without reading configuration values or saving names", async t => {
  const step = {sdkmessageprocessingstepid:"s1",mode:0,stage:40,statecode:0,sdkmessageid:{name:"Update"},
    sdkmessagefilterid:{primaryobjecttypecode:"email"},plugintypeid:{typename:"private-sample"}};
  const steps = [step,{...step,sdkmessageprocessingstepid:"s2"},
    {...step,sdkmessageprocessingstepid:"s3",impersonatinguserid:{fullname:"private-sample",isdisabled:true}},
    {...step,plugintypeid:{typename:"Microsoft.Example"}}];
  const images = [{attributes:"",_sdkmessageprocessingstepid_value:"S1"}];
  const ms = fakeMicrosoft([
    ["GET", /sdkmessageprocessingsteps\?/, 200, {value:steps}],
    ["GET", /sdkmessageprocessingstepimages/, 200, {value:images}]
  ]);
  const s = await moduleServer([health], ms);
  t.after(s.close);
  const run = async () => (await s.call(path,"con",{method:"POST",body:{checks:[legacyIds.get("c46")]}})).json.findings[0];
  const finding = await run();
  assert.equal(finding.rating,"red");
  assert.match(finding.detail,/duplicate registrations: 3/);
  assert.match(finding.detail,/images with every column: 1/);
  assert.doesNotMatch(JSON.stringify(finding),/private-sample/);
  steps.length = 1;
  assert.equal((await run()).rating,"amber");
  step.sdkmessagefilterid.primaryobjecttypecode = "account";
  images[0]!.attributes = "name";
  assert.equal((await run()).rating,"green");
  assert.ok(ms.sent.every(r => r.method === "GET" && !/configuration|secureconfig/i.test(r.url)));
});

it("documents every runnable check and rates disconnected customer references by environment", async t => {
  const rows = [{connectionreferencelogicalname:"msdyn_excluded",connectionid:null},
    {connectionreferencelogicalname:"ex_sample",connectionid:"private-record"}];
  const s = await moduleServer([health], fakeMicrosoft([["GET",/connectionreferences/,200,{value:rows}]]));
  t.after(s.close);
  const { available } = (await s.call(history,"vic")).json;
  for (const check of available) assert.ok(check.reads && check.criteria, check.id);
  const workbook = await s.call("/api/health/catalogue?environment=dev", "vic");
  assert.equal(workbook.status, 200);
  assert.ok(workbook.bytes.includes("Not yet implemented"));
  assert.ok(workbook.bytes.includes("Connection references without a connection."));
  const run = async (env:string) => (await s.call("/api/health/run?environment="+env,"alex",
    {method:"POST",body:{checks:[legacyIds.get("c25")]}})).json.findings[0];
  assert.equal((await run("dev")).rating,"green");
  rows[1]!.connectionid = null;
  assert.equal((await run("dev")).rating,"amber");
  const prod = await run("prod");
  assert.equal(prod.rating,"red");
  assert.match(prod.criteria,/production/);
  assert.match(prod.recommendation,/service accounts/);
  assert.doesNotMatch(JSON.stringify(prod),/ex_sample/);
});

it("escapes saved text in the offline report and authorises only the bundled filter script", async () => {
  const { healthHtml } = await import("../modules/dataverse/health/report.js");
  const hostile = '</script><script>alert("example")</script>';
  const html = healthHtml(hostile, { at:"2026-01-01", incomplete:true, subset:true,
    coverage:{score:null,ran:1,total:67}, findings:[{id:"test", title:hostile, detail:hostile, rating:"amber", criteria:hostile}] },
    {productName:hostile,colour:"#123456",level:"neutral"});
  assert.doesNotMatch(html, /<script>alert/);
  assert.match(html,/Stopped early/);
  assert.match(html,/&lt;script&gt;/);
  const script = html.match(/<script>([\s\S]+?)<\/script>/)![1]!;
  assert.ok(html.includes("sha256-" + createHash("sha256").update(script).digest("base64")));
});

it("loads bounded evidence only for the selected run and environment and excludes it from downloads", async t => {
  const refs = Array.from({length:101}, (_,i) => ({connectionreferencelogicalname:"ex_reference_" + i, connectionid:null}));
  const ms = fakeMicrosoft([["GET", /connectionreferences/, 200, {value:refs}]]);
  const s = await moduleServer([health], ms);
  t.after(s.close);
  const id = legacyIds.get("c25")!;
  const run = (await s.call(path,"con",{method:"POST",body:{checks:[id]}})).json;
  const query = "?environment=dev&run=" + run.id;
  const evidence = "/api/health/evidence" + query + "&finding=" + id;
  assert.equal(run.findings[0].evidenceCount,100);
  assert.doesNotMatch(JSON.stringify(run), /ex_reference_/);
  const saved = (await s.call(history,"vic")).json;
  assert.equal(saved.runs.length,1);
  assert.doesNotMatch(JSON.stringify(saved), /ex_reference_/);
  const rows = (await s.call(evidence,"vic")).json;
  assert.equal(rows.length,100);
  assert.deepEqual(rows[0],{item:"ex_reference_0",detail:"No connection assigned"});
  assert.equal((await s.call(evidence.replace("dev","prod"),"vic")).status,404);
  assert.equal((await s.call(evidence + "missing","vic")).status,404);
  for (const format of ["html","word","workbook"]) {
    const response = await s.call("/api/health/" + format + query,"vic");
    assert.equal(response.status,200);
    assert.ok(!response.bytes.includes("ex_reference_"));
  }
  assert.equal(ms.sent.length,1);
});
