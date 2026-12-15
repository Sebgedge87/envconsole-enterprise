import { checkGuide } from "./guide.js";
import { createHash } from "node:crypto";
import { buildDocx, type Block } from "../../../platform/documents/docx.js";
import { ragDonutSvg, svgToPng } from "../../../platform/documents/reportcharts.js";
import type { Finding } from "./deprecated.js";

import type { Branding } from "../../../platform/directory/directory.js";
import { buildXlsx } from "../../../platform/documents/xlsx.js";
import type { ScoreModel } from "../../../platform/health/score.js";
import { catalogue } from "./catalogue.js";
import { deprecated } from "./deprecated.js";

interface SavedReview {
  model?: ScoreModel;
  at: string;
  incomplete: boolean;
  subset: boolean;
  coverage: { score: number | null; ran: number; total: number };
  findings: Finding[];
}

/** Use the saved score and evidence, including unreadable findings and stopped runs. */
export function healthDocument(environment: string, run: SavedReview, brand: Branding) {
  const title = "Dataverse health check – " + environment;
  const { ran, total, score } = run.coverage;
  const blocks: Block[] = [
    { kind: "p", runs: [{ text: brand.productName, bold: true, color: brand.colour.replace("#", "") }] },
    { kind: "h", level: 1, text: title },
    { kind: "p", runs: [run.at, run.subset ? " · Selected checks" : " · Full selection", run.incomplete ? " · Stopped early" : ""] },
    { kind: "p", runs: [`Checks run: ${ran} of ${total}. Saved score: ${score == null ? "unavailable" : score + "/100"}.`] }
  ];
  if (run.findings.some(f => f.rating !== "not-run" && f.rating !== "info")) {
    const chart = svgToPng(ragDonutSvg(run.findings));
    if (chart) blocks.push({ kind: "image", name: "ratings.png", ...chart, displayWidthCm: 12 });
  }
  const actions = recommendations(run);
  if (actions.length) {
    blocks.push({ kind: "h", level: 2, text: "Top recommendations" });
    for (const f of actions) blocks.push({ kind: "bullet", runs: [{ text: f.title + " – ", bold: true }, f.recommendation!] });
  }
  const groups = grouped(run);
  for (const [area, findings] of groups) {
    blocks.push({ kind: "h", level: 2, text: area });
    for (const f of findings) blocks.push(
      { kind: "h", level: 3, text: (f.rating === "not-run" ? "Not run" : f.rating.toUpperCase()) + " · " + f.title + (f.change ? " – " + f.change : "") },
      { kind: "p", runs: [f.detail] },
      ...(f.criteria ? [{ kind: "p" as const, runs: ["Rating rules – " + f.criteria] }] : [])
    );
  }
  blocks.push({ kind: "h", level: 2, text: "How the score was calculated" },
    { kind: "p", runs: ["Only measured areas count. A score requires at least half the catalogue to have run. The chart counts findings, so one check can contribute several readings."] });
  if (run.model) {
    const { red, amber, securityCap, weights } = run.model;
    blocks.push({ kind: "p", runs: [`Each area starts at 100. Each red check deducts ${red} points and each amber deducts ${amber}, down to zero. ${securityCap === null ? "No security cap applies." : "A red security check caps the weighted score at " + securityCap + "."} Zero-weight areas are excluded.`] },
      { kind: "table", header: ["Area", "Relative weight"], rows: Object.entries(weights).map(([area, weight]) => [[area], [String(weight)]]) });
  }
  for (const [id, rule] of Object.entries(run.model?.checks ?? {})) {
    const name = catalogue.find(c => c.id === id)?.name ?? id;
    blocks.push({ kind: "p", runs: [name + " – " + (rule.off ? "Excluded from scoring" : `Red: ${rule.red ?? run.model!.red}, amber: ${rule.amber ?? run.model!.amber}`)] });
  }
  return buildDocx(blocks, { title, author: brand.productName, footer: brand.productName });
}

function areaOf(f: Finding) {
  const check = deprecated.probes.some(p => p.id === f.id) ? deprecated : catalogue.find(c => c.id === f.id);
  const name = check?.area ?? "other";
  return name[0]!.toUpperCase() + name.slice(1);
}

