/**
 * Audit explorer: a record's history from a pasted link (before, after and now), a person's and
 * everyone's activity across environments, bulk jobs and Excel downloads. Everything is GET only.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { AUDITEXPLORER_HANDLERS, AUDITEXPLORER_MANIFEST, parseRecordLink, toEntry } from "../modules/dataverse/auditexplorer/index.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

const ACC = "aaaaaaaa-0000-0000-0000-000000000001";
const SAM = "dddddddd-0000-0000-0000-000000000001";
const audit = (id: string, at: string, action: number, changes: [string, string, string][]) => ({
  auditid: id, createdon: at, action, "action@OData.Community.Display.V1.FormattedValue": action === 1 ? "Create" : "Update", objecttypecode: "account",
  _objectid_value: ACC, "_objectid_value@OData.Community.Display.V1.FormattedValue": "Example Manufacturing", _userid_value: SAM, "_userid_value@OData.Community.Display.V1.FormattedValue": "Sam Example",
  changedata: JSON.stringify({ changedAttributes: changes.map(([logicalName, oldValue, newValue]) => ({ logicalName, oldValue, newValue })) })
});

describe("audit explorer", () => {
  const ms = fakeMicrosoft([
    ["GET", /audits\?.*_objectid_value eq/, 200, { value: [audit("a2", "2026-12-10T10:00:00Z", 2, [["telephone1", "01234 567890", "01234 000000"], ["name", "Example Manufacturing", "Example Manufacturing Ltd"]]), audit("a1", "2026-12-01T09:00:00Z", 1, [])] }],
    ["GET", /EntityDefinitions\(LogicalName='account'\)/, 200, { EntitySetName: "accounts", PrimaryNameAttribute: "name" }],
    ["GET", /EntityDefinitions\?.*EntitySetName eq 'accounts'/, 200, { value: [{ LogicalName: "account" }] }],
    ["GET", /accounts\(/, 200, { name: "Example Manufacturing Ltd", telephone1: "01234 111111" }],
    ["GET", /systemusers\?.*contains/, 200, { value: [{ systemuserid: SAM, fullname: "Sam Example", domainname: "sam@example.com", isdisabled: false }] }],
    ["GET", /systemusers\?.*domainname eq/, 200, { value: [{ systemuserid: SAM, fullname: "Sam Example", domainname: "sam@example.com", isdisabled: false }] }],
    ["GET", /audits\?/, 200, { value: [audit("a2", "2026-12-10T10:00:00Z", 2, [["telephone1", "01234 567890", "01234 000000"]]), { ...audit("a3", "2026-12-09T08:00:00Z", 64, []), "action@OData.Community.Display.V1.FormattedValue": "User Access via Web" }] }],
    ["GET", /bulkdeleteoperations/, 200, { value: [{ name: "Delete old leads", successcount: 120, failurecount: 0, isrecurring: true, createdon: "2026-12-08T02:00:00Z", _createdby_value: SAM }] }],
    ["GET", /./, 200, { value: [] }]
  ] as any);
  let s: Awaited<ReturnType<typeof moduleServer>>;
  before(async () => {
    s = await moduleServer([{ manifest: AUDITEXPLORER_MANIFEST, handlers: AUDITEXPLORER_HANDLERS }], ms);
  });
  after(() => s.close());

  it("reads record links in their usual shapes", () => {
    assert.deepEqual(parseRecordLink(`https://acme.crm11.dynamics.com/main.aspx?appid=1&pagetype=entityrecord&etn=account&id=%7B${ACC.toUpperCase()}%7D`), { table: "account", id: ACC, host: "acme.crm11.dynamics.com" });
    assert.deepEqual(parseRecordLink(`https://acme.crm11.dynamics.com/main.aspx#etn=account&id=${ACC}`), { table: "account", id: ACC, host: "acme.crm11.dynamics.com" });
    assert.deepEqual(parseRecordLink(`https://acme.crm11.dynamics.com/api/data/v9.2/accounts(${ACC})`), { table: "set:accounts", id: ACC, host: "acme.crm11.dynamics.com" });
    assert.deepEqual(parseRecordLink(`account:${ACC}`), { table: "account", id: ACC });
    assert.equal(parseRecordLink("http://acme.crm11.dynamics.com/main.aspx?etn=account&id=" + ACC), undefined);
    assert.equal(parseRecordLink("account:not-a-guid"), undefined);
    assert.equal(toEntry({ auditid: "x", createdon: "2026-01-01", action: 3 }).category, "deleted");
  });

  it("shows a record's history with before, after and now, picking the environment from the link", async () => {
    const r = await s.call(`/api/auditexplorer/record?link=${encodeURIComponent(`https://acme.crm11.dynamics.com/main.aspx?etn=account&id=${ACC}`)}`, "vic");
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.environment.id, "prod");
    assert.equal(r.json.name, "Example Manufacturing Ltd");
    assert.equal(r.json.entries.length, 2);
    assert.deepEqual(r.json.entries[0].changes[0], { column: "telephone1", old: "01234 567890", new: "01234 000000" });
    assert.equal(r.json.now.telephone1, "01234 111111");
    assert.equal(r.json.deleted, false);
    const api = await s.call(`/api/auditexplorer/record?environment=dev&link=${encodeURIComponent(`https://acme-dev.crm11.dynamics.com/api/data/v9.2/accounts(${ACC})`)}`, "vic");
    assert.equal(api.json.table, "account");
    assert.equal((await s.call(`/api/auditexplorer/record?link=${encodeURIComponent(`https://other.crm4.dynamics.com/main.aspx?etn=account&id=${ACC}`)}`, "vic")).status, 400);
    assert.equal((await s.call(`/api/auditexplorer/record?link=nonsense`, "vic")).status, 400);
    const x = await s.call(`/api/auditexplorer/record?environment=dev&link=${encodeURIComponent(`account:${ACC}`)}&format=xlsx`, "vic");
    assert.equal(x.bytes.subarray(0, 2).toString(), "PK");
  });

  it("finds people and shows their activity and bulk jobs in the chosen environments", async () => {
    const p = (await s.call("/api/auditexplorer/people?q=sam", "vic")).json;
    assert.deepEqual(p.people.map((x: { login: string; environments: string[] }) => [x.login, x.environments.sort()]), [["sam@example.com", ["dev", "prod"]]]);
    assert.equal(p.people[0].id, undefined);
    const a = (await s.call("/api/auditexplorer/activity?login=sam@example.com&since=30d&environments=dev", "vic")).json;
    assert.deepEqual(Object.keys(a.results), ["dev"]);
    assert.deepEqual(a.environments.map((e: { id: string }) => e.id), ["dev"]);
    assert.equal(a.results.dev.counts.updated, 1);
    assert.equal(a.results.dev.counts.signin, 1);
    const all = (await s.call("/api/auditexplorer/activity?everyone=1&since=2026-12-01..2026-12-15", "vic")).json;
    assert.equal(all.results.prod.entries[0].by, "Sam Example");
    assert.equal((await s.call("/api/auditexplorer/activity?since=7d", "vic")).status, 400);
    assert.equal((await s.call("/api/auditexplorer/activity?everyone=1&since=soon", "vic")).status, 400);
    assert.equal((await s.call("/api/auditexplorer/activity?everyone=1&table=bad%20name", "vic")).status, 400);
    const x = await s.call("/api/auditexplorer/activity?login=sam@example.com&since=7d&format=xlsx", "vic");
    assert.equal(x.bytes.subarray(0, 2).toString(), "PK");
    const j = (await s.call("/api/auditexplorer/jobs?login=sam@example.com&since=30d", "vic")).json;
    assert.equal(j.results.dev[0].byThisPerson, true);
    assert.equal(j.results.dev[0].deleted, 120);
    assert.equal(ms.sent.filter((x) => x.method !== "GET").length, 0);
  });
});
