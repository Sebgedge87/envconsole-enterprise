import { it } from "node:test";
import assert from "node:assert/strict";
import { CORE_MODULES } from "../apps/modules.js";
import type { HistoryRow } from "../modules/dataverse/versions/index.js";
import { markNew, microsoftUpdates, updateAlerts, wantedMessage, type UpdatesAnswer } from "../modules/dataverse/versions/updates.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

const FV = "@OData.Community.Display.V1.FormattedValue";
const h = (solution: string, version: string, start: string, ok: boolean, publisher = "Microsoft Corporation", envId = "prod"): HistoryRow => ({ id: `${envId}${solution}${start}`, envId, env: envId.toUpperCase(), solution, version, operation: "Import", start, ok, publisher });

it("keeps Microsoft's latest update per solution and environment, newest first", () => {
  const u = microsoftUpdates([
    h("msdynce_Sales", "9.2.1", "2026-11-01", true), h("msdynce_Sales", "9.2.2", "2026-12-01", false), h("msdynce_Sales", "9.2.1", "2026-11-02", true, "Microsoft Corporation", "uat"),
    h("Core", "1.0", "2026-12-05", true, "Example Partner")
  ]);
  assert.deepEqual(u.map((x) => `${x.envId}|${x.solution}|${x.version}|${x.ok}`), ["prod|msdynce_Sales|9.2.2|false", "uat|msdynce_Sales|9.2.1|true"]);
});

it("picks Message Center posts that need action, marks what's new and raises alerts for what's due", () => {
  const msg = (id: string, category: string, actBy?: string) => ({ id, title: id, services: [], tags: [], category, isMajorChange: false, ...(actBy ? { actBy } : {}) }) as never;
  assert.equal(wantedMessage(msg("a", "stayInformed")), false);
  assert.equal(wantedMessage(msg("b", "planForChange")), true);
  assert.equal(wantedMessage(msg("c", "stayInformed", "2027-01-01")), true);
  const now = new Date("2026-12-18T00:00:00Z");
  const base: UpdatesAnswer = { at: now.toISOString(), microsoft: [], dataverse: [], businessCentral: [], messages: [msg("m1", "planForChange", "2027-01-05")], errors: [] };
  const next: UpdatesAnswer = {
    ...base,
    microsoft: [{ envId: "prod", env: "PROD", solution: "msdynce_Sales", version: "9.2.2", at: "2026-12-10", ok: false, error: "Missing dependency" }],
    businessCentral: [{ env: "Production", version: "26.1", update: { targetVersion: "26.2", latestDate: "2026-12-25T00:00:00Z" }, appUpdates: [] }, { env: "Sandbox", version: "26.1", appUpdates: [] }],
    messages: [...base.messages, msg("m2", "planForChange", "2027-06-01")]
  };
  const marked = markNew(next, base);
  assert.equal(markNew(next, undefined), next, "nothing is new at the first check");
  assert.deepEqual([marked.microsoft[0]!.isNew, marked.messages.map((m) => !!m.isNew), marked.businessCentral.map((b) => !!b.isNew)], [true, [false, true], [true, false]]);
  assert.deepEqual(updateAlerts(marked, now).map((a) => `${a.severity}|${a.id}`), ["critical|updates|ms|prod|msdynce_Sales|9.2.2", "warning|updates|bc|Production|26.2", "warning|updates|mc|m1"], "the post due in June isn't an alert yet");
});

