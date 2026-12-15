/**
 * Schedules: when a job is due and next runs, the settings routes and who may change them, Run now,
 * and runDueJobs running each job that's on and due once per period, for each client.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { ADMIN_MANIFEST } from "../platform/admin/admin.js";
import { isDue, localPeriod, nextRun, runDueJobs, saveSetting, type JobWork } from "../platform/jobs/schedules.js";
import { ModuleRegistry } from "../platform/kernel/registry.js";
import { OrgStore } from "../platform/storage/store.js";
import { systemContext } from "../platform/tenancy/context.js";
import { WHATCHANGED_HANDLERS, WHATCHANGED_JOBS, WHATCHANGED_MANIFEST } from "../modules/dataverse/whatchanged/index.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

const at = (h: number, d = 15) => new Date(2026, 11, d, h, 10);

describe("schedules: when jobs run", () => {
  it("runs a daily job from its hour, once a day, and says when next", () => {
    assert.equal(localPeriod("daily", at(9)), "2026-12-15");
    assert.equal(localPeriod("monthly", at(9)), "2026-12");
    assert.equal(isDue("daily", { on: true, hour: 6 }, at(5)), false);
    assert.equal(isDue("daily", { on: true, hour: 6 }, at(6)), true);
    assert.equal(isDue("daily", { on: false, hour: 6 }, at(9)), false);
    assert.equal(nextRun("daily", { on: true, hour: 6 }, false, at(5))?.getHours(), 6);
    assert.equal(nextRun("daily", { on: true, hour: 6 }, true, at(9))?.getDate(), 16);
    assert.equal(nextRun("daily", { on: false, hour: 6 }, false, at(9)), undefined);
  });
});

describe("schedules: settings, Run now and the timer's work", () => {
  const ms = fakeMicrosoft([["GET", /./, 200, { value: [] }]] as any);
  let s: Awaited<ReturnType<typeof moduleServer>>;
  before(async () => {
    s = await moduleServer([{ manifest: WHATCHANGED_MANIFEST, handlers: WHATCHANGED_HANDLERS, jobs: WHATCHANGED_JOBS }], ms);
  });
  after(() => s.close());

  it("lists the client's jobs; only a client admin may change or run them", async () => {
    const v = await s.call("/api/admin/schedules", "vic");
    assert.equal(v.status, 200, JSON.stringify(v.json));
    const job = v.json.jobs.find((j: { key: string }) => j.key === "whatchanged/whatchanged.daily");
    assert.deepEqual([job.setting, job.available, v.json.canManage], [{ on: true, hour: 6 }, true, false]);
    assert.equal((await s.call("/api/admin/schedules", "con", { method: "PUT", body: { key: job.key, on: false, hour: 7 } })).status, 403);
    assert.equal((await s.call("/api/admin/schedules/run", "con", { method: "POST", body: { key: job.key } })).status, 403);
    const off = await s.call("/api/admin/schedules", "alex", { method: "PUT", body: { key: job.key, on: false, hour: 7 } });
    assert.deepEqual(off.json.jobs[0].setting, { on: false, hour: 7 });
    assert.equal((await s.call("/api/admin/schedules", "alex", { method: "PUT", body: { key: "nope/nope", on: true, hour: 7 } })).status, 404);
    assert.equal((await s.call("/api/admin/schedules", "alex", { method: "PUT", body: { key: job.key, on: true, hour: 24 } })).status, 400);
  });

  it("runs a job now: a picture of each Dataverse environment, kept and shown as the last run", async () => {
    const r = await s.call("/api/admin/schedules/run", "alex", { method: "POST", body: { key: "whatchanged/whatchanged.daily" } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.ok, true, JSON.stringify(r.json));
    assert.match(r.json.summary, /DEV: first picture; PROD: first picture/);
    const month = await s.call(`/api/whatchanged/month?env=dev&month=${new Date().toISOString().slice(0, 7)}`, "vic");
    assert.equal(month.json.days.length, 1);
    const list = await s.call("/api/admin/schedules", "vic");
    assert.equal(list.json.jobs[0].last.byHand, true);
    assert.deepEqual([...new Set(ms.sent.map((x) => x.method))], ["GET"]);
  });

  it("runs each job that's on and due once per period, for every client, and skips one that's off", async () => {
    const calls: string[] = [];
    const work: JobWork = async ({ ctx, environments }) => { calls.push(`${ctx.clientId}:${environments.length}`); return "done"; };
    const deps = { registry: new ModuleRegistry([ADMIN_MANIFEST, WHATCHANGED_MANIFEST]), works: { "whatchanged/whatchanged.daily": work } };
    const store = new OrgStore(s.backend, systemContext("org-a", "acme", "test"));
    await saveSetting(store, "acme", "whatchanged/whatchanged.daily", { on: true, hour: 6 });
    assert.deepEqual(await runDueJobs(deps, s.backend, "org-a", at(5)), []);
    const first = await runDueJobs(deps, s.backend, "org-a", at(9));
    assert.deepEqual(first.map((x) => [x.clientId, x.ok]), [["acme", true]]);
    assert.deepEqual(await runDueJobs(deps, s.backend, "org-a", at(10)), []);
    await saveSetting(store, "acme", "whatchanged/whatchanged.daily", { on: false, hour: 6 });
    assert.deepEqual(await runDueJobs(deps, s.backend, "org-a", at(9, 16)), []);
    assert.equal(calls.length, 1);
    const failing = { ...deps, works: { "whatchanged/whatchanged.daily": (async () => { throw new Error("Sign-in expired"); }) as JobWork } };
    await saveSetting(store, "acme", "whatchanged/whatchanged.daily", { on: true, hour: 6 });
    const failed = await runDueJobs(failing, s.backend, "org-a", at(9, 17));
    assert.deepEqual(failed.map((x) => [x.ok, x.error]), [[false, "Sign-in expired"]]);
  });
});
