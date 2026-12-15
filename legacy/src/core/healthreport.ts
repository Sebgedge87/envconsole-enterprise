import type { CsvTable } from "./sheetexport.js";
import { areaScoresSvg, ragDonutSvg, scoresSvg } from "./reportcharts.js";
import { healthScore } from "./healthscore.js";
import { getLogo } from "./branding.js";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { AREAS, excludedSummary, topRecommendations, type EnvHealthCheck, type Finding, type Rag } from "./health.js";
import { AZURE_HOW, AZURE_PLANNED } from "./healthmore.js";
import { dataHome, writeSecure } from "./secure.js";

/** Client-facing health check report: one self-contained HTML file (print or save as PDF). */

/** Text made safe to put in HTML. Shared with the other branded reports (auditsummary.ts). */
export const esc = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/**
 * The branded report look (colours, cover, tiles, tables, Red/Amber/Green badges, print layout),
 * shared by the health check report and the audit summary so they match.
 */
export const REPORT_CSS = `.tile.span2{grid-column:span 2}.tile .sv{white-space:nowrap}.tile .sv span{font-size:12px;font-weight:400;color:var(--muted)}
.charts{display:flex;flex-wrap:wrap;gap:16px;margin:8px 0 16px}.charts figure{margin:0;border:1px solid var(--line);border-radius:10px;padding:10px 12px}.charts figure.wide{flex:1 1 560px}.charts svg{max-width:100%;height:auto}.charts figcaption{font-size:12px;color:var(--muted)}
.filters{position:sticky;top:0;z-index:2;display:flex;flex-wrap:wrap;gap:10px 14px;align-items:center;background:#fff;border:1px solid var(--line);border-radius:10px;padding:10px 14px;margin:20px 0;font-size:13px}.filters input[type=search],.filters select,.filters button{font:inherit;padding:5px 8px;border:1px solid var(--line);border-radius:6px;background:#fff}.filters button{cursor:pointer}
[hidden]{display:none!important}
@media print{.filters{display:none!important}}
:root{--blue:#0A4873;--pink:#BB1C73;--text:#22384E;--muted:#5B7086;--line:#DCE3EA;--soft:#F1F4F7}
*{box-sizing:border-box}
body{margin:0;background:#fff;color:var(--text);font:14px/1.55 Aptos,"Segoe UI",system-ui,sans-serif}
main{max-width:1040px;margin:0 auto;padding:40px 32px 64px}
h1,h2,h3,h4{color:var(--blue);margin:0;font-family:Aptos,"Segoe UI",system-ui,sans-serif}
h1{font-size:32px;line-height:1.2}h2{font-size:22px;margin:40px 0 12px;padding-top:20px;border-top:2px solid var(--line)}h3{font-size:17px;margin:28px 0 10px}h4{font-size:15px}
.cover{display:flex;justify-content:space-between;align-items:flex-start;gap:24px;margin-bottom:24px}
.cover img{height:44px}
.eyebrow{font-size:12px;font-weight:600;letter-spacing:.12em;text-transform:uppercase;color:var(--pink);margin-bottom:6px}
.muted{color:var(--muted)}.small{font-size:12px}.mono{font-family:Consolas,monospace;font-size:12px}
table{width:100%;border-collapse:collapse;font-size:13px;margin:8px 0}
th,td{padding:7px 10px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}
thead th{background:var(--soft);color:var(--blue);font-weight:600}
.rag{display:inline-block;min-width:54px;text-align:center;padding:2px 9px;border-radius:999px;font-size:11px;font-weight:700;letter-spacing:.02em}
.rag.red{background:#C62828;color:#fff}.rag.amber{background:#F2A900;color:#3A2A00}.rag.green{background:#16794C;color:#fff}.rag.info{background:var(--soft);color:var(--muted)}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin:12px 0}
.tile{border:1px solid var(--line);border-radius:10px;padding:12px 14px}
.tile .k{font-size:12px;color:var(--muted)}.tile .v{font-size:26px;font-weight:600;color:var(--blue)}
.finding{border:1px solid var(--line);border-left:5px solid var(--line);border-radius:8px;padding:12px 16px;margin:12px 0;break-inside:avoid}
.finding.red{border-left-color:#C62828}.finding.amber{border-left-color:#F2A900}.finding.green{border-left-color:#16794C}
.fhead{display:flex;align-items:center;gap:10px;flex-wrap:wrap}.fhead .meta{margin-left:auto;font-size:12px;color:var(--muted)}
.finding p{margin:6px 0}
.ev{margin-top:8px}
.matrix td.c{text-align:center}
.note{background:var(--soft);border-radius:8px;padding:10px 14px;font-size:13px}
@media print{main{padding:0;max-width:none}h2{break-before:page;border-top:0}h2.first{break-before:auto}.finding{break-inside:avoid}a{color:inherit;text-decoration:none}}
`;
const RAG_LABEL: Record<Rag, string> = { red: "Red", amber: "Amber", green: "Green", info: "Info" };
const pill = (r: Rag) => `<span class="rag ${r}">${RAG_LABEL[r]}</span>`;
const EFFORT: Record<string, string> = { S: "Small", M: "Medium", L: "Large" };

