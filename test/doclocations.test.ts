/** Document locations: folder addresses, missing folders and records with more than one location. */
import assert from "node:assert/strict";
import { it } from "node:test";
import { DOCLOCATIONS_HANDLERS, DOCLOCATIONS_MANIFEST, addresses, encoded, shareId } from "../modules/dataverse/doclocations/index.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

const SITE = "11111111-0000-4000-8000-000000000001";
const LIB = "22222222-0000-4000-8000-000000000001";
const sites = [{ sharepointsiteid: SITE, name: "Sales", absoluteurl: "https://example.sharepoint.com/sites/sales", statecode: 0 }];
const loc = (id: string, rel: string, parent: string, record?: string, name = "") => ({ sharepointdocumentlocationid: id, name, relativeurl: rel, _parentsiteorlocation_value: parent, _regardingobjectid_value: record ?? null, "_regardingobjectid_value@Microsoft.Dynamics.CRM.lookuplogicalname": record ? "account" : undefined, "_regardingobjectid_value@OData.Community.Display.V1.FormattedValue": record ? `Account ${id}` : undefined, statecode: 0 });
const locations = [
  loc(LIB, "account", SITE),
  loc("a1", "Example Ltd_A1", LIB, "r1"),
  loc("a2", "Gone Ltd_A2", LIB, "r2"),
  loc("a3", "Example Ltd copy", LIB, "r1"),
  loc("a4", "Orphan", "99999999-0000-4000-8000-000000000009", "r3")
];

it("works out folder addresses and share ids", () => {
  const u = addresses(sites, locations);
  assert.equal(u.get("a1"), "https://example.sharepoint.com/sites/sales/account/Example Ltd_A1");
  assert.equal(u.get("a4"), null);
  assert.equal(shareId("https://example.sharepoint.com/a?b"), "u!aHR0cHM6Ly9leGFtcGxlLnNoYXJlcG9pbnQuY29tL2E_Yg");
});

it("finds missing folders and records with more than one location, reading only", async () => {
  const missing = shareId(encoded("https://example.sharepoint.com/sites/sales/account/Gone Ltd_A2"));
  assert.equal(encoded("https://example.sharepoint.com/a%20b"), encoded("https://example.sharepoint.com/a b"));
  const ms = fakeMicrosoft([
    ["GET", /acme-dev.*sharepointsites\?/, 200, { value: sites }],
    ["GET", /acme-dev.*sharepointdocumentlocations\?/, 200, { value: locations }],
    ["GET", new RegExp(`shares/${missing.replace(/[!]/g, "\\!")}/driveItem`), 404, { error: { code: "itemNotFound" } }],
    ["GET", /graph\.microsoft\.com\/v1\.0\/shares\/u!/, 200, { id: "x" }]
  ]);
  const s = await moduleServer([{ manifest: DOCLOCATIONS_MANIFEST, handlers: DOCLOCATIONS_HANDLERS }], ms);
  try {
    const r = await s.call("/api/doclocations/check?environment=dev", "con");
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual(r.json.totals, { locations: 5, withRecord: 4, checked: 4, ok: 2, missing: 1, noAccess: 0, unknown: 0, noAddress: 1 });
    assert.deepEqual(r.json.problems.map((p: { id: string; state: string }) => [p.id, p.state]), [["a2", "missing"], ["a4", "no-address"]]);
    assert.equal(r.json.duplicates.length, 1);
    assert.equal(r.json.duplicates[0].locations.length, 2);
    const x = await s.call("/api/doclocations/check?environment=dev&format=xlsx", "con");
    assert.equal(x.bytes.subarray(0, 2).toString(), "PK");
    assert.ok(ms.sent.every((m) => m.method === "GET"));
  } finally { s.close(); }
});
