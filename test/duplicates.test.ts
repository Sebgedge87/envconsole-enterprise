/** Duplicate records: matching keys, grouping, and the read-only route. */
import assert from "node:assert/strict";
import { it } from "node:test";
import { emailKey, findDuplicates, nameKey, phoneKey } from "../modules/dataverse/records/duplicates.js";
import { RECORDS_HANDLERS, RECORDS_MANIFEST } from "../modules/dataverse/records/index.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

it("compares names, emails and phones the way people write them", () => {
  assert.equal(nameKey("Example Manufacturing Ltd.", "account"), nameKey("example manufacturing", "account"));
  assert.notEqual(nameKey("Example Ltd", "contact"), nameKey("Example", "contact"), "company endings only drop for accounts");
  assert.equal(nameKey("AB", "account"), "", "too short to compare");
  assert.equal(emailKey(" Sam@Example.com "), "sam@example.com");
  assert.equal(emailKey("not an email"), "");
  assert.equal(phoneKey("+44 1632 960001"), phoneKey("01632 960001"));
  assert.equal(phoneKey("123"), "");
});

it("groups records by the strongest match and doesn't repeat the same records for a weaker one", () => {
  const rows = [
    { accountid: "a", name: "Example Ltd", emailaddress1: "x@example.com", telephone1: "01632 960001" },
    { accountid: "b", name: "Example", emailaddress1: "X@example.com", telephone1: "01632 960001" },
    { accountid: "c", name: "Other", emailaddress1: "o@example.com", telephone1: "01632 960001" },
    { accountid: "d", name: "Alone", emailaddress1: "", telephone1: "" }
  ];
  const g = findDuplicates(rows, "account", (id) => `u/${id}`);
  assert.deepEqual(g.map((x) => [x.match, x.records.map((r) => r.id).join("")]), [["phone", "abc"], ["email", "ab"]]);
});

it("reads active accounts with GET only and offers an Excel download", async () => {
  const ms = fakeMicrosoft([
    ["GET", /\/api\/data\/v9\.2\/accounts\?\$select=accountid,name,emailaddress1,telephone1,modifiedon&\$filter=statecode eq 0/, 200, { value: [
      { accountid: "00000000-0000-4000-8000-000000000001", name: "Example Ltd", emailaddress1: "info@example.com" },
      { accountid: "00000000-0000-4000-8000-000000000002", name: "Example", emailaddress1: "info@example.com" }
    ] }]
  ]);
  const s = await moduleServer([{ manifest: RECORDS_MANIFEST, handlers: RECORDS_HANDLERS }], ms);
  try {
    const r = await s.call("/api/records/duplicates?environment=prod&table=account", "vic");
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.groups.length, 1);
    assert.equal(r.json.groups[0].match, "email");
    assert.match(r.json.groups[0].records[0].url, /main\.aspx\?etn=account&id=/);
    const x = await s.call("/api/records/duplicates?environment=prod&table=account&format=xlsx", "vic");
    assert.equal(x.bytes.subarray(0, 2).toString(), "PK");
    assert.ok(ms.sent.every((m) => m.method === "GET"));
    assert.equal((await s.call("/api/records/duplicates?environment=prod&table=lead", "vic")).status, 400);
  } finally { s.close(); }
});
