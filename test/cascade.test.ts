/**
 * Delete & update check through the bridge: what a delete would also delete, clear or be blocked by,
 * counted when asked, read with GET only; the workbook built from a check; bad input refused.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { CASCADE_HANDLERS, CASCADE_MANIFEST } from "../modules/dataverse/cascade/index.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

const def = (l: string, d: string) => ({ LogicalName: l, DisplayName: { UserLocalizedLabel: { Label: d } }, PrimaryIdAttribute: `${l}id`, IsActivity: false });
const rel = (from: string, to: string, via: string, del: string) => ({ SchemaName: `${from}_${to}`, ReferencedEntity: from, ReferencingEntity: to, ReferencingAttribute: via, ReferencedAttribute: `${from}id`, CascadeConfiguration: { Delete: del, Assign: "NoCascade", Share: "NoCascade", Reparent: "NoCascade" }, IsCustomRelationship: true });

describe("delete & update check (original code through the bridge)", () => {
  const ms = fakeMicrosoft([
    ["GET", /EntityDefinitions\(LogicalName='ex_project'\)\/OneToManyRelationships/, 200, { value: [rel("ex_project", "ex_site", "ex_projectid", "Cascade"), rel("ex_project", "ex_invoice", "ex_projectid", "Restrict")] }],
    ["GET", /EntityDefinitions\(LogicalName='ex_site'\)\/OneToManyRelationships/, 200, { value: [rel("ex_site", "ex_visit", "ex_siteid", "RemoveLink")] }],
    ["GET", /EntityDefinitions\(LogicalName='[a-z_]+'\)\/OneToManyRelationships/, 200, { value: [] }],
    ["GET", /EntityDefinitions\(LogicalName='([a-z_]+)'\)\?\$select=EntitySetName/, 200, { EntitySetName: "ex_things" }],
    ["GET", /EntityDefinitions\?\$select=LogicalName,DisplayName,IsIntersect/, 200, { value: [{ ...def("ex_project", "Project"), IsIntersect: false }, { ...def("ex_project_contact", "Link"), IsIntersect: true }] }],
    ["GET", /EntityDefinitions\?/, 200, { value: [def("ex_project", "Project"), def("ex_site", "Site"), def("ex_invoice", "Invoice"), def("ex_visit", "Visit")] }],
    ["GET", /ex_things\?fetchXml=/, 200, { value: [{ n: 3 }] }],
    ["GET", /sdkmessageprocessingsteps/, 200, { value: [{ name: "Example.Plugins.ProjectDelete", stage: 20, mode: 0, sdkmessageid: { name: "Delete" }, sdkmessagefilterid: { primaryobjecttypecode: "ex_site" }, plugintypeid: { typename: "Example.Plugins.ProjectDelete" } }] }],
    ["GET", /./, 200, { value: [] }]
  ] as any);
  let s: Awaited<ReturnType<typeof moduleServer>>;
  before(async () => {
    s = await moduleServer([{ manifest: CASCADE_MANIFEST, handlers: CASCADE_HANDLERS }], ms);
  });
  after(() => s.close());

  it("lists tables without intersect tables", async () => {
    const r = await s.call("/api/cascade/tables?env=prod", "vic");
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual(r.json.tables.map((t: { name: string }) => t.name), ["ex_project"]);
  });

  it("shows what a delete would also do, and counts when asked, with GET only", async () => {
    const rules = await s.call("/api/cascade/check", "vic", { method: "POST", body: { environment: "prod", table: "ex_project", action: "delete", depth: 3 } });
    assert.equal(rules.status, 200, JSON.stringify(rules.json));
    const kids = rules.json.root.children.map((c: { table: string; effect: string }) => `${c.table}:${c.effect}`).sort();
    assert.deepEqual(kids, ["ex_invoice:blocks", "ex_site:deleted"]);
    const site = rules.json.root.children.find((c: { table: string }) => c.table === "ex_site");
    assert.deepEqual(site.children.map((c: { table: string; effect: string }) => `${c.table}:${c.effect}`), ["ex_visit:cleared"]);
    assert.equal(rules.json.scope, "none");
    const counted = await s.call("/api/cascade/check", "vic", { method: "POST", body: { environment: "prod", table: "ex_project", action: "delete", depth: 3, scope: { kind: "all" } } });
    assert.equal(counted.status, 200, JSON.stringify(counted.json));
    assert.equal(counted.json.summary.blockedNow, true);
    assert.deepEqual([...new Set(ms.sent.map((x) => x.method))], ["GET"]);
    const x = await s.call("/api/cascade/xlsx", "vic", { method: "POST", body: { report: counted.json } });
    assert.equal(x.status, 200);
    assert.equal(x.bytes.subarray(0, 2).toString(), "PK");
  });

  it("refuses a bad table, action, depth or record IDs", async () => {
    const call = (body: object) => s.call("/api/cascade/check", "vic", { method: "POST", body: { environment: "prod", table: "ex_project", ...body } });
    assert.equal((await call({ table: "bad name!" })).status, 400);
    assert.equal((await call({ table: "ex_nothere" })).status, 400);
    assert.equal((await call({ action: "purge" })).status, 400);
    assert.equal((await call({ depth: 9 })).status, 400);
    assert.equal((await call({ scope: { kind: "ids", ids: "not-a-guid" } })).status, 400);
    assert.equal((await s.call("/api/cascade/xlsx", "vic", { method: "POST", body: {} })).status, 400);
  });
});
