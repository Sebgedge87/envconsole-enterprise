import { test } from "node:test";
import assert from "node:assert/strict";
import { compareEnvironments, diffMaps, envCompareCsv, SECTIONS, type CompareReaders } from "../src/core/envcompare.js";
import { requiredRole } from "../src/core/consoleroles.js";

/** Tests for environment compare: each section from stand-in readers, failures kept to their section, and Excel. */

const client = (name: string) => ({ env: { name, label: name, url: `https://${name.toLowerCase()}.crm11.dynamics.com` } }) as never;
const A = client("DEV"), B = client("UAT");
const pick = <T>(c: unknown, a: T, b: T) => ((c as { env: { name: string } }).env.name === "DEV" ? a : b);

const readers: CompareReaders = {
  features: async (c) => pick(c,
    { env: "DEV", url: "", products: [{ name: "Sales", version: "9.0.1", solution: "x" }], apps: [{ name: "Sales Hub", uniqueName: "saleshub", managed: true }], microsoftSolutions: 1, errors: [],
      features: [{ key: "isauditenabled", label: "Auditing", group: "Security", value: true }, { key: "orgdb:Old", label: "Old setting", group: "Other", value: 1 }] },
    { env: "UAT", url: "", products: [{ name: "Sales", version: "9.0.2", solution: "x" }, { name: "Field Service", version: "8.8", solution: "y" }], apps: [{ name: "Sales Hub", uniqueName: "saleshub", managed: true }], microsoftSolutions: 2, errors: [],
      features: [{ key: "isauditenabled", label: "Auditing", group: "Security", value: false }, { key: "orgdb:New", label: "New setting", group: "Other", value: 2 }] }),
  snapshot: async (c) => pick(c,
    { id: "1", capturedAt: "", environmentUrl: "", environmentName: "DEV", solutions: [{ name: "ex_core", version: "1.2.0.0", managed: false }], components: [{ key: "f1", name: "Send invoice", kind: "flow", enabled: true }, { key: "w1", name: "Old workflow", kind: "workflow", enabled: true }] },
    { id: "2", capturedAt: "", environmentUrl: "", environmentName: "UAT", solutions: [{ name: "ex_core", version: "1.1.0.0", managed: true }], components: [{ key: "other-id", name: "Send invoice", kind: "flow", enabled: false }] }) as never,
  model: async () => ({ a: "DEV", b: "UAT", prefixes: ["ex"], counts: { a: { tables: 1, columns: 2 }, b: { tables: 1, columns: 1 } }, tablesOnlyInA: [], tablesOnlyInB: [], columnsOnlyInA: [{ table: "ex_job", column: "ex_notes", name: "Notes", type: "MemoType", required: "None" }], columnsOnlyInB: [], different: [], same: false }),
  roles: async (c) => pick(c,
    [{ id: "ra", name: "Ex Sales", managed: false, users: 1 }, { id: "rs", name: "System Administrator", managed: true, users: 1 }, { id: "rd", name: "Dev only", managed: false, users: 0 }],
    [{ id: "rb", name: "Ex Sales", managed: false, users: 1 }, { id: "rs2", name: "System Administrator", managed: true, users: 1 }]),
  privileges: async (_c, id) => {
    calls.push(id);
    return id === "ra" ? [{ name: "prvReadAccount", depth: "Organization" }, { name: "prvWriteAccount", depth: "User" }] : [{ name: "prvReadAccount", depth: "Business unit" }];
  },
  variables: async (c) => pick(c,
    [{ definitionId: "1", schemaName: "ex_ApiUrl", displayName: "API URL", type: "Text", secret: false, effective: "https://dev.example.com", missing: false }, { definitionId: "2", schemaName: "ex_Key", displayName: "Key", type: "Secret", secret: true, missing: false }],
    [{ definitionId: "1", schemaName: "ex_ApiUrl", displayName: "API URL", type: "Text", secret: false, effective: "https://uat.example.com", missing: false }, { definitionId: "2", schemaName: "ex_Key", displayName: "Key", type: "Secret", secret: true, missing: false }]),
  connections: async (c) => pick(c,
    [{ id: "1", logicalName: "ex_outlook", displayName: "Outlook", connector: "office365", connected: true }],
    [{ id: "1", logicalName: "ex_outlook", displayName: "Outlook", connector: "office365", connected: false }]),
  sites: async () => { throw new Error("Forbidden: no Power Pages access"); }
};
let calls: string[] = [];