export interface ReportOptions {
  /** Client name for the cover. */
  client?: string;
  /** Who prepared it, e.g. "FormusPro". */
  preparedBy?: string;
  /** The logo as a data: URI, so the file stands alone. */
  logoDataUri?: string;
  /** Evidence rows per finding before "and N more". */
  maxEvidence?: number;
}

/**
 * The report's own script: filters (rating, environment, search), hiding the evidence, and a count. Without
 * it (or when printing) everything is shown, apart from passed checks being hidden to start with on screen.
 */
const REPORT_SCRIPT = `(function(){
var bar=document.getElementById("filters");if(!bar)return;bar.hidden=false;
var fs=[].slice.call(document.querySelectorAll(".finding")),q=document.getElementById("f-q"),env=document.getElementById("f-env"),count=document.getElementById("f-count");
function apply(){var on={};[].forEach.call(bar.querySelectorAll("[data-rag-toggle]"),function(b){on[b.getAttribute("data-rag-toggle")]=b.checked});
var t=(q.value||"").toLowerCase(),e=env?env.value:"",n=0;
fs.forEach(function(f){var show=on[f.dataset.rag]!==false&&(!e||f.dataset.env===e)&&(!t||f.dataset.text.indexOf(t)>=0);f.hidden=!show;if(show)n++});
[].forEach.call(document.querySelectorAll(".area-block"),function(a){a.hidden=!a.querySelector(".finding:not([hidden])")});
count.textContent="Showing "+n+" of "+fs.length+" findings"}
bar.addEventListener("input",apply);bar.addEventListener("change",apply);
var fold=document.getElementById("f-fold"),open=true;fold.addEventListener("click",function(){open=!open;[].forEach.call(document.querySelectorAll("details.ev-fold"),function(d){d.open=open});fold.textContent=open?"Hide evidence":"Show evidence"});
addEventListener("beforeprint",function(){fs.forEach(function(f){f.hidden=false});[].forEach.call(document.querySelectorAll(".area-block"),function(a){a.hidden=false});[].forEach.call(document.querySelectorAll("details"),function(d){d.open=true})});
addEventListener("afterprint",apply);apply()})();`;

/** Most items written into the report for one finding. */
const ALL_MAX = 500;

