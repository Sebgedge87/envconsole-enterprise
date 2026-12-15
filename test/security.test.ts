/**
 * Security roles: people, roles and teams read with GET only in every environment; role changes
 * planned with GET only, applied through the change route (reason, approval in production, audit),
 * kept as a record and undone.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { SECURITY_HANDLERS, SECURITY_MANIFEST, SECURITY_RUNNER } from "../modules/dataverse/security/index.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

const SAM = "aaaaaaaa-0000-0000-0000-000000000001";
const BU = "bbbbbbbb-0000-0000-0000-000000000001";
const SALES = "cccccccc-0000-0000-0000-000000000001";
const OLD = "cccccccc-0000-0000-0000-000000000002";

describe("security roles", () => {
  const ms = fakeMicrosoft([
    ["GET", /systemusers\?\$select=systemuserid,fullname,domainname,_businessunitid_value&\$filter=domainname/, 200, { value: [{ systemuserid: SAM, fullname: "Sam Example", domainname: "sam@example.com", _businessunitid_value: BU, "_businessunitid_value@OData.Community.Display.V1.FormattedValue": "Example", systemuserroles_association: [{ roleid: OLD, name: "Old role" }] }] }],
    ["GET", /roles\?\$select=roleid,name&\$filter=_businessunitid_value/, 200, { value: [{ roleid: SALES, name: "Salesperson" }] }],
    ["GET", /systemuserroles_association\?/, 200, { value: [{ roleid: OLD, name: "Old role" }] }],
    ["GET", /WhoAmI/, 200, { UserId: "dddddddd-0000-0000-0000-000000000009" }],
    ["GET", /systemusers\?/, 200, { value: [{ systemuserid: SAM, fullname: "Sam Example", domainname: "sam@example.com", systemuserroles_association: [{ name: "Old role" }], teammembership_association: [] }] }],
    ["GET", /roles\?.*_parentroleid_value eq null/, 200, { value: [{ roleid: OLD, name: "Old role", ismanaged: false, systemuserroles_association: [{ systemuserid: SAM }], teamroles_association: [] }] }],
    ["GET", /teams\?/, 200, { value: [{ name: "Sales team", teamtype: 2, azureactivedirectoryobjectid: "eeeeeeee-0000-0000-0000-000000000001", teamroles_association: [{ name: "Salesperson" }], teammembership_association: [{ systemuserid: SAM }] }] }],
    ["POST", /./, 204, undefined],
    ["DELETE", /./, 204, undefined],
    ["GET", /./, 200, { value: [] }]
  ] as any);
  let s: Awaited<ReturnType<typeof moduleServer>>;
  before(async () => {
    s = await moduleServer([{ manifest: SECURITY_MANIFEST, handlers: SECURITY_HANDLERS, runners: { "security.": SECURITY_RUNNER } }], ms);
  });
  after(() => s.close());
  const writes = () => ms.sent.filter((x) => x.method !== "GET");
  const body = { kind: "user", name: "sam@example.com", add: ["Salesperson"], remove: ["Old role"] };

  it("shows people, roles and teams in every environment with GET only", async () => {
    const users = await s.call("/api/security/users", "vic");
    assert.equal(users.status, 200, JSON.stringify(users.json));
    assert.deepEqual(users.json.results.dev[0].roles, ["Old role"]);
    const roles = (await s.call("/api/security/roles", "vic")).json;
    assert.equal(roles.results.prod[0].users, 1);
    assert.equal(roles.canChange, false);
    const teams = (await s.call("/api/security/teams", "vic")).json;
    assert.equal(teams.results.dev[0].kind, "Entra security group");
    assert.equal(writes().length, 0);
  });

  it("plans with GET only, needs a reason, and production waits for approval", async () => {
    const p = (await s.call("/api/security/assign/plan", "vic", { method: "POST", body: { ...body, environments: ["dev", "prod"] } })).json;
    assert.deepEqual(p.plans.map((x: { targets: { add: { status: string }[]; remove: { status: string }[] }[] }) => [x.targets[0]!.add[0]!.status, x.targets[0]!.remove[0]!.status]), [["add", "remove"], ["add", "remove"]]);
    assert.equal((await s.call("/api/security/assign/apply", "con", { method: "POST", body: { ...body, environment: "dev" } })).status, 400);
    assert.equal((await s.call("/api/security/assign/apply", "vic", { method: "POST", body: { ...body, environment: "dev", reason: "New job" } })).status, 403);
    assert.equal((await s.call("/api/security/assign/apply", "con", { method: "POST", body: { ...body, environment: "prod", reason: "New job" } })).json.status, "approval-needed");
    assert.equal(writes().length, 0);
  });

  it("applies in dev through the change route, keeps the record, and undoes it", async () => {
    const r = (await s.call("/api/security/assign/apply", "con", { method: "POST", body: { ...body, environment: "dev", reason: "New job" } })).json;
    assert.equal(r.status, "applied", JSON.stringify(r));
    const w = writes();
    assert.deepEqual(w.map((x) => x.method), ["DELETE", "POST"]);
    assert.match(w[0]!.url, new RegExp(`systemusers\\(${SAM}\\)/systemuserroles_association\\(${OLD}\\)/\\$ref$`));
    assert.deepEqual(w[1]!.body, { "@odata.id": `https://acme-dev.crm11.dynamics.com/api/data/v9.2/roles(${SALES})` });
    const list = (await s.call("/api/security/assign/list?environment=dev", "vic")).json.changes;
    assert.equal(list.length, 1);
    assert.equal((await s.call(`/api/security/assign/record?environment=dev&id=${list[0].id}`, "vic")).bytes.subarray(0, 2).toString(), "PK");
    const u = (await s.call("/api/security/assign/undo", "con", { method: "POST", body: { environment: "dev", id: list[0].id, reason: "Mistake" } })).json;
    assert.equal(u.status, "applied", JSON.stringify(u));
    assert.deepEqual(writes().slice(2).map((x) => x.method), ["DELETE", "POST"]);
    assert.match(writes()[2]!.url, new RegExp(`systemuserroles_association\\(${SALES}\\)`));
    assert.ok((await s.call("/api/security/assign/list?environment=dev", "vic")).json.changes[0].undoneAt);
  });
});
