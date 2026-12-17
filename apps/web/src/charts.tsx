import { useEffect, useRef, useState } from "react";
import { init, use, type ECharts } from "echarts/core";
import { BarChart as Bar, LineChart as Line, PieChart as Pie } from "echarts/charts";
import { GridComponent, TooltipComponent, DataZoomComponent, LegendComponent, GraphicComponent } from "echarts/components";
import { SVGRenderer } from "echarts/renderers";
import type { EChartsCoreOption } from "echarts/core";

use([Line, Bar, Pie, GridComponent, TooltipComponent, DataZoomComponent, LegendComponent, GraphicComponent, SVGRenderer]);

/** What a mark means: the brand accent, a status, or quiet. Status colours are kept for status. */
export type Tone = "accent" | "bad" | "warn" | "good" | "muted";
const TONE_TOKEN: Record<Tone, string> = { accent: "--link", bad: "--red", warn: "--amber", good: "--good", muted: "--text3" };

/** Reads the page's colour tokens where the chart is drawn (they follow the branding and light or dark). */
type Tokens = { tone: (t: Tone) => string; text: string; line: string; panel: string; font: string };

/**
 * Draws an ECharts chart into a div, with the console's fonts and colours, and redraws when the size,
 * the theme or the branding colour changes. `build` gets the colour tokens and returns the options.
 */
function useEChart(build: (t: Tokens) => EChartsCoreOption, deps: unknown[], visible = true) {
  const host = useRef<HTMLDivElement>(null);
  const latest = useRef(build);
  const redraw = useRef<() => void>();
  const mounted = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    latest.current = build;
    if (mounted.current === host.current) redraw.current?.();
  }, deps);
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    mounted.current = el;
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    const instance = init(el, undefined, { renderer: "svg" });
    const draw = () => {
      const css = getComputedStyle(el);
      const token = (key: string) => css.getPropertyValue(key).trim();
      const tokens: Tokens = { tone: (t) => token(TONE_TOKEN[t]), text: token("--text2"), line: token("--line-head"), panel: token("--panel"), font: css.fontFamily };
      instance.setOption({ animation: !motion.matches, animationDuration: 350, animationDurationUpdate: 600, animationEasingUpdate: "cubicOut", textStyle: { fontFamily: tokens.font }, ...latest.current(tokens) }, { replaceMerge: ["series"] });
    };
    redraw.current = draw;
    motion.addEventListener("change", draw);
    draw();
    const resize = new ResizeObserver(() => instance.resize());
    resize.observe(el);
    const theme = new MutationObserver(draw);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    const provider = el.closest(".fui-FluentProvider");
    if (provider) theme.observe(provider, { attributes: true, attributeFilter: ["style"] });
    const media = matchMedia("(prefers-color-scheme: dark)");
    media.addEventListener("change", draw);
    return () => { mounted.current = null; redraw.current = undefined; motion.removeEventListener("change", draw); resize.disconnect(); theme.disconnect(); media.removeEventListener("change", draw); instance.dispose(); };

  }, [visible]);
  return host;
}

const tooltip = (t: Tokens) => ({ renderMode: "richText", confine: true, backgroundColor: t.panel, borderColor: t.line, textStyle: { color: t.text, fontSize: 12 } });
const plain = (n: number) => n.toLocaleString("en-GB");

/** One bar per named thing, longest first, with its value at the end. Horizontal, so long names fit. */
export function BarChart({ rows, label, format = plain, height }: Readonly<{ rows: { name: string; v: number; tone?: Tone }[]; label: string; format?: (v: number) => string; height?: number }>) {
  const sorted = [...rows].sort((a, b) => b.v - a.v);
  const host = useEChart((t) => ({
    grid: { top: 4, bottom: 4, left: 8, right: 48, containLabel: true },
    tooltip: { ...tooltip(t), trigger: "item", valueFormatter: format },
    xAxis: { type: "value", show: false },
    yAxis: { type: "category", inverse: true, data: sorted.map((r) => r.name), axisLine: { show: false }, axisTick: { show: false }, axisLabel: { color: t.text, fontSize: 12, width: 140, overflow: "truncate" } },
    series: [{ type: "bar", name: label, barMaxWidth: 18, data: sorted.map((r) => ({ value: r.v, itemStyle: { color: t.tone(r.tone ?? "accent"), borderRadius: [0, 4, 4, 0] } })),
      label: { show: true, position: "right", color: t.text, fontSize: 12, formatter: (p: { value: number }) => format(p.value) } }]
  }), [JSON.stringify(sorted), label], !!rows.length);
  if (!rows.length) return <div className="chart-empty" style={{ height: height ?? 120 }}>Nothing to show yet.</div>;
  return <div className="chart" role="img" aria-label={`${label}: ${sorted.map((r) => String(r.name) + " " + format(r.v)).join(", ")}`}>
    <div ref={host} style={{ height: height ?? Math.max(90, sorted.length * 30 + 10), width: "100%" }} />
  </div>;
}

