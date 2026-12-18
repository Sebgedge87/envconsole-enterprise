/** Right to be forgotten: preview without personal data, anonymise through the change route, audit without personal data. */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { FORGET_HANDLERS, FORGET_MANIFEST, FORGET_RUNNER, MAX_STARTING, fakeValue, guidOf, fieldKind } from "../modules/dataverse/forget/index.js";
import { fakeMicrosoft, moduleServer, type FakeRoute } from "./modulekit.js";

const C1 = "11111111-0000-0000-0000-00000000000c";
const K1 = "22222222-0000-0000-0000-000000000001";
const K2 = "22222222-0000-0000-0000-000000000002";
const N1 = "33333333-0000-0000-0000-000000000001";
const C2 = "11111111-0000-0000-0000-00000000000e";
const EMAIL = "sam@example.com";

const meta = (table: string, set: string, pk: string): FakeRoute => ["GET", new RegExp(`EntityDefinitions\\(LogicalName='${table}'\\)\\?`), 200, { LogicalName: table, EntitySetName: set, PrimaryIdAttribute: pk, DisplayName: { UserLocalizedLabel: { Label: table } } }];

describe("right to be forgotten", () => {
  const ms = fakeMicrosoft([
    meta("contact", "contacts", "contactid"),
    meta("incident", "incidents", "incidentid"),
    meta("annotation", "annotations", "annotationid"),
    ["GET", /contacts\?fetchXml=.*nomatch/, 200, { value: [] }],
    ["GET", /contacts\?fetchXml=/, 200, { value: [{ contactid: C1, firstname: "Sam", emailaddress1: EMAIL }, { contactid: C2, firstname: "Alex", emailaddress1: "alex@example.com" }] }],
    ["GET", /contacts\?.*emailaddress1 eq/, 200, { value: [{ contactid: C1, firstname: "Sam", lastname: "Example", emailaddress1: EMAIL, telephone1: "01234 567890" }] }],
    ["GET", /incidents\?.*_customerid_value/, 200, { value: [{ incidentid: K1, description: "Sam rang about the order" }, { incidentid: K2, description: "" }] }],
    ["GET", /annotations\?.*_objectid_value/, 200, { value: [{ annotationid: N1, notetext: "Call Sam on 01234 567890", subject: "Anon 123456" }] }],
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

  it("makes realistic or blank values from the same seed, fitting the column", () => {
    const a = fakeValue("seed-one-123", "contact", C1, "emailaddress1", "email", undefined, "realistic");
    assert.equal(a, fakeValue("seed-one-123", "contact", C1, "emailaddress1", "email", undefined, "realistic"));
    assert.match(a!, /^[a-z]+\.[a-z]+\.[0-9a-f]{4}@example\.invalid$/);
    assert.match(fakeValue("seed-one-123", "contact", C1, "telephone1", "phone", undefined, "realistic")!, /^\+44 7700 900\d{3}$/);
    const first = fakeValue("seed-one-123", "contact", C1, "firstname", "name", undefined, "realistic")!;
    assert.ok(a!.startsWith(first.toLowerCase() + "."), "the email uses the same made-up first name");
    assert.equal(fakeValue("seed-one-123", "contact", C1, "firstname", "name", 3, "realistic")!.length <= 3, true);
    assert.equal(fakeValue("seed-one-123", "contact", C1, "address1_postalcode", "text", undefined, "realistic"), "ZZ99 9ZZ");
    assert.equal(fakeValue("seed-one-123", "contact", C1, "firstname", "name", undefined, "blank"), null);
  });

  it("shows examples for a seed and style without reading Microsoft", async () => {
    const before = ms.sent.length;
    const a = await s.call("/api/forget/examples?seed=seed-one-123&style=marked", "vic");
    const b = await s.call("/api/forget/examples?seed=seed-one-123&style=marked", "vic");
    const c = await s.call("/api/forget/examples?seed=seed-one-123&style=realistic", "vic");
    assert.equal(a.status, 200, JSON.stringify(a.json));
    assert.deepEqual(a.json, b.json);
    assert.notDeepEqual(a.json, c.json);
    assert.ok(a.json.examples.some((x: { column: string }) => x.column === "emailaddress1"));
    assert.equal(ms.sent.length, before);
    assert.equal((await s.call("/api/forget/examples?seed=short", "vic")).status, 400);
    assert.equal((await s.call("/api/forget/examples?seed=seed-one-123&style=loud", "vic")).status, 400);
  });

  it("finds the starting records with FetchXML, keeping only its filters, and reads related records in one batch", async () => {
    const fetchXml = '<fetch><entity name="contact"><attribute name="fullname"/><order attribute="lastname"/><filter><condition attribute="statecode" operator="eq" value="1"/></filter></entity></fetch>';
    const body = { ...person("dev"), parent: { table: "contact", fetchXml } };
    const mark = ms.sent.length;
    const r = await s.call("/api/forget/preview", "vic", { method: "POST", body });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.starting, 2);
    const asked = ms.sent.slice(mark).map((x) => decodeURIComponent(x.url));
    const q = asked.find((u) => u.includes("contacts?fetchXml="))!;
    assert.ok(q.includes('<condition attribute="statecode" operator="eq" value="1"/>'));
    assert.ok(!q.includes("fullname") && !q.includes("<order"), q);
    assert.ok(q.includes(`count="${MAX_STARTING + 1}"`));
    const cases = asked.filter((u) => u.includes("incidents?"));
    assert.equal(cases.length, 1);
    assert.ok(cases[0]!.includes(`In(PropertyName='_customerid_value',PropertyValues=['${C1}','${C2}'])`), cases[0]);
    assert.equal(JSON.stringify(r.json).includes(EMAIL), false);
    const other = { ...body, parent: { table: "contact", fetchXml: '<fetch><entity name="account"></entity></fetch>' } };
    assert.equal((await s.call("/api/forget/preview", "vic", { method: "POST", body: other })).status, 400);
    const cdata = { ...body, parent: { table: "contact", fetchXml: '<fetch><entity name="contact"><![CDATA[x]]></entity></fetch>' } };
    assert.equal((await s.call("/api/forget/preview", "vic", { method: "POST", body: cdata })).status, 400);
    const none = { ...body, parent: { table: "contact", fetchXml: '<fetch><entity name="contact"><filter><condition attribute="lastname" operator="eq" value="nomatch"/></filter></entity></fetch>' } };
    assert.equal((await s.call("/api/forget/preview", "vic", { method: "POST", body: none })).status, 404);
  });

  it("anonymises with realistic values and remembers the seed", async () => {
    const mark = ms.sent.length;
    const r = await s.call("/api/forget/run", "con", { method: "POST", body: { ...person("dev"), seed: "seed-real-789", style: "realistic", reason: "Erasure request 44" } });
    assert.equal(r.json.status, "applied", JSON.stringify(r.json));
    const contact = ms.sent.slice(mark).find((x) => x.method === "PATCH" && x.url.includes("/contacts("))!.body as Record<string, string>;
    assert.match(contact.emailaddress1!, /^[a-z]+\.[a-z]+\.[0-9a-f]{4}@example\.invalid$/);
    assert.match(contact.telephone1!, /^\+44 7700 900\d{3}$/);
    const seeds = (await s.call("/api/forget/seeds", "vic")).json.seeds;
    assert.deepEqual([seeds[0].seed, seeds[0].style, seeds[0].environment, seeds[0].records], ["seed-real-789", "realistic", "DEV", 3]);
    assert.equal((await s.call("/api/forget/preview", "vic", { method: "POST", body: { ...person("dev"), style: "loud" } })).status, 400);
  });

  it("takes a record GUID bare, in braces or inside a record link", () => {
    assert.equal(guidOf(C1.toUpperCase()), C1);
    assert.equal(guidOf(`{${C1}}`), C1);
    assert.equal(guidOf(`https://org.crm.dynamics.com/main.aspx?appid=${C2}&pagetype=entityrecord&etn=contact&id=${C1}`), C1);
    assert.equal(guidOf(`https://org.crm.dynamics.com/api/data/v9.2/contacts(${C1})`), C1);
  });
});

describe("right to be forgotten on audited tables", () => {
  const ms = fakeMicrosoft([
    ["GET", /EntityDefinitions\(LogicalName='contact'\)\?/, 200, { LogicalName: "contact", EntitySetName: "contacts", PrimaryIdAttribute: "contactid", DisplayName: { UserLocalizedLabel: { Label: "Contact" } }, IsAuditEnabled: { Value: true } }],
    meta("incident", "incidents", "incidentid"),
    ["GET", /organizations\?\$select=isauditenabled,auditretentionperiodv2/, 200, { value: [{ isauditenabled: true, auditretentionperiodv2: 365 }] }],
    ["GET", /EntityDefinitions\?\$select=.*IsAuditEnabled/, 200, { value: [
      { LogicalName: "contact", EntitySetName: "contacts", DisplayName: { UserLocalizedLabel: { Label: "Contact" } }, IsAuditEnabled: { Value: true } },
      { LogicalName: "incident", EntitySetName: "incidents", DisplayName: { UserLocalizedLabel: { Label: "Case" } }, IsAuditEnabled: { Value: false } }] }],
    ["GET", /contacts\?.*emailaddress1 eq/, 200, { value: [{ contactid: C1, firstname: "Sam", emailaddress1: EMAIL }] }],
    ["GET", /incidents\?.*_customerid_value/, 200, { value: [{ incidentid: K1, description: "Sam rang about the order" }] }],
    ["PATCH", /\/(contacts|incidents)\(/, 204, undefined],
    ["POST", /DeleteRecordChangeHistory$/, 200, { DeletedEntriesCount: 4 }]
  ]);
  let s: Awaited<ReturnType<typeof moduleServer>>;
  before(async () => { s = await moduleServer([{ manifest: FORGET_MANIFEST, handlers: FORGET_HANDLERS, runners: { "forget.": FORGET_RUNNER } }], ms); });
  after(() => s.close());
  const body = (extra: Record<string, unknown> = {}) => ({
    mode: "person", environment: "dev", seed: "seed-one-123", parent: { table: "contact", email: EMAIL },
    tables: [
      { key: "p", table: "contact", fields: [{ name: "firstname", kind: "name" }, { name: "emailaddress1", kind: "email" }] },
      { key: "cases", table: "incident", parentKey: "p", lookup: "customerid", fields: [{ name: "description", kind: "memo" }] }
    ],
    ...extra
  });

  it("says which tables are audited and how long the log is kept", async () => {
    const t = await s.call("/api/forget/tables?environment=dev", "vic");
    assert.deepEqual(t.json.audit, { on: true, retentionDays: 365 });
    assert.deepEqual(t.json.tables.map((x: { table: string; audited: boolean }) => [x.table, x.audited]), [["incident", false], ["contact", true]], "sorted by name: Case, Contact");
    const p = await s.call("/api/forget/preview", "vic", { method: "POST", body: body() });
    assert.deepEqual(p.json.audit, { choice: "delete", on: true, retentionDays: 365, tables: ["contact"], records: 1 });
    assert.equal(ms.sent.filter((x) => x.method !== "GET").length, 0);
  });

  it("deletes the audit history of audited records after anonymising them, auditing counts only", async () => {
    const mark = ms.sent.length;
    const r = await s.call("/api/forget/run", "con", { method: "POST", body: body({ reason: "Erasure request 50" }) });
    assert.equal(r.json.status, "applied", JSON.stringify(r.json));
    const writes = ms.sent.slice(mark).filter((x) => x.method !== "GET");
    assert.deepEqual(writes.map((x) => x.method + " " + x.url.replace(/^.*\/api\/data\/v9\.2\//, "")), [`PATCH contacts(${C1})`, "POST DeleteRecordChangeHistory", `PATCH incidents(${K1})`]);
    assert.deepEqual(writes[1]!.body, { Target: { "@odata.type": "Microsoft.Dynamics.CRM.contact", contactid: C1 } });
    const audit = await s.call(`/api/admin/audit?month=${new Date().toISOString().slice(0, 7).replace("-", "")}`, "alex");
    const all = (Array.isArray(audit.json) ? audit.json : audit.json.entries) as { what: string; detail?: unknown }[];
    const text = JSON.stringify(all.filter((e) => e.what === "change.forget.anonymise"));
    assert.ok(text.includes("auditEntriesDeleted"), text);
    for (const pii of [EMAIL, "Sam", "the order"]) assert.ok(!text.includes(pii), `${pii} leaked into the audit`);
  });

  it("keeps audit history when asked, or deletes it alone for records anonymised before", async () => {
    let mark = ms.sent.length;
    await s.call("/api/forget/run", "con", { method: "POST", body: body({ reason: "Legal hold", auditHistory: "keep" }) });
    assert.equal(ms.sent.slice(mark).filter((x) => x.method === "POST").length, 0);
    mark = ms.sent.length;
    const r = await s.call("/api/forget/run", "con", { method: "POST", body: body({ reason: "Clear history", auditHistory: "only" }) });
    assert.equal(r.json.status, "applied", JSON.stringify(r.json));
    const writes = ms.sent.slice(mark).filter((x) => x.method !== "GET");
    assert.deepEqual(writes.map((x) => x.method), ["POST"], "no columns change, only the audited contact's history goes");
    assert.equal((await s.call("/api/forget/preview", "vic", { method: "POST", body: body({ auditHistory: "wipe" }) })).status, 400);
  });
});
