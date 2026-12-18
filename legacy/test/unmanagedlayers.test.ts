import { test } from "node:test";
import assert from "node:assert/strict";
import { DataverseClient } from "../src/core/dataverse.js";
import { listUnmanagedLayers, permittedBy, removeUnmanagedLayers, typeInfo } from "../src/core/unmanagedlayers.js";
import { layersWorkbook } from "../src/core/layersreport.js";
import { validateConfig } from "../src/core/config.js";
import { PROD, fakeFetch, fakeTokens, unzipEntry } from "./helpers.js";

const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;
const SOLS = [
  { solutionid: id(100), uniquename: "Default", friendlyname: "Default Solution", ismanaged: false },
  { solutionid: id(101), uniquename: "Active", friendlyname: "Active Solution", ismanaged: false },
  { solutionid: id(102), uniquename: "ExampleCore", friendlyname: "Example Core", ismanaged: true },
  { solutionid: id(103), uniquename: "ExampleIntegrations", friendlyname: "Example Integrations", ismanaged: true },
  { solutionid: id(104), uniquename: "msdynce_Sales", friendlyname: "Sales", ismanaged: true, publisherid: { uniquename: "MicrosoftCorporation", friendlyname: "Microsoft Corporation", customizationprefix: "msdyn" } }
];
const SUMMARY = [
  { msdyn_objectid: id(1), msdyn_componenttype: 60, msdyn_componenttypename: "Form", msdyn_name: "Information", msdyn_displayname: "Account main form", msdyn_primaryentityname: "account" },
  { msdyn_objectid: id(2), msdyn_componenttype: 26, msdyn_componenttypename: "View", msdyn_name: "Active Contacts", msdyn_primaryentityname: "contact" },
  { msdyn_objectid: id(3), msdyn_componenttype: 380, msdyn_componenttypename: "Environment Variable Definition", msdyn_name: "ex_ApiUrl", msdyn_primaryentityname: "none" }
];

test("permitted-layer rules match by type and name pattern", () => {
  const l = { id: id(1), type: 60, ...typeInfo(60), name: "Information", displayName: "Account main form", table: "account" };
  assert.equal(typeInfo(60).typeName, "SystemForm");
  assert.ok(permittedBy(l, [{ name: "account*" }]), "matches the table");
  assert.ok(permittedBy(l, [{ type: "form", name: "*main form" }]), "type by label, any case");
  assert.ok(permittedBy(l, [{ type: "SystemForm", name: "Information" }]), "type by Dataverse name");
  assert.equal(permittedBy(l, [{ type: "View", name: "*" }]), undefined, "wrong type");
  assert.equal(permittedBy(l, [{ name: "acc" }]), undefined, "a pattern matches the whole name");
  assert.throws(() => validateConfig({ auth: { provider: "builtin" }, environments: [], permittedLayers: [{ name: "" }] }), /name pattern/);
});

test("finds unmanaged layers from the component summary, marking permitted ones", async () => {
  const f = fakeFetch((c) => {
    const u = decodeURIComponent(c.url);
    if (u.includes("/solutions?")) return { body: { value: SOLS } };
    if (u.includes("msdyn_solutioncomponentsummaries")) {
      assert.match(u, /msdyn_hasactivecustomization eq true/);
      if (u.includes(`msdyn_solutionid eq ${id(100)}`)) return { body: { value: SUMMARY } };
      if (u.includes(`msdyn_solutionid eq ${id(102)}`)) return { body: { value: [SUMMARY[0], SUMMARY[2]] } };
      if (u.includes(`msdyn_solutionid eq ${id(103)}`)) return { status: 403, body: { error: { message: "No access" } } };
      assert.fail(`only the Default solution and solutions not Microsoft's are read: ${u}`);
    }
    return undefined;
  });
  const r = await listUnmanagedLayers(new DataverseClient(PROD, fakeTokens, { fetchImpl: f.fn }), [{ type: "Environment Variable Definition", name: "ex_*", note: "Set per environment" }]);
  assert.equal(r.method, "summary");
  assert.deepEqual(r.layers.map((l) => `${l.typeLabel}|${l.displayName ?? l.name}|${l.table ?? ""}|${l.permitted ? "permitted" : ""}|${(l.solutions ?? []).join(",")}`), [
    "Environment Variable Definition|ex_ApiUrl||permitted|Example Core",
    "Form|Account main form|account||Example Core",
    "View|Active Contacts|contact||"
  ]);
  assert.deepEqual(r.solutions.map((s) => `${s.uniqueName}|${s.checked}|${s.layers}|${s.open}|${s.microsoft}|${s.error ? "error" : ""}`), [
    "ExampleCore|true|2|1|false|",
    "ExampleIntegrations|false|0|0|false|error",
    "msdynce_Sales|false|0|0|true|"
  ], "solution by solution, worst first; Microsoft's not checked");
});