export function findingsWorkbook(environment: string, run: SavedReview, brand: Branding) {
  const { ran, total, score } = run.coverage;
  return buildXlsx([
    { name: "Review", widths: [25, 48], rows: [
      ["Environment", environment], ["Run date", run.at], ["Selection", run.subset ? "Selected checks" : "Full selection"],
      ["Stopped early", run.incomplete ? "Yes" : "No"], ["Checks run", ran], ["Catalogue size", total], ["Score", score ?? "Unavailable"]
    ] },
    { name: "Findings", widths: [22, 40, 40, 16, 18, 90, 70, 70, 18], freezeRow: 2, filter: "A1:I" + (run.findings.length + 1),
      rows: [["Area", "ID", "Finding", "Rating", "Change", "Details", "Rating rules", "Recommendation", "Excluded"].map(v => ({ v, s: "head" as const })),
        ...run.findings.map(f => [areaOf(f), f.id, f.title, f.rating, f.change ?? "", { v: f.detail, s: "wrap" as const }, f.criteria, f.recommendation, f.excluded ? "Yes" : ""])] }
  ], { title: "Dataverse health – " + environment, brand: brand.colour });
}
const esc = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const rank = { red: 0, amber: 1, "not-run": 2, green: 3, info: 4 };
const labels = { red: "Red", amber: "Amber", green: "Green", info: "Information", "not-run": "Not run" };

function recommendations(run: SavedReview) {
  return run.findings.filter(f => f.recommendation && (f.rating === "red" || f.rating === "amber"))
    .sort((a, b) => rank[a.rating] - rank[b.rating]).slice(0, 10);
}

function grouped(run: SavedReview) {
  const groups = new Map<string, Finding[]>();
  for (const finding of [...run.findings].sort((a, b) => rank[a.rating] - rank[b.rating])) {
    const area = areaOf(finding);
    if (!groups.has(area)) groups.set(area, []);
    groups.get(area)!.push(finding);
  }
  return groups;
}

// The original report's search, rating selection and full print view. No review data in executable code.
const filters = `(() => {
  const bar = document.querySelector("#filters"), search = bar.querySelector("input[type=search]");
  const rows = [...document.querySelectorAll("article")], areas = [...document.querySelectorAll(".area")];
  const open = [...document.querySelectorAll("details")];
  let previous = [];
  function apply() {
    const enabled = new Set([...bar.querySelectorAll("input:checked")].map(c => c.value));
    const term = search.value.trim().toLowerCase();
    for (const row of rows) row.hidden = !enabled.has(row.dataset.rating) || !row.textContent.toLowerCase().includes(term);
    for (const area of areas) area.hidden = !area.querySelector("article:not([hidden])");
    bar.querySelector("output").textContent = "Showing " + rows.filter(row => !row.hidden).length + " of " + rows.length + " findings";
  }
  bar.hidden = false;
  bar.addEventListener("input", apply);
  bar.querySelector("button").onclick = () => {
    search.value = "";
    bar.querySelectorAll("input[type=checkbox]").forEach(c => c.checked = true);
    apply();
  };
  addEventListener("beforeprint", () => {
    previous = open.map(d => d.open);
    [...rows, ...areas].forEach(el => el.hidden = false);
    open.forEach(d => d.open = true);
  });
  addEventListener("afterprint", () => { open.forEach((d,i) => d.open = previous[i]); apply(); });
  apply();
})();`;

