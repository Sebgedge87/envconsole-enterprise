import { test } from "node:test";
import assert from "node:assert/strict";
import { DataverseClient } from "../src/core/dataverse.js";
import { isStuck, jobsCsv, listProblemJobs, type Job } from "../src/core/jobs.js";
import { MORE_CHECKS, type MoreLoader } from "../src/core/healthmore.js";
import type { Finding } from "../src/core/health.js";
import { DEV, PROD, fakeFetch, fakeTokens } from "./helpers.js";

const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;

test("jobs waiting to start are all listed: under an hour is queued, over an hour is waiting", async () => {
  const now = new Date("2026-10-30T12:00:00Z");
  const f = fakeFetch(() => ({ body: { value: [
    { asyncoperationid: id(1), name: "Just queued", statecode: 0, statuscode: 0, createdon: "2026-10-30T11:50:00Z" },
    { asyncoperationid: id(2), name: "Backlog", statecode: 0, statuscode: 0, createdon: "2026-10-30T09:00:00Z" },
    { asyncoperationid: id(3), name: "Waiting on a condition", statecode: 1, statuscode: 10, createdon: "2026-10-29T09:00:00Z" }
  ] } }));
  const jobs = await listProblemJobs(new DataverseClient(PROD, fakeTokens, { fetchImpl: f.fn }), new Date("2026-10-20"), now);
  assert.deepEqual(jobs.map((j) => j.problem), ["queued", "waiting", "suspended"]);
  const filter = decodeURIComponent(f.calls[0]!.url);
  assert.match(filter, /or statecode eq 0 or/, "every job not started, whatever its age");
  assert.deepEqual(jobs.filter(isStuck).map((j) => j.name), ["Backlog", "Waiting on a condition"], "a newly queued job isn't stuck");
});

test("the jobs export groups by problem then type, links each job, and keeps cells formula-safe", () => {
  const base = { status: "Waiting", created: "2026-10-30T09:00:00Z" };
  const jobs: Job[] = [
    { ...base, id: id(1), name: "Queued", type: "Workflow", problem: "queued" },
    { ...base, id: id(2), name: "=HYPERLINK(\"x\")", type: "Workflow", problem: "suspended", message: "Line one\nLine two", retries: 2 },
    { ...base, id: id(3), name: "Import", type: "Bulk delete", problem: "suspended" },
    { ...base, id: id(4), name: "Broke", type: "Workflow", problem: "failed" }
  ];
  const csv = jobsCsv({ PROD: { url: "https://org.crm11.dynamics.com/", jobs } });
  const [head, ...rows] = csv.trim().split("\r\n");
  assert.match(head!, /^"Problem","Type","Job","Environment"/);
  assert.deepEqual(rows.map((r) => r.split(",").slice(0, 2).join(",")), ['"Failed","Workflow"', '"Waiting (suspended)","Bulk delete"', '"Waiting (suspended)","Workflow"', '"Waiting to start","Workflow"']);
  assert.match(rows[2]!, /^"Waiting \(suspended\)","Workflow","'=HYPERLINK\(""x""\)"/);
  assert.match(rows[2]!, /"Line one"/);
  assert.doesNotMatch(rows[2]!, /Line two/);
  assert.ok(rows[2]!.includes(`"https://org.crm11.dynamics.com/main.aspx?pagetype=entityrecord&etn=asyncoperation&id=${id(2)}"`), "opens the job");
});

const layersCheck = MORE_CHECKS.find((c) => c.name === "Unmanaged layers in a managed environment")!;
const loader = (env: typeof PROD, fetchImpl: ReturnType<typeof fakeFetch>["fn"]): MoreLoader => ({
  client: new DataverseClient(env, fakeTokens, { fetchImpl }),
  env,
  now: new Date(),
  days: 30,
  permittedLayers: [{ type: "View", name: "*" }],
  users: async () => [],
  envVars: async () => [],
  customTables: async () => [],
  isMicrosoftSolution: async () => false,
  shared: (_k, fn) => fn()
});

test("health check: unmanaged layers are listed for managed environments, permitted ones not counted", async () => {
  const f = fakeFetch((c) => {
    const u = decodeURIComponent(c.url);
    if (u.includes("/solutions?")) return { body: { value: [{ solutionid: id(100), uniquename: "Default", friendlyname: "Default Solution", ismanaged: false }] } };
    if (u.includes("msdyn_solutioncomponentsummaries")) return { body: { value: [
      { msdyn_objectid: id(1), msdyn_componenttype: 60, msdyn_componenttypename: "Form", msdyn_name: "Information", msdyn_displayname: "Account main form", msdyn_primaryentityname: "account" },
      { msdyn_objectid: id(2), msdyn_componenttype: 26, msdyn_componenttypename: "View", msdyn_name: "Active Contacts", msdyn_primaryentityname: "contact" }
    ] } };
    return undefined;
  });
  const r = (await layersCheck.run(loader(PROD, f.fn))) as Finding;
  assert.equal(r.rag, "amber");
  assert.match(r.summary, /^1 component has an unmanaged layer.*\(1 more permitted\)/);
  assert.deepEqual(r.evidence.map((e) => e.label), ["Account main form", "Active Contacts"]);
  assert.match(r.evidence[1]!.detail!, /permitted/);
  assert.ok(f.calls.every((c) => !c.method || c.method === "GET"), "reads only");
});

test("health check: unmanaged layers aren't read in a development environment", async () => {
  const f = fakeFetch(() => undefined);
  const r = (await layersCheck.run(loader(DEV, f.fn))) as Finding;
  assert.equal(r.rag, "info");
  assert.equal(f.calls.length, 0);
});