test("checks one solution when asked, Microsoft's included", async () => {
  const f = fakeFetch((c) => {
    const u = decodeURIComponent(c.url);
    if (u.includes("/solutions?")) return { body: { value: SOLS } };
    if (u.includes("msdyn_solutioncomponentsummaries")) {
      assert.match(u, new RegExp(`msdyn_solutionid eq ${id(104)} and msdyn_hasactivecustomization eq true`), "only the chosen solution");
      return { body: { value: [SUMMARY[1]] } };
    }
    return undefined;
  });
  const client = new DataverseClient(PROD, fakeTokens, { fetchImpl: f.fn });
  const r = await listUnmanagedLayers(client, [], { solution: "msdynce_sales" });
  assert.deepEqual(r.layers.map((l) => [l.name, l.solutions]), [["Active Contacts", ["Sales"]]]);
  assert.deepEqual(r.solutions.filter((s) => s.checked).map((s) => [s.uniqueName, s.layers]), [["msdynce_Sales", 1]]);
  await assert.rejects(listUnmanagedLayers(client, [], { solution: "Nope" }), /no managed solution called Nope/);
});

test("without the component summary, compares the Active solution with managed ones", async () => {
  const f = fakeFetch((c) => {
    const u = decodeURIComponent(c.url);
    if (u.includes("/solutions?")) return { body: { value: SOLS } };
    if (u.includes("msdyn_solutioncomponentsummaries")) return { status: 404, body: { error: { message: "Resource not found for the segment" } } };
    if (u.includes(`_solutionid_value eq ${id(101)}`)) return { body: { value: [{ objectid: id(1), componenttype: 60 }, { objectid: id(9), componenttype: 61 }] } };
    if (u.includes("solutionid/ismanaged eq true")) return { body: { value: [{ objectid: id(1), componenttype: 60, _solutionid_value: id(102) }] } };
    return undefined;
  });
  const r = await listUnmanagedLayers(new DataverseClient(PROD, fakeTokens, { fetchImpl: f.fn }));
  assert.equal(r.method, "solutions");
  assert.match(r.note!, /component summary wasn't available/);
  assert.deepEqual(r.layers.map((l) => [l.id, l.typeName, l.solutions]), [[id(1), "SystemForm", ["Example Core"]]], "only what a managed solution also has; unmanaged-only components aren't layers");
});

test("removing layers: needs a reason in a managed environment, never removes permitted ones, records each", async () => {
  const removed: unknown[] = [];
  const f = fakeFetch((c) => {
    if (c.url.endsWith("/RemoveActiveCustomizations")) {
      removed.push(JSON.parse(c.body!));
      return JSON.parse(c.body!).ComponentId === id(2) ? { status: 400, body: { error: { message: "This component type can't have its active customizations removed." } } } : { status: 204 };
    }
    return undefined;
  });
  const client = new DataverseClient(PROD, fakeTokens, { fetchImpl: f.fn });
  const known = [
    { id: id(1), type: 60, ...typeInfo(60), name: "Information" },
    { id: id(2), type: 26, ...typeInfo(26), name: "Active Contacts" },
    { id: id(3), type: 380, ...typeInfo(380), name: "ex_ApiUrl", permitted: { rule: "ex_*" } }
  ];
  const items = known.map((k) => ({ id: k.id, typeName: k.typeName, name: k.name }));
  await assert.rejects(removeUnmanagedLayers(client, items, { source: "dashboard", known }), /give a reason/);
  const log: { name: string; ok: boolean }[] = [];
  const r = await removeUnmanagedLayers(client, [...items, { id: id(7), typeName: "SystemForm", name: "Gone" }], { reason: "Release 4 tidy-up", source: "dashboard", known }, (e) => log.push(e as never));
  assert.deepEqual(removed, [{ SolutionComponentName: "SystemForm", ComponentId: id(1) }, { SolutionComponentName: "SavedQuery", ComponentId: id(2) }], "the permitted one is never sent");
  assert.deepEqual(r.map((x) => `${x.name}|${x.ok}`), ["Information|true", "Active Contacts|false", "ex_ApiUrl|false", "Gone|false"]);
  assert.match(r[2]!.error!, /Permitted/);
  assert.match(r[3]!.error!, /No longer has an unmanaged layer/);
  assert.deepEqual(log.map((e) => `${e.name}|${e.ok}`), ["Information|true", "Active Contacts|false"], "attempts are recorded; skipped ones aren't");
});

test("the report workbook lists every layer with permitted ones marked", () => {
  const book = layersWorkbook({ PROD: { layers: [{ id: id(1), type: 60, ...typeInfo(60), name: "Information", table: "account" }, { id: id(3), type: 380, ...typeInfo(380), name: "ex_ApiUrl", permitted: { rule: "ex_*", note: "Set per environment" } }] } }, { DEV: "Not signed in" });
  const sheet = unzipEntry(book, "xl/worksheets/sheet2.xml");
  assert.ok(sheet.includes("Information") && sheet.includes("Not permitted") && sheet.includes("ex_* (Set per environment)"));
  assert.ok(unzipEntry(book, "xl/worksheets/sheet1.xml").includes("couldn&apos;t read") || unzipEntry(book, "xl/worksheets/sheet1.xml").includes("couldn't read"));
});

test("without the component summary, names are looked up: forms with their table, tables, and newer component types (which can then be removed)", async () => {
  const f = fakeFetch((c) => {
    const u = decodeURIComponent(c.url);
    if (u.includes("/solutions?")) return { body: { value: SOLS } };
    if (u.includes("msdyn_solutioncomponentsummaries")) return { status: 400, body: { error: { message: "Could not find a property named 'msdyn_hasactivecustomization'" } } };
    const layered = [{ objectid: id(1), componenttype: 60 }, { objectid: id(4), componenttype: 1 }, { objectid: id(5), componenttype: 10154 }, { objectid: id(6), componenttype: 10999 }];
    if (u.includes(`_solutionid_value eq ${id(101)}`)) return { body: { value: layered } };
    if (u.includes("solutionid/ismanaged eq true")) return { body: { value: layered.map((l) => ({ ...l, _solutionid_value: id(102) })) } };
    if (u.includes("systemforms?")) return { body: { value: [{ formid: id(1), name: "Information", objecttypecode: "account" }] } };
    if (u.includes("EntityDefinitions?$select=MetadataId,LogicalName,DisplayName")) return { body: { value: [{ MetadataId: id(4), LogicalName: "ex_project", DisplayName: { UserLocalizedLabel: { Label: "Project" } } }] } };
    if (u.includes("solutioncomponentdefinitions?")) return { body: { value: [{ solutioncomponenttype: 10154, primaryentityname: "ex_leadresearch", name: "ex_leadresearch" }] } };
    if (u.includes("EntityDefinitions(LogicalName='ex_leadresearch')")) return { body: { EntitySetName: "ex_leadresearches", PrimaryIdAttribute: "ex_leadresearchid", PrimaryNameAttribute: "ex_name", DisplayName: { UserLocalizedLabel: { Label: "Lead research" } } } };
    if (u.includes("ex_leadresearches?")) return { body: { value: [{ ex_leadresearchid: id(5), ex_name: "Sales Lead Research settings" }] } };
    return undefined;
  });
  const r = await listUnmanagedLayers(new DataverseClient(PROD, fakeTokens, { fetchImpl: f.fn }));
  assert.equal(r.method, "solutions");
  assert.match(r.note!, /Names are looked up/);
  const by = Object.fromEntries(r.layers.map((l) => [l.id, l]));
  assert.deepEqual([by[id(4)]!.typeLabel, by[id(4)]!.name, by[id(4)]!.displayName], ["Table", "ex_project", "Project"]);
  assert.deepEqual([by[id(5)]!.typeLabel, by[id(5)]!.typeName, by[id(5)]!.displayName], ["Lead research", "ex_leadresearch", "Sales Lead Research settings"], "a newer type gets its friendly type, and its table's name for removal");
  assert.deepEqual([by[id(6)]!.typeLabel, by[id(6)]!.name], ["Type 10999", id(6)], "a type that can't be looked up keeps its ID");
  assert.ok(f.calls.every((c) => c.method === "GET"));
});
