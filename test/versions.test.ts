import { it } from "node:test";
import assert from "node:assert/strict";
import { CORE_MODULES } from "../apps/modules.js";
import { lastGood, toHistory, type HistoryRow } from "../modules/dataverse/versions/index.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

const FV = "@OData.Community.Display.V1.FormattedValue";
const ENV = { id: "prod", name: "PROD" };
const h = (solution: string, version: string, start: string, ok: boolean | undefined, envId = "prod", operation = "Import"): HistoryRow => ({ id: `${envId}${solution}${start}`, envId, env: envId.toUpperCase(), solution, version, operation, start, ...(ok === undefined ? {} : { ok }) });

it("reads a solution history row: labels, result and error", () => {
  const ok = toHistory({ msdyn_solutionhistoryid: "1", msdyn_name: "Core", msdyn_solutionversion: "1.2.0.0", [`msdyn_operation${FV}`]: "Import", [`msdyn_suboperation${FV}`]: "Upgrade", msdyn_ismanaged: true, msdyn_publishername: "Example", msdyn_starttime: "2026-12-01T00:00:00Z", [`msdyn_status${FV}`]: "Completed", msdyn_result: true, msdyn_errorcode: 0 }, ENV);
  assert.deepEqual(ok, { id: "1", envId: "prod", env: "PROD", solution: "Core", version: "1.2.0.0", operation: "Import", kind: "Upgrade", managed: true, publisher: "Example", start: "2026-12-01T00:00:00Z", ok: true });
  const failed = toHistory({ msdyn_name: "Core", [`msdyn_status${FV}`]: "Completed", msdyn_result: false, msdyn_exceptionmessage: "Missing dependency\nstack", msdyn_starttime: "x" }, ENV);
  assert.equal(failed.ok, false);
  assert.equal(failed.error, "Missing dependency");
  assert.equal(toHistory({ msdyn_name: "Core", [`msdyn_status${FV}`]: "Started" }, ENV).ok, undefined, "still running");
  assert.equal(toHistory({ msdyn_name: "Core", msdyn_operation: 0 }, ENV).operation, "0", "no label: the raw value");
});

it("works out the version in place, the one to go back to and where it still is", () => {
  const history = [
    h("Core", "1.0", "2026-10-01", true), h("Core", "1.1", "2026-11-01", true), h("Core", "1.1", "2026-11-02", true),
    h("Core", "1.2", "2026-12-01", true), h("Core", "1.3", "2026-12-10", false), h("Core", "1.3", "2026-12-11", false),
    h("Core", "0.9", "2026-12-12", true, "prod", "Export"),
    h("Lookup", "2.0", "2026-12-05", false),
    h("Core", "1.1", "2026-11-01", true, "uat")
  ];
  const installed = { uat: [{ solution: "Core", name: "Core", version: "1.1", managed: true, publisher: "Example" }], dev: [{ solution: "Core", name: "Core", version: "1.2", managed: false, publisher: "Example" }] };
  const g = lastGood(history, installed, { uat: "UAT", dev: "DEV", prod: "PROD" });
  const core = g.find((x) => x.envId === "prod" && x.solution === "Core")!;
  assert.deepEqual(core.latest, { version: "1.3", at: "2026-12-11", ok: false });
  assert.deepEqual(core.inPlace, { version: "1.2", at: "2026-12-01" });
  assert.deepEqual(core.previous, { version: "1.1", at: "2026-11-02" }, "the same version twice counts once; exports don't count");
  assert.equal(core.failedSince, 2);
  assert.deepEqual(core.previousIn, ["UAT"]);
  const lookup = g.find((x) => x.solution === "Lookup")!;
  assert.equal(lookup.inPlace, undefined);
  assert.equal(lookup.failedSince, 1);
  assert.equal(g[0], core, "most failures first");
  assert.equal(lastGood([{ ...h("msdynce_Sales", "9.2", "2026-12-01", true), publisher: "Microsoft Dynamics 365" }], {}, {}).length, 0, "Microsoft's own are updates");
  assert.equal(g.find((x) => x.envId === "uat")!.previous, undefined);
});

it("reads every Dataverse environment with GET only and makes a workbook", async (t) => {
  const row = (v: string, start: string, ok: boolean) => ({ msdyn_solutionhistoryid: v + start, msdyn_name: "Core", msdyn_solutionversion: v, [`msdyn_operation${FV}`]: "Import", [`msdyn_status${FV}`]: "Completed", msdyn_result: ok, msdyn_starttime: start });
  const now = Date.now(), iso = (d: number) => new Date(now - d * 86_400_000).toISOString();
  const ms = fakeMicrosoft([
    ["GET", /acme-dev.*msdyn_solutionhistories/, 403, { error: { message: "No access" } }],
    ["GET", /msdyn_solutionhistories/, 200, { value: [row("1.1", iso(1), false), row("1.0", iso(30), true), row("0.9", iso(400), true)] }],
    ["GET", /solutions\?/, 200, { value: [{ uniquename: "Core", friendlyname: "Core", version: "1.0", ismanaged: true, publisherid: { friendlyname: "Example" } }, { uniquename: "msdynce_Sales", version: "9.2", ismanaged: true, publisherid: { uniquename: "MicrosoftCorporation", friendlyname: "Microsoft Corporation" } }] }]
  ]);
  const s = await moduleServer(CORE_MODULES, ms);
  t.after(s.close);
  // A What changed day kept for PROD, and an empty one, which isn't listed.
  const { legacyStore } = await import("../platform/legacy/bridge.js");
  const { dayCollection } = await import("../legacy/src/core/changes.js");
  const legacy = legacyStore(s.store, { orgId: "org-a", clientId: "acme", principal: { id: "alex", kind: "staff" } });
  const day = iso(2).slice(0, 10), quiet = iso(3).slice(0, 10);
  const rec = (id: string, total: number) => ({ id, env: { name: "PROD", url: "https://acme.crm11.dynamics.com" }, capturedAt: id, counts: { added: total, changed: 0, removed: 0, total }, byArea: { Solutions: total }, changes: [], more: 0, errors: [] });
  await legacy.putRecord(dayCollection("https://acme.crm11.dynamics.com", day.slice(0, 7)), day, rec(day, 3));
  await legacy.putRecord(dayCollection("https://acme.crm11.dynamics.com", quiet.slice(0, 7)), quiet, rec(quiet, 0));
  assert.equal((await s.call("/api/versions/history?days=0", "vic")).status, 400);
  const r = await s.call("/api/versions/history?days=90", "vic");
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.ok(r.json.errors.dev);
  assert.equal(r.json.history.length, 2, "the 400-day-old import is outside the period");
  assert.deepEqual(r.json.installed.prod.map((x: { solution: string }) => x.solution), ["Core"], "Microsoft's own are left out");
  assert.equal(r.json.lastGood[0].previous.version, "0.9", "last good versions use the whole history read");
  assert.deepEqual(r.json.daily.map((d: { day: string; env: string; total: number; areas: string }) => [d.day, d.env, d.total, d.areas]), [[day, "PROD", 3, "Solutions 3"]], "What changed's days are in the changelog; quiet days aren't");
  const wb = await s.call("/api/versions/workbook?days=90", "vic");
  assert.equal(wb.bytes.subarray(0, 2).toString(), "PK");
  assert.ok(ms.sent.every((x) => x.method === "GET"));
});