function findingHtml(f: Finding, max: number, env = ""): string {
  const groups = new Set(f.evidence.map((e) => e.group).filter(Boolean));
  const showGroup = groups.size > 1;
  const rows = f.evidence.slice(0, max);
  // The rest are in the file too (folded away), so a client reading it has the full list.
  const rest = f.evidence.slice(max, ALL_MAX);
  const row = (e: Finding["evidence"][number]) => `<tr>${showGroup ? `<td class="mono">${esc(e.group ?? "")}</td>` : ""}<td>${esc(e.label)}</td><td class="muted">${esc(e.detail ?? "")}</td></tr>`;
  const text = `${f.title} ${f.summary} ${f.recommendation ?? ""}`.toLowerCase();
  return `<section class="finding ${f.rag}" data-rag="${f.rag}" data-env="${esc(env)}" data-text="${esc(text)}">
<div class="fhead">${pill(f.rag)}<h4>${esc(f.title)}</h4>${f.effort ? `<span class="meta">Effort: ${EFFORT[f.effort]}${f.quickWin ? " · quick win" : ""}</span>` : ""}</div>
<p>${esc(f.summary)}</p>
${f.error ? `<p class="muted">This check couldn't run: ${esc(f.error)}</p>` : ""}
${f.recommendation && (f.rag === "red" || f.rag === "amber") ? `<p><strong>Recommendation:</strong> ${esc(f.recommendation)}</p>` : ""}
${rows.length ? `<details class="ev-fold" open><summary class="muted small">Evidence (${f.evidence.length.toLocaleString("en-GB")})</summary><table class="ev"><thead><tr>${showGroup ? "<th>Group</th>" : ""}<th>Item</th><th>Detail</th></tr></thead><tbody>${rows.map(row).join("")}</tbody></table>${rest.length ? `<details class="more"><summary class="muted small">Show all ${f.evidence.length.toLocaleString("en-GB")}</summary><table class="ev"><tbody>${rest.map(row).join("")}</tbody></table>${f.evidence.length > ALL_MAX ? `<p class="muted small">The first ${ALL_MAX.toLocaleString("en-GB")} are listed; the rest are in the CSV export.</p>` : ""}</details>` : ""}</details>` : ""}
${f.criteria ? `<p class="muted small">How it's rated: ${esc(f.criteria)}</p>` : ""}
</section>`;
}

/** The health check as a branded HTML report (prints to PDF): summary, ratings by area, top recommendations, every finding with its evidence, and how the review was done. */
export function renderHealthHtml(checks: EnvHealthCheck[], opts: ReportOptions = {}): string {
  const max = opts.maxEvidence ?? 25;
  const date = new Date(checks[0]?.ranAt ?? Date.now()).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
  const top = topRecommendations(checks, 10);
  const multi = checks.length > 1;
  const count = (r: Rag) => checks.reduce((t, c) => t + c.findings.filter((f) => f.rag === r && !f.error).length, 0);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(opts.client ? `${opts.client} — ` : "")}System health check ${esc(date)}</title>
<style>
${REPORT_CSS}</style></head><body><main>

<div class="cover">
  <div>
    <div class="eyebrow">System health check</div>
    <h1>${esc(opts.client || "Dynamics 365 / Power Platform")}</h1>
    <p class="muted">${esc(date)} · ${checks.length} environment${checks.length === 1 ? "" : "s"}${opts.preparedBy ? ` · prepared by ${esc(opts.preparedBy)}` : ""}</p>
  </div>
  ${opts.logoDataUri ? `<img src="${esc(opts.logoDataUri)}" alt="${esc(opts.preparedBy ?? "")}">` : ""}
</div>

<h2 class="first">Summary</h2>
<div class="tiles">
  <div class="tile${multi ? " span2" : ""}"><div class="k">Health score</div>${checks.map((c) => { const sc = c.score ?? healthScore(c.areas); return `<div class="v sv">${sc.value === null ? "–" : sc.value}<span> /100 · ${esc(sc.label)}${multi ? ` · ${esc(c.label)}` : ""}</span></div>`; }).join("")}</div>
  <div class="tile"><div class="k">Overall</div><div class="v">${checks.map((c) => pill(c.overall)).join(" ")}</div></div>
  <div class="tile"><div class="k">Red findings</div><div class="v">${count("red")}</div></div>
  <div class="tile"><div class="k">Amber findings</div><div class="v">${count("amber")}</div></div>
  <div class="tile"><div class="k">Checks passed</div><div class="v">${count("green")}</div></div>
</div>
<div class="charts">
  <figure>${ragDonutSvg(checks)}<figcaption>Findings by rating</figcaption></figure>
  ${multi ? `<figure>${scoresSvg(checks)}<figcaption>Health score by environment</figcaption></figure>` : checks[0] ? `<figure class="wide">${areaScoresSvg(checks[0])}<figcaption>Score by area (out of 100)</figcaption></figure>` : ""}
</div>
<table class="matrix"><thead><tr><th>Area</th>${checks.map((c) => `<th>${esc(c.label)}</th>`).join("")}</tr></thead><tbody>
${AREAS.filter((a) => checks.some((c) => c.areas.some((x) => x.id === a.id && !x.notRun))).map((a) => `<tr><th scope="row">${esc(a.name)}<div class="muted small">${esc(a.about)}</div></th>${checks.map((c) => { const r = c.areas.find((x) => x.id === a.id); return !r || r.notRun ? `<td class="c"><span class="muted small">Not run</span></td>` : `<td class="c">${pill(r.rag)}<div class="muted small">${r.red} red · ${r.amber} amber</div></td>`; }).join("")}</tr>`).join("")}
</tbody></table>

<h3>Top recommendations</h3>
${top.length ? `<table><thead><tr><th>#</th><th>Rating</th>${multi ? "<th>Environment</th>" : ""}<th>Finding</th><th>Recommendation</th><th>Effort</th></tr></thead><tbody>
${top.map((t, i) => `<tr><td>${i + 1}</td><td>${pill(t.finding.rag)}</td>${multi ? `<td>${esc(t.env)}</td>` : ""}<td><strong>${esc(t.finding.title)}</strong><div class="muted small">${esc(t.finding.summary)}</div></td><td>${esc(t.finding.recommendation)}</td><td>${EFFORT[t.finding.effort ?? "M"]}${t.finding.quickWin ? "<div class='muted small'>quick win</div>" : ""}</td></tr>`).join("")}
</tbody></table>` : `<p>No red or amber findings.</p>`}

<div class="filters" id="filters" hidden>
  <strong>Show</strong>
  <label><input type="checkbox" data-rag-toggle="red" checked> Red</label>
  <label><input type="checkbox" data-rag-toggle="amber" checked> Amber</label>
  <label><input type="checkbox" data-rag-toggle="info" checked> Info</label>
  <label><input type="checkbox" data-rag-toggle="green"> Passed</label>
  ${multi ? `<select id="f-env" aria-label="Environment"><option value="">All environments</option>${checks.map((c) => `<option>${esc(c.label)}</option>`).join("")}</select>` : ""}
  <input type="search" id="f-q" placeholder="Search findings" aria-label="Search findings">
  <button type="button" id="f-fold">Hide evidence</button>
  <span class="muted small" id="f-count"></span>
</div>

${checks
  .map(
    (c) => `<h2>${esc(c.label)}</h2>
<p class="muted">${esc(c.url)} · ${c.managed ? "managed (test or production)" : "unmanaged (development)"} · checked ${esc(new Date(c.ranAt).toUTCString())} · activity over the last ${c.days} days</p>
${excludedSummary(c.excluded) ? `<p class="note">Microsoft's own components can't be changed, so they were left out of this review: ${esc(excludedSummary(c.excluded))}.</p>` : ""}
${c.inventory.length ? `<h3>What's in it</h3><table><tbody>${c.inventory.map((i) => `<tr><th scope="row">${esc(i.label)}</th><td>${esc(i.value)}</td></tr>`).join("")}</tbody></table>` : ""}
${AREAS.map((a) => {
  const fs = c.findings.filter((f) => f.area === a.id).sort((x, y) => ["red", "amber", "info", "green"].indexOf(x.rag) - ["red", "amber", "info", "green"].indexOf(y.rag));
  if (!fs.length) return "";
  const r = c.areas.find((x) => x.id === a.id);
  return `<div class="area-block"><h3>${r ? pill(r.rag) : ""} ${esc(a.name)}</h3><p class="muted">${esc(a.about)}</p>${fs.map((f) => findingHtml(f, max, c.label)).join("")}</div>`;
}).join("")}`
  )
  .join("")}

<h2>Not covered here: Azure</h2>
<p>${esc(AZURE_HOW)}</p>
<ul>${AZURE_PLANNED.map((x) => `<li><strong>${esc(x.name)}</strong>: ${esc(x.what)}</li>`).join("")}</ul>

<h2>How this review was done</h2>
<p>The console read each environment's configuration and recent activity through the Dataverse Web API, signed in with a read-only account. Nothing was changed. Business records were not read; only counts, settings, configuration and job, flow and plugin history. Microsoft's own (first-party) components, which can't be changed, were left out: flows, workflows and plugins from Microsoft solutions, Microsoft plugin code, and the platform's own system jobs.</p>
<p><span class="rag red">Red</span> needs attention soon (risk to security, data or operations). <span class="rag amber">Amber</span> should be planned in. <span class="rag green">Green</span> passed. <span class="rag info">Info</span> is for information. Each finding states how it was rated. Effort is a rough guide: Small is hours, Medium days, Large a project.</p>
<p class="note">Activity-based checks cover the last ${checks[0]?.days ?? 30} days (flow runs and plugin logs, the last 7). Plugin findings need plugin trace logging set to Exceptions or All. Results reflect the permissions of the account used.</p>
</main><script>${REPORT_SCRIPT}</script></body></html>`;
}