/** Columns stacked by kind for each category (for example failures per day by kind), with a legend. */
export function StackedColumns({ categories, series, label, format = plain, height = 200, showLegend = true }: Readonly<{ showLegend?: boolean; categories: string[]; series: { name: string; tone: Tone; values: number[] }[]; label: string; format?: (v: number) => string; height?: number }>) {
  const host = useEChart((t) => ({
    grid: { top: showLegend ? 30 : 8, bottom: 4, left: 8, right: 8, containLabel: true },
    legend: { show: showLegend, top: 0, left: 0, itemWidth: 10, itemHeight: 10, textStyle: { color: t.text, fontSize: 12 } },
    tooltip: { ...tooltip(t), trigger: "axis", valueFormatter: format },
    xAxis: { type: "category", data: categories, axisTick: { show: false }, axisLabel: { color: t.text, fontSize: 11, hideOverlap: true }, axisLine: { lineStyle: { color: t.line } } },
    yAxis: { type: "value", minInterval: 1, axisLabel: { color: t.text, fontSize: 11, formatter: format }, splitLine: { lineStyle: { color: t.line } } },
    series: series.map((s, i) => ({ type: "bar", id: s.name, name: s.name, stack: "all", barMaxWidth: 28, data: s.values,
      itemStyle: { color: t.tone(s.tone), borderColor: t.panel, borderWidth: 1, borderRadius: i === series.length - 1 ? [4, 4, 0, 0] : 0 } }))
  }), [JSON.stringify([categories, series]), label]);
  const total = series.reduce((n, s) => n + s.values.reduce((a, b) => a + b, 0), 0);
  return <div className="chart" role="img" aria-label={`${label}: ${total} in all. ${series.map((s) => String(s.name) + " " + s.values.reduce((a, b) => a + b, 0)).join(", ")}`}>
    <div ref={host} style={{ height, width: "100%" }} />
  </div>;
}

/** Parts of a whole as a ring, with the total in the middle and a legend. */
export function DonutChart({ parts, label, format = plain, height = 200 }: Readonly<{ parts: { name: string; v: number; tone: Tone }[]; label: string; format?: (v: number) => string; height?: number }>) {
  const shown = parts.filter((p) => p.v > 0);
  const total = shown.reduce((n, p) => n + p.v, 0);
  const host = useEChart((t) => ({
    tooltip: { ...tooltip(t), trigger: "item", valueFormatter: format },
    legend: { orient: "vertical", right: 0, top: "middle", itemWidth: 10, itemHeight: 10, textStyle: { color: t.text, fontSize: 12 } },
    graphic: { type: "text", left: "28%", top: "middle", style: { text: format(total), fill: t.text, fontSize: 20, fontWeight: 600, align: "center" } },
    series: [{ type: "pie", name: label, radius: ["55%", "80%"], center: ["32%", "50%"], label: { show: false }, avoidLabelOverlap: true,
      itemStyle: { borderColor: t.panel, borderWidth: 2 }, data: shown.map((p) => ({ name: p.name, value: p.v, itemStyle: { color: t.tone(p.tone) } })) }]
  }), [JSON.stringify(shown), label], !!total);
  if (!total) return <div className="chart-empty" style={{ height }}>Nothing to show yet.</div>;
  return <div className="chart" role="img" aria-label={`${label}: ${shown.map((p) => String(p.name) + " " + format(p.v)).join(", ")}`}>
    <div ref={host} style={{ height, width: "100%" }} />
  </div>;
}

/** A small trend line with no axes, for a tile. */
export function Sparkline({ points, label, tone = "accent", height = 36 }: Readonly<{ points: { at: string; v: number }[]; label: string; tone?: Tone; height?: number }>) {
  const host = useEChart((t) => ({
    grid: { top: 4, bottom: 4, left: 2, right: 2 },
    xAxis: { type: "category", show: false, data: points.map((p) => p.at), boundaryGap: false },
    yAxis: { type: "value", show: false, scale: true },
    series: [{ type: "line", data: points.map((p) => p.v), showSymbol: false, lineStyle: { width: 2, color: t.tone(tone) }, areaStyle: { color: t.tone(tone), opacity: 0.12 } }]
  }), [JSON.stringify(points), tone], points.length > 1);
  if (points.length < 2) return null;
  return <div className="sparkline" role="img" aria-label={`${label}: from ${points[0]!.v} on ${points[0]!.at} to ${points.at(-1)!.v} on ${points.at(-1)!.at}`}>
    <div ref={host} style={{ height, width: "100%" }} />
  </div>;
}

export interface SeriesProps {
  points: { at: string; v: number }[];
  label: string;
  format: (v: number) => string;
  height?: number;
  integer?: boolean;
}