test("diffMaps: only in A, only in B, different and the same", () => {
  const m = (o: Record<string, string>) => new Map(Object.entries(o).map(([k, v]) => [k, { group: "G", name: k, value: v }]));
  const r = diffMaps(m({ x: "1", y: "2", z: "3" }), m({ x: "1", y: "9", w: "4" }));
  assert.equal(r.same, 1);
  assert.deepEqual(r.differences.map((d) => [d.name, d.kind]), [["w", "onlyB"], ["y", "different"], ["z", "onlyA"]]);
});

test("every section from stand-in readers; one that fails says why and the rest still show", async () => {
  calls = [];
  const r = await compareEnvironments(A, B, { readers });
  const s = Object.fromEntries(r.sections.map((x) => [x.id, x]));
  assert.deepEqual(r.sections.map((x) => x.id), SECTIONS.map((x) => x.id));
  assert.deepEqual(s.settings!.differences.map((d) => [d.name, d.kind, d.a, d.b]), [["New setting", "onlyB", undefined, "2"], ["Old setting", "onlyA", "1", undefined], ["Auditing", "different", "On", "Off"]]);
  assert.deepEqual(s.products!.differences.map((d) => [d.name, d.kind]), [["Field Service", "onlyB"], ["Sales", "different"]]);
  assert.equal(s.apps!.differences.length, 0);
  assert.deepEqual(s.solutions!.differences.map((d) => [d.name, d.a, d.b]), [["ex_core", "1.2.0.0 (unmanaged)", "1.1.0.0"]]);
  assert.deepEqual(s.processes!.differences.map((d) => [d.group, d.name, d.kind, d.a, d.b]), [["Classic workflow", "Old workflow", "onlyA", "On", undefined], ["Cloud flow", "Send invoice", "different", "On", "Off"]], "matched by kind and name, not id");
  assert.deepEqual(s.model!.differences.map((d) => [d.group, d.name, d.kind]), [["Column on ex_job", "ex_notes", "onlyA"]]);
  assert.deepEqual(calls, ["ra", "rb"], "privileges only for custom roles in both");
  assert.deepEqual(s.roles!.differences.map((d) => [d.group, d.name, d.kind]), [["Role", "Dev only", "onlyA"], ["Role: Ex Sales", "prvReadAccount", "different"], ["Role: Ex Sales", "prvWriteAccount", "onlyA"]]);
  assert.deepEqual(s.variables!.differences.map((d) => [d.name, d.a, d.b]), [["API URL (ex_ApiUrl)", "https://dev.example.com", "https://uat.example.com"]], "secrets aren't compared");
  assert.deepEqual(s.connections!.differences.map((d) => [d.name, d.a, d.b]), [["Outlook", "Connected", "Not connected"]]);
  assert.match(s.powerpages!.error!, /Forbidden/);
  assert.equal(r.total, r.sections.reduce((n, x) => n + x.differences.length, 0));
});

test("only the chosen sections are read, and Excel lists each difference", async () => {
  let read = 0;
  const r = await compareEnvironments(A, B, { only: ["connections", "powerpages"], readers: { ...readers, features: async () => { read++; throw new Error("not wanted"); }, snapshot: async () => { read++; throw new Error("not wanted"); } } });
  assert.equal(read, 0);
  assert.deepEqual(r.sections.map((x) => x.id), ["connections", "powerpages"]);
  const csv = envCompareCsv(r);
  assert.match(csv, /^Section,Group,Name,Difference,DEV,UAT\r\n/);
  assert.match(csv, /Connection references,office365,Outlook,Different,Connected,Not connected/);
  assert.match(csv, /Power Pages sites,,,Not read: Forbidden/);
  assert.equal(requiredRole("GET", "/api/envcompare"), "viewer");
});

test("a reader that keeps its failures (apps and features, Power Pages) shows the section as not read, not the same", async () => {
  const failed = { env: "", url: "", products: [], apps: [], features: [], microsoftSolutions: 0, errors: ["HTTP 403"] };
  const r = await compareEnvironments(A, B, { only: ["settings", "products", "apps", "powerpages"], readers: { ...readers, features: async () => failed, sites: async () => ({ sites: [], errors: ["HTTP 403"] }) } });
  assert.deepEqual(r.sections.map((s) => [s.id, s.error]), [["settings", "DEV: HTTP 403"], ["products", "DEV: HTTP 403"], ["apps", "DEV: HTTP 403"], ["powerpages", "DEV: HTTP 403"]]);
});
