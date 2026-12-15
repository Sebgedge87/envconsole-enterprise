import { useEffect, useRef, useState } from "react";
import { init, use, type ECharts } from "echarts/core";
import { HeatmapChart, LineChart as Line } from "echarts/charts";
import { VisualMapComponent, GridComponent, TooltipComponent, DataZoomComponent } from "echarts/components";
import { SVGRenderer } from "echarts/renderers";

use([HeatmapChart, VisualMapComponent, Line, GridComponent, TooltipComponent, DataZoomComponent, SVGRenderer]);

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

/** Local weekday and hour counts, with a text equivalent for each occupied cell. */
export function FailureHeatmap({times}:{times:string[]}) {
  const host = useRef<HTMLDivElement>(null);
  const days = ["Mon","Tue","Wed","Thu","Fri","Sat","Sun"];
  const hours = Array.from({length:24},(_,i)=>String(i).padStart(2,"0")+":00");
  const counts = new Map<number,number>();
  for (const iso of times) {
    const date = new Date(iso);
    if (!Number.isFinite(date.getTime())) continue;
    const slot = (date.getDay()+6)%7*24+date.getHours();
    counts.set(slot,(counts.get(slot) ?? 0)+1);
  }
  const cells = Array.from(counts.keys()).sort((a,b)=>a-b).map(k=>[k%24,Math.floor(k/24),counts.get(k)!] as const);
  useEffect(()=>{
    const el = host.current;
    if (!el) return;
    const chart = init(el,undefined,{renderer:"svg"});
    const draw = ()=>{
      const css = getComputedStyle(el);
      const color = css.getPropertyValue("--text2").trim();
      chart.setOption({
        animation:false, grid:{top:6,bottom:30,left:42,right:12},
        xAxis:{type:"category",data:hours,axisLabel:{color,hideOverlap:true}},
        yAxis:{type:"category",data:days,inverse:true,axisLabel:{color,interval:0}},
        visualMap:{show:false,min:0,max:Math.max(...cells.map(c=>c[2])),inRange:{color:["#ffdda2","#d14215"]}},
        tooltip:{confine:true,renderMode:"richText",formatter:({value:[x,y,n]}:{value:number[]})=>days[y!]+" "+hours[x!]+" · "+n+" failures"},
        series:[{type:"heatmap",data:cells}]
      });
    };
    draw();
    const resize = new ResizeObserver(()=>chart.resize());
    resize.observe(el);
    const theme = new MutationObserver(draw);
    theme.observe(document.documentElement,{attributes:true,attributeFilter:["data-theme"]});
    return ()=>{resize.disconnect();theme.disconnect();chart.dispose();};
  },[times]);
  if (!cells.length) return <p>No failures in the available records.</p>;
  return <>
    <div ref={host} aria-hidden="true" style={{height:220}}/>
    <details><summary>Read hourly counts</summary><ul>
      {cells.map(([x,y,n])=><li key={y*24+x}>{days[y]} {hours[x]} · {n}</li>)}
    </ul></details>
  </>;
}
