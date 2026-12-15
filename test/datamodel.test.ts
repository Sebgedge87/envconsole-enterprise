/**
 * Data model through the bridge: a list of tables checked against an environment with GET only,
 * relationships between them, the Excel dictionary and Mermaid diagram, an uploaded workbook read
 * without keeping it, and bad input refused.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { DATAMODEL_HANDLERS, DATAMODEL_MANIFEST } from "../modules/dataverse/datamodel/index.js";
import { buildXlsx } from "../platform/documents/xlsx.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

const entity = (logical: string, display: string, custom = false) => ({ LogicalName: logical, SchemaName: logical, LogicalCollectionName: `${logical}s`, DisplayName: { UserLocalizedLabel: { Label: display } }, IsCustomEntity: custom, IsManaged: true, OwnershipType: "UserOwned", IsActivity: false, PrimaryIdAttribute: `${logical}id`, PrimaryNameAttribute: "name" });
const oneMany = { SchemaName: "ex_account_project", ReferencedEntity: "account", ReferencingEntity: "ex_project", ReferencingAttribute: "ex_accountid", IsCustomRelationship: true, IsManaged: true, CascadeConfiguration: { Delete: "Restrict", Assign: "NoCascade", Share: "NoCascade", Reparent: "NoCascade" } };

describe("data model (original code through the bridge)", () => {
  const ms = fakeMicrosoft([
    ["GET", /EntityDefinitions\(LogicalName='account'\)/, 200, { OneToManyRelationships: [oneMany], ManyToOneRelationships: [], ManyToManyRelationships: [] }],
    ["GET", /EntityDefinitions\(LogicalName='ex_project'\)/, 200, { OneToManyRelationships: [], ManyToOneRelationships: [oneMany], ManyToManyRelationships: [{ SchemaName: "ex_project_contact", Entity1LogicalName: "ex_project", Entity2LogicalName: "contact", IntersectEntityName: "ex_project_contact", IsCustomRelationship: true }] }],
    ["GET", /EntityDefinitions\?/, 200, { value: [entity("account", "Account"), entity("contact", "Contact"), entity("ex_project", "Project", true)] }],
    ["GET", /./, 200, { value: [] }]
  ] as any);
  let s: Awaited<ReturnType<typeof moduleServer>>;
  before(async () => {
    s = await moduleServer([{ manifest: DATAMODEL_MANIFEST, handlers: DATAMODEL_HANDLERS }], ms);
  });
  after(() => s.close());

  it("checks tables by any name, suggests close ones and lists relationships, with GET only", async () => {
    const r = await s.call("/api/datamodel/check", "vic", { method: "POST", body: { environment: "prod", tables: ["Account", "ex_project", "acount2"] } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual(r.json.tables.map((t: { found: boolean }) => t.found), [true, true, false]);
    assert.ok(r.json.tables[2].suggestions.some((x: string) => /account/.test(x)), JSON.stringify(r.json.tables[2]));
    const within = r.json.relationships.filter((x: { withinList: boolean }) => x.withinList);
    assert.deepEqual(within.map((x: { schemaName: string }) => x.schemaName), ["ex_account_project"]);
    assert.equal(r.json.relationships.length, 2);
    assert.match(r.json.diagram, /erDiagram/);
    assert.deepEqual([...new Set(ms.sent.map((x) => x.method))], ["GET"]);
  });

  it("downloads the Excel dictionary and the Mermaid diagram", async () => {
    const x = await s.call("/api/datamodel/xlsx", "vic", { method: "POST", body: { environment: "prod", tables: ["account", "ex_project"] } });
    assert.equal(x.status, 200);
    assert.equal(x.bytes.subarray(0, 2).toString(), "PK");
    const m = await s.call("/api/datamodel/mermaid", "vic", { method: "POST", body: { environment: "prod", tables: ["account", "ex_project"], within: false } });
    assert.equal(m.status, 200);
    assert.match(m.bytes.toString(), /account \|\|--o\{ ex_project/);
  });

  it("reads an uploaded workbook's sheets and keeps nothing", async () => {
    const file = buildXlsx([{ name: "Tables", rows: [["Table name", "Notes"], ["account", "Customers"], ["ex_project", ""]] }], { title: "t" });
    const r = await s.call("/api/datamodel/sheets", "vic", { method: "POST", body: file });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.sheets[0].name, "Tables");
    assert.deepEqual(r.json.sheets[0].rows.map((row: string[]) => row[0]), ["Table name", "account", "ex_project"]);
    assert.equal((await s.call("/api/datamodel/sheets", "vic", { method: "POST", body: Buffer.from("not a workbook") })).status, 400);
  });

  it("refuses an empty list or a list that's too long", async () => {
    assert.equal((await s.call("/api/datamodel/check", "vic", { method: "POST", body: { environment: "prod", tables: [] } })).status, 400);
    assert.equal((await s.call("/api/datamodel/check", "vic", { method: "POST", body: { environment: "prod", tables: Array.from({ length: 301 }, (_, i) => `t${i}`) } })).status, 400);
  });
});
