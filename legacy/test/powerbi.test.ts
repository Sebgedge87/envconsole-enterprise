import { test } from "node:test";
import assert from "node:assert/strict";
import { powerBiTables, powerBiWorkbook } from "../src/core/powerbi.js";
import { renderHealthHtml } from "../src/core/healthreport.js";
import { areaScoresSvg, ragDonutSvg } from "../src/core/reportcharts.js";
import { readXlsx } from "../src/core/xlsx.js";
import type { EnvHealthCheck } from "../src/core/health.js";

/** Tests for the Power BI tables, the report's charts (server-side SVG) and its filter bar. */

const IDS = ["processes", "design", "integration", "security", "alm", "code", "data", "rulesets"];
function check(label: string): EnvHealthCheck {
  return {
    env: label, label, url: `https://${label.toLowerCase()}.crm.dynamics.com`, managed: true, ranAt: "2026-12-01T10:00:00Z", days: 30, overall: "red",
    areas: IDS.map((id) => ({ id, name: id, rag: id === "security" ? "red" : "green", red: id === "security" ? 1 : 0, amber: 0, green: 2 })),
    findings: [
      { id: "admins", area: "security", title: "Too many admins", rag: "red", summary: "12 people are System Administrators", criteria: "", recommendation: "Remove the role from people who don't need it", effort: "S", quickWin: true, evidence: [{ label: "Sam Example", detail: "System Administrator" }] },
      { id: "jobs", area: "processes", title: "Failed jobs", rag: "green", summary: "None failed", criteria: "", evidence: [] }
    ],
    inventory: []
  } as unknown as EnvHealthCheck;
}

test("Power BI tables are linked by keys and carry the score", () => {
  const t = powerBiTables([check("UAT"), check("PROD")], { UAT: [{ ranAt: "2026-11-01T10:00:00Z", overall: "amber", days: 30, partial: false, red: 0, amber: 2, green: 50, areas: [{ id: "alm", name: "ALM", rag: "amber", red: 0, amber: 2, green: 5 }], findings: [] }] });
  assert.equal(t.Runs.length, 2);
  assert.equal(t.Runs[0]!.Score, 69, "capped by the red security finding");
  assert.equal(t.Runs[0]!.Band, "Needs attention");
  assert.equal(t.Areas.length, 16);
  const f = t.Findings.find((x) => x.FindingId === "admins")!;
  assert.equal(f.RunId, t.Runs[0]!.RunId);
  assert.equal(t.Evidence.filter((e) => e.FindingKey === f.FindingKey).length, 1);
  assert.deepEqual(t.History.map((h) => [h.Environment, h.Score]), [["UAT", 90]]);
  assert.deepEqual(Object.keys(t.schema.tables), ["Runs", "Areas", "Findings", "Evidence", "History"]);
  const sheets = readXlsx(powerBiWorkbook(t));
  assert.deepEqual(sheets.map((s) => s.name), ["Runs", "Areas", "Findings", "Evidence", "History"]);
  assert.equal(sheets[0]!.rows[0]![0], "RunId");
  assert.equal(sheets[0]!.rows.length, 3);
});

test("report charts are SVG drawn on the server", () => {
  const svg = areaScoresSvg(check("UAT"));
  assert.match(svg, /^<svg role="img" aria-label="Score by area for UAT"/);
  assert.match(ragDonutSvg([check("UAT")]), /<svg[\s\S]*Red/);
});

test("the HTML report has charts, a filter bar and data on each finding", () => {
  const html = renderHealthHtml([check("UAT"), check("PROD")]);
  assert.match(html, /<div class="charts">[\s\S]*<svg/);
  assert.match(html, /id="filters" hidden/);
  assert.match(html, /<option>PROD<\/option>/);
  assert.match(html, /class="finding red" data-rag="red" data-env="UAT" data-text="too many admins/);
  assert.match(html, /<div class="area-block">/);
});
