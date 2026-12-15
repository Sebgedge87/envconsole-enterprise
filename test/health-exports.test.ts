import assert from "node:assert/strict";
import { it } from "node:test";
import { healthDocx, healthWorkbook, type SavedRun } from "../modules/dataverse/health/reports.js";
import { defaultModel } from "../platform/health/score.js";
import { zipFiles } from "../platform/documents/zip.js";

const run: SavedRun = {
  id: "demo", at: "2026-01-03T12:00:00Z", subset: true, incomplete: false,
  model: { ...defaultModel, red: 19 }, coverage: { ran: 2, total: 5, score: null }, checks: [],
  findings: [
    { id: "processes.stuck-system-jobs", title: "Stuck jobs", rating: "green", detail: "None", change: "Fixed" },
    { id: "processes.failed-system-jobs", title: "Failed jobs", rating: "red", detail: "Review failures", change: "New" }
  ]
};

it("Word preserves scope, brand, changes and the saved scoring rules", () => {
  const file = healthDocx(run, { client: "Example", envName: "Dev", branding: { productName: "Demo & Co", colour: "#8a1538" } });
  const parts = zipFiles(file, () => true);
  assert.ok(parts.some(part => part.name === "word/media/image1.png"));
  const xml = zipFiles(file, n => n === "word/document.xml")[0]!.data.toString();
  assert.match(xml.replace(/<[^>]+>/g, ""), /Stuck jobs · Fixed/);
  for (const value of ["Demo &amp; Co", "8a1538", "Only selected checks", "Fixed: 1", "19 points", "Not enough checks"]) {
    assert.ok(xml.includes(value), value);
  }
});

it("Excel keeps fixed findings out of the branded priorities sheet", () => {
  const files = zipFiles(healthWorkbook(run, "Dev", "#8a1538"), () => true);
  const part = (name: string) => files.find(f => f.name === name)!.data.toString();
  assert.match(part("xl/styles.xml"), /8A1538/);
  assert.match(part("xl/worksheets/sheet1.xml"), /Only selected checks/);
  assert.match(part("xl/worksheets/sheet2.xml"), /Stuck jobs/);
  assert.match(part("xl/worksheets/sheet3.xml"), /Failed jobs/);
  assert.doesNotMatch(part("xl/worksheets/sheet3.xml"), /Stuck jobs/);
});

import { healthHtml, parseModel } from "../modules/dataverse/health/reports.js";
import { healthProject } from "../modules/dataverse/health/bi-project.js";
import { scoreChecks } from "../platform/health/score.js";

it("scores overrides independently and validates the catalogue", () => {
  const id = "processes.failed-system-jobs";
  const model = parseModel({ ...defaultModel, overrides: { [id]: { red: 33, amber: 9 } } });
  assert.equal(scoreChecks([{ id, area: "processes", rating: "red" }], 1, model).score, 67);
  assert.throws(() => parseModel({ ...defaultModel, overrides: { unknown: { red: 2, amber: 1 } } }));
});

it("escapes report inputs and limits Power BI refresh to loopback", () => {
  const html = healthHtml(run, { client: "<script>bad()</script>", preparedBy: "A & B", envName: "Dev" });
  assert.doesNotMatch(html, /<script>bad/);
  assert.match(html, /A &amp; B/);
  assert.throws(() => healthProject("demo", "https://example.org"));
  const files = zipFiles(healthProject("demo", "http://127.0.0.1:4851"), () => true);
  const model = JSON.parse(files.find(f => f.name.endsWith("model.bim"))!.data.toString()).model;
  assert.equal(model.tables.length, 2);
  assert.equal(model.relationships.length, 1);
  assert.equal(files.filter(f => f.name.endsWith("/page.json")).length, 2);
});
