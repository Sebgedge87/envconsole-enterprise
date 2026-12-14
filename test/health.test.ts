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
    ["GET", /workflows/, 200, { value: rows }],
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
  assert.deepEqual(first.coverage, { total: 67, ran: 2, score: null });
  assert.equal(first.findings[0].change, "New");
  const savedHealth = (await overview()).find((e: { id: string }) => e.id === "dev").health;
  assert.equal(savedHealth.amber, 1);
  assert.equal(savedHealth.missed, 1);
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
  const pending = s.call(path, "con", post);
  await started;
  try {
    const job = (await s.call(history)).json.active;
    assert.equal((await s.call(path, "con", post)).status, 409);
    const stop = "/api/health/stop?environment=dev&id=" + job.id;
    assert.equal((await s.call(stop, "vic", post)).status, 403);
    assert.equal((await s.call(stop, "con", post)).status, 200);
  } finally {
    release();
  }
  assert.equal((await pending).json.incomplete, true);
  assert.equal(ms.sent.length, 1);
  const next = (await s.call(path, "con", post)).json;
  assert.equal(next.findings[0].change, "New");
  assert.deepEqual(next.coverage, { total: 67, ran: 3, score: null });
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
  assert.deepEqual(first.findings.slice(3).map((f: CheckResult) => f.rating), ["amber", "amber"]);
  assert.doesNotMatch(JSON.stringify(first), /private/);
  const calls = ms.sent.filter((r) => r.url.includes("workflows") && r.url.includes("mode"));
  assert.equal(calls.length, 1);
  assert.match(decodeURIComponent(calls[0]!.url), /type eq 1 and category eq 0 and statecode eq 1/);
  rows.push({}, { mode: 1 });
  const red = await run();
  assert.deepEqual(red.findings.slice(3).map((f: CheckResult) => f.rating), ["red", "red"]);
  assert.equal(red.findings[3].change, "Still open");
  assert.equal((await s.call("/api/me?overview=1", "vic")).json[0].environments.find((e: { id: string }) => e.id === "dev").health.red, 2);
  denied = true;
  const failed = await run();
  assert.equal(failed.coverage.ran, 1);
  assert.equal(failed.findings[3].rating, "not-run");
  assert.equal(failed.findings[3].change, undefined);
  denied = false;
  rows.length = 0;
  const clear = await run();
  assert.equal(clear.findings[3].change, "Fixed");
  assert.equal(clear.findings[4].change, "Fixed");
  assert.ok(ms.sent.every((r) => r.method === "GET"));
});
