/** Deprecated client script: finds deprecated calls by line, ignores comments, links forms. */
import assert from "node:assert/strict";
import { it } from "node:test";
import { CLIENTSCRIPT_HANDLERS, CLIENTSCRIPT_MANIFEST, blankComments, formsByScript, scanScript } from "../modules/dataverse/clientscript/index.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

const code = [
  "// Xrm.Page in a comment isn't flagged",
  "function onLoad(ctx) {",
  "  var name = Xrm.Page.getAttribute('name');",
  "  /* getServerUrl() inside a block comment",
  "     spans lines */ var url = Xrm.Page.context.getServerUrl();",
  "  var s = 'http://example.com//not-a-comment'; Xrm.Utility.alertDialog('hi');",
  "}"
].join("\n");

it("finds each deprecated call by line and skips comments", () => {
  assert.equal(blankComments(code).split("\n").length, 7);
  const hits = scanScript("ex_/form.js", code);
  assert.deepEqual(hits.map((h) => [h.line, h.api]), [[3, "Xrm.Page"], [5, "Xrm.Page"], [5, "getServerUrl"], [6, "Xrm.Utility.alertDialog"]]);
  assert.equal(hits.find((h) => h.api === "getServerUrl")!.removed, true);
  assert.deepEqual([...formsByScript([{ name: "Account", objecttypecode: "account", formxml: '<Library name="ex_/form.js" libraryUniqueId="{x}"/>' }]).entries()], [["ex_/form.js", ["account: Account"]]]);
});

it("scans custom scripts only, with GET, and downloads as Excel", async () => {
  const b64 = (s: string) => Buffer.from(s).toString("base64");
  const ms = fakeMicrosoft([
    ["GET", /webresourceset\?\$select=webresourceid,name/, 200, { value: [
      { webresourceid: "11111111-0000-4000-8000-000000000001", name: "ex_/form.js" },
      { webresourceid: "11111111-0000-4000-8000-000000000002", name: "msdyn_/ms.js" },
      { webresourceid: "11111111-0000-4000-8000-000000000003", name: "ex_/clean.js" }
    ] }],
    ["GET", /webresourceset\(11111111-0000-4000-8000-000000000001\)/, 200, { content: b64(code) }],
    ["GET", /webresourceset\(11111111-0000-4000-8000-000000000003\)/, 200, { content: b64("formContext.getAttribute('name');") }],
    ["GET", /systemforms\?/, 200, { value: [{ name: "Account", objecttypecode: "account", formxml: '<form><Library name="ex_/form.js"/></form>' }] }]
  ]);
  const s = await moduleServer([{ manifest: CLIENTSCRIPT_MANIFEST, handlers: CLIENTSCRIPT_HANDLERS }], ms);
  try {
    const r = await s.call("/api/clientscript/scan?environment=dev", "vic");
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.scripts, 2, "Microsoft's scripts are left out");
    assert.deepEqual(r.json.files.map((f: { name: string; forms: string[] }) => [f.name, f.forms]), [["ex_/form.js", ["account: Account"]]]);
    assert.equal(r.json.hits.length, 4);
    const x = await s.call("/api/clientscript/scan?environment=dev&format=xlsx", "vic");
    assert.equal(x.bytes.subarray(0, 2).toString(), "PK");
    assert.ok(ms.sent.every((m) => m.method === "GET"));
    assert.ok(!ms.sent.some((m) => m.url.includes("000000000002)")), "Microsoft's script content isn't read");
  } finally { s.close(); }
});
