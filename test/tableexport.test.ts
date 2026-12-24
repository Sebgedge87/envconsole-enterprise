/** Download Excel on every table: the rows as shown, built by the console, with formulas made harmless. */
import assert from "node:assert/strict";
import { it } from "node:test";
import { exportNames, readTableExport } from "../platform/documents/tableexport.js";
import { readXlsx } from "../platform/documents/xlsx.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

it("exports a table as shown to Excel, refuses bad input, and never sends anything to Microsoft", async () => {
  const ms = fakeMicrosoft([]);
  const s = await moduleServer([], ms);
  try {
    const r = await s.call("/api/export/xlsx", "vic", { method: "POST", body: { title: "Environment variables: PROD", columns: ["Name", "Records", "Note"], rows: [["ex_api", 12, "=HYPERLINK(\"x\")"], ["ex_url", null, "plain"]] } });
    assert.equal(r.status, 200, r.bytes.toString());
    assert.equal(r.bytes.subarray(0, 2).toString(), "PK");
    const sheet = readXlsx(r.bytes)[0]!;
    assert.equal(sheet.name, "Environment variables PROD");
    assert.deepEqual(sheet.rows[1], ["Name", "Records", "Note"]);
    assert.equal(String(sheet.rows[2]![1]), "12");
    assert.match(String(sheet.rows[2]![2]), /^'=HYPERLINK/, "a formula is kept as text");
    assert.equal((await s.call("/api/export/xlsx", "vic", { method: "POST", body: { title: "", columns: ["A"], rows: [] } })).status, 400);
    assert.equal((await s.call("/api/export/xlsx", "vic", { method: "POST", body: { title: "T", columns: ["A"], rows: [["a", "b"]] } })).status, 400);
    assert.equal(ms.sent.length, 0);
  } finally { s.close(); }
  assert.throws(() => readTableExport({ title: "T", columns: Array(81).fill("c"), rows: [] }), /1 to 80/);
  assert.deepEqual(exportNames("Who: has [access]/roles?"), { sheet: "Who has access roles", file: "who-has-access-roles.xlsx" });
});
