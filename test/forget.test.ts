/** Right to be forgotten: preview without personal data, anonymise through the change route, audit without personal data. */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { FORGET_HANDLERS, FORGET_MANIFEST, FORGET_RUNNER, fakeValue, fieldKind } from "../modules/dataverse/forget/index.js";
import { fakeMicrosoft, moduleServer, type FakeRoute } from "./modulekit.js";

const C1 = "11111111-0000-0000-0000-00000000000c";
const K1 = "22222222-0000-0000-0000-000000000001";
const K2 = "22222222-0000-0000-0000-000000000002";
const N1 = "33333333-0000-0000-0000-000000000001";
const EMAIL = "sam@example.com";

const meta = (table: string, set: string, pk: string): FakeRoute => ["GET", new RegExp(`EntityDefinitions\\(LogicalName='${table}'\\)\\?`), 200, { LogicalName: table, EntitySetName: set, PrimaryIdAttribute: pk, DisplayName: { UserLocalizedLabel: { Label: table } } }];

describe("right to be forgotten", () => {
  const ms = fakeMicrosoft([
    meta("contact", "contacts", "contactid"),
    meta("incident", "incidents", "incidentid"),
    meta("annotation", "annotations", "annotationid"),
    ["GET", /contacts\?.*emailaddress1 eq/, 200, { value: [{ contactid: C1, firstname: "Sam", lastname: "Example", emailaddress1: EMAIL, telephone1: "01234 567890" }] }],
    ["GET", /incidents\?.*_customerid_value eq/, 200, { value: [{ incidentid: K1, description: "Sam rang about the order" }, { incidentid: K2, description: "" }] }],
    ["GET", /annotations\?.*_objectid_value eq/, 200, { value: [{ annotationid: N1, notetext: "Call Sam on 01234 567890", subject: "Anon 123456" }] }],
    ["GET", /contacts\?\$select=contactid.*\$orderby/, 200, { value: [{ contactid: C1, firstname: "Sam", emailaddress1: EMAIL }, { contactid: "11111111-0000-0000-0000-00000000000d", firstname: "Anon abcdef", emailaddress1: "anon-1@example.invalid" }] }],
    ["GET", /EntityDefinitions\(LogicalName='contact'\)\/Attributes\?/, 200, { value: [
      { LogicalName: "firstname", AttributeType: "String", IsValidForUpdate: true }, { LogicalName: "emailaddress1", AttributeType: "String", IsValidForUpdate: true },
      { LogicalName: "fullname", AttributeType: "String", IsValidForUpdate: false }, { LogicalName: "parentcustomerid", AttributeType: "Customer", IsValidForUpdate: true },
      { LogicalName: "birthdate", AttributeType: "DateTime", IsValidForUpdate: true }, { LogicalName: "jobtitle", AttributeType: "String", IsValidForUpdate: true }] }],
    ["GET", /StringAttributeMetadata/, 200, { value: [{ LogicalName: "firstname", MaxLength: 50 }, { LogicalName: "emailaddress1", MaxLength: 100, FormatName: { Value: "Email" } }] }],
    ["GET", /OneToManyRelationships/, 200, { value: [{ SchemaName: "contact_incidents", ReferencingEntity: "incident", ReferencingAttribute: "customerid" }, { SchemaName: "x", ReferencingEntity: "asyncoperation", ReferencingAttribute: "regardingobjectid" }] }],
    ["PATCH", /\/(contacts|incidents|annotations)\(/, 204, undefined]
  ]);
  let s: Awaited<ReturnType<typeof moduleServer>>;
  before(async () => { s = await moduleServer([{ manifest: FORGET_MANIFEST, handlers: FORGET_HANDLERS, runners: { "forget.": FORGET_RUNNER } }], ms); });
  after(() => s.close());

  const person = (environment: string, extra: Record<string, unknown> = {}) => ({
    mode: "person", environment, seed: "seed-one-123", parent: { table: "contact", email: EMAIL },
    tables: [
      { key: "p", table: "contact", fields: [{ name: "firstname", kind: "name", max: 50 }, { name: "lastname", kind: "name" }, { name: "emailaddress1", kind: "email" }, { name: "telephone1", kind: "phone" }] },
      { key: "cases", table: "incident", parentKey: "p", lookup: "customerid", fields: [{ name: "description", kind: "memo" }] },
      { key: "notes", table: "annotation", parentKey: "cases", lookup: "objectid", fields: [{ name: "notetext", kind: "memo" }, { name: "subject", kind: "text" }] }
    ],
    ...extra
  });

  it("makes the same values from the same seed, different from another, fitting the column", () => {
    const a = fakeValue("seed-one-123", "contact", C1, "emailaddress1", "email");
    assert.equal(a, fakeValue("seed-one-123", "contact", C1.toUpperCase(), "emailaddress1", "email"));
    assert.notEqual(a, fakeValue("seed-two-456", "contact", C1, "emailaddress1", "email"));
    assert.match(a!, /^anon-[0-9a-f]{8}@example\.invalid$/);
    assert.match(fakeValue("s", "contact", C1, "telephone1", "phone")!, /^\+00 0000 \d{6}$/);
    assert.equal(fakeValue("s", "contact", C1, "firstname", "name", 4)!.length, 4);
    assert.equal(fakeValue("s", "x", C1, "d", "memo"), "");
    assert.equal(fakeValue("s", "x", C1, "d", "number"), null);
    assert.equal(fieldKind({ LogicalName: "mobilephone", AttributeType: "String" }), "phone");
    assert.equal(fieldKind({ LogicalName: "parentcustomerid", AttributeType: "Customer" }), undefined);
  });

  it("lists columns with suggestions and related tables, reading only", async () => {
    const f = await s.call("/api/forget/fields?environment=dev&table=contact", "vic");
    assert.equal(f.status, 200, JSON.stringify(f.json));
    const names = f.json.fields.map((x: { name: string }) => x.name);
    assert.ok(names.includes("emailaddress1") && !names.includes("fullname") && !names.includes("parentcustomerid"));
    const email = f.json.fields.find((x: { name: string }) => x.name === "emailaddress1");
    assert.deepEqual([email.kind, email.max, email.suggested], ["email", 100, true]);
    assert.equal(f.json.fields.find((x: { name: string }) => x.name === "jobtitle").suggested, false);
    const r = await s.call("/api/forget/related?environment=dev&table=contact", "vic");
    assert.deepEqual(r.json.related, [{ relationship: "contact_incidents", table: "incident", lookup: "customerid" }]);
    assert.equal(ms.sent.filter((x) => x.method !== "GET").length, 0);
  });

  it("previews one person and their related records without sending back personal data", async () => {
    const r = await s.call("/api/forget/preview", "vic", { method: "POST", body: person("dev") });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual(r.json.tables.map((t: { records: number }) => t.records), [1, 1, 1]);
    assert.equal(r.json.tables[1].alreadyDone, 1, "the empty case description is skipped");
    assert.deepEqual(r.json.tables[2].sample[0].after, { notetext: "" }, "subject already looks anonymised");
    const text = JSON.stringify(r.json);
    for (const pii of [EMAIL, "Sam", "Example", "01234", "the order"]) assert.ok(!text.includes(pii), `${pii} leaked into the preview`);
    assert.equal(ms.sent.filter((x) => x.method !== "GET").length, 0);
  });

  it("anonymises in a test environment through the change route, auditing column names only", async () => {
    assert.equal((await s.call("/api/forget/run", "vic", { method: "POST", body: { ...person("dev"), reason: "Erasure request 42" } })).status, 403);
    assert.equal((await s.call("/api/forget/run", "con", { method: "POST", body: person("dev") })).status, 400, "a reason is always needed");
    const r = await s.call("/api/forget/run", "con", { method: "POST", body: { ...person("dev"), reason: "Erasure request 42" } });
    assert.equal(r.json.status, "applied", JSON.stringify(r.json));
    const patches = ms.sent.filter((x) => x.method === "PATCH");
    assert.equal(patches.length, 3);
    const contact = patches.find((p) => p.url.includes("/contacts("))!.body as Record<string, string>;
    assert.match(contact.emailaddress1!, /@example\.invalid$/);
    assert.match(contact.firstname!, /^Anon /);
    assert.equal(contact.lastname, fakeValue("seed-one-123", "contact", C1, "lastname", "name"));
    const audit = await s.call(`/api/admin/audit?month=${new Date().toISOString().slice(0, 7).replace("-", "")}`, "alex");
    const all = (Array.isArray(audit.json) ? audit.json : audit.json.entries) as { what: string; detail?: { item?: string } }[];
    const entries = all.filter((e) => e.what === "change.forget.anonymise" && e.detail?.item);
    assert.equal(entries.length, 3);
    const text = JSON.stringify(entries);
    for (const pii of [EMAIL, "Sam", "01234", "the order"]) assert.ok(!text.includes(pii), `${pii} leaked into the audit`);
    assert.ok(text.includes("emailaddress1"));
  });

  it("in production needs the name typed, then waits for approval holding no personal data", async () => {
    const before = ms.sent.filter((x) => x.method === "PATCH").length;
    assert.equal((await s.call("/api/forget/run", "con", { method: "POST", body: { ...person("prod"), reason: "Erasure request 43" } })).status, 400);
    const r = await s.call("/api/forget/run", "con", { method: "POST", body: { ...person("prod"), reason: "Erasure request 43", confirm: "PROD" } });
    assert.equal(r.json.status, "approval-needed", JSON.stringify(r.json));
    assert.equal(ms.sent.filter((x) => x.method === "PATCH").length, before, "nothing written before approval");
    const text = JSON.stringify(r.json);
    for (const pii of [EMAIL, "Sam", "01234"]) assert.ok(!text.includes(pii), `${pii} leaked into the approval`);
    const d = await s.call("/api/admin/approvals/decide", "alex", { method: "POST", body: { id: r.json.approval.id, approve: true } });
    assert.equal(d.status, 200, JSON.stringify(d.json));
    assert.equal(ms.sent.filter((x) => x.method === "PATCH").length, before + 3, "applied once on approval");
  });

  it("whole tables skip rows already anonymised; bad input is refused", async () => {
    const r = await s.call("/api/forget/preview", "vic", { method: "POST", body: { mode: "tables", environment: "dev", seed: "seed-one-123", tables: [{ table: "contact", fields: [{ name: "firstname", kind: "name" }, { name: "emailaddress1", kind: "email" }] }] } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual([r.json.tables[0].records, r.json.tables[0].alreadyDone], [1, 1]);
    for (const body of [{ ...person("dev"), seed: "short" }, { ...person("dev"), mode: "x" }, { ...person("dev"), parent: { table: "contact" } }, { mode: "tables", environment: "dev", seed: "seed-one-123", tables: [{ table: "Contact;drop", fields: [{ name: "a", kind: "name" }] }] }])
      assert.equal((await s.call("/api/forget/preview", "vic", { method: "POST", body })).status, 400);
  });
});