/** A self-contained HTML attachment. All findings remain readable with scripts disabled. */
export function healthHtml(environment: string, run: SavedReview, brand: Branding) {
  const hash = createHash("sha256").update(filters).digest("base64");
  const colour = /^#[0-9a-f]{6}$/i.test(brand.colour) ? brand.colour : "#275b81";
  const { ran, total, score } = run.coverage;
  const actions = recommendations(run);
  const options = (Object.keys(rank) as Finding["rating"][]).map(key => {
    const count = run.findings.filter(f => f.rating === key).length;
    return count ? `<label><input type="checkbox" checked value="${key}"> ${labels[key]} (${count})</label>` : "";
  }).join("");
  const chart = run.findings.some(f => ["red","amber","green"].includes(f.rating))
    ? `<img width="320" height="180" alt="Rated findings by colour" src="data:image/svg+xml;base64,${Buffer.from(ragDonutSvg(run.findings)).toString("base64")}">` : "";
  const sections = [...grouped(run)].map(([area, findings]) => `<section class="area"><h2>${esc(area)}</h2>
    ${findings.map(f => `<article data-rating="${esc(f.rating)}">
      <h3><span>${esc(labels[f.rating])}</span> ${esc(f.title)} ${f.change && !run.incomplete ? " · " + esc(f.change) : ""}</h3>
      <p>${esc(f.detail)}</p>${f.excluded ? "<p>Excluded from scoring</p>" : ""}
      ${f.criteria ? `<details><summary>How this was rated</summary>${esc(f.criteria)}</details>` : ""}
    </article>`).join("")}</section>`).join("");
  return `<!doctype html><html lang="en-GB"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'sha256-${hash}'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Dataverse health – ${esc(environment)}</title>
<style>
body{margin:auto;padding:clamp(1rem,4vw,3rem);max-width:62rem;font:1rem/1.55 system-ui;color:#20354a;overflow-wrap:anywhere}
header{border-top:7px solid ${colour};padding-top:1rem;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap}
h1,h2,h3,p{margin:.6rem 0}h2{margin-top:1.6rem}h3{font-size:1rem}img{max-width:100%;height:auto}
article{break-inside:avoid;border-top:1px solid #d3dfe7;padding:.6rem 0}span{display:inline-block;background:#e7eff5;border-radius:5px;padding:.1rem .5rem;margin-right:.5rem}
[data-rating=red] span{background:#ffdfda;color:#8f2114}[data-rating=amber] span{background:#ffedc5;color:#704500}[data-rating=green] span{background:#dbf1e5;color:#115738}
#filters{padding:1rem;background:#edf3f8;border-radius:8px}label,output{display:inline-block;margin:.3rem .6rem .3rem 0}
input,button{font:inherit;max-width:100%;box-sizing:border-box}button,summary{cursor:pointer}details{color:#405c72}
@media print{#filters{display:none}h2{break-after:avoid}body{padding:0;font-size:10pt}}
</style></head><body>
<header><div><strong>${esc(brand.productName)}</strong><h1>Dataverse health · ${esc(environment)}</h1>
<p>${esc(run.at)} · ${run.subset ? "Selected checks" : "Full selection"}${run.incomplete ? " · Stopped early" : ""}</p>
<p>Saved score <strong>${score == null ? "unavailable" : esc(score) + "/100"}</strong> · ${esc(ran)} of ${esc(total)} catalogue checks ran</p></div>${chart}</header>
${actions.length ? `<h2>Top recommendations</h2><ol>${actions.map(f => `<li><strong>${esc(f.title)}</strong> – ${esc(f.recommendation)}</li>`).join("")}</ol>` : ""}
<h2>Findings</h2><div id="filters" hidden><label>Search <input type="search"></label>${options}
<button type="button">Reset</button> <output aria-live="polite"></output></div>
${sections || "<p>No findings were recorded.</p>"}
<h2>How this review was done</h2><p>Results reflect access at the time of the review. Information counts towards coverage only. The chart counts rated findings. A single check can produce multiple findings.</p>
${run.model ? `<p>Each scored area starts at 100. Default deductions are ${esc(run.model.red)} for red and ${esc(run.model.amber)} for amber. Security cap: ${esc(run.model.securityCap ?? "none")}. A score requires at least half the catalogue to run.</p>` : ""}
<script>${filters}</script></body></html>`;
}

/** Include the plan's outstanding checks explicitly so catalogue coverage is visible. */
export function catalogueWorkbook(checks: { id: string; area: string; name: string; version: number }[],
  available: Set<string>, brand: Branding) {
  return buildXlsx([{ name: "Dataverse checks", widths: [24, 46, 24, 70, 75, 50, 12], freezeRow: 2,
    filter: "A1:G" + (checks.length + 1),
    rows: [["Area", "Check", "Availability", "What it reads", "Rating rules", "Check ID", "Version"].map(v => ({ v, s: "head" as const })),
      ...checks.map(c => {
        const guide = checkGuide.get(c.id);
        return [c.area, c.name, available.has(c.id) ? "Available" : "Not yet implemented",
          { v: guide?.reads ?? "", s: "wrap" as const }, { v: guide?.criteria ?? "", s: "wrap" as const }, c.id, c.version];
      })] }], { title: "Dataverse check catalogue", brand: brand.colour });
}