/** One row per finding, for Excel. */
export function renderHealthCsv(checks: EnvHealthCheck[]): string {
  const q = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const head = ["environment", "area", "check", "rating", "title", "summary", "recommendation", "effort", "quick_win", "evidence_count", "evidence", "error"];
  const rows = checks.flatMap((c) =>
    c.findings.map((f) =>
      [c.label, AREAS.find((a) => a.id === f.area)?.name, f.id, f.rag, f.title, f.summary, f.recommendation, f.effort, f.quickWin ? "yes" : "", f.evidence.length, f.evidence.map((e) => `${e.label}${e.detail ? ` (${e.detail})` : ""}`).join("; "), f.error]
        .map(q)
        .join(",")
    )
  );
  return [head.join(","), ...rows].join("\r\n") + "\r\n";
}

/**
 * The health check for Excel: a Findings sheet (one row per finding, worst first) and an Evidence sheet
 * (one row per item behind a finding: each job, layer, plugin, person…), grouped by environment, area
 * and check.
 */
export function healthTables(checks: EnvHealthCheck[]): CsvTable[] {
  const q = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const line = (r: unknown[]) => r.map(q).join(",");
  const order = ["red", "amber", "info", "green"];
  const area = (id: string) => AREAS.find((a) => a.id === id)?.name ?? id;
  const sorted = checks.flatMap((c) => c.findings.map((f) => ({ c, f }))).sort((a, b) => order.indexOf(a.f.rag) - order.indexOf(b.f.rag));
  const findings = [
    line(["Environment", "Rating", "Area", "Finding", "Summary", "Recommendation", "Effort", "Quick win", "Items", "How it's rated", "Couldn't run"]),
    ...sorted.map(({ c, f }) => line([c.label, f.rag, area(f.area), f.title, f.summary, f.recommendation, f.effort ?? "", f.quickWin ? "Yes" : "", f.evidence.length, f.criteria, f.error ?? ""]))
  ];
  const evidence = [
    line(["Environment", "Area", "Finding", "Rating", "Group", "Item", "Detail"]),
    ...checks.flatMap((c) => c.findings.flatMap((f) => f.evidence.map((e) => line([c.label, area(f.area), f.title, f.rag, e.group ?? "", e.label, e.detail ?? ""]))))
  ];
  const envs = checks.map((c) => c.label).join(", ");
  return [
    { csv: findings.join("\r\n"), title: "Health check findings", subtitle: envs },
    { csv: evidence.join("\r\n"), title: "Evidence", subtitle: `Every item behind each finding · ${envs}` }
  ];
}

// ------------------------------------------------------------------ files


/** The FormusPro logo as a data: URI, so the report is one self-contained file. */
/** The logo for reports, as a data URI: yours if you've set one in Settings, otherwise FormusPro's. */
export function brandLogo(): string | undefined {
  const l = getLogo("light");
  return l ? `data:image/png;base64,${l.data.toString("base64")}` : undefined;
}

/** The same logo as PNG bytes with its size, for Word documents. */
export function brandLogoPng(): { data: Buffer; widthPx: number; heightPx: number } | undefined {
  const l = getLogo("light");
  return l ? { data: l.data, widthPx: l.widthPx, heightPx: l.heightPx } : undefined;
}

/** Keeps a copy of each run (~/.pcx/health/<env>-<date>.json) so a later review can show progress. */
export function saveSnapshot(check: EnvHealthCheck, dir = process.env.PCX_HEALTH_DIR || join(dataHome(), "health")): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, `${check.env.replace(/[^A-Za-z0-9_-]/g, "_")}-${check.ranAt.slice(0, 16).replace(/[:T]/g, "-")}.json`);
  writeSecure(file, JSON.stringify(check, null, 2));
  return file;
}
