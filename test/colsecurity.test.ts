/** Column security & sharing: profiles, secured columns (including ones no profile opens) and sharing by table. */
import assert from "node:assert/strict";
import { it } from "node:test";
import { COLSECURITY_HANDLERS, COLSECURITY_MANIFEST, SHARE_BAD, sharesByTable } from "../modules/dataverse/colsecurity/index.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

const P1 = "aaaaaaaa-0000-4000-8000-000000000001", P2 = "aaaaaaaa-0000-4000-8000-000000000002";
const answers = (shares: [number, unknown]): [string, RegExp, number, unknown][] => [
  ["GET", /fieldsecurityprofiles\?/, 200, { value: [
    { fieldsecurityprofileid: P2, name: "Finance", systemuserprofiles_association: [{ fullname: "Sam Example", isdisabled: false }, { fullname: "Old Starter", isdisabled: true }], teamprofiles_association: [{ name: "Finance team" }] },
    { fieldsecurityprofileid: P1, name: "System Administrator", systemuserprofiles_association: [], teamprofiles_association: [] }
  ] }],
  ["GET", /fieldpermissions\?/, 200, { value: [
    { entityname: "account", attributelogicalname: "ex_creditlimit", canread: 4, cancreate: 0, canupdate: 4, _fieldsecurityprofileid_value: P2 },
    { entityname: "account", attributelogicalname: "ex_creditlimit", canread: 4, cancreate: 4, canupdate: 4, _fieldsecurityprofileid_value: P1 }
  ] }],
  ["GET", /EntityDefinitions\?/, 200, { value: [{ LogicalName: "account", Attributes: [{ LogicalName: "ex_creditlimit" }] }, { LogicalName: "contact", Attributes: [{ LogicalName: "ex_salary" }] }] }],
  ["GET", /principalobjectaccessset\?fetchXml/, shares[0], shares[1]],
  ["GET", /RetrieveTotalRecordCount/, 200, { EntityRecordCountCollection: { Keys: ["principalobjectaccess", "principalobjectattributeaccess"], Values: [1_250_000, 12] } }]
];
const module = { manifest: COLSECURITY_MANIFEST, handlers: COLSECURITY_HANDLERS };

it("lists profiles, secured columns and sharing, reading only", async () => {
  const ms = fakeMicrosoft(answers([200, { value: [{ t: "account", p: "systemuser", n: 1_200_000 }, { t: "account", p: "team", n: 40_000 }, { t: "contact", p: "systemuser", n: 10_000 }] }]));
  const s = await moduleServer([module], ms);
  try {
    const r = await s.call("/api/colsecurity/report?environment=dev", "vic");
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual(r.json.profiles.map((p: { name: string }) => p.name), ["System Administrator", "Finance"]);
    const fin = r.json.profiles[1];
    assert.deepEqual([fin.people, fin.disabledPeople, fin.teams, fin.columns], [["Sam Example"], 1, ["Finance team"], 1]);
    assert.deepEqual(r.json.unopened, ["contact.ex_salary"], "a secured column no profile opens is listed");
    assert.deepEqual(r.json.shares.map((x: { table: string; total: number; level: string }) => [x.table, x.total, x.level]), [["account", 1_240_000, "red"], ["contact", 10_000, "good"]]);
    assert.equal(r.json.columnShares, 12);
    const x = await s.call("/api/colsecurity/report?environment=dev&format=xlsx", "vic");
    assert.equal(x.bytes.subarray(0, 2).toString(), "PK");
    assert.ok(ms.sent.every((m) => m.method === "GET"));
  } finally { s.close(); }
});

it("still answers when sharing is too big to group, with the total", async () => {
  const ms = fakeMicrosoft(answers([400, { error: { code: "0x8004E023", message: "AggregateQueryRecordLimit exceeded" } }]));
  const s = await moduleServer([module], ms);
  try {
    const r = await s.call("/api/colsecurity/report?environment=dev", "vic");
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.sharesCounted, false);
    assert.equal(r.json.sharesTotal, 1_250_000);
  } finally { s.close(); }
});

it("flags tables by how much is shared", () => {
  assert.equal(sharesByTable([{ t: "x", p: "team", n: SHARE_BAD }])[0]!.level, "red");
  assert.equal(sharesByTable([{ t: "x", p: "systemuser", n: 150_000 }])[0]!.level, "amber");
});
