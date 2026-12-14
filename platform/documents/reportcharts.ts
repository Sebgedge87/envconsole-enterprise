import { createRequire } from "node:module";
/**
 * Charts for the written reports, drawn on the server with Apache ECharts (the same library the dashboard
 * uses) as SVG, so the HTML report shows them with no script and the Word report can embed them. Light theme
 * only, in the brand colours. Pure apart from ECharts itself.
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

const INK = "#22384E", MUTED = "#5B7086";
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

/** Red, amber and passed findings across the environments, as a donut with the total in the middle. */
export function ragDonutSvg(findings: { rating: string }[]): string {
  const counted = findings.filter(f => f.rating !== "not-run" && f.rating !== "info");
  const n = (r: string) => counted.filter((f) => f.rating === r).length;
  const data = [{ name: "Red", value: n("red"), itemStyle: { color: RAG.red } }, { name: "Amber", value: n("amber"), itemStyle: { color: RAG.amber } }, { name: "Passed", value: n("green"), itemStyle: { color: RAG.green } }];
  return svg({
    title: { text: String(counted.length), subtext: "findings", left: "34%", top: "36%", textAlign: "center", textStyle: { fontSize: 22, fontWeight: 600, color: INK }, subtextStyle: { color: MUTED, fontSize: 11 } },
    legend: { orient: "vertical", right: 8, top: "middle", textStyle: { color: INK, fontSize: 12 }, formatter: (name: string) => `${name}  ${data.find((d) => d.name === name)?.value ?? 0}` },
    series: [{ type: "pie", radius: ["52%", "78%"], center: ["35%", "50%"], label: { show: false }, itemStyle: { borderColor: "#fff", borderWidth: 2 }, data }]
  }, 320, 180, "Findings by rating");
}

