/**
 * Data model from apps: which tables each model-driven app uses, their columns, lookups, choices,
 * keys, record counts and solutions, read with GET only; the Data Model Explorer JSON (the shape its
 * import checks); the Excel and Mermaid downloads; and what changed between two models.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { DATAMODEL_HANDLERS, DATAMODEL_MANIFEST } from "../modules/dataverse/datamodel/index.js";
import { appModelChanges, explorerJson, type AppModel } from "../modules/dataverse/datamodel/explorer.js";
import { SUPPORTVIEW_HANDLERS, SUPPORTVIEW_JOBS, SUPPORTVIEW_MANIFEST } from "../modules/dataverse/supportview/index.js";
import { fakeMicrosoft, moduleServer, type FakeRoute } from "./modulekit.js";

const lab = (l: string) => ({ UserLocalizedLabel: { Label: l } });
const ID = { account: "11111111-0000-4000-8000-000000000001", contact: "11111111-0000-4000-8000-000000000002", ex_order: "11111111-0000-4000-8000-000000000003", ex_line: "11111111-0000-4000-8000-000000000004" };
const def = (logical: string, display: string, custom: boolean, extra: Record<string, unknown> = {}) => ({
  MetadataId: ID[logical as keyof typeof ID], LogicalName: logical, SchemaName: custom ? logical.replace("ex_", "ex_").replace(/^ex_(\w)/, (_, c: string) => `ex_${c.toUpperCase()}`) : logical[0]!.toUpperCase() + logical.slice(1),
  LogicalCollectionName: `${logical}s`, DisplayName: lab(display), DisplayCollectionName: lab(`${display}s`), Description: lab(`${display} records`), IsCustomEntity: custom, IsManaged: !custom,
  OwnershipType: "UserOwned", IsAuditEnabled: { Value: custom }, IsActivity: false, HasNotes: true, HasActivities: !custom, ObjectTypeCode: custom ? 10001 : 1,
  PrimaryIdAttribute: `${logical}id`, PrimaryNameAttribute: "name", ModifiedOn: "2026-12-01T10:00:00Z", ...extra
});
const attr = (name: string, type: string, custom = false, extra: Record<string, unknown> = {}) => ({ LogicalName: name, SchemaName: name, DisplayName: lab(name), AttributeType: type, AttributeTypeName: { Value: `${type}Type` }, RequiredLevel: { Value: "None" }, IsCustomAttribute: custom, IsSecured: false, SourceType: 0, AttributeOf: null, ...extra });
const lookupOrderToAccount = { SchemaName: "ex_account_order", ReferencedEntity: "account", ReferencingEntity: "ex_order", ReferencingAttribute: "ex_accountid", IsCustomRelationship: true, CascadeConfiguration: { Delete: "Restrict" } };
const lookupLineToOrder = { SchemaName: "ex_order_line", ReferencedEntity: "ex_order", ReferencingEntity: "ex_line", ReferencingAttribute: "ex_orderid", IsCustomRelationship: true, CascadeConfiguration: { Delete: "Cascade" } };

const counts = { EntityRecordCountCollection: { Keys: ["account", "ex_order", "contact", "ex_line"], Values: [1200, 56000, 900, 3] } };
const ROUTES: FakeRoute[] = [
    ["GET", /appmodules\?/, 200, { value: [
      { appmoduleid: "a0000000-0000-4000-8000-000000000001", appmoduleidunique: "b0000000-0000-4000-8000-000000000001", name: "Order management", uniquename: "ex_OrderApp", ismanaged: false },
      { appmoduleid: "a0000000-0000-4000-8000-000000000002", appmoduleidunique: "b0000000-0000-4000-8000-000000000002", name: "Sales Hub", uniquename: "msdynce_saleshub", ismanaged: true }] }],
    ["GET", /appmodulecomponents\?/, 200, { value: [
      { objectid: ID.account, _appmoduleidunique_value: "b0000000-0000-4000-8000-000000000001" },
      { objectid: ID.ex_order, _appmoduleidunique_value: "b0000000-0000-4000-8000-000000000001" },
      { objectid: ID.account, _appmoduleidunique_value: "b0000000-0000-4000-8000-000000000002" },
      { objectid: ID.contact, _appmoduleidunique_value: "b0000000-0000-4000-8000-000000000002" }] }],
    ["GET", /EntityDefinitions\?\$select=MetadataId/, 200, { value: [def("account", "Account", false), def("contact", "Contact", false), def("ex_order", "Order", true), def("ex_line", "Order line", true)] }],
    ["GET", /RetrieveTotalRecordCount/, 200, counts],
    ["GET", /solutions\?\$select=solutionid&\$filter=uniquename eq 'ExampleLines'/, 200, { value: [{ solutionid: "c0000000-0000-4000-8000-000000000009" }] }],
    ["GET", /solutioncomponents\?\$select=objectid&\$filter=componenttype eq 1 and _solutionid_value/, 200, { value: [{ objectid: ID.ex_line }] }],
    ["GET", /solutioncomponents\?\$select=objectid&\$filter=componenttype eq 1 and \(/, 200, { value: [
      { objectid: ID.ex_order, solutionid: { uniquename: "ExampleCore", friendlyname: "Example core", version: "1.4.0.2" } },
      { objectid: ID.ex_order, solutionid: { uniquename: "Active", friendlyname: "Active", version: "1.0" } },
      { objectid: ID.account, solutionid: { uniquename: "ExampleCore", friendlyname: "Example core", version: "1.4.0.2" } }] }],
    ["GET", /solutions\?\$select=uniquename/, 200, { value: [{ uniquename: "ExampleCore", friendlyname: "Example core", version: "1.4.0.2" }, { uniquename: "Default", friendlyname: "Default", version: "1.0" }] }],
    ["GET", /LogicalName='ex_order'\)\/Attributes\/Microsoft.Dynamics.CRM.StringAttributeMetadata/, 200, { value: [{ LogicalName: "name", MaxLength: 100 }] }],
    ["GET", /LogicalName='ex_order'\)\/Attributes\/Microsoft.Dynamics.CRM.PicklistAttributeMetadata/, 200, { value: [{ LogicalName: "ex_stage", OptionSet: { Options: [{ Value: 1, Label: lab("Draft") }, { Value: 2, Label: lab("Sent") }] } }] }],
    ["GET", /\/Attributes\/Microsoft/, 200, { value: [] }],
    ["GET", /EntityDefinitions\(LogicalName='ex_order'\)\?/, 200, {
      Attributes: [attr("ex_orderid", "Uniqueidentifier", false, { RequiredLevel: { Value: "SystemRequired" } }), attr("name", "String", false, { RequiredLevel: { Value: "ApplicationRequired" } }), attr("ex_stage", "Picklist", true),
        attr("ex_accountid", "Lookup", true), attr("ex_accountidname", "String", false, { AttributeOf: "ex_accountid" }), attr("ex_total", "Money", true, { SourceType: 1 })],
      ManyToOneRelationships: [lookupOrderToAccount], ManyToManyRelationships: [{ SchemaName: "ex_order_contact", Entity1LogicalName: "ex_order", Entity2LogicalName: "contact", IntersectEntityName: "ex_order_contact", IsCustomRelationship: true }],
      Keys: [{ LogicalName: "ex_ordernumber", DisplayName: lab("Order number"), KeyAttributes: ["name"] }] }],
    ["GET", /EntityDefinitions\(LogicalName='ex_line'\)\?/, 200, { Attributes: [attr("ex_lineid", "Uniqueidentifier"), attr("ex_orderid", "Lookup", true)], ManyToOneRelationships: [lookupLineToOrder], ManyToManyRelationships: [], Keys: [] }],
    ["GET", /EntityDefinitions\(LogicalName='(account|contact)'\)\?/, 200, { Attributes: [attr("name", "String"), attr("telephone1", "String"), attr("ownerid", "Owner")], ManyToOneRelationships: [], ManyToManyRelationships: [], Keys: [] }]
];

describe("data model from apps", () => {
  const ms = fakeMicrosoft(ROUTES);
  let s: Awaited<ReturnType<typeof moduleServer>>;
  before(async () => { s = await moduleServer([{ manifest: DATAMODEL_MANIFEST, handlers: DATAMODEL_HANDLERS }], ms); });
  after(() => s.close());
  const model = async (body: Record<string, unknown>) => {
    const r = await s.call("/api/datamodel/apps/model", "vic", { method: "POST", body: { environment: "prod", ...body } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    return r.json as AppModel & { diagram: string };
  };

  it("tells the page when it read from Microsoft, and not when it only read the console's own storage", async () => {
    const read = await s.call("/api/datamodel/apps?environment=prod", "vic");
    assert.match(read.headers.get("x-read-from-microsoft") ?? "", /^\d{4}-\d\d-\d\dT/);
    const own = await s.call("/api/datamodel/apps/model", "vic", { method: "POST", body: { environment: "prod" } });
    assert.equal(own.status, 400, "nothing chosen: refused before any read");
    assert.equal(own.headers.get("x-read-from-microsoft"), null);
  });

  it("lists the apps with how many tables each uses, and the solutions", async () => {
    const r = await s.call("/api/datamodel/apps?environment=prod", "vic");
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual(r.json.apps.map((a: { uniqueName: string; tables: number }) => [a.uniqueName, a.tables]), [["ex_OrderApp", 2], ["msdynce_saleshub", 2]]);
    assert.deepEqual(r.json.solutions.map((x: { uniqueName: string }) => x.uniqueName), ["ExampleCore"], "Default is left out");
  });

  it("models one app's tables with columns, lookups, choices, keys, counts and solutions", async () => {
    const m = await model({ apps: ["ex_OrderApp"] });
    assert.deepEqual(m.tables.map((t) => t.logicalName), ["account", "ex_order"]);
    assert.deepEqual(m.apps.map((a) => [a.uniqueName, a.chosen]), [["ex_OrderApp", true], ["msdynce_saleshub", false]]);
    const order = m.tables.find((t) => t.logicalName === "ex_order")!;
    assert.equal(order.records, 56000);
    assert.deepEqual(order.apps, ["Order management"]);
    assert.deepEqual(order.solutions, ["ExampleCore 1.4.0.2"], "Active is left out");
    assert.deepEqual(order.keys, [{ name: "ex_ordernumber", displayName: "Order number", columns: ["name"] }]);
    assert.ok(!order.columns.some((c) => c.logicalName === "ex_accountidname"), "a lookup's name column is part of the lookup");
    const look = order.columns.find((c) => c.logicalName === "ex_accountid")!;
    assert.deepEqual([look.targets, look.relationship, look.cascadeDelete], [["account"], "ex_account_order", "Restrict"]);
    assert.deepEqual(order.columns.find((c) => c.logicalName === "ex_stage")!.options, [{ value: 1, label: "Draft" }, { value: 2, label: "Sent" }]);
    assert.equal(order.columns.find((c) => c.logicalName === "name")!.maxLength, 100);
    assert.equal(m.relationships.find((x) => x.schemaName === "ex_account_order")!.withinList, true);
    assert.deepEqual(m.solutions.map((x) => `${x.uniqueName} ${x.version}`), ["ExampleCore 1.4.0.2"]);
    assert.match(m.diagram, /erDiagram/);
    assert.match(m.diagram, /account \|\|--o\{ ex_order/);
    assert.ok(ms.sent.every((x) => x.method === "GET"), "reads only");
  });

  it("adds a solution's tables and typed tables, and notes ones that aren't there", async () => {
    const m = await model({ solution: "ExampleLines", tables: ["contact", "ex_nothere"] });
    assert.deepEqual(m.tables.map((t) => t.logicalName), ["contact", "ex_line"]);
    assert.equal(m.errors["table ex_nothere"], "Not found in this environment.");
    assert.equal(m.relationships.find((x) => x.schemaName === "ex_order_line")!.withinList, false, "ex_order isn't in this model");
  });

  it("builds JSON that passes the Explorer's import check, with every key it reads", async () => {
    const m = await model({ apps: ["ex_OrderApp"] });
    const j = explorerJson(m) as { name: string; publisher: Record<string, unknown>; tables: Record<string, unknown>[] };
    assert.ok(Array.isArray(j.tables) && j.publisher, "a tables array and a publisher");
    assert.deepEqual(Object.keys(j.publisher).sort(), ["displayName", "optionValuePrefix", "prefix", "uniqueName"]);
    assert.equal(j.publisher.prefix, "ex");
    assert.match(j.name, /^PROD · \d{4}-\d{2}-\d{2} · ExampleCore 1\.4\.0\.2$/);
    const tableKeys = ["id", "logicalName", "schemaName", "displayName", "pluralName", "description", "area", "isCustom", "ownershipType", "auditEnabled", "primaryNameColumn", "primaryKeyColumn",
      "isActivity", "hasNotes", "hasActivities", "objectTypeCode", "showInErd", "purpose", "comments", "staticData", "extraColumns", "alternateKeys", "fields"];
    const fieldKeys = ["id", "logicalName", "schemaName", "displayName", "attributeType", "description", "isCustom", "sourceType", "requiredLevel", "secured", "additionalData", "showInErd",
      "addToForm", "comment", "relationshipType", "relationshipName", "cascadeDelete", "extras"];
    for (const t of j.tables) {
      for (const k of tableKeys) assert.ok(k in t, `table key ${k}`);
      for (const f of t.fields as Record<string, unknown>[]) for (const k of fieldKeys) assert.ok(k in f, `field key ${k}`);
    }
    const order = j.tables.find((t) => t.logicalName === "ex_order")! as { area: string; comments: string; solutionHistory: string[]; alternateKeys: unknown[]; fields: Record<string, unknown>[] };
    assert.equal(order.area, "Order management");
    assert.equal(j.tables.find((t) => t.logicalName === "account")!.area, "Order management", "only the chosen apps count");
    assert.match(order.comments, /Records: 56,000\nApps: Order management\nLast modified: 2026-12-01/);
    assert.deepEqual(order.solutionHistory, ["ExampleCore 1.4.0.2"]);
    const look = order.fields.find((f) => f.logicalName === "ex_accountid")!;
    assert.deepEqual([look.relationshipType, look.additionalData, look.showInErd], ["N:1", "Targets: account", true]);
    assert.equal(order.fields.find((f) => f.logicalName === "ex_stage")!.additionalData, "Options:\n1: Draft\n2: Sent");
    assert.equal(order.fields.find((f) => f.logicalName === "ex_total")!.sourceType, "Calculated");
    const nn = order.fields.find((f) => f.relationshipType === "N:N")!;
    assert.deepEqual([nn.relationshipName, nn.additionalData], ["ex_order_contact", "Targets: contact"]);
  });

  it("downloads the Explorer JSON, Excel and Mermaid, and refuses an empty or bad scope", async () => {
    const body = { environment: "prod", apps: ["ex_OrderApp"] };
    const j = await s.call("/api/datamodel/apps/explorer", "vic", { method: "POST", body });
    assert.equal(j.status, 200);
    assert.ok(Array.isArray(JSON.parse(j.bytes.toString("utf8")).tables));
    const x = await s.call("/api/datamodel/apps/xlsx", "vic", { method: "POST", body });
    assert.equal(x.status, 200);
    assert.ok(x.bytes.length > 2000);
    const mm = await s.call("/api/datamodel/apps/mermaid", "vic", { method: "POST", body });
    assert.match(mm.bytes.toString("utf8"), /^erDiagram/);
    assert.equal((await s.call("/api/datamodel/apps/model", "vic", { method: "POST", body: { environment: "prod" } })).status, 400);
    assert.equal((await s.call("/api/datamodel/apps/model", "vic", { method: "POST", body: { environment: "prod", solution: "bad name;" } })).status, 400);
    assert.equal((await s.call("/api/datamodel/apps/model", "vic", { method: "POST", body: { environment: "prod", apps: "ex_OrderApp" } })).status, 400);
  });

  it("lists what changed between two models: tables, columns, apps, versions and fast growth", async () => {
    const before = await model({ apps: ["ex_OrderApp"] });
    const after = structuredClone(before);
    after.capturedAt = "2026-12-25T04:00:00.000Z";
    const order = after.tables.find((t) => t.logicalName === "ex_order")!;
    order.records = 70000;
    order.columns = order.columns.filter((c) => c.logicalName !== "ex_total");
    order.columns.find((c) => c.logicalName === "ex_stage")!.required = "ApplicationRequired";
    after.tables.find((t) => t.logicalName === "account")!.records = 1300;
    after.tables.push({ ...order, logicalName: "ex_invoice", displayName: "Invoice", records: 0, columns: [], apps: ["Order management"] });
    after.solutions[0]!.version = "1.5.0.0";
    after.apps.push({ ...after.apps[0]!, uniqueName: "ex_FieldApp", name: "Field app" });
    const c = appModelChanges(before, after).map((x) => `${x.change} ${x.type} ${x.name}: ${x.detail}`);
    assert.deepEqual(c.sort(), [
      "Added App ex_FieldApp: Field app",
      "Added Custom table ex_invoice: Invoice",
      "Changed Column ex_order.ex_stage: Required None → ApplicationRequired",
      "Changed Record count ex_order: Grew fast: 56,000 → 70,000 rows",
      "Changed Solution version ExampleCore: 1.4.0.2 → 1.5.0.0",
      "Removed Column ex_order.ex_total: ex_total"
    ], "account grew by 100 rows, which isn't fast");
  });
});

describe("support view keeps a data model with each snapshot", () => {
  const ms = fakeMicrosoft([...ROUTES, ["GET", /./, 200, { value: [] }]]);
  let s: Awaited<ReturnType<typeof moduleServer>>;
  before(async () => { s = await moduleServer([{ manifest: SUPPORTVIEW_MANIFEST, handlers: SUPPORTVIEW_HANDLERS, jobs: SUPPORTVIEW_JOBS }], ms); });
  after(() => s.close());
  const discover = async () => {
    const r = await s.call("/api/supportview/discover", "con", { method: "POST", body: { environment: "prod" } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.errors.appModel, undefined, JSON.stringify(r.json.errors));
  };

  it("keeps every app's model with a snapshot, and shows it with no changes the first time", async () => {
    assert.equal((await s.call("/api/supportview/model?env=prod", "vic")).json.model, null);
    await discover();
    const r = await s.call("/api/supportview/model?env=prod", "vic");
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual(r.json.model.tables.map((t: { logicalName: string }) => t.logicalName), ["account", "contact", "ex_order"], "every app when none are chosen");
    assert.deepEqual(r.json.model.apps.map((a: { uniqueName: string }) => a.uniqueName), ["ex_OrderApp", "msdynce_saleshub"]);
    const order = r.json.model.tables.find((t: { logicalName: string }) => t.logicalName === "ex_order");
    assert.deepEqual([order.records, order.columns], [56000, 5], "key columns only: custom, lookups, the primary name and required ones");
    assert.deepEqual([r.json.changes, r.json.against, r.json.scope, r.json.canEdit], [[], null, null, false]);
  });

  it("lets only a client admin choose the apps, and shows what changed since the snapshot before", async () => {
    assert.equal((await s.call("/api/supportview/model-scope?env=prod", "con", { method: "PUT", body: { apps: ["ex_OrderApp"] } })).status, 403);
    assert.equal((await s.call("/api/supportview/model-scope?env=prod", "alex", { method: "PUT", body: { apps: ["bad name"] } })).status, 400);
    const saved = await s.call("/api/supportview/model-scope?env=prod", "alex", { method: "PUT", body: { apps: ["ex_OrderApp"] } });
    assert.deepEqual(saved.json, { apps: ["ex_OrderApp"] });
    counts.EntityRecordCountCollection.Values = [1200, 90000, 900, 3];
    await discover();
    const r = await s.call("/api/supportview/model?env=prod", "alex");
    assert.equal(r.json.snapshots.length, 2);
    assert.equal(r.json.against.id, r.json.snapshots[1].id);
    assert.deepEqual(r.json.changes.map((c: { change: string; type: string; name: string }) => `${c.change} ${c.type} ${c.name}`).sort(),
      ["Changed Record count ex_order", "Removed Table contact", "Removed Table in app account"]);
    assert.deepEqual([r.json.scope, r.json.canEdit], [["ex_OrderApp"], true]);
    const old = await s.call(`/api/supportview/model?env=prod&id=${r.json.snapshots[1].id}`, "vic");
    assert.equal(old.json.model.tables.length, 3, "each snapshot keeps its own version");
    assert.deepEqual(old.json.changes, [], "nothing before the first");
  });

  it("downloads any snapshot's model for the Data Model Explorer, and the report zip carries it", async () => {
    const list = (await s.call("/api/supportview/model?env=prod", "vic")).json.snapshots as { id: string }[];
    const j = await s.call(`/api/supportview/model/download?env=prod&id=${list[1]!.id}&format=explorer`, "vic");
    assert.equal(j.status, 200);
    const model = JSON.parse(j.bytes.toString("utf8"));
    assert.ok(Array.isArray(model.tables) && model.publisher);
    assert.equal(model.tables.length, 3);
    assert.equal((await s.call(`/api/supportview/model/download?env=prod&id=${list[0]!.id}&format=xlsx`, "vic")).status, 200);
    assert.equal((await s.call(`/api/supportview/model/download?env=prod&id=${list[0]!.id}&format=pdf`, "vic")).status, 400);
    assert.equal((await s.call("/api/supportview/model/download?env=prod&id=nope", "vic")).status, 404);
    const z = await s.call("/api/supportview/report?env=prod&period=week&format=zip", "vic");
    assert.equal(z.status, 200);
    const text = z.bytes.toString("latin1");
    assert.ok(text.includes("data-model-explorer.json") && text.includes("data-model-changes.json"));
    assert.ok(ms.sent.every((x) => x.method === "GET"), "reads only");
  });
});
