import { test } from "node:test";
import assert from "node:assert/strict";
import { csvWorkbook, parseCsv, tablesWorkbook } from "../src/core/sheetexport.js";
import { unzipEntry } from "./helpers.js";

test("CSV is read with quotes, doubled quotes, line breaks in cells and a byte-order mark", () => {
  assert.deepEqual(parseCsv('\uFEFF"a","b ""c""",d\r\n"x\ny",,3\n'), [["a", 'b "c"', "d"], ["x\ny", "", "3"]]);
});

test("exports become branded workbooks: title, header row, coloured ratings, numbers, dates and links", () => {
  const csv = ['"Rating","Item","Count","Code","When","Open","Note"', `"Red","'=SUM(A1)","12","0042","2026-10-30T09:15:00Z","https://org.crm11.dynamics.com/main.aspx?id=1","plain"`].join("\r\n");
  const xlsx = csvWorkbook(csv, "Background jobs", "Since 1 Oct");
  const sheet = unzipEntry(xlsx, "xl/worksheets/sheet1.xml");
  const styles = unzipEntry(xlsx, "xl/styles.xml");
  assert.match(sheet, /Background jobs/);
  assert.match(sheet, /Since 1 Oct · Env Console/);
  assert.match(sheet, /<autoFilter ref="A4:G5"/);
  assert.match(sheet, /<pane[^>]*ySplit="4"/, "header row stays in view");
  assert.match(sheet, /<t xml:space="preserve">=SUM\(A1\)<\/t>/, "text, not a formula, and the ' guard dropped");
  assert.match(sheet, /<v>12<\/v>/, "numbers are numbers");
  assert.match(sheet, /<t xml:space="preserve">0042<\/t>/, "codes with a leading zero stay text");
  assert.match(sheet, /<f>HYPERLINK\(&quot;https:\/\/org\.crm11\.dynamics\.com\/main\.aspx\?id=1&quot;/);
  assert.match(sheet, /<v>4\d{4}\.\d+<\/v>/, "a date and time is an Excel date");
  assert.match(styles, /FF0A4873/, "brand navy header");
  assert.match(styles, /FFBB1C73/, "brand magenta subtitle");
  assert.match(styles, /dd\/mm\/yyyy hh:mm/);
});

test("several tables become several sheets, with names Excel accepts", () => {
  const xlsx = tablesWorkbook([{ csv: '"A"\r\n"1"', title: "Findings: all [env]" }, { csv: '"B"\r\n"2"', title: "Findings: all [env]" }], "Health check");
  const wb = unzipEntry(xlsx, "xl/workbook.xml");
  assert.match(wb, /name="Findings  all  env"/);
  assert.match(wb, /name="Findings  all  env \(2\)"/);
});
