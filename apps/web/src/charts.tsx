import { useEffect, useRef, useState } from "react";
import { init, use, type ECharts } from "echarts/core";
import { LineChart as Line } from "echarts/charts";
import { GridComponent, TooltipComponent, DataZoomComponent } from "echarts/components";
import { SVGRenderer } from "echarts/renderers";

use([Line, GridComponent, TooltipComponent, DataZoomComponent, SVGRenderer]);

export interface SeriesProps {
  points: { at: string; v: number }[];
  label: string;
  format: (v: number) => string;
  height?: number;
  integer?: boolean;
}

/** SVG line series with a text reading, keyboard navigation and zoom on longer histories. */
export function ReadingChart({ points, label, format, integer, height = 170 }: SeriesProps) {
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
        animation: false, textStyle: { fontFamily: css.fontFamily }, color: [token("--link")],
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
