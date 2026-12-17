/**
 * Health check outputs and the score model:
 * - the organisation's score model (area weights, points lost per red and amber, the security cap),
 *   checked before it's saved, and used by every later run (each run keeps its own copy);
 * - a run as Excel or Word, and every Dataverse environment's saved runs as Power BI tables
 *   (an Excel workbook of flat tables, or JSON).
 * Everything here is built from saved runs: nothing is read from client systems.
 */
import { createHash } from "node:crypto";
import { svgToPng } from "../../../legacy/src/core/reportcharts.js";
import { buildDocx, type Block, type Cell } from "../../../legacy/src/core/docx.js";
import { buildXlsx, type XCell } from "../../../platform/documents/xlsx.js";
import { defaultModel, type HealthModel } from "../../../platform/health/score.js";
import type { OrgStore } from "../../../platform/storage/store.js";
import { catalogue } from "./catalogue.js";
import type { Finding } from "./deprecated.js";

/** The score model's shape. */
/** What a finding says, with the client rule that changed it (if any). */
const said = (f: { detail: string; rule?: string }) => (f.rule ? `${f.detail} ${f.rule}` : f.detail);

export type ScoreModel = HealthModel;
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
  const overrides: NonNullable<HealthModel["overrides"]> = {};
  if (o.overrides !== undefined) {
    if (!o.overrides || typeof o.overrides !== "object" || Array.isArray(o.overrides)) throw new Error("Invalid check settings.");
    for (const [id, cost] of Object.entries(o.overrides)) {
      const check = catalogue.find(c => c.id === id);
      if (!check) throw new Error("Unknown check.");
      const r = int(cost?.red, 0, 100, check.name + " red deduction");
      const a = int(cost?.amber, 0, 100, check.name + " amber deduction");
      if (a > r) throw new Error(check.name + " cannot cost more for amber than red.");
      overrides[id] = { red: r, amber: a };
    }
  }
  return { weights, red, amber, ...(Object.keys(overrides).length ? { overrides } : {}), securityCap: int(o.securityCap ?? defaultModel.securityCap, 0, 100, "The cap with a red security check") };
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
  model?: ScoreModel;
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

function scopeNote(run: SavedRun): string {
  return [
    run.incomplete ? "Stopped early. Findings are partial." : "",
    run.subset ? "Only selected checks were requested." : "",
    run.coverage.ran < run.coverage.total ? "Unchecked items cannot be treated as passes." : ""
  ].filter(Boolean).join(" ");
}

function changes(run: SavedRun): string {
  const labels = ["New", "Still open", "Fixed"] as const;
  return labels.map(label => `${label}: ${run.findings.filter(f => f.change === label).length}`).join("   ·   ");
}

/** Horizontal bars share a scale and show exact counts even when one rating dominates. */
function ratingChart(run: SavedRun) {
  const rows = ["red", "amber", "green", "not-run"].map(r => ({
    label: RATING[r], colour: INK[r], count: run.findings.filter(f => f.rating === r).length
  }));
  const max = Math.max(1, ...rows.map(r => r.count));
  const bars = rows.map(({ label, colour, count }, i) =>
    `<g transform="translate(0 ${i * 32})"><text x="0" y="21">${label}</text>
      <rect x="84" y="6" width="${400 * count / max}" height="18" fill="#${colour}"/>
      <text x="530" y="21" text-anchor="end">${count}</text></g>`).join("");
  return svgToPng(`<svg xmlns="http://www.w3.org/2000/svg" width="540" height="128" font-size="15" fill="#22384E">${bars}</svg>`);
}

interface ReportDetails { client: string; preparedBy?: string; branding?: { productName: string; colour: string } }

function supportingRows(run: SavedRun) {
  return sorted(run.findings).map(f => ({
    ...f, area: AREA_NAMES[areaOf.get(f.id) ?? "configuration"],
    notes: f.support?.length ? f.support : [{ observation: said(f) } as NonNullable<Finding["support"]>[number]]
  }));
}

