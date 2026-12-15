import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Workspace } from "../src/core/environments.js";
import { HistoryCache } from "../src/core/history.js";
import { DEV, fakeFetch, fakeTokens } from "./helpers.js";
import { readSecure, writeSecureAsync } from "../src/core/secure.js";

const NOW = new Date("2026-11-10T12:00:00Z");
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString();

function history() {
  let flowCalls = 0;
  const flowFrom: string[] = [];
  const f = fakeFetch((c) => {
    const u = decodeURIComponent(c.url);
    if (u.includes("/flowruns?")) {
      flowCalls++;
      const from = /starttime ge (\S+)/.exec(u)![1]!;
      flowFrom.push(from.slice(0, 10));
      return { body: { value: [1, 5, 20].map((d) => ({ flowrunid: `r${d}`, name: `r${d}`, status: d === 5 ? "Failed" : "Succeeded", starttime: daysAgo(d), _workflow_value: "w" })).filter((r) => r.starttime >= from) } };
    }
    if (u.includes("/workflows?")) return { body: { value: [{ workflowid: "w", name: "Notify member" }] } };
    if (u.includes("/organizations?")) return { body: { value: [{ organizationid: "o", plugintracelogsetting: 1 }] } };
    if (u.includes("/plugintracelogs?")) return { body: { value: [{ plugintracelogid: "p1", typename: "T", messagename: "Update", createdon: daysAgo(2), exceptiondetails: "boom", mode: 0 }] } };
    if (u.includes("/asyncoperations?")) return { body: { value: [3, 12].map((d) => ({ asyncoperationid: `j${d}`, name: `job ${d}`, statuscode: 31, statecode: 3, createdon: daysAgo(d) })) } };
    return undefined;
  });
  const ws = new Workspace({ auth: { provider: "builtin" }, environments: [DEV] }, fakeTokens, { fetchImpl: f.fn });
  return { ws, flowCalls: () => flowCalls, flowFrom };
}

test("run history and jobs are fetched once for 30 days, then cut to any range without asking again", async () => {
  const { ws, flowCalls, flowFrom } = history();
  const file = join(mkdtempSync(join(tmpdir(), "pcx-hist-")), "history.json");
  const h = new HistoryCache(ws, { file, now: () => NOW });
  h.warm([DEV]);
  assert.equal(h.status([DEV])[0]!.state, "loading", "starts in the background");
  const week = await h.runs(DEV, new Date(daysAgo(7)));
  assert.equal(week.totals.flowRuns, 2);
  assert.equal(week.totals.flowFailed, 1);
  const month = await h.runs(DEV, new Date(daysAgo(30)));
  assert.equal(month.totals.flowRuns, 3);
  assert.equal(month.plugins.logs.length, 1);
  assert.equal((await h.jobs(DEV, new Date(daysAgo(7)))).jobs.length, 1);
  assert.equal((await h.jobs(DEV, new Date(daysAgo(30)))).jobs.length, 2);
  assert.equal(flowCalls(), 1, "one fetch serves every range");
  assert.equal(h.status([DEV])[0]!.state, "ready");

  // Saved for next time (a few seconds later, once), readable only by you; a new dashboard session starts from it.
  await h.flush();
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(JSON.parse(readSecure(file)).envs.length, 1);
  const again = new HistoryCache(ws, { file, now: () => NOW });
  assert.equal((await again.runs(DEV, new Date(daysAgo(30)))).totals.flowRuns, 3);
  assert.equal(flowCalls(), 1);

  // Refresh (or a change to jobs) fetches again, but only from the start of yesterday: older days are kept.
  assert.equal(flowFrom[0], daysAgo(30).slice(0, 10), "the first read covers 30 days");
  await h.runs(DEV, new Date(daysAgo(7)), true);
  assert.equal(flowCalls(), 2);
  assert.equal(flowFrom[1], "2026-11-09", "then only from the start of yesterday");
  assert.equal((await h.runs(DEV, new Date(daysAgo(30)))).totals.flowRuns, 3, "nothing lost: older runs come from the kept copy");
  h.invalidate(DEV);
  await h.jobs(DEV, new Date(daysAgo(7)));
  assert.equal(flowCalls(), 3);

  h.clear();
  assert.equal(JSON.parse(readSecure(file)).envs.length, 0, "signing out empties the saved history");
});

test("history that can't be read says why", async () => {
  const f = fakeFetch(() => ({ status: 401, body: { error: { message: "Sign in again" } } }));
  const ws = new Workspace({ auth: { provider: "builtin" }, environments: [DEV] }, fakeTokens, { fetchImpl: f.fn });
  const h = new HistoryCache(ws, { now: () => NOW });
  const r = await h.runs(DEV, new Date(daysAgo(7)));
  assert.equal(r.flows.available, false, "flow history shows as unavailable, with the reason");
  await assert.rejects(h.jobs(DEV, new Date(daysAgo(7))), /Sign in again|401/);
});

test("several environments finishing together are saved once, and saving never reads the file back", async () => {
  const { ws } = history();
  const file = join(mkdtempSync(join(tmpdir(), "pcx-hist-")), "history.json");
  const h = new HistoryCache(ws, { file, now: () => NOW });
  const UAT = { ...DEV, name: "UAT", url: "https://uat.example.com" };
  await Promise.all([h.runs(DEV, new Date(daysAgo(7))), h.runs(UAT, new Date(daysAgo(7)))]);
  assert.equal(existsSync(file), false, "not written straight after each environment");
  await h.flush();
  assert.equal(JSON.parse(readSecure(file)).envs.length, 2, "one write holds both");
  writeFileSync(file, "damaged");
  await h.runs(DEV, new Date(daysAgo(7)), true);
  await h.flush();
  assert.equal(JSON.parse(readSecure(file)).envs.length, 2, "rewritten from memory, not from the (damaged) file");
});

test("writeSecureAsync writes an encrypted file that reads back, and queued writes land in order", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "pcx-w-")), "big.json");
  await Promise.all([writeSecureAsync(file, "first"), writeSecureAsync(file, "second")]);
  assert.equal(readSecure(file), "second");
  assert.match(readFileSync(file, "utf8"), /^pcx-enc:/);
});
