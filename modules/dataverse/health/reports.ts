/**
 * Health check outputs and the score model:
 * - the organisation's score model (area weights, points lost per red and amber, the security cap),
 *   checked before it's saved, and used by every later run (each run keeps its own copy);
 * - a run as Excel or Word, and every Dataverse environment's saved runs as Power BI tables
 *   (an Excel workbook of flat tables, or JSON).
 * Everything here is built from saved runs: nothing is read from client systems.
 */
import { buildDocx, type Block, type Cell } from "../../../legacy/src/core/docx.js";
import { buildXlsx, type XCell } from "../../../platform/documents/xlsx.js";
import { defaultModel } from "../../../platform/health/score.js";
import type { OrgStore } from "../../../platform/storage/store.js";
import { catalogue } from "./catalogue.js";
import type { Finding } from "./deprecated.js";

/** The score model's shape. */
export type ScoreModel = typeof defaultModel;
type Area = keyof ScoreModel["weights"];

/** Plain names for the areas. */
export const AREA_NAMES: Record<Area, string> = {
  security: "Security", processes: "Processes and jobs", configuration: "Configuration and ALM", integrations: "Integrations and plug-ins",
  design: "Design", storage: "Data and storage", portals: "Power Pages", scripts: "Scripts", microsoft: "Microsoft rule sets"
};

const MODEL_KEY = "health/score-model";

/** Checks a score model sent from the page. Throws a plain message when a value is out of range. */
export function parseModel(input: unknown): ScoreModel {
  const o = (input ?? {}) as Partial<Record<keyof ScoreModel, unknown>> & { weights?: Record<string, unknown> };
  const int = (v: unknown, min: number, max: number, what: string) => {
    if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) throw new Error(`${what} must be a whole number from ${min} to ${max}.`);
    return v;
  };
  const weights = {} as ScoreModel["weights"];
  for (const a of Object.keys(defaultModel.weights) as Area[]) weights[a] = int(o.weights?.[a] ?? defaultModel.weights[a], 0, 100, `The weight for ${AREA_NAMES[a]}`);
  if (!Object.values(weights).some((w) => w > 0)) throw new Error("At least one area needs a weight above 0.");
  const red = int(o.red ?? defaultModel.red, 0, 100, "Points lost for a red check");
  const amber = int(o.amber ?? defaultModel.amber, 0, 100, "Points lost for an amber check");
  if (amber > red) throw new Error("An amber check can't cost more points than a red one.");
  return { weights, red, amber, securityCap: int(o.securityCap ?? defaultModel.securityCap, 0, 100, "The cap with a red security check") };
}

/** The organisation's score model, or the default. */
export async function loadModel(store: OrgStore): Promise<ScoreModel> {
  const raw = await store.getState(MODEL_KEY);
  if (!raw) return defaultModel;
  try {
    return parseModel(JSON.parse(raw));
  } catch {
    return defaultModel;
  }
}

/** Saves the organisation's score model (null puts the default back). */
export async function saveModel(store: OrgStore, model: ScoreModel | null): Promise<void> {
  await store.putState(MODEL_KEY, model ? JSON.stringify(model) : "");
}

/** A saved run, as the reports need it. */
export interface SavedRun {
  id: string;
  at: string;
  subset: boolean;
  incomplete: boolean;
  findings: Finding[];
  checks: { id: string; area: string; rating: string }[];
  coverage: { ran: number; total: number; score: number | null };
}

const RATING: Record<string, string> = { red: "Red", amber: "Amber", green: "Green", "not-run": "Not run" };
const ORDER: Record<string, number> = { red: 0, amber: 1, "not-run": 2, green: 3 };
const areaOf = new Map(catalogue.map((c) => [c.id, c.area as Area]));
const when = (s: string) => s.slice(0, 16).replace("T", " ");
const sorted = (fs: Finding[]) => [...fs].sort((a, b) => ORDER[a.rating]! - ORDER[b.rating]! || a.title.localeCompare(b.title));

/** Red, amber, green and not-run counts per area. Pure. */
export function areaCounts(run: SavedRun): { area: Area; name: string; red: number; amber: number; green: number; notRun: number }[] {
  const out = new Map<Area, { red: number; amber: number; green: number; notRun: number }>();
  for (const f of run.findings) {
    const a = areaOf.get(f.id) ?? "configuration";
    const row = out.get(a) ?? { red: 0, amber: 0, green: 0, notRun: 0 };
    if (f.rating === "not-run") row.notRun++;
    else row[f.rating]++;
    out.set(a, row);
  }
  return [...out].map(([area, c]) => ({ area, name: AREA_NAMES[area], ...c })).sort((a, b) => a.name.localeCompare(b.name));
}

/** One run as an Excel workbook: a summary by area and every finding. Pure. */
export function healthWorkbook(run: SavedRun, envName: string): Buffer {
  const H = (t: string): XCell => ({ v: t, s: "head" });
  const style = (r: string) => (r === "red" ? "red" : r === "amber" ? "amber" : r === "green" ? "green" : "muted");
  const summary: XCell[][] = [
    [{ v: "Dataverse health check", s: "title" }],
    [{ v: `${envName}, ${when(run.at)}. ${run.coverage.ran} of ${run.coverage.total} checks ran.${run.subset ? " Only some checks were chosen." : ""}`, s: "muted" }],
    [],
    ["Health score", run.coverage.score ?? "Not enough checks ran"],
    [],
    ["Area", "Red", "Amber", "Green", "Not run"].map(H),
    ...areaCounts(run).map((a): XCell[] => [a.name, a.red, a.amber, a.green, a.notRun])
  ];
  const findings: XCell[][] = [
    ["Area", "Check", "Rating", "Since last run", "What was found"].map(H),
    ...sorted(run.findings).map((f): XCell[] => [AREA_NAMES[areaOf.get(f.id) ?? "configuration"], f.title, { v: RATING[f.rating] ?? f.rating, s: style(f.rating) }, f.change ?? "", { v: f.detail, s: "wrap" }])
  ];
  return buildXlsx([
    { name: "Summary", rows: summary, widths: [30, 12, 12, 12, 12] },
    { name: "Findings", rows: findings, widths: [24, 40, 10, 14, 90], freezeRow: 1, filter: `A1:E${findings.length}` }
  ], { title: "Dataverse health check" });
}

