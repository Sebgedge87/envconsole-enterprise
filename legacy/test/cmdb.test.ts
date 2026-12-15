import { test } from "node:test";
import assert from "node:assert/strict";
import { DataverseClient } from "../src/core/dataverse.js";
import {
  buildDiscoveryReport, compareDiscoveries, discover, discoveryWorkbook, discoveryZip, flagsFor, getApproved, incidentPatterns,
  listDiscoveries, saveDiscovery, setApproved, type DiscoverySnapshot, type InvComponent, type InvSolution
} from "../src/core/cmdb.js";
import { requiredRole } from "../src/core/consoleroles.js";
import type { Store } from "../src/core/store.js";
import { DEV, PROD, fakeFetch, fakeTokens, unzipEntry } from "./helpers.js";

/** A store kept in memory: records listed by id ascending (newest first for newestFirstId ids), as the real one. */
function memoryStore(): Store {
  const records = new Map<string, Map<string, unknown>>();
  const state = new Map<string, string>();
  return {
    putRecord: async (col: string, id: string, data: unknown) => {
      if (!records.has(col)) records.set(col, new Map());
      records.get(col)!.set(id, structuredClone(data));
    },
    getRecord: async <T>(col: string, id: string) => records.get(col)?.get(id) as T | undefined,
    listRecords: async <T>(col: string, limit = 1000) =>
      [...(records.get(col) ?? new Map()).entries()].sort(([a], [b]) => a.localeCompare(b)).slice(0, limit).map(([id, data]) => ({ id, data: data as T })),
    getState: async (k: string) => state.get(k),
    putState: async (k: string, v: string) => { state.set(k, v); }
  } as unknown as Store;
}

const sol = (uniqueName: string, publisher: string, version = "1.0", o: Partial<InvSolution> = {}): InvSolution => ({
  id: `id-${uniqueName}`, uniqueName, name: uniqueName, version, managed: true, publisher, publisherName: publisher, microsoft: false, installedOn: "2026-11-01T00:00:00Z", ...o
});
const comp = (id: string, name: string, solutions: string[], o: Partial<InvComponent> = {}): InvComponent => ({
  key: `29:${id}`, id, type: 29, typeName: "Process / flow", name, solutions, ...o
});
const snap = (at: string, o: Partial<DiscoverySnapshot> = {}): DiscoverySnapshot => ({
  id: String(1e15 - Date.parse(at)).padStart(16, "0"), capturedAt: at, env: { name: "PROD", url: PROD.url, managed: true }, since: at,
  solutions: [sol("ex_core", "examplepartner")], components: [comp("a1", "Send invoice", ["ex_core"])], incidents: [], errors: {}, ...o
});

test("discover only reads, and records who changed solutions and components", async () => {
  const f = fakeFetch(({ url }) => {
    const u = decodeURIComponent(url);
    if (u.includes("solutions?$select=solutionid,uniquename")) return { body: { value: [
      { solutionid: "S1", uniquename: "ex_core", friendlyname: "Example Core", version: "1.2", ismanaged: true, publisherid: { uniquename: "examplepartner", friendlyname: "Example Partner", customizationprefix: "ex" } },
      { solutionid: "S2", uniquename: "msdynce_Sales", friendlyname: "Sales", version: "9.0", ismanaged: true, publisherid: { uniquename: "microsoftdynamics", friendlyname: "Microsoft Dynamics 365", customizationprefix: "msdyn" } }
    ] } };
    if (u.includes("solutions?$select=solutionid,modifiedon")) return { body: { value: [{ solutionid: "S1", modifiedon: "2026-12-01T10:00:00Z", _modifiedby_value: "u1", "_modifiedby_value@OData.Community.Display.V1.FormattedValue": "Sam Example" }] } };
    if (u.includes("msdyn_solutioncomponentsummaries") && u.includes("eq s1")) return { body: { value: [
      { msdyn_objectid: "A1", msdyn_componenttype: 29, msdyn_componenttypename: "Workflow", msdyn_displayname: "Send invoice", msdyn_name: "Send invoice" }
    ] } };
    if (u.includes("workflows?$select=workflowid,modifiedon")) return { body: { value: [{ workflowid: "a1", modifiedon: "2026-12-02T09:00:00Z", "_modifiedby_value@OData.Community.Display.V1.FormattedValue": "Sam Example" }] } };
    return undefined;
  });
  const client = new DataverseClient(DEV, fakeTokens, { fetchImpl: f.fn, maxRetries: 0 });
  const s = await discover(client, DEV, { now: new Date("2026-12-08T06:00:00Z") });
  assert.deepEqual(f.calls.filter((c) => c.method !== "GET"), [], "nothing is written to the environment");
  assert.deepEqual(s.solutions.map((x) => [x.uniqueName, x.microsoft, x.modifiedBy]), [["ex_core", false, "Sam Example"], ["msdynce_Sales", true, undefined]]);
  assert.equal(f.calls.some((c) => decodeURIComponent(c.url).includes("eq S2")), false, "Microsoft's solutions aren't listed component by component");
  assert.deepEqual(s.components.map((c) => [c.key, c.name, c.solutions, c.modifiedBy]), [["29:a1", "Send invoice", ["ex_core"], "Sam Example"]]);
  assert.equal(s.since, "2026-12-07T06:00:00.000Z");
});