/** One run as an Excel workbook: a summary by area and every finding. Pure. */
export function healthWorkbook(run: SavedRun, envName: string, brand = "", details?: ReportDetails): Buffer {
  const H = (t: string): XCell => ({ v: t, s: "head" });
  const style = (r: string) => {
    if (r === "red") return "red";
    if (r === "amber") return "amber";
    if (r === "green") return "green";
    return "muted";
  };
  const summary: XCell[][] = [
    [{ v: "Dataverse health check", s: "title" }],
    [{ v: `${envName}, ${when(run.at)} UTC. ${run.coverage.ran} of ${run.coverage.total} checks ran.`, s: "muted" }],
    ...(details ? [[`Client: ${details.client}`], [`Prepared by: ${details.preparedBy ?? "—"}`]] : []),
    [scopeNote(run)],
    ["Health score", run.coverage.score ?? "Unscored"],
    [changes(run)],
    ["Area", "Red", "Amber", "Green", "Not run"].map(H),
    ...areaCounts(run).map((a): XCell[] => [a.name, a.red, a.amber, a.green, a.notRun])
  ];
  const ordered = sorted(run.findings);
  const findings: XCell[][] = [
    ["Area", "Check", "Rating", "Since last run", "What was found"].map(H),
    ...ordered.map((f): XCell[] => [AREA_NAMES[areaOf.get(f.id) ?? "configuration"], f.title, { v: RATING[f.rating] ?? f.rating, s: style(f.rating) }, f.change ?? "", { v: said(f), s: "wrap" }])
  ];
  const actions: XCell[][] = [[...findings[0]!, H("Owner"), H("Due date")]];
  ordered.forEach((f, i) => {
    if (f.rating === "red" || f.rating === "amber") actions.push(findings[i + 1]!);
  });
  const support: XCell[][] = [
    ["Area", "Check", "Check ID", "Rating", "Source or rule", "Observation", "Rating criteria", "Evidence items", "Recommendation", "Effort"].map(H),
    ...supportingRows(run).flatMap(f => f.notes.map((n): XCell[] => [
      f.area, f.title, f.id, { v: RATING[f.rating], s: style(f.rating) }, { v: n.source ?? "", s: "wrap" },
      { v: n.observation, s: "wrap" }, { v: n.rule ?? "", s: "wrap" }, n.count ?? "",
      { v: n.advice ?? "", s: "wrap" }, n.effort ?? ""
    ]))
  ];
  summary.push([], ["Supporting detail"], ["Blank cells mean the run did not save that information. Evidence counts refer to examples returned, not necessarily all affected records."]);
  return buildXlsx([
    { name: "Summary", rows: summary, widths: [30, 12, 12, 12, 12] },
    { name: "Findings", rows: findings, widths: [24, 40, 10, 14, 90], freezeRow: 1, filter: `A1:E${findings.length}` },
    { name: "Priorities", rows: actions, widths: [24, 40, 12, 18, 90, 22, 16], freezeRow: 1, filter: `A1:G${actions.length}` },
    { name: "Supporting detail", rows: support, widths: [22, 38, 38, 14, 36, 62, 48, 18, 60, 22], freezeRow: 1, filter: `A1:J${support.length}` }
  ], { title: "Dataverse health check", author: details?.preparedBy, brand: brand.replace(/^#/, "") });
}

const FILL: Record<string, string> = { red: "FDECEC", amber: "FFF3DE", green: "E7F5EE", "not-run": "EEF2F6" };
const INK: Record<string, string> = { red: "C62828", amber: "B26A00", green: "16794C", "not-run": "5B7086" };
const ratingCell = (r: string): Cell => ({ runs: [{ text: RATING[r] ?? r, bold: true, color: INK[r] ?? "5B7086" }], fill: FILL[r], center: true });

/** One run as a Word document: summary, areas, what to do first, then every finding by area. Pure. */
export function healthDocx(run: SavedRun, o: ReportDetails & { envName: string }): Buffer {
  const counts = areaCounts(run);
  const red = run.findings.filter((f) => f.rating === "red");
  const amber = run.findings.filter((f) => f.rating === "amber");
  const b: Block[] = [];
  if (o.branding) b.push({ kind: "p", runs: [{ text: o.branding.productName, bold: true, color: o.branding.colour.slice(1) }] });
  b.push(
    { kind: "h", level: 1, text: `Dataverse health check: ${o.client}` },
    { kind: "p", runs: [`Environment ${o.envName}, checked ${when(run.at)} UTC${o.preparedBy ? (", prepared by " + o.preparedBy) : ""}. The check only reads: nothing in the environment was changed.`] },
    { kind: "h", level: 2, text: "Executive summary" },
    { kind: "table", header: ["Measure", "Result"], keyColumn: true, rows: [
      [["Health score"], [{ text: run.coverage.score === null ? "Not enough checks ran for a score" : `${run.coverage.score} out of 100`, bold: true }]],
      [["Checks run"], [`${run.coverage.ran} of ${run.coverage.total}`]],
      [["Red"], [String(red.length)]],
      [["Amber"], [String(amber.length)]]
    ] },
    { kind: "p", runs: [changes(run)] }
  );
  const note = scopeNote(run);
  if (note) b.push({ kind: "p", runs: [{ text: note, bold: true, color: "934400" }] });
  const chart = ratingChart(run);
  if (chart) b.push({ kind: "image", name: "Findings by rating", ...chart, displayWidthCm: 14 });
  b.push(
    { kind: "h", level: 2, text: "By area" },
    { kind: "table", header: ["Area", "Red", "Amber", "Green", "Not run"], widths: [3600, 1300, 1300, 1300, 1300], rows: counts.map((a) => [[a.name], [String(a.red)], [String(a.amber)], [String(a.green)], [String(a.notRun)]]) }
  );
  if (red.length + amber.length) {
    b.push({ kind: "pagebreak" }, { kind: "h", level: 2, text: "What to do first" },
      { kind: "p", runs: [`Showing ${Math.min(10, red.length + amber.length)} of ${red.length + amber.length} open findings. Review red items first, then amber. Agree an owner and recheck after each fix.`] });
    for (const f of sorted([...red, ...amber]).slice(0, 10)) b.push({ kind: "bullet", runs: [{ text: `${RATING[f.rating]} · ${f.title}: `, color: INK[f.rating]!, bold: true }, said(f)] });
  }
  b.push({ kind: "pagebreak" }, { kind: "h", level: 2, text: "Findings" });
  for (const a of counts) {
    const fs = sorted(run.findings.filter((f) => (areaOf.get(f.id) ?? "configuration") === a.area));
    b.push({ kind: "h", level: 3, text: a.name }, { kind: "table", header: ["Check", "What was found", "Rating"], widths: [2600, 5400, 1200], rows: fs.map((f) => [[{ text: f.title, bold: true }, ...(f.change ? [` · ${f.change}`] : [])], [said(f)], ratingCell(f.rating)]) });
  }
  b.push({ kind: "h", level: 2, text: "How the score was calculated" },
    { kind: "p", runs: ["The score combines measured areas using their weights. At least half the eligible checks must run and a measured area must have a positive weight. One check can cover several findings, so finding counts can differ from coverage."] });
  if (run.model) {
    const { red, amber, securityCap, weights } = run.model;
    b.push({ kind: "p", runs: [`Each measured area starts at 100 and by default loses ${red} points per red check and ${amber} per amber check, down to zero. A red security check caps the overall score at ${securityCap}.`] },
      { kind: "table", header: ["Area", "Weight"], rows: (Object.keys(weights) as Area[]).map(area => [[AREA_NAMES[area]], [String(weights[area])]]) });
    const custom = Object.entries(run.model.overrides ?? {});
    if (custom.length) b.push({ kind: "table", header: ["Custom deductions", "Red", "Amber"],
      rows: custom.map(([id, cost]) => [[catalogue.find(c => c.id === id)?.name ?? id], [String(cost.red)], [String(cost.amber)]]) });
  }
  return buildDocx(b, { author: o.preparedBy, title: `Dataverse health check: ${o.client}`, footer: `${o.client} · ${o.envName} · ${when(run.at)}` });
}

/** Every environment's full runs as flat tables for Power BI. Pure. */
export function powerBiTables(envs: { id: string; name: string; runs: SavedRun[] }[]) {
  const runs: { environment: string; run: string; at: string; score: number | null; ran: number; total: number; red: number; amber: number }[] = [];
  const checks: { environment: string; run: string; at: string; check: string; title: string; area: string; rating: string; change: string }[] = [];
  for (const e of envs)
    for (const r of e.runs.filter((x) => !x.incomplete && !x.subset)) {
      runs.push({ environment: e.name, run: r.id, at: r.at, score: r.coverage.score, ran: r.coverage.ran, total: r.coverage.total, red: r.findings.filter((f) => f.rating === "red").length, amber: r.findings.filter((f) => f.rating === "amber").length });
      for (const f of r.findings) checks.push({ environment: e.name, run: r.id, at: r.at, check: f.id, title: f.title, area: AREA_NAMES[areaOf.get(f.id) ?? "configuration"], rating: RATING[f.rating] ?? f.rating, change: f.change ?? "" });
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
    sheet("Checks", t.checks, ["environment", "run", "at", "check", "title", "area", "rating", "change"])
  ], { title: "Health check for Power BI" });
}

/** Offline, read-only report. All finding text is escaped and the only script filters local markup. */
export function healthHtml(run: SavedRun, o: ReportDetails & { envName: string }): string {
  const esc = (v: string) => v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const rows = supportingRows(run);
  const script = `
    const byId = id => document.getElementById(id);
    const rows = [...document.querySelectorAll('article')];
    function update() {
      let count = 0;
      for (const row of rows) {
        row.hidden = ['area','rating','change'].some(k => byId(k).value && row.dataset[k] !== byId(k).value)
          || !row.textContent.toLowerCase().includes(byId('query').value.trim().toLowerCase());
        if (!row.hidden) count++;
      }
      byId('count').textContent = count + ' of ' + rows.length + ' findings';
    }
    byId('filters').oninput = update;
    byId('reset').onclick = () => { document.querySelectorAll('select,input').forEach(el => el.value = ''); update(); };
    byId('expand').onclick = () => {
      const shown = rows.filter(r => !r.hidden).map(r => r.querySelector('details'));
      const open = shown.some(d => !d.open);
      shown.forEach(d => d.open = open);
    };
    byId('print').onclick = () => window.print();
    let closed = [];
    window.onbeforeprint = () => { closed = [...document.querySelectorAll('details:not([open])')]; closed.forEach(d => d.open = true); };
    window.onafterprint = () => closed.forEach(d => d.open = false);
    update();`;
  const hash = createHash("sha256").update(script).digest("base64");
  const colour = o.branding?.colour && /^#[0-9a-f]{6}$/i.test(o.branding.colour) ? o.branding.colour : "#184566";
  const filter = (key: string, label: string, values: string[]) =>
    `<label>${label}<select id="${key}"><option value="">All</option>${[...new Set(values)].filter(Boolean).map(v => "<option>" + esc(v) + "</option>").join("")}</select></label>`;
  const note = (label: string, text?: string) => text ? `<p><b>${label}</b> ${esc(text)}</p>` : "";
  return `<!doctype html><html lang="en-GB"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${hash}'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(o.client)} · Dataverse health check</title>
<style>
*{box-sizing:border-box;min-width:0}body{margin:auto;max-width:1080px;padding:clamp(12px,4vw,42px);font:15px/1.5 system-ui;background:#f2f5f9;color:#162d45;overflow-wrap:anywhere}
header,article,section,aside{background:white;padding:18px 22px;border-radius:16px;box-shadow:0 3px 12px #1832480d;margin-bottom:14px}
header{background:${colour};color:white;padding:26px}h1,h2,p{margin:5px 0}h1{line-height:1.2}h2{font-size:18px}
aside,#filters,nav{display:flex;flex-wrap:wrap;gap:12px;align-items:end}aside div,label{flex:1 1 120px}strong{display:block;font-size:26px}
input,button,select{font:inherit;background:white;border:1px solid #a5b6c9;border-radius:9px;color:inherit;padding:9px 12px}button,summary{cursor:pointer}input,select{width:100%;display:block}button:hover,summary:hover{color:${colour}}nav{margin-top:14px}
small,summary,label{font-weight:600}article{border-left:5px solid #71839b}article[data-rating=Red]{border-color:#bb3740}article[data-rating=Amber]{border-color:#d38b14}article[data-rating=Green]{border-color:#18815a}
details{margin-top:10px}details div{border-top:1px solid #dee6ef;padding:8px 0}#count{margin:16px 0}
@media print{body{padding:0;background:white}header{color:#162d45;background:white}section,summary{display:none}article{break-inside:avoid;box-shadow:none}}
</style>
<header>${esc(o.branding?.productName ?? "Admin Console")} · Dataverse health check
<h1>${esc(o.client)}</h1><p>${esc(o.envName)} · ${esc(when(run.at))} UTC</p>${note("Prepared by", o.preparedBy)}</header>
<aside><div>Score<strong>${run.coverage.score ?? "Unscored"}</strong></div><div>Checks run<strong>${run.coverage.ran} / ${run.coverage.total}</strong></div>
${Object.entries(RATING).map(([k,v]) => "<div>" + v + "<strong>" + rows.filter(f => f.rating === k).length + "</strong></div>").join("")}</aside>
<p>${esc(changes(run))}</p><p>${esc(scopeNote(run))}</p>
<p>Counts describe findings. One check may produce several findings. Supporting detail depends on what the run saved.</p>
<section><div id="filters"><label>Search<input id="query" type="search" placeholder="Find a check"></label>
${filter("area","Area", rows.map(f => f.area))}${filter("rating","Rating",Object.values(RATING))}${filter("change","Change",rows.map(f => f.change ?? ""))}</div>
<nav><button id="reset">Clear filters</button><button id="expand">Expand / collapse details</button><button id="print">Print / save PDF</button></nav></section>
<p id="count" role="status"></p>
${rows.map(f => "<article data-area=\"" + esc(f.area) + "\" data-rating=\"" + esc(RATING[f.rating]!) + "\" data-change=\"" + esc(f.change ?? "") + "\">\n<small>" + esc(f.area) + " · " + esc(RATING[f.rating]!) + " " + esc(f.change ?? "") + "</small><h2>" + esc(f.title) + "</h2><p>" + esc(said(f)) + "</p>\n<details><summary>Supporting detail</summary>" + note("Check ID",f.id) + "\n" + f.notes.map(n => "<div>" + note("Source", n.source) + note("Observation",n.observation) + note("Rating criteria",n.rule) + note("Recommendation",n.advice) + note("Effort",n.effort) + note("Evidence examples counted",n.count?.toString()) + "</div>").join("") + "</details></article>").join("")}
<script>${script}</script></html>`;
}