const FILL: Record<string, string> = { red: "FDECEC", amber: "FFF3DE", green: "E7F5EE", "not-run": "EEF2F6" };
const INK: Record<string, string> = { red: "C62828", amber: "B26A00", green: "16794C", "not-run": "5B7086" };
const ratingCell = (r: string): Cell => ({ runs: [{ text: RATING[r] ?? r, bold: true, color: INK[r] ?? "5B7086" }], fill: FILL[r], center: true });

/** One run as a Word document: summary, areas, what to do first, then every finding by area. Pure. */
export function healthDocx(run: SavedRun, o: { envName: string; client: string; preparedBy?: string }): Buffer {
  const counts = areaCounts(run);
  const red = run.findings.filter((f) => f.rating === "red");
  const amber = run.findings.filter((f) => f.rating === "amber");
  const b: Block[] = [
    { kind: "h", level: 1, text: `Dataverse health check: ${o.client}` },
    { kind: "p", runs: [`Environment ${o.envName}, checked ${when(run.at)}${o.preparedBy ? `, prepared by ${o.preparedBy}` : ""}. The check only reads: nothing in the environment was changed.`] },
    { kind: "h", level: 2, text: "Summary" },
    { kind: "table", header: ["", ""], keyColumn: true, rows: [
      [["Health score"], [{ text: run.coverage.score === null ? "Not enough checks ran for a score" : `${run.coverage.score} out of 100`, bold: true }]],
      [["Checks run"], [`${run.coverage.ran} of ${run.coverage.total}`]],
      [["Red"], [String(red.length)]],
      [["Amber"], [String(amber.length)]]
    ] },
    { kind: "h", level: 2, text: "By area" },
    { kind: "table", header: ["Area", "Red", "Amber", "Green", "Not run"], widths: [3600, 1300, 1300, 1300, 1300], rows: counts.map((a) => [[a.name], [String(a.red)], [String(a.amber)], [String(a.green)], [String(a.notRun)]]) }
  ];
  if (red.length + amber.length) {
    b.push({ kind: "h", level: 2, text: "What to do first" });
    for (const f of sorted([...red, ...amber]).slice(0, 10)) b.push({ kind: "bullet", runs: [{ text: `${f.title}: `, bold: true }, f.detail] });
  }
  b.push({ kind: "pagebreak" }, { kind: "h", level: 2, text: "Findings" });
  for (const a of counts) {
    const fs = sorted(run.findings.filter((f) => (areaOf.get(f.id) ?? "configuration") === a.area));
    b.push({ kind: "h", level: 3, text: a.name }, { kind: "table", header: ["Check", "What was found", "Rating"], widths: [2600, 5400, 1200], rows: fs.map((f) => [[{ text: f.title, bold: true }], [f.detail], ratingCell(f.rating)]) });
  }
  return buildDocx(b, { title: `Dataverse health check: ${o.client}`, footer: `${o.client} · ${o.envName} · ${when(run.at)}` });
}

/** Every environment's full runs as flat tables for Power BI. Pure. */
export function powerBiTables(envs: { id: string; name: string; runs: SavedRun[] }[]) {
  const runs: { environment: string; run: string; at: string; score: number | null; ran: number; total: number; red: number; amber: number }[] = [];
  const checks: { environment: string; run: string; at: string; check: string; title: string; area: string; rating: string }[] = [];
  for (const e of envs)
    for (const r of e.runs.filter((x) => !x.incomplete && !x.subset)) {
      runs.push({ environment: e.name, run: r.id, at: r.at, score: r.coverage.score, ran: r.coverage.ran, total: r.coverage.total, red: r.findings.filter((f) => f.rating === "red").length, amber: r.findings.filter((f) => f.rating === "amber").length });
      for (const f of r.findings) checks.push({ environment: e.name, run: r.id, at: r.at, check: f.id, title: f.title, area: AREA_NAMES[areaOf.get(f.id) ?? "configuration"], rating: RATING[f.rating] ?? f.rating });
    }
  return { runs, checks };
}

/** The Power BI tables as one workbook, a sheet per table. Pure. */
export function powerBiWorkbook(t: ReturnType<typeof powerBiTables>): Buffer {
  const sheet = <T extends Record<string, unknown>>(name: string, rows: T[], cols: (keyof T)[]) => ({
    name,
    rows: [cols.map((c) => ({ v: String(c), s: "head" as const })), ...rows.map((r) => cols.map((c) => (r[c] ?? "") as XCell))],
    freezeRow: 1
  });
  return buildXlsx([
    sheet("Runs", t.runs, ["environment", "run", "at", "score", "ran", "total", "red", "amber"]),
    sheet("Checks", t.checks, ["environment", "run", "at", "check", "title", "area", "rating"])
  ], { title: "Health check for Power BI" });
}