test("flags: not approved, made directly in a managed environment, and differences from the expected configuration", () => {
  const expected = snap("2026-12-01T06:00:00Z", { solutions: [sol("ex_core", "examplepartner"), sol("ex_portal", "examplepartner")] });
  const s = snap("2026-12-08T06:00:00Z", {
    solutions: [sol("ex_core", "examplepartner", "1.1"), sol("rogue", "someoneelse", "1.0", { modifiedBy: "Sam Example" }), sol("msdynce_Sales", "microsoftdynamics", "9.0", { microsoft: true })],
    components: [comp("a1", "Send invoice", ["Active", "ex_core"]), comp("b2", "Quick fix", ["Active"])]
  });
  assert.deepEqual(flagsFor(s, { solutions: [], publishers: [] }), [], "nothing is flagged until there is an approved list or expected configuration");
  const flags = flagsFor(s, { solutions: [], publishers: ["examplepartner"] }, expected);
  assert.deepEqual(flags.map((f) => `${f.severity} ${f.rule} ${f.name}`), [
    "Red Not on the approved list rogue",
    "Amber Changed directly on top of a solution Send invoice",
    "Amber Added directly, not through a solution Quick fix",
    "Amber Version differs from expected ex_core",
    "Red Expected solution missing ex_portal"
  ]);
  assert.equal(flags[0]!.modifiedBy, "Sam Example");
});

test("changes between snapshots, incident patterns, and the week's report as Excel and zip", async () => {
  const store = memoryStore();
  const fail = { key: "29:a1", kind: "flow" as const, name: "Send invoice", failures: 2, lastError: "Timed out", lastAt: "2026-12-07T05:00:00Z" };
  const days = ["2026-12-06T06:00:00Z", "2026-12-07T06:00:00Z", "2026-12-08T06:00:00Z"];
  await saveDiscovery(store, snap(days[0]!, { incidents: [fail] }));
  await saveDiscovery(store, snap(days[1]!, { incidents: [fail] }));
  await saveDiscovery(store, snap(days[2]!, {
    solutions: [sol("ex_core", "examplepartner", "1.1")],
    components: [comp("a1", "Send invoice", ["ex_core"]), comp("c3", "New approval", ["ex_core"], { modifiedBy: "Sam Example", modifiedOn: "2026-12-07T12:00:00Z" })],
    incidents: [fail]
  }));
  const snaps = await listDiscoveries(store, PROD.url);
  assert.deepEqual(snaps.map((s) => s.capturedAt), [...days].reverse(), "newest first");
  const changes = compareDiscoveries(snaps[1]!, snaps[0]!);
  assert.deepEqual(changes.map((c) => `${c.change} ${c.area} ${c.name} ${c.modifiedBy ?? ""}`.trim()), ["Changed Solution ex_core", "Added Component New approval Sam Example"]);
  assert.deepEqual(incidentPatterns(snaps).map((p) => [p.name, p.pattern, p.daysFailing, p.failures]), [["Send invoice", "Every run", 3, 6]]);

  await setApproved(store, PROD.url, { solutions: ["ex_core"], publishers: [], baselineId: snaps[2]!.id }, "admin@example.com");
  const approved = await getApproved(store, PROD.url);
  await assert.rejects(setApproved(store, PROD.url, { solutions: [], publishers: [], baselineId: "nope" }), /wasn't found/);
  const r = buildDiscoveryReport(snaps, "week", approved, snaps[2]);
  assert.equal(r.changes.length, 2);
  assert.ok(r.flags.some((f) => f.rule === "Not in the expected configuration" && f.name === "New approval"));
  const xlsx = discoveryWorkbook(r, snaps[2]);
  assert.equal(xlsx.subarray(0, 2).toString(), "PK");
  const zip = discoveryZip(r, snaps[2]);
  assert.equal(JSON.parse(unzipEntry(zip, "changes.json")).length, 2);
  assert.match(unzipEntry(zip, "README.txt"), /not an approved configuration baseline|expected configuration/i);
  // A chosen range: only the snapshots in it, compared with the one just before.
  const range = { since: new Date("2026-12-06T12:00:00Z"), until: new Date("2026-12-07T12:00:00Z") };
  const c = buildDiscoveryReport(snaps, "custom", approved, snaps[2], range);
  assert.deepEqual([c.from, c.to, c.snapshots, c.changes.length], ["2026-12-06T06:00:00Z", "2026-12-07T06:00:00Z", 1, 0], "the 8 December change is after the range");
  assert.throws(() => buildDiscoveryReport(snaps, "custom", approved), /start and end/);
  assert.throws(() => buildDiscoveryReport(snaps, "custom", approved, undefined, { since: new Date("2026-11-01T00:00:00Z"), until: new Date("2026-11-02T00:00:00Z") }), /no discovery snapshots before/);
});

test("discovery is a read for console roles; changing the approved list needs an admin", () => {
  assert.equal(requiredRole("POST", "/api/cmdb/discover"), "viewer");
  assert.equal(requiredRole("GET", "/api/cmdb/report"), "viewer");
  assert.equal(requiredRole("POST", "/api/cmdb/approved"), "admin");
});
