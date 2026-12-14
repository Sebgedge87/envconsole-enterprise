import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { ROLES_HANDLERS, ROLES_MANIFEST, ROLES_RUNNER } from "../modules/dataverse/roles/index.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";
import { buildXlsx, readXlsx } from "../platform/documents/xlsx.js";
import { zipStore, zipFiles, ZIP_LIMITS } from "../platform/documents/zip.js";
import { deflateRawSync } from "node:zlib";

const ROOT_BU = "99999999-0000-0000-0000-000000000001";
const SALES = "22222222-0000-0000-0000-000000000001";
const MANAGED = "22222222-0000-0000-0000-000000000003";
const ADMIN = "22222222-0000-0000-0000-000000000002";
const P = (n: number) => `33333333-0000-0000-0000-${String(n).padStart(12, "0")}`;
const priv = (id: string, name: string, type: string) => ({ PrivilegeId: id, Name: name, PrivilegeType: type, CanBeBasic: true, CanBeLocal: true, CanBeDeep: true, CanBeGlobal: true });

describe("role builder", () => {
  const ms = fakeMicrosoft([
    ["GET", /EntityDefinitions\?/, 200, { value: [{ LogicalName: "account", DisplayName: { UserLocalizedLabel: { Label: "Account" } }, IsCustomEntity: false, Privileges: [priv(P(1), "prvCreateAccount", "Create"), priv(P(2), "prvReadAccount", "Read"), priv(P(3), "prvWriteAccount", "Write"), priv(P(4), "prvDeleteAccount", "Delete")] }] }],
    ["GET", /\/privileges\?/, 200, { value: [{ privilegeid: P(9), name: "prvExportToExcel", canbebasic: false, canbelocal: false, canbedeep: false, canbeglobal: true }] }],
    ["GET", /businessunits\?/, 200, { value: [{ businessunitid: ROOT_BU }] }],
    ["GET", /roles\?\$select=roleid,name,ismanaged&\$filter=_parentroleid_value eq null&\$orderby/, 200, { value: [{ roleid: SALES, name: "Sales Person", ismanaged: false, systemuserroles_association: [{ systemuserid: "u1" }] }, { roleid: MANAGED, name: "Managed Sales", ismanaged: true }, { roleid: ADMIN, name: "System Administrator", ismanaged: true }] }],
    ["GET", /roles\?\$select=roleid,name,ismanaged&\$filter=_parentroleid_value eq null$/, 200, { value: [{ roleid: SALES, name: "Sales Person", ismanaged: false }, { roleid: MANAGED, name: "Managed Sales", ismanaged: true }, { roleid: ADMIN, name: "System Administrator", ismanaged: true }] }],
    ["GET", /roles\?\$select=name&/, 200, { value: [] }],
    ["GET", new RegExp(`RetrieveRolePrivilegesRole\\(RoleId=${SALES}\\)`), 200, { RolePrivileges: [{ PrivilegeId: P(2), Depth: "Basic" }] }],
    ["GET", new RegExp(MANAGED), 200, { RolePrivileges: [] }],
    ["POST", /Microsoft\.Dynamics\.CRM\.(Add|Replace|Remove)Privilege/, 204, undefined]
  ]);
  let s: Awaited<ReturnType<typeof moduleServer>>;
  const writes = () => ms.sent.filter((x) => x.method !== "GET");
  const spec = (levels: Record<string, string>, misc: { privilege: string; level: string }[] = [], name = "Sales Person") => ({ name, action: "Update", mode: "listed", tables: [{ table: "account", levels }], misc });
  before(async () => {
    s = await moduleServer([{ manifest: ROLES_MANIFEST, handlers: ROLES_HANDLERS, runners: { "roles.": ROLES_RUNNER } }], ms);
  });
  after(() => s.close());

  it("lists roles with who holds them, and a role as a spec", async () => {
    const r = await s.call("/api/roles/list?environment=dev", "vic");
    assert.deepEqual(r.json.roles[0], { id: SALES, name: "Sales Person", managed: false, users: 1, teams: 0 });
    const sp = await s.call("/api/roles/spec?environment=dev&from=Sales%20Person", "vic");
    assert.equal(sp.json.tables[0].levels.Read, "User");
    assert.equal(sp.json.tables[0].levels.Write, "None");
  });

  it("plans a change without sending anything, and flags high-risk privileges", async () => {
    const r = await s.call("/api/roles/plan", "vic", { method: "POST", body: { environment: "dev", specs: [spec({ Read: "Business unit" }, [{ privilege: "prvExportToExcel", level: "Organisation" }])] } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const p = r.json.plans[0];
    assert.deepEqual(p.changes.map((c: { privilege: string; from: string; to: string }) => [c.privilege, c.from, c.to]), [["prvReadAccount", "User", "Business unit"], ["prvExportToExcel", "None", "Organisation"]]);
    assert.match(p.highRisk[0], /Export to Excel/);
    assert.equal(writes().length, 0);
  });

  it("never changes System Administrator, and always needs a reason", async () => {
    const prot = await s.call("/api/roles/apply", "con", { method: "POST", body: { environment: "dev", reason: "test", specs: [spec({ Read: "User" }, [], "System Administrator")] } });
    assert.equal(prot.status, 400);
    assert.match(prot.json.error, /must keep full access/);
    const noReason = await s.call("/api/roles/apply", "con", { method: "POST", body: { environment: "dev", specs: [spec({ Write: "User" })] } });
    assert.equal(noReason.status, 400);
    assert.equal((await s.call("/api/roles/apply", "vic", { method: "POST", body: { environment: "dev", reason: "x", specs: [spec({ Write: "User" })] } })).status, 403);
    assert.equal(writes().length, 0);
  });

  it("asks for approval for a high-risk privilege even in DEV", async () => {
    const r = await s.call("/api/roles/apply", "con", { method: "POST", body: { environment: "dev", reason: "Finance needs exports", specs: [spec({}, [{ privilege: "prvExportToExcel", level: "Organisation" }])] } });
    assert.equal(r.json.status, "approval-needed", JSON.stringify(r.json));
    assert.equal(r.json.risk, "high");
    assert.equal(writes().length, 0);
  });

  it("applies in DEV with a snapshot, then gives the record and undoes it", async () => {
    const r = await s.call("/api/roles/apply", "con", { method: "POST", body: { environment: "dev", reason: "Sales need to edit accounts", specs: [spec({ Write: "User" })] } });
    assert.equal(r.json.status, "applied", JSON.stringify(r.json));
    assert.ok(r.json.results.every((x: { ok: boolean }) => x.ok), JSON.stringify(r.json.results));
    const add = writes().at(-1)!;
    assert.match(add.url, new RegExp(`roles\\(${SALES}\\)/Microsoft\\.Dynamics\\.CRM\\.AddPrivilegesRole$`));
    assert.deepEqual(add.body, { Privileges: [{ PrivilegeId: P(3), Depth: "Basic", BusinessUnitId: ROOT_BU }] });
    const snaps = await s.call("/api/roles/snapshots?environment=dev", "vic");
    assert.deepEqual(snaps.json[0].roles[0].before, { [P(2)]: "Basic" });
    const rec = await s.call(`/api/roles/record?environment=dev&snapshot=${snaps.json[0].id}`, "vic");
    assert.equal(rec.status, 200);
    assert.match(rec.json, /"DEV","Sales Person","Changed","prvWriteAccount","account","Write","None","User","con"/);
    assert.match(rec.json, /"Before the change"/);
  });

  it("undoes by putting the role's privileges back as they were", async () => {
    const snaps = await s.call("/api/roles/snapshots?environment=dev", "vic");
    const id = snaps.json[0].id;
    const u = await s.call("/api/roles/undo", "con", { method: "POST", body: { environment: "dev", snapshot: id, reason: "Not needed after all" } });
    assert.equal(u.json.status, "applied", JSON.stringify(u.json));
    const put = writes().at(-1)!;
    assert.match(put.url, /ReplacePrivilegesRole$/);
    assert.deepEqual(put.body, { Privileges: [{ PrivilegeId: P(2), Depth: "Basic", BusinessUnitId: ROOT_BU }] });
    const again = await s.call("/api/roles/undo", "con", { method: "POST", body: { environment: "dev", snapshot: id, reason: "again" } });
    assert.equal(again.status, 409);
  });

  it("needs an approval for any role change in production", async () => {
    const r = await s.call("/api/roles/apply", "con", { method: "POST", body: { environment: "prod", reason: "Sales need to edit accounts", specs: [spec({ Write: "User" })] } });
    assert.equal(r.json.status, "approval-needed");
    assert.equal(r.json.risk, "medium");
  });

  it("requires the exact managed name and runs a change and undo once on approval", async () => {
    const before = writes().length;
    const ask = (name: string) => s.call("/api/roles/apply", "con", { method: "POST", body: {
      environment: "dev", reason: "Emergency fix", specs: [spec({ Write: "User" }, [], "Managed Sales")], allowManaged: [name]
    } });
    const approve = (id: string) => s.call("/api/admin/approvals/decide", "alex", { method: "POST", body: { id, approve: true } });
    assert.equal((await ask("managed sales")).status, 400);
    const r = await ask("Managed Sales");
    assert.equal(r.json.status, "approval-needed", JSON.stringify(r.json));
    assert.equal(r.json.risk, "high");
    assert.equal(writes().length, before);
    const done = await approve(r.json.approval.id);
    assert.equal(done.json.status, "applied", JSON.stringify(done.json));
    assert.equal((await approve(r.json.approval.id)).status, 400);
    assert.equal(writes().length, before + 1);
    const snaps = await s.call("/api/roles/snapshots?environment=dev", "vic");
    const snap = snaps.json.find((x: { reason: string }) => x.reason === "Emergency fix");
    assert.equal(snap.actor, "con");
    const undo = await s.call("/api/roles/undo", "con", { method: "POST", body: { environment: "dev", snapshot: snap.id, reason: "Restore" } });
    assert.equal(undo.json.status, "approval-needed");
    assert.equal(writes().length, before + 1);
    const restored = await approve(undo.json.approval.id);
    assert.equal(restored.json.status, "applied", JSON.stringify(restored.json));
    assert.equal(writes().length, before + 2);
  });

  it("downloads roles as an Excel workbook and imports an edited one as a plan, sending nothing", async () => {
    const before = writes().length;
    const w = await s.call("/api/roles/workbook?environment=dev&roles=Sales%20Person", "vic");
    assert.equal(w.status, 200);
    assert.match(w.headers.get("content-type") ?? "", /spreadsheetml/);
    const sheets = readXlsx(w.bytes);
    assert.deepEqual(sheets.map((x) => x.name), ["Instructions", "Roles", "Sales Person"]);
    const role = sheets[2]!.rows;
    const acc = role.findIndex((r) => r[1] === "account");
    assert.equal(role[acc]![4], "User", "Read is at user level");
    // Edit it as a person would in Excel: raise Read, then send it back.
    const edited = sheets.map((sh) => ({ name: sh.name, rows: sh.rows.map((r, i) => (sh.name === "Sales Person" && i === acc ? r.map((v, c) => (c === 4 ? "Organisation" : v)) : r)) }));
    const back = buildXlsx(edited, { title: "edited" });
    const r = await s.call("/api/roles/import?environment=dev", "vic", { method: "POST", body: back });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual(r.json.problems, []);
    assert.deepEqual(r.json.plans[0].changes.map((c: { privilege: string; to: string }) => [c.privilege, c.to]), [["prvReadAccount", "Organisation"]]);
    assert.equal(writes().length, before);
  });

  it("names problems in an imported workbook, and refuses a file that isn't one", async () => {
    const bad = buildXlsx([{ name: "Roles", rows: [["Role", "Description", "Action", "Mode", "Sheet"], ["Sales Person", "", "Sometimes", "", "Missing"]] }], { title: "bad" });
    const r = await s.call("/api/roles/import?environment=dev", "vic", { method: "POST", body: bad });
    assert.equal(r.status, 200);
    assert.ok(r.json.problems.some((p: { message: string }) => /Update, Create or Leave/.test(p.message)));
    assert.ok(r.json.problems.some((p: { message: string }) => /no sheet called "Missing"/.test(p.message)));
    const junk = await s.call("/api/roles/import?environment=dev", "vic", { method: "POST", body: Buffer.from("not a workbook") });
    assert.equal(junk.status, 400);
    assert.match(junk.json.error, /couldn't be read/);
    assert.equal((await s.call("/api/roles/import?environment=dev", "vic", { method: "POST", body: { specs: [] } })).status, 400);
  });
});

describe("zip reading limits", () => {
  it("round-trips stored files and stops a file that unpacks too large", () => {
    const z = zipStore([["a.txt", "hello"]]);
    assert.equal(zipFiles(z, () => true)[0]!.data.toString(), "hello");
    // A deflated entry that unpacks past the per-file limit.
    const big = deflateRawSync(Buffer.alloc(ZIP_LIMITS.file + 10));
    const stored = zipStore([["x.xml", big]]);
    // Mark it as deflated (method 8) in both headers.
    stored.writeUInt16LE(8, 8);
    const cen = stored.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    stored.writeUInt16LE(8, cen + 10);
    assert.throws(() => zipFiles(stored, () => true), /unpacks to more than/);
  });
});
