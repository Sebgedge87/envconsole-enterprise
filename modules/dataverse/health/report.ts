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
  const groups = new Map<string, Finding[]>();
  for (const f of run.findings) {
    const area = areaOf(f);
    if (!groups.has(area)) groups.set(area, []);
    groups.get(area)!.push(f);
  }
  const rank = { red: 0, amber: 1, "not-run": 2, green: 3, info: 4 };
  for (const [area, findings] of groups) {
    blocks.push({ kind: "h", level: 2, text: area });
    for (const f of findings.sort((a,b) => rank[a.rating] - rank[b.rating])) blocks.push(
      { kind: "h", level: 3, text: (f.rating === "not-run" ? "Not run" : f.rating.toUpperCase()) + " · " + f.title + (f.change ? " – " + f.change : "") },
      { kind: "p", runs: [f.detail] }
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
    { name: "Findings", widths: [22, 40, 40, 16, 18, 90], freezeRow: 2, filter: "A1:F" + (run.findings.length + 1),
      rows: [["Area", "ID", "Finding", "Rating", "Change", "Details"].map(v => ({ v, s: "head" as const })),
        ...run.findings.map(f => [areaOf(f), f.id, f.title, f.rating, f.change ?? "", { v: f.detail, s: "wrap" as const }])] }
  ], { title: "Dataverse health – " + environment, brand: brand.colour });
}
