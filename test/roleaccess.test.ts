/**
 * Role access report: each role's tables with the level per action and a plain sentence, read with
 * GET only, as JSON, a self-contained HTML page and an Excel workbook.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { SECURITY_HANDLERS, SECURITY_MANIFEST, SECURITY_RUNNER } from "../modules/dataverse/security/index.js";
import { describeAccess, privilegeWords } from "../modules/dataverse/security/access.js";
import { readXlsx } from "../platform/documents/xlsx.js";
import { fakeMicrosoft, moduleServer, type FakeRoute } from "./modulekit.js";

const SALES = "22222222-0000-0000-0000-000000000001";
const ADMIN = "22222222-0000-0000-0000-000000000002";
const P = (n: number) => `33333333-0000-0000-0000-${String(n).padStart(12, "0")}`;
const priv = (id: string, name: string, type: string) => ({ PrivilegeId: id, Name: name, PrivilegeType: type, CanBeBasic: true, CanBeLocal: true, CanBeDeep: true, CanBeGlobal: true });

describe("role access report", () => {
  const routes: FakeRoute[] = [
    ["GET", /EntityDefinitions\?/, 200, { value: [{ LogicalName: "account", DisplayName: { UserLocalizedLabel: { Label: "Account" } }, IsCustomEntity: false, Privileges: [priv(P(1), "prvCreateAccount", "Create"), priv(P(2), "prvReadAccount", "Read"), priv(P(3), "prvWriteAccount", "Write"), priv(P(4), "prvDeleteAccount", "Delete")] },
      { LogicalName: "ex_order", DisplayName: { UserLocalizedLabel: { Label: "Order <draft>" } }, IsCustomEntity: true, Privileges: [priv(P(5), "prvReadex_order", "Read")] }] }],
    ["GET", /\/privileges\?/, 200, { value: [{ privilegeid: P(9), name: "prvExportToExcel", canbebasic: false, canbelocal: false, canbedeep: false, canbeglobal: true }] }],
    ["GET", /businessunits\?/, 200, { value: [{ businessunitid: P(99) }] }],
    ["GET", /roles\?\$select=roleid&\$filter=_parentroleid_value eq null and _roletemplateid_value ne null/, 200, { value: [{ roleid: ADMIN }] }],
    ["GET", /roles\?\$select=roleid,name,ismanaged&\$filter=_parentroleid_value eq null$/, 200, { value: [{ roleid: SALES, name: "Field sales", ismanaged: false }, { roleid: ADMIN, name: "System Administrator", ismanaged: false }] }],
    ["GET", new RegExp(`RetrieveRolePrivilegesRole\\(RoleId=${SALES}\\)`), 200, { RolePrivileges: [{ PrivilegeId: P(2), Depth: "Global" }, { PrivilegeId: P(1), Depth: "Basic" }, { PrivilegeId: P(3), Depth: 0 }, { PrivilegeId: P(5), Depth: "Local" }, { PrivilegeId: P(9), Depth: "Global" }] }],
    ["GET", new RegExp(`RetrieveRolePrivilegesRole\\(RoleId=${ADMIN}\\)`), 200, { RolePrivileges: [1, 2, 3, 4, 5].map((n) => ({ PrivilegeId: P(n), Depth: "Global" })) }]
  ];
  const ms = fakeMicrosoft(routes);
  let s: Awaited<ReturnType<typeof moduleServer>>;
  before(async () => {
    s = await moduleServer([{ manifest: SECURITY_MANIFEST, handlers: SECURITY_HANDLERS, runners: { "security.": SECURITY_RUNNER } }], ms);
  });
  after(() => s.close());

  it("says what a table's levels allow, widest reach first", () => {
    assert.equal(describeAccess({ Read: "Organisation", Create: "User", Write: "User" }), "Can see every record. Can create and change their own records and ones shared with them. Can't delete, link to other records, have other records linked to, reassign or share.");
    assert.equal(describeAccess({}), "No access.");
    assert.equal(describeAccess(Object.fromEntries(["Create", "Read", "Write", "Delete", "Append", "AppendTo", "Assign", "Share"].map((a) => [a, "Organisation"]))), "Full access to every record.");
    assert.equal(privilegeWords("prvExportToExcel"), "Export to Excel");
    assert.equal(privilegeWords("prvReadAuditSummary"), "Read Audit Summary");
  });

  it("reports custom roles by default, per table, with GET only", async () => {
    const r = await s.call("/api/security/access?environment=dev", "vic");
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual(r.json.roles.map((x: { name: string }) => x.name), ["Field sales"]);
    const [acc, ord] = r.json.roles[0].tables;
    assert.deepEqual([acc.name, acc.levels.Read, acc.levels.Create, acc.levels.Write, acc.levels.Delete], ["Account", "Organisation", "User", "User", "None"]);
    assert.match(acc.allows, /^Can see every record\. Can create and change their own records/);
    assert.equal(ord.custom, true);
    assert.deepEqual(r.json.roles[0].other.map((o: { name: string; note?: string }) => [o.name, !!o.note]), [["Export to Excel", true]]);
    assert.equal(ms.sent.filter((x) => x.method !== "GET").length, 0);
  });

  it("downloads HTML with values escaped, and Excel with a row per role and table", async () => {
    const h = await s.call("/api/security/access?environment=dev&roles=all&format=html", "vic");
    assert.equal(h.status, 200);
    assert.match(h.headers.get("content-type") ?? "", /text\/html/);
    const html = h.bytes.toString();
    assert.ok(html.includes("System Administrator") && html.includes("Full access to every record."));
    assert.ok(html.includes("Order &lt;draft&gt;") && !html.includes("Order <draft>"));
    assert.ok(!/<script/i.test(html));
    const x = await s.call(`/api/security/access?environment=dev&roles=${encodeURIComponent("Field sales\nSystem Administrator")}&format=xlsx`, "vic");
    assert.equal(x.status, 200);
    const sheets = readXlsx(x.bytes);
    assert.deepEqual(sheets.map((sh) => sh.name), ["Summary", "Table access", "Other privileges", "Key"]);
    const rows = sheets[1]!.rows;
    assert.equal(rows.length, 1 + 2 + 2);
    assert.equal(rows[1]![0], "Field sales");
    assert.equal((await s.call("/api/security/access?environment=dev&roles=Nobody", "vic")).status, 404);
  });

  it("lists the roles to choose from, marking Microsoft's built-in ones by their template", async () => {
    const r = await s.call("/api/security/access/roles?environment=dev", "vic");
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual(r.json.roles.map((x: { name: string; builtIn: boolean }) => [x.name, x.builtIn]), [["Field sales", false], ["System Administrator", true]]);
  });

  it("counts each function's API calls by endpoint and environment, without ids", async () => {
    const r = await s.call("/api/overview/apicalls?days=1", "vic");
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const day = r.json.days.at(-1).functions;
    const f = day["GET /api/security/access"];
    assert.equal(f.module, SECURITY_MANIFEST.id);
    assert.ok(f.runs >= 3 && f.calls >= f.runs);
    assert.ok(f.endpoints["GET RetrieveRolePrivilegesRole()"] > 0, JSON.stringify(f.endpoints));
    assert.ok(Object.keys(f.endpoints).every((k) => !k.includes(SALES) && !k.includes("?")));
    assert.ok(r.json.functions.some((x: { module: string }) => x.module === SECURITY_MANIFEST.id));
    assert.ok(Array.isArray(r.json.legacy), "the older Power Platform API summary is sent");
    const x = await s.call("/api/overview/apicalls?days=7&format=xlsx&environment=dev", "vic");
    assert.equal(x.status, 200);
    const sheets = readXlsx(x.bytes);
    assert.deepEqual(sheets.map((sh) => sh.name), ["Summary", "Functions", "By endpoint", "By environment", "By day"]);
    assert.ok(sheets[2]!.rows.some((row) => row[3] === "RetrieveRolePrivilegesRole()"));
  });
});
