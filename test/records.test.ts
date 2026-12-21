/** Linked records: one account or contact and every record linked to it, read with GET only. */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { RECORDS_HANDLERS, RECORDS_MANIFEST, recordUrl } from "../modules/dataverse/records/index.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

const A = "aaaaaaaa-0000-4000-8000-000000000001";
const C1 = "cccccccc-0000-4000-8000-000000000001";
const C2 = "cccccccc-0000-4000-8000-000000000002";
const O1 = "dddddddd-0000-4000-8000-000000000001";
const L1 = "eeeeeeee-0000-4000-8000-000000000001";
const E1 = "ffffffff-0000-4000-8000-000000000001";
const FV = "@OData.Community.Display.V1.FormattedValue";
const lab = (l: string) => ({ UserLocalizedLabel: { Label: l } });

describe("linked records", () => {
  const ms = fakeMicrosoft([
    ["GET", /EntityDefinitions\?\$select=LogicalName,EntitySetName,PrimaryIdAttribute/, 200, { value: [
      { LogicalName: "account", EntitySetName: "accounts", PrimaryIdAttribute: "accountid", PrimaryNameAttribute: "name", DisplayName: lab("Account") },
      { LogicalName: "contact", EntitySetName: "contacts", PrimaryIdAttribute: "contactid", PrimaryNameAttribute: "fullname", DisplayName: lab("Contact") },
      { LogicalName: "opportunity", EntitySetName: "opportunities", PrimaryIdAttribute: "opportunityid", PrimaryNameAttribute: "name", DisplayName: lab("Opportunity") },
      { LogicalName: "incident", EntitySetName: "incidents", PrimaryIdAttribute: "incidentid", PrimaryNameAttribute: "title", DisplayName: lab("Case") },
      { LogicalName: "ex_secret", EntitySetName: "ex_secrets", PrimaryIdAttribute: "ex_secretid", PrimaryNameAttribute: "ex_name", DisplayName: lab("Secret") },
      { LogicalName: "activitypointer", EntitySetName: "activitypointers", PrimaryIdAttribute: "activityid", PrimaryNameAttribute: "subject", DisplayName: lab("Activity"), IsActivity: true },
      { LogicalName: "email", EntitySetName: "emails", PrimaryIdAttribute: "activityid", PrimaryNameAttribute: "subject", DisplayName: lab("Email"), IsActivity: true },
      { LogicalName: "list", EntitySetName: "lists", PrimaryIdAttribute: "listid", PrimaryNameAttribute: "listname", DisplayName: lab("Marketing list") },
      { LogicalName: "asyncoperation", EntitySetName: "asyncoperations", PrimaryIdAttribute: "asyncoperationid", DisplayName: lab("System job") }
    ] }],
    ["GET", /accounts\(aaaaaaaa-0000-4000-8000-000000000001\)$/, 200, {
      accountid: A, name: "Example Manufacturing Ltd", [`statecode${FV}`]: "Active", createdon: "2025-01-02T00:00:00Z", modifiedon: "2026-12-01T00:00:00Z",
      _ownerid_value: "u1", [`_ownerid_value${FV}`]: "Sam Example", "_ownerid_value@Microsoft.Dynamics.CRM.lookuplogicalname": "systemuser",
      _owninguser_value: "u1", _primarycontactid_value: C1, [`_primarycontactid_value${FV}`]: "Sam Example", "_primarycontactid_value@Microsoft.Dynamics.CRM.lookuplogicalname": "contact",
      _parentaccountid_value: null
    }],
    ["GET", /accounts\(aaaaaaaa-0000-4000-8000-000000000002\)$/, 404, { error: { message: "account With Id = x Does Not Exist" } }],
    ["GET", /LookupAttributeMetadata/, 200, { value: [{ LogicalName: "primarycontactid", DisplayName: lab("Primary contact") }, { LogicalName: "ownerid", DisplayName: lab("Owner") }] }],
    ["GET", /EntityDefinitions\(LogicalName='account'\)\/OneToManyRelationships/, 200, { value: [
      { SchemaName: "contact_customer_accounts", ReferencingEntity: "contact", ReferencingAttribute: "parentcustomerid" },
      { SchemaName: "opportunity_customer_accounts", ReferencingEntity: "opportunity", ReferencingAttribute: "customerid" },
      { SchemaName: "incident_customer_accounts", ReferencingEntity: "incident", ReferencingAttribute: "customerid" },
      { SchemaName: "ex_account_secret", ReferencingEntity: "ex_secret", ReferencingAttribute: "ex_accountid" },
      { SchemaName: "Account_ActivityPointers", ReferencingEntity: "activitypointer", ReferencingAttribute: "regardingobjectid" },
      { SchemaName: "Account_Emails", ReferencingEntity: "email", ReferencingAttribute: "regardingobjectid" },
      { SchemaName: "Account_AsyncOperations", ReferencingEntity: "asyncoperation", ReferencingAttribute: "regardingobjectid" }
    ] }],
    ["GET", /ManyToManyRelationships/, 200, { value: [{ SchemaName: "listaccount_association", Entity1LogicalName: "list", Entity2LogicalName: "account", Entity1NavigationPropertyName: "listaccount_association", Entity2NavigationPropertyName: "listaccount_association" }] }],
    ["GET", /contacts\?\$filter=_parentcustomerid_value/, 200, { "@odata.count": 2, value: [
      { contactid: C1, fullname: "Sam Example", [`statecode${FV}`]: "Active", modifiedon: "2026-11-01T00:00:00Z" },
      { contactid: C2, fullname: "Alex Sample", [`statecode${FV}`]: "Inactive", modifiedon: "2026-10-01T00:00:00Z" }] }],
    ["GET", /opportunities\?\$filter=.*statecode/, 400, { error: { message: "Could not find a property named 'statecode'" } }],
    ["GET", /opportunities\?\$filter=/, 200, { "@odata.count": 5000, value: [{ opportunityid: O1, name: "Big order" }] }],
    ["GET", /incidents\?\$filter=/, 200, { "@odata.count": 0, value: [] }],
    ["GET", /ex_secrets\?/, 403, { error: { message: "Principal user is missing prvReadex_secret privilege" } }],
    ["GET", /activitypointers\?\$filter=_regardingobjectid_value/, 200, { "@odata.count": 1, value: [{ activityid: E1, subject: "Quote sent", activitytypecode: "email", [`activitytypecode${FV}`]: "Email" }] }],
    ["GET", /activityparties\?/, 200, { "@odata.count": 1, value: [{ [`participationtypemask${FV}`]: "To Recipient", activityid_activitypointer: { activityid: E1, subject: "Quote sent", activitytypecode: "email", [`activitytypecode${FV}`]: "Email" } }] }],
    ["GET", /accounts\(aaaaaaaa-0000-4000-8000-000000000001\)\/listaccount_association/, 200, { value: [{ listid: L1, listname: "Spring event" }] }],
    ["GET", /accounts\?\$select=.*contains\(name,'Example'\)/, 200, { value: [{ accountid: A, name: "Example Manufacturing Ltd", emailaddress1: "info@example.com", [`statecode${FV}`]: "Active" }] }],
    ["GET", /accounts\(aaaaaaaa-0000-4000-8000-000000000001\)\?\$select=/, 200, { accountid: A, name: "Example Manufacturing Ltd" }]
  ]);
  let s: Awaited<ReturnType<typeof moduleServer>>;
  before(async () => { s = await moduleServer([{ manifest: RECORDS_MANIFEST, handlers: RECORDS_HANDLERS }], ms); });
  after(() => s.close());
  const linked = (id = A, extra = "") => s.call(`/api/records/linked?environment=dev&table=account&id=${id}${extra}`, "vic");

  it("finds accounts by name, or the one a GUID or record link names, and refuses other tables", async () => {
    const byName = await s.call("/api/records/find?environment=dev&table=account&q=Example", "vic");
    assert.equal(byName.status, 200, JSON.stringify(byName.json));
    assert.deepEqual(byName.json.results.map((r: { id: string }) => r.id), [A]);
    const link = `https://example.crm11.dynamics.com/main.aspx?etn=account&id=${A}&pagetype=entityrecord`;
    const byLink = await s.call(`/api/records/find?environment=dev&table=account&q=${encodeURIComponent(link)}`, "vic");
    assert.equal(byLink.json.results[0].name, "Example Manufacturing Ltd");
    assert.equal((await s.call("/api/records/find?environment=dev&table=lead&q=Example", "vic")).status, 400);
    assert.equal((await s.call("/api/records/find?environment=dev&table=account&q=x", "vic")).status, 400);
  });

  it("lists what the record points at and what points at it, with counts", async () => {
    const r = await linked();
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.record.name, "Example Manufacturing Ltd");
    assert.equal(r.json.record.owner, "Sam Example");
    assert.deepEqual(r.json.pointsTo.map((p: { label: string; table: string }) => [p.label, p.table]), [["Owner", "systemuser"], ["Primary contact", "contact"]], "owner copies and empty lookups are left out");
    const here = r.json.linkedHere as { table: string; count: number; atLeast: boolean; records: { name: string; state?: string }[]; error?: string }[];
    assert.deepEqual(here.map((l) => l.table), ["opportunity", "contact", "ex_secret"], "sorted by count; errors kept; empty ones apart");
    assert.deepEqual([here[0]!.count, here[0]!.atLeast, here[0]!.records[0]!.name], [5000, true, "Big order"], "read again without state when the table has none");
    assert.deepEqual(here[1]!.records.map((x) => [x.name, x.state]), [["Sam Example", "Active"], ["Alex Sample", "Inactive"]]);
    assert.match(here[2]!.error!, /^Couldn't read: .*privilege/);
    assert.deepEqual(r.json.empty.map((e: { table: string }) => e.table), ["incident"]);
    assert.ok(!JSON.stringify(r.json).includes("asyncoperation"), "system tables are ignored");
    assert.ok(!here.some((l) => l.table === "email"), "activities come once, through the activity table");
    assert.deepEqual(r.json.activities.map((a: { display: string; count: number }) => [a.display, a.count]), [["Activities regarding it", 1], ["Activities it takes part in", 1]]);
    assert.equal(r.json.activities[1].records[0].name, "Email (To Recipient): Quote sent");
    assert.deepEqual(r.json.manyToMany.map((l: { display: string; records: { name: string }[] }) => [l.display, l.records[0]!.name]), [["Marketing list", "Spring event"]]);
    assert.ok(r.json.linkedHere[1].records[0].url.endsWith(`/main.aspx?etn=contact&id=${C1}&pagetype=entityrecord`));
    assert.equal(recordUrl("https://example.crm11.dynamics.com/", "contact", C1), `https://example.crm11.dynamics.com/main.aspx?etn=contact&id=${C1}&pagetype=entityrecord`);
    assert.ok(ms.sent.every((x) => x.method === "GET"), "reads only");
  });

  it("downloads Excel, and answers 404 for a missing record and 400 for a bad id", async () => {
    const x = await linked(A, "&format=xlsx");
    assert.equal(x.status, 200);
    assert.ok(x.bytes.length > 1000);
    assert.equal((await linked("aaaaaaaa-0000-4000-8000-000000000002")).status, 404);
    assert.equal((await linked("not-an-id")).status, 400);
    assert.equal((await s.call(`/api/records/linked?environment=dev&table=opportunity&id=${A}`, "vic")).status, 400);
  });
});
