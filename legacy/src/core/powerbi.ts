import type { EnvHealthCheck } from "./health.js";
import { healthScore } from "./healthscore.js";
import type { HealthTrendPoint } from "./healthtrend.js";
import { buildXlsx, col, type XCell } from "./xlsx.js";

/**
 * The health check as tables for Power BI: one table per kind of thing, linked by keys, so a Power BI report
 * can slice findings by environment, area and rating, and chart the score over time. Pure.
 *
 * Tables (keys in brackets):
 * - Runs [RunId]: one row per environment checked, with its score, band and counts.
 * - Areas [RunId + AreaId]: each area's rating, counts, score and weight.
 * - Findings [FindingKey; RunId]: each check's result, recommendation, effort.
 * - Evidence [FindingKey]: the items behind each finding (up to 500 per finding).
 * - History [Environment + RanAt]: every saved run of each environment (score and counts), for trends.
 *
 * Where it's used: GET /api/health/report?format=powerbi (Excel) and format=powerbi-json. docs/POWERBI.md
 * describes the model and suggested measures.
 */

export interface PowerBiTables {
  schema: { version: 1; tables: Record<string, { key: string; columns: string[] }> };
  Runs: Record<string, string | number | boolean | null>[];
  Areas: Record<string, string | number | boolean | null>[];
  Findings: Record<string, string | number | boolean | null>[];
  Evidence: Record<string, string | number | boolean | null>[];
  History: Record<string, string | number | boolean | null>[];
}

const EVIDENCE_MAX = 500;

/** The health check (and each environment's saved history) as Power BI tables. */
export function powerBiTables(checks: EnvHealthCheck[], history: Record<string, HealthTrendPoint[]> = {}): PowerBiTables {
  const out: PowerBiTables = {
    schema: {
      version: 1,
      tables: {
        Runs: { key: "RunId", columns: ["RunId", "Environment", "Url", "Managed", "RanAt", "Days", "Overall", "Score", "Band", "Red", "Amber", "Passed", "ChecksRun", "ChecksTotal"] },
        Areas: { key: "RunId,AreaId", columns: ["RunId", "AreaId", "Area", "Rating", "Red", "Amber", "Passed", "NotRun", "Score", "Weight"] },
        Findings: { key: "FindingKey", columns: ["FindingKey", "RunId", "FindingId", "AreaId", "Title", "Rating", "Summary", "Recommendation", "Effort", "QuickWin", "CouldNotRun", "EvidenceCount"] },
        Evidence: { key: "FindingKey", columns: ["FindingKey", "Item", "Detail", "Group"] },
        History: { key: "Environment,RanAt", columns: ["Environment", "RanAt", "Overall", "Score", "Red", "Amber", "Passed", "Partial"] }
      }
    },
    Runs: [], Areas: [], Findings: [], Evidence: [], History: []
  };
  for (const c of checks) {
    const runId = `${c.label}|${c.ranAt}`;
    const sc = c.score ?? healthScore(c.areas);
    const counted = c.findings.filter((f) => !f.error);
    out.Runs.push({
      RunId: runId, Environment: c.label, Url: c.url, Managed: c.managed, RanAt: c.ranAt, Days: c.days, Overall: c.overall,
      Score: sc.value, Band: sc.value === null ? null : sc.label,
      Red: counted.filter((f) => f.rag === "red").length, Amber: counted.filter((f) => f.rag === "amber").length, Passed: counted.filter((f) => f.rag === "green").length,
      ChecksRun: c.checksRun ?? null, ChecksTotal: c.checksTotal ?? null
    });
    for (const a of c.areas) {
      const s = sc.areas.find((x) => x.id === a.id);
      out.Areas.push({ RunId: runId, AreaId: a.id, Area: a.name, Rating: a.rag, Red: a.red, Amber: a.amber, Passed: a.green, NotRun: !!a.notRun, Score: s?.score ?? null, Weight: s?.weight ?? 0 });
    }
    for (const f of c.findings) {
      const key = `${runId}|${f.id}`;
      out.Findings.push({ FindingKey: key, RunId: runId, FindingId: f.id, AreaId: f.area, Title: f.title, Rating: f.rag, Summary: f.summary, Recommendation: f.recommendation ?? null, Effort: f.effort ?? null, QuickWin: !!f.quickWin, CouldNotRun: !!f.error, EvidenceCount: f.evidence.length });
      for (const e of f.evidence.slice(0, EVIDENCE_MAX)) out.Evidence.push({ FindingKey: key, Item: e.label, Detail: e.detail ?? null, Group: e.group ?? null });
    }
  }
  for (const [env, points] of Object.entries(history)) {
    for (const p of points) out.History.push({ Environment: env, RanAt: p.ranAt, Overall: p.overall, Score: p.score ?? healthScore(p.areas).value, Red: p.red, Amber: p.amber, Passed: p.green, Partial: p.partial });
  }
  return out;
}

/** The tables as an Excel workbook, one sheet per table with a header row, for Power BI's "Get data › Excel". */
export function powerBiWorkbook(t: PowerBiTables): Buffer {
  const names = ["Runs", "Areas", "Findings", "Evidence", "History"] as const;
  const sheets = names.map((name) => {
    const cols = t.schema.tables[name]!.columns;
    const rows: XCell[][] = [cols.map((c) => ({ v: c, s: "head" as const })), ...t[name].map((r) => cols.map((c) => {
      const v = r[c];
      return v === null || v === undefined ? null : typeof v === "boolean" ? (v ? "TRUE" : "FALSE") : v;
    }))];
    return { name, rows, freezeRow: 2, filter: `A1:${col(cols.length - 1)}${Math.max(2, rows.length)}`, widths: cols.map((c) => (/Summary|Recommendation|Detail|Title|Item/.test(c) ? 50 : /Id|Key|Url/.test(c) ? 30 : 14)) };
  });
  return buildXlsx(sheets, { title: "Health check for Power BI" });
}