/** SVG line series with a text reading, keyboard navigation and zoom on longer histories. */
export function ReadingChart({ points, label, format, integer, height = 170 }: Readonly<SeriesProps>) {
  const host = useRef<HTMLDivElement>(null);
  const chart = useRef<ECharts>();
  const [index, setIndex] = useState<number>();
  const current = Math.min(index ?? points.length - 1, points.length - 1);
  const reading = points[current]!;
  useEffect(() => {
    const el = host.current!;
    const instance = init(el, undefined, { renderer: "svg" });
    chart.current = instance;
    const zoom = points.length > 12;
    const draw = () => {
      const css = getComputedStyle(el);
      const token = (key: string) => css.getPropertyValue(key).trim();
      const text = token("--text2");
      instance.setOption({
        animation: !matchMedia("(prefers-reduced-motion: reduce)").matches, animationDuration: 350, textStyle: { fontFamily: css.fontFamily }, color: [token("--link")],
        grid: { top: 12, bottom: zoom ? 49 : 24, left: 8, right: 10, containLabel: true },
        tooltip: { trigger: "axis", renderMode: "richText", confine: true, valueFormatter: format },
        xAxis: { type: "category", data: points.map((p) => p.at), boundaryGap: false,
          axisLabel: { color: text, hideOverlap: true, fontSize: 10 }, axisTick: { show: false } },
        yAxis: { type: "value", scale: true, minInterval: integer ? 1 : undefined, axisLabel: { color: text, formatter: format, fontSize: 10 },
          splitLine: { lineStyle: { color: token("--line-head") } } },
        dataZoom: zoom ? [{ type: "slider", height: 16, bottom: 4, showDetail: false, borderColor: token("--line-head") }] : [],
        series: [{ name: label, type: "line", data: points.map((p) => p.v), showSymbol: !zoom,
          areaStyle: { opacity: 0.1 }, lineStyle: { width: 2 } }]
      });
    };
    draw();
    instance.on("showTip", (p: unknown) => {
      const i = (p as { dataIndex?: number }).dataIndex;
      if (i !== undefined && points[i]) setIndex(i);
    });
    const resize = new ResizeObserver(() => instance.resize());
    resize.observe(el);
    const theme = new MutationObserver(draw);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    // The brand colour (and its dark-mode accent) is set on the shell's provider: redraw when it changes.
    const provider = el.closest(".fui-FluentProvider");
    if (provider) theme.observe(provider, { attributes: true, attributeFilter: ["style"] });
    const media = matchMedia("(prefers-color-scheme: dark)");
    media.addEventListener("change", draw);
    return () => {
      resize.disconnect();
      theme.disconnect();
      media.removeEventListener("change", draw);
      instance.dispose();
      chart.current = undefined;
    };
  }, [points, label, format, integer]);
  return <div className="chart" tabIndex={0} role="group" aria-label={label + ". Use the arrow keys to read values."}
    onKeyDown={(e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      e.preventDefault();
      const next = Math.max(0, Math.min(points.length - 1, current + (e.key === "ArrowRight" ? 1 : -1)));
      setIndex(next);
      chart.current?.dispatchAction({ type: "showTip", seriesIndex: 0, dataIndex: next });
    }}>
    <div className="tile-sub" aria-live="polite">{reading.at} · <strong>{format(reading.v)}</strong></div>
    <div style={{ height, width: "100%" }} ref={host} />
  </div>;
}

/** Line colours after the accent, in a fixed order (never cycled; a series past these folds into the last). */
const LINE_COLOURS = ["#0f8a7e", "#b4561f", "#7a4fbf", "#c23b7a", "#5f6b7a"];

/** Several readings over time on one axis, one line each, with a legend. Dates line up across lines. */
export function MultiLineChart({ series, label, format = plain, height = 220 }: Readonly<{ series: { name: string; points: { at: string; v: number }[] }[]; label: string; format?: (v: number) => string; height?: number }>) {
  const xs = [...new Set(series.flatMap((s) => s.points.map((p) => p.at)))].sort((a, b) => {
    if (a < b) return -1;
    if (a > b) return 1;
    return 0;
  });
  const host = useEChart((t) => ({
    grid: { top: 30, bottom: 4, left: 8, right: 12, containLabel: true },
    legend: { top: 0, left: 0, type: "scroll", itemWidth: 14, itemHeight: 2, textStyle: { color: t.text, fontSize: 12 } },
    tooltip: { ...tooltip(t), trigger: "axis", valueFormatter: format },
    xAxis: { type: "category", data: xs, boundaryGap: false, axisLabel: { color: t.text, hideOverlap: true, fontSize: 10 }, axisTick: { show: false }, axisLine: { lineStyle: { color: t.line } } },
    yAxis: { type: "value", scale: true, axisLabel: { color: t.text, formatter: format, fontSize: 10 }, splitLine: { lineStyle: { color: t.line } } },
    series: series.map((s, i) => {
      const at = new Map(s.points.map((p) => [p.at, p.v]));
      const colour = i === 0 ? t.tone("accent") : LINE_COLOURS[Math.min(i - 1, LINE_COLOURS.length - 1)];
      return { name: s.name, type: "line", connectNulls: true, showSymbol: xs.length <= 12, symbolSize: 8, lineStyle: { width: 2, color: colour }, itemStyle: { color: colour, borderColor: t.panel, borderWidth: 2 }, data: xs.map((x) => at.get(x) ?? null) };
    })
  }), [series, label]);
  return <div ref={host} className="chart" role="img" aria-label={`${label}: ${series.map((s) => String(s.name) + " " + (s.points.length ? format(s.points.at(-1)!.v) : "none") + " latest").join(", ")}`} style={{ height }} />;
}