it("checks with GET only, keeps the result and passes what's due to Alerts", async (t) => {
  const now = Date.now(), iso = (d: number) => new Date(now + d * 86_400_000).toISOString();
  const ms = fakeMicrosoft([
    ["GET", /msdyn_solutionhistories/, 200, { value: [{ msdyn_solutionhistoryid: "1", msdyn_name: "msdynce_Sales", msdyn_solutionversion: "9.2.2", msdyn_publishername: "Microsoft Corporation", [`msdyn_operation${FV}`]: "Import", [`msdyn_status${FV}`]: "Completed", msdyn_result: false, msdyn_exceptionmessage: "Missing dependency", msdyn_starttime: iso(-2) }] }],
    ["GET", /solutions\?/, 200, { value: [] }],
    ["GET", /acme-dev.*RetrieveVersion/, 200, { Version: "9.2.26101.1" }],
    ["GET", /RetrieveVersion/, 200, { Version: "9.2.26115.180" }],
    ["GET", /serviceAnnouncement\/messages/, 200, { value: [
      { id: "MC1", title: "TLS 1.2 needed", services: ["Microsoft Dataverse"], tags: ["Admin impact"], category: "planForChange", isMajorChange: true, startDateTime: iso(-5), actionRequiredByDateTime: iso(10), lastModifiedDateTime: iso(-1), body: { content: "x" } },
      { id: "MC2", title: "Just so you know", services: ["Power Apps"], tags: [], category: "stayInformed", isMajorChange: false, startDateTime: iso(-5), actionRequiredByDateTime: null, lastModifiedDateTime: iso(-1), body: { content: "x" } }
    ] }]
  ]);
  const s = await moduleServer(CORE_MODULES, ms);
  t.after(s.close);
  assert.equal((await s.call("/api/versions/updates", "vic")).json.check, null);
  assert.equal((await s.call("/api/versions/updates/check", "vic", { method: "POST", body: {} })).status, 403, "checking needs versions.run");
  const r = await s.call("/api/versions/updates/check", "con", { method: "POST", body: {} });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const c = r.json.check as UpdatesAnswer;
  assert.deepEqual(c.dataverse.map((d) => `${d.envId}|${d.version}`).sort(), ["dev|9.2.26101.1", "prod|9.2.26115.180"]);
  assert.equal(c.microsoft.length, 2, "one per environment");
  assert.deepEqual(c.messages.map((m) => m.id), ["MC1"]);
  const kept = await s.call("/api/versions/updates", "vic");
  assert.equal(kept.json.check.at, c.at);
  const alerts = await s.call("/api/alerts/list", "vic");
  assert.ok(JSON.stringify(alerts.json).includes("Microsoft update failed"), JSON.stringify(alerts.json).slice(0, 300));
  // The first check marks nothing new, so nothing goes into What changed. Forget PROD's update and check
  // twice: it's new to the next check, and What changed keeps it once.
  const day = iso(-2).slice(0, 10), month = day.slice(0, 7);
  const shown = async () => (await s.call(`/api/whatchanged/month?env=prod&month=${month}`, "vic")).json.days.flatMap((d: { id: string; changes: { type: string; name: string; detail: string }[] }) => d.changes.filter((x) => x.type === "Microsoft update").map((x) => `${d.id}|${x.name}|${x.detail}`));
  assert.deepEqual(await shown(), []);
  const forget = async () => {
    const k = await s.store.getState("client/acme/updates/latest");
    const v = JSON.parse(k!) as UpdatesAnswer;
    await s.store.putState("client/acme/updates/latest", JSON.stringify({ ...v, microsoft: v.microsoft.filter((m) => m.envId !== "prod") }));
  };
  for (let i = 0; i < 2; i++) {
    await forget();
    const again = await s.call("/api/versions/updates/check", "con", { method: "POST", body: {} });
    assert.equal(again.json.check.microsoft.find((m: { envId: string }) => m.envId === "prod").isNew, true);
  }
  assert.deepEqual(await shown(), [`${day}|msdynce_Sales|Microsoft updated it to 9.2.2, failed: Missing dependency`], "kept once, on the day it was applied");
  assert.ok(ms.sent.every((x) => x.method === "GET"));
});

it("adds kept Microsoft updates to a month's days, making a day when there's no picture", async () => {
  const { withUpdates } = await import("../modules/dataverse/whatchanged/index.js");
  const env = { name: "PROD", url: "https://acme.crm11.dynamics.com" };
  const pic = { id: "2026-12-02", env, capturedAt: "2026-12-02T04:00:00Z", counts: { added: 1, changed: 0, removed: 0, total: 1 }, byArea: { Component: 1 }, changes: [], more: 0, errors: [] };
  const days = withUpdates([pic], [
    { solution: "msdynce_Sales", version: "9.2.2", at: "2026-12-02T10:00:00Z", ok: true, foundAt: "2026-12-07T06:00:00Z" },
    { solution: "msdyn_Service", version: "9.3.1", at: "2026-12-05T10:00:00Z", foundAt: "2026-12-07T06:00:00Z" }
  ], env);
  assert.deepEqual(days.map((d) => [d.id, d.counts.total, d.byArea.Solution ?? 0]), [["2026-12-02", 2, 1], ["2026-12-05", 1, 1]]);
  assert.equal(pic.counts.total, 1, "the kept picture isn't changed");
});
