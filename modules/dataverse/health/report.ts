import { buildDocx, type Block } from "../../../platform/documents/docx.js";
import { ragDonutSvg, svgToPng } from "../../../platform/documents/reportcharts.js";
import type { Finding } from "./deprecated.js";

interface SavedReview {
  at: string;
  incomplete: boolean;
  subset: boolean;
  coverage: { score: number | null; ran: number; total: number };
  findings: Finding[];
}

/** Use the saved score and evidence, including unreadable findings and stopped runs. */
export function healthDocument(environment: string, run: SavedReview) {
  const title = "Dataverse health check – " + environment;
  const { ran, total, score } = run.coverage;
  const blocks: Block[] = [
    { kind: "h", level: 1, text: title },
    { kind: "p", runs: [run.at, run.subset ? " · Selected checks" : " · Full selection", run.incomplete ? " · Stopped early" : ""] },
    { kind: "p", runs: [`Checks run: ${ran} of ${total}. Saved score: ${score == null ? "unavailable" : score + "/100"}.`] }
  ];
  if (run.findings.some(f => f.rating !== "not-run")) {
    const chart = svgToPng(ragDonutSvg(run.findings));
    if (chart) blocks.push({ kind: "image", name: "ratings.png", ...chart, displayWidthCm: 12 });
  }
  for (const rating of ["red", "amber", "not-run", "green"] as const) {
    const items = run.findings.filter(f => f.rating === rating);
    if (!items.length) continue;
    blocks.push({ kind: "h", level: 2, text: `${rating === "not-run" ? "Not run" : rating.toUpperCase()} (${items.length})` });
    for (const f of items) blocks.push(
      { kind: "h", level: 3, text: f.title + (f.change ? " – " + f.change : "") },
      { kind: "p", runs: [f.detail] }
    );
  }
  return buildDocx(blocks, { title, author: "Env Console Enterprise" });
}
