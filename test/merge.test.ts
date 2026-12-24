/** Merge records: the check reads only; the merge needs a reason and approval and calls Merge once. */
import assert from "node:assert/strict";
import { it } from "node:test";
import { RECORDS_HANDLERS, RECORDS_MANIFEST } from "../modules/dataverse/records/index.js";
import { MERGE_RUNNER, differences, mergeBody } from "../modules/dataverse/records/merge.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

const K = "aaaaaaaa-0000-4000-8000-000000000001", M = "aaaaaaaa-0000-4000-8000-000000000002", OFF = "aaaaaaaa-0000-4000-8000-000000000003";
const F = "@OData.Community.Display.V1.FormattedValue";
const kept = { accountid: K, name: "Northwind Traders", telephone1: "0113 496 0000", websiteurl: null, statecode: 0, [`statecode${F}`]: "Active", modifiedon: "2026-12-01T00:00:00Z", _ownerid_value: "u1", [`_ownerid_value${F}`]: "Alex Example" };
const merged = { accountid: M, name: "Northwind Traders Ltd", telephone1: "0113 496 0001", websiteurl: "https://northwind.example.com", numberofemployees: 120, statecode: 0, [`statecode${F}`]: "Active", modifiedon: "2026-11-01T00:00:00Z", _ownerid_value: "u1", [`_ownerid_value${F}`]: "Alex Example" };
const answers = (): [string, RegExp, number, unknown][] => [
  ["GET", new RegExp(`accounts\\(${M}\\)\\?\\$select=`), 200, { websiteurl: "https://northwind.example.com", numberofemployees: 120 }],
  ["GET", new RegExp(`accounts\\(${K}\\)$`), 200, kept],
  ["GET", new RegExp(`accounts\\(${M}\\)$`), 200, merged],
  ["GET", new RegExp(`accounts\\(${OFF}\\)$`), 200, { ...merged, accountid: OFF, statecode: 1, [`statecode${F}`]: "Inactive" }],
  ["GET", /OneToManyRelationships/, 200, { value: [{ SchemaName: "contact_customer_accounts", ReferencingEntity: "contact", ReferencingAttribute: "parentcustomerid" }] }],
  ["GET", /EntityDefinitions\?/, 200, { value: [{ LogicalName: "contact", EntitySetName: "contacts" }] }],
  ["GET", /contacts\?\$filter=_parentcustomerid_value/, 200, { value: [{}], "@odata.count": 3 }],
  ["POST", /\/Merge$/, 204, null]
];
const module = { manifest: RECORDS_MANIFEST, handlers: RECORDS_HANDLERS, runners: { "records.": MERGE_RUNNER } };

it("lists differences and what can be copied", () => {
  const d = differences("account", kept, merged);
  const by = Object.fromEntries(d.map((x) => [x.column, x]));
  assert.equal(by.websiteurl.canCopy && by.websiteurl.keptEmpty, true);
  assert.equal(by.telephone1.keptEmpty, false);
  assert.equal(by.statecode, undefined, "system columns aren't offered");
  assert.equal(by.ownerid, undefined, "same owner isn't a difference");
  assert.deepEqual(d.slice(0, 2).map((x) => x.column).sort(), ["numberofemployees", "websiteurl"], "empty columns that can be filled come first");
  assert.deepEqual(mergeBody({ table: "account", kept: K, keptName: "", merged: M, mergedName: "", fill: { websiteurl: "x" } }), {
    Target: { "@odata.type": "Microsoft.Dynamics.CRM.account", accountid: K }, Subordinate: { "@odata.type": "Microsoft.Dynamics.CRM.account", accountid: M },
    UpdateContent: { "@odata.type": "Microsoft.Dynamics.CRM.account", websiteurl: "x" }, PerformParentingChecks: false
  });
});

it("checks a pair, reading only, and blocks inactive records", async () => {
  const ms = fakeMicrosoft(answers());
  const s = await moduleServer([module], ms);
  try {
    const r = await s.call(`/api/records/merge/check?environment=dev&table=account&kept=${K}&merged=${M}`, "vic");
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual(r.json.blockers, []);
    assert.deepEqual(r.json.moves, [{ relationship: "contact_customer_accounts", table: "contact", count: 3 }]);
    assert.equal(r.json.canMerge, false, "a viewer can't merge");
    const off = await s.call(`/api/records/merge/check?environment=dev&table=account&kept=${K}&merged=${OFF}`, "vic");
    assert.match(off.json.blockers.join(" "), /inactive/);
    const same = await s.call(`/api/records/merge/check?environment=dev&table=account&kept=${K}&merged=${K}`, "vic");
    assert.match(same.json.blockers.join(" "), /same record/);
    assert.ok(ms.sent.every((m) => m.method === "GET"));
  } finally { s.close(); }
});

it("merges only after approval, copying the chosen columns, and refuses blocked pairs", async () => {
  const ms = fakeMicrosoft(answers());
  const s = await moduleServer([module], ms);
  try {
    const body = { environment: "dev", table: "account", kept: K, merged: M, copy: ["websiteurl", "numberofemployees"], reason: "Duplicate found in data review" };
    assert.equal((await s.call("/api/records/merge", "vic", { method: "POST", body })).status, 403);
    assert.equal((await s.call("/api/records/merge", "con", { method: "POST", body: { ...body, reason: "" } })).status, 400, "a reason is required");
    assert.equal((await s.call("/api/records/merge", "con", { method: "POST", body: { ...body, merged: OFF } })).status, 400, "inactive records can't be merged");
    assert.equal((await s.call("/api/records/merge", "con", { method: "POST", body: { ...body, copy: ["statecode"] } })).status, 400, "only offered columns can be copied");
    const asked = await s.call("/api/records/merge", "con", { method: "POST", body });
    assert.equal(asked.json.status, "approval-needed", JSON.stringify(asked.json));
    assert.ok(ms.sent.every((m) => m.method === "GET"), "nothing sent before approval");
    const ok = await s.call("/api/admin/approvals/decide", "alex", { method: "POST", body: { id: asked.json.approval.id, approve: true } });
    assert.equal(ok.json.status, "applied", JSON.stringify(ok.json));
    const posts = ms.sent.filter((m) => m.method === "POST");
    assert.equal(posts.length, 1);
    assert.match(posts[0]!.url, /acme-dev.*\/Merge$/);
    assert.deepEqual((posts[0]!.body as { UpdateContent: unknown }).UpdateContent, { "@odata.type": "Microsoft.Dynamics.CRM.account", websiteurl: "https://northwind.example.com", numberofemployees: 120 });
  } finally { s.close(); }
});
