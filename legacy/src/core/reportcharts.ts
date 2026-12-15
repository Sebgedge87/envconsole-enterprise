import { createRequire } from "node:module";
import type { EnvHealthCheck } from "./health.js";
import { healthScore } from "./healthscore.js";

/**
 * Charts for the written reports, drawn on the server with Apache ECharts (the same library the dashboard
 * uses) as SVG, so the HTML report shows them with no script and the Word report can embed them. Light theme
 * only, in the brand colours. Pure apart from ECharts itself.
 *
 * Where it's used: renderHealthHtml (healthreport.ts) inline, and renderHealthDocx (healthdoc.ts) as pictures
 * through svgToPng.
 */

type ECharts = {
  init: (dom: null, theme: null, opts: { renderer: "svg"; ssr: true; width: number; height: number }) => {
    setOption: (o: unknown) => void;
    renderToSVGString: () => string;
    dispose: () => void;
  };
};
let lib: ECharts | null = null;
/** ECharts, loaded on first use (it's only needed when a report is made). */
const echarts = (): ECharts => (lib ??= createRequire(import.meta.url)("echarts") as ECharts);

type Resvg = new (svg: string, opts: object) => { render: () => { asPng: () => Buffer; width: number; height: number } };
let resvg: Resvg | null | undefined;
/** resvg (SVG to PNG), loaded on first use; null when its native part isn't available on this machine. */
function resvgLib(): Resvg | null {
  if (resvg === undefined) {
    try {
      resvg = (createRequire(import.meta.url)("@resvg/resvg-js") as { Resvg: Resvg }).Resvg;
    } catch {
      resvg = null;
    }
  }
  return resvg;
}

/**
 * A chart's SVG as a PNG for Word (which needs a picture), drawn at twice the size so it stays sharp when
 * printed. Uses the machine's fonts. Returns null when the PNG can't be made, and the report goes without it.
 */
export function svgToPng(svgText: string): { data: Buffer; widthPx: number; heightPx: number } | null {
  const R = resvgLib();
  if (!R) return null;
  try {
    const img = new R(svgText, { fitTo: { mode: "zoom", value: 2 }, background: "#ffffff", font: { loadSystemFonts: true, defaultFontFamily: "Arial" } }).render();
    return { data: img.asPng(), widthPx: img.width, heightPx: img.height };
  } catch {
    return null;
  }
}

const INK = "#22384E", MUTED = "#5B7086", GRID = "#E3E8EE", BLUE = "#1F6FAE";
const RAG = { red: "#C62828", amber: "#B26A00", green: "#16794C" };
const FONT = "Aptos, 'Segoe UI', Arial, sans-serif";

/** Renders one ECharts option to an SVG string, with a title for screen readers. */
function svg(option: object, width: number, height: number, label: string): string {
  const chart = echarts().init(null, null, { renderer: "svg", ssr: true, width, height });
  try {
    chart.setOption({ animation: false, textStyle: { fontFamily: FONT, color: INK }, ...option });
    return chart.renderToSVGString().replace(/^<svg /, `<svg role="img" aria-label="${label.replace(/[<>&"]/g, "")}" `);
  } finally {
    chart.dispose();
  }
}

/** Each scored area's score (0–100), as horizontal bars coloured by band, for one environment. */
export function areaScoresSvg(check: EnvHealthCheck): string {
  const sc = check.score ?? healthScore(check.areas);
  const areas = [...sc.areas].reverse();
  const colour = (v: number) => (v >= 85 ? RAG.green : v >= 50 ? RAG.amber : RAG.red);
  return svg({
    grid: { left: 8, right: 40, top: 8, bottom: 8, containLabel: true },
    xAxis: { type: "value", max: 100, axisLabel: { color: MUTED, fontSize: 10 }, splitLine: { lineStyle: { color: GRID } } },
    yAxis: { type: "category", data: areas.map((a) => check.areas.find((x) => x.id === a.id)?.name ?? a.name), axisLine: { show: false }, axisTick: { show: false }, axisLabel: { color: INK, fontSize: 11 } },
    series: [{ type: "bar", barMaxWidth: 16, data: areas.map((a) => ({ value: a.score, itemStyle: { color: colour(a.score), borderRadius: [0, 4, 4, 0] } })), label: { show: true, position: "right", color: INK, fontSize: 11 } }]
  }, 560, Math.max(140, areas.length * 30 + 30), `Score by area for ${check.label}`);
}

/** Red, amber and passed findings across the environments, as a donut with the total in the middle. */
export function ragDonutSvg(checks: EnvHealthCheck[]): string {
  const counted = checks.flatMap((c) => c.findings.filter((f) => !f.error));
  const n = (r: string) => counted.filter((f) => f.rag === r).length;
  const data = [{ name: "Red", value: n("red"), itemStyle: { color: RAG.red } }, { name: "Amber", value: n("amber"), itemStyle: { color: RAG.amber } }, { name: "Passed", value: n("green"), itemStyle: { color: RAG.green } }];
  return svg({
    title: { text: String(counted.length), subtext: "checks", left: "34%", top: "36%", textAlign: "center", textStyle: { fontSize: 22, fontWeight: 600, color: INK }, subtextStyle: { color: MUTED, fontSize: 11 } },
    legend: { orient: "vertical", right: 8, top: "middle", textStyle: { color: INK, fontSize: 12 }, formatter: (name: string) => `${name}  ${data.find((d) => d.name === name)?.value ?? 0}` },
    series: [{ type: "pie", radius: ["52%", "78%"], center: ["35%", "50%"], label: { show: false }, itemStyle: { borderColor: "#fff", borderWidth: 2 }, data }]
  }, 320, 180, "Findings by rating");
}

/** The score for each environment as columns (only when there are several). */
export function scoresSvg(checks: EnvHealthCheck[]): string {
  const vals = checks.map((c) => (c.score ?? healthScore(c.areas)).value ?? 0);
  return svg({
    grid: { left: 8, right: 8, top: 20, bottom: 8, containLabel: true },
    xAxis: { type: "category", data: checks.map((c) => c.label), axisLine: { show: false }, axisTick: { show: false }, axisLabel: { color: INK, fontSize: 11 } },
    yAxis: { type: "value", max: 100, axisLabel: { color: MUTED, fontSize: 10 }, splitLine: { lineStyle: { color: GRID } } },
    series: [{ type: "bar", barMaxWidth: 40, data: vals.map((v) => ({ value: v, itemStyle: { color: BLUE, borderRadius: [4, 4, 0, 0] } })), label: { show: true, position: "top", color: INK, fontSize: 12 } }]
  }, 320, 180, "Health score by environment");
}
