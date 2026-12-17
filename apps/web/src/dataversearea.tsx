import { useActivity } from "./activity.js";
/**
 * Dataverse pages wired through the bridge to the original console's code: Run history (13),
 * Solutions (9), Apps & features (10), Environment compare (8), Solution compare (11) and
 * Deployment readiness (12). Content and behaviour follow the original's
 * public/pages/runs.js, solutions.js and appsfeatures.js; the layout uses the Fluent kit.
 */
import { Button, Checkbox, Link, Field, Input } from "@fluentui/react-components";
import { ArrowDownload20Regular, ArrowClockwise20Regular } from "@fluentui/react-icons";
import { useEffect, useMemo, useState } from "react";
import { download } from "./api.js";
import { Choice } from "./choice.js";
import { BarChart, Sparkline, StackedColumns, DataTable, EnvMatrix, EnvNotices, LineChart, Section, useEnvironment, type Column, type MatrixEnv } from "./kit.js";
import { Head, NeedClient, State, useAction, useData, type PageProps } from "./pages.js";

const CRUMB = "Dataverse & Power Platform";
const when = (iso?: string) => (iso ? new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "");
const day = (iso?: string) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "");
const firstLine = (s = "", n = 220) => { const l = s.split(/\r?\n/).find((x) => x.trim()) ?? ""; return l.length > n ? `${l.slice(0, n)}…` : l; };
const PERIODS = [{ value: "1", label: "Last day" }, { value: "7", label: "Last 7 days" }, { value: "14", label: "Last 14 days" }, { value: "30", label: "Last 30 days" }, {value:"custom",label:"Custom"}];

/* ------------------------------------------------------------------ Run history */

interface FlowRun { id: string; flowName: string; status: string; start: string; durationMs?: number; trigger?: string; errorCode?: string; errorMessage?: string; link?: string }
interface PluginLog { id: string; typeName: string; message: string; table?: string; at: string; durationMs?: number; mode: string; failed: boolean; exception?: string }
interface FailureGroup { kind: "flow" | "plugin"; name: string; failures: number; total: number; lastError?: string; lastAt?: string }
interface RunReport {
  canChange:boolean;
  problems:{name:string;owner?:string;error:string;first:string;last:string;count:number;latest:string}[];
  flows: { available: boolean; error?: string; runs: FlowRun[] };
  plugins: { setting?: "off" | "exceptions" | "all"; error?: string; logs: PluginLog[] };
  daily: { day: string; flowSucceeded: number; flowFailed: number; flowOther: number; pluginFailed: number; pluginSucceeded: number }[];
  top: FailureGroup[];
  totals: { flowRuns: number; flowFailed: number; pluginLogged: number; pluginFailed: number };
}

const TRACE: Record<string, string> = { off: "Off", exceptions: "Exceptions", all: "All" };
const TRACE_SUB: Record<string, string> = { off: "Plug-in errors aren't logged", exceptions: "Only failures are logged", all: "Everything is logged" };
const n = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
const secs = (ms?: number) => {
  if (ms === undefined) return "";
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
};

const TOP_COLUMNS: Column<FailureGroup>[] = [
  { key: "name", label: "Component", value: (g) => g.name, render: (g) => <>{g.name}<div className="tile-sub">{g.kind === "flow" ? "Cloud flow" : "Plug-in"}</div></> },
  { key: "failures", label: "Failures", value: (g) => String(g.failures).padStart(6, "0"), render: (g) => `${g.failures} of ${g.total}` },
  { key: "lastAt", label: "Last failed", value: (g) => g.lastAt ?? "", render: (g) => when(g.lastAt) },
  { key: "lastError", label: "Last error", value: (g) => g.lastError ?? "", render: (g) => <span className="small">{firstLine(g.lastError)}</span> }
];
const FLOW_COLUMNS: Column<FlowRun>[] = [
  { key: "flowName", label: "Flow", value: (r) => r.flowName, render: (r) => (r.link ? <Link href={r.link} target="_blank" rel="noreferrer">{r.flowName}</Link> : r.flowName) },
  { key: "status", label: "Status", value: (r) => r.status, render: (r) => <span className={`chip${r.status === "failed" ? " bad" : ""}`}>{r.status}</span> },
  { key: "start", label: "Started", value: (r) => r.start, render: (r) => when(r.start) },
  { key: "duration", label: "Took", value: (r) => String(r.durationMs ?? 0).padStart(12, "0"), render: (r) => secs(r.durationMs) },
  { key: "error", label: "Error", value: (r) => `${r.errorCode ?? ""} ${r.errorMessage ?? ""}`, render: (r) => <span className="small">{firstLine(r.errorMessage ?? r.errorCode)}</span> }
];
const LOG_COLUMNS: Column<PluginLog>[] = [
  { key: "typeName", label: "Plug-in", value: (l) => l.typeName, render: (l) => <>{l.typeName}<div className="tile-sub">{[l.message, l.table, l.mode].filter(Boolean).join(" · ")}</div></> },
  { key: "at", label: "When", value: (l) => l.at, render: (l) => when(l.at) },
  { key: "duration", label: "Took", value: (l) => String(l.durationMs ?? 0).padStart(12, "0"), render: (l) => secs(l.durationMs) },
  { key: "exception", label: "Error", value: (l) => l.exception ?? "", render: (l) => <span className="small">{firstLine(l.exception)}</span> }
];

const week = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
function timeSlot(at: string) {
  const d = new Date(at);
  return ((d.getUTCDay() + 6) % 7) * 24 + d.getUTCHours();
}

function RunDashboard({ report: r, slot, onSlot, source, select }: Readonly<{ source: string; select: (v: string) => void; report: RunReport; slot?: number; onSlot: (v?: number) => void }>) {
  const [metric, pick] = useState("volume");

  const flow = r.flows.available;
  const plugin = !r.plugins.error && (r.plugins.setting !== "off" || r.plugins.logs.length > 0);
  const totals = r.totals;
  const successful = r.flows.runs.filter(x => x.status === "succeeded").length;
  const durations = r.flows.runs.filter(x => x.durationMs != null && x.durationMs >= 0);
  const p95 = (values: number[]) => [...values].sort((a,b) => a-b)[Math.ceil(.95 * values.length) - 1];
  const latency = p95(durations.map(x => x.durationMs!));
  const dailyLatency = r.daily.flatMap(d => {
    const v = p95(durations.filter(x => x.start.slice(0,10) === d.day).map(x => x.durationMs!));
    return v === undefined ? [] : [{ at: d.day, v }];
  });
  const buckets = Array<number>(168).fill(0);
  const add = (at: string) => { const i = timeSlot(at); if (Number.isFinite(i)) buckets[i]!++; };
  if (source !== "plugin") r.flows.runs.filter(x => x.status === "failed").forEach(x => add(x.start));
  if (source !== "flow") r.plugins.logs.filter(x => x.failed).forEach(x => add(x.at));
  const peak = Math.max(...buckets);
  let series;
  if (metric === "volume") series = [
    { name: "Succeeded", tone: "good" as const, values: r.daily.map(d => d.flowSucceeded) },
    { name: "Other", tone: "muted" as const, values: r.daily.map(d => d.flowOther) },
    { name: "Failed", tone: "bad" as const, values: r.daily.map(d => d.flowFailed) }
  ];
  else series = [
    ...(flow ? [{ name: "Failed flows", tone: "bad" as const, values: r.daily.map(d => d.flowFailed) }] : []),
    ...(plugin ? [{ name: "Plug-in errors", tone: "warn" as const, values: r.daily.map(d => d.pluginFailed) }] : [])
  ];
  return <>
    <div className="tiles cards telemetry" aria-label="Run statistics">
      <div className="tile"><span className="tile-label">Cloud flow runs</span><strong className="tile-value">{flow ? totals.flowRuns : "—"}</strong>
        <span className="tile-sub">{flow && totals.flowRuns ? Math.round(100 * successful / totals.flowRuns) + "% succeeded" : "No recorded runs"}</span>
        {flow && <Sparkline label="Runs" points={r.daily.map(d => ({ at: d.day, v: d.flowFailed + d.flowOther + d.flowSucceeded }))} />}</div>
      <div className="tile"><span className="tile-label">Failed flows</span><strong className="tile-value tone-bad">{flow ? totals.flowFailed : "—"}</strong>
        {flow && <Sparkline tone="bad" label="Flow failures" points={r.daily.map(d => ({ at: d.day, v: d.flowFailed }))} />}</div>
      <div className="tile"><span className="tile-label">Plug-in errors</span><strong className="tile-value tone-warn">{plugin ? totals.pluginFailed : "—"}</strong>
        <span className="tile-sub">{totals.pluginLogged} traces · {r.plugins.setting ? TRACE[r.plugins.setting] : "Unknown"}</span>
        {plugin && <Sparkline tone="warn" label="Plug-in errors" points={r.daily.map(d => ({ at: d.day, v: d.pluginFailed }))} />}</div>
      <div className="tile"><span className="tile-label">Flow duration · p95</span><strong className="tile-value">{latency == null ? "—" : secs(latency)}</strong>
        <span className="tile-sub">95% finished within this time</span><Sparkline points={dailyLatency} label="Daily p95 in milliseconds" /></div>
    </div>
    {r.flows.error && <p>{r.flows.error}</p>}
    {r.plugins.error && <p>{r.plugins.error}</p>}
    {r.plugins.setting && <p className="tile-sub">Plug-in trace log · {TRACE_SUB[r.plugins.setting]}</p>}
    {(totals.flowRuns >= 2000 || totals.pluginLogged >= 2000) && <p>Limited to 2,000 entries per source. Totals and charts may be partial.</p>}
    <div className="monitor-grid">
      <Section title="Daily activity" sub="UTC · first and last days can be partial.">
        <Choice label="Chart" value={metric} onChange={pick} options={[{ value: "volume", label: "Runs" }, { value: "errors", label: "Failures" }, { value: "latency", label: "Duration" }]} />
        {(() => {
          if (metric === "latency") {
            if (dailyLatency.length) return <LineChart points={dailyLatency} label="Flow duration · p95" format={secs} />;
            return <p>No durations recorded.</p>;
          }
          if ((metric === "volume" && !flow) || !series.length) return <p>No readings available.</p>;
          return <StackedColumns categories={r.daily.map(d => d.day.slice(5).split("-").reverse().join("/"))} label="Daily activity" height={230} series={series} />;
        })()}
      </Section>
      <Section title="Top failing components" sub="Up to six flows and plug-ins, ranked by failure count.">
        {r.top.length ? <BarChart rows={[...r.top].sort((a,b) => b.failures - a.failures).slice(0,6).map(x => ({ name: x.name, v: x.failures, tone: x.kind === "flow" ? "bad" : "warn" }))} height={230} label="Failures by component" /> : <p>No failures recorded.</p>}
      </Section>
    </div>
    <Section title="When failures happen" sub="Select an hour to filter the records below. Darker cells contain more failures. Times are UTC."
      actions={slot !== undefined && <Button onClick={() => onSlot()}>Clear hour</Button>}>
      <Choice label="Heatmap source" value={source} onChange={v => { select(v); onSlot(); }} options={[{value:"all",label:"All"}, {value:"flow",label:"Flows"}, {value:"plugin",label:"Plug-ins"}]} />
      <div className="scroll"><div className="heat-grid">
        <span />{Array.from({length:24}, (_,h) => <span key={h}>{h}</span>)}
        {week.map((label,i) => <div key={label} className="heat-row"><span>{label}</span>
          {buckets.slice(i*24,i*24+24).map((value,h) => {
            const index = i*24+h;
            const title = `${label} ${h}:00 UTC · ${value} failures`;
            return <button key={h} title={title} aria-label={title} disabled={!value} aria-pressed={slot === index}
              onClick={() => onSlot(slot === index ? undefined : index)}
              style={{ background: value ? `color-mix(in srgb, var(--link) ${Math.round(15 + 80 * value / peak)}%, var(--panel))` : undefined }} />;
          })}</div>)}
      </div></div>
      <p className="tile-sub">{slot === undefined ? `Peak · ${peak} recorded failures in one weekday/hour slot` : `Showing failures for ${week[Math.floor(slot/24)]} ${slot%24}:00–${slot%24}:59 UTC`}</p>
    </Section>
  </>;
}

/** The Run history page. */
export function Runs({ me, client }: Readonly<PageProps>) {
  const { env, picker, loading, error } = useEnvironment(client);
  const [days, setDays] = useState("7");
  const [failedOnly, setFailedOnly] = useState(true);
  const [slot, setSlot] = useState<number>();
  const [source, setSource] = useState("all");
  const csv = useAction();
  const [from,start]=useState(""),[to,end]=useState("");
  const valid=from && to && from<=to && Number.isFinite(Date.parse(from)) && Number.isFinite(Date.parse(to)) && Date.parse(to)<8640000000000000;
  const range=valid?from+".."+new Date(Date.parse(to)+86400000).toISOString():"";
  let q;
  if (env && (days!=="custom"||range)) q = "environment="+env.id+"&"+(days==="custom"?"range="+encodeURIComponent(range):"days="+days);
  else q = "";
  const answer=useData<RunReport>(q?"/api/runs/report?"+q:null);
  const change=useActivity(answer.again);
  const r=q?answer.data:undefined;
  const runs = (r?.flows.runs ?? []).filter(x => slot === undefined ? !failedOnly || x.status === "failed" :
    source !== "plugin" && x.status === "failed" && timeSlot(x.start) === slot);
  const logs = (r?.plugins.logs ?? []).filter(x => slot === undefined ? !failedOnly || x.failed :
    source !== "flow" && x.failed && timeSlot(x.at) === slot);
  useEffect(() => { setSlot(undefined); setSource("all"); }, [q, r]);
  if (!client) return <NeedClient me={me} />;
  return (
    <section>
      <Head crumb={CRUMB} title="Run history" lede="Cloud flow runs and plug-in errors in one environment, with the error behind each failure and the components failing most." />
      <State loading={loading} error={error} empty={!env && "This client has no Dataverse environments yet."}>
        {picker}
        <div className="row-form">
          <Choice label="Period" value={days} onChange={setDays} options={PERIODS} />
          {days==="custom" && <>
            <Field label="From (UTC)"><Input type="date" value={from} onChange={(_,d)=>start(d.value)}/></Field>
            <Field label="Through (UTC)"><Input type="date" value={to} onChange={(_,d)=>end(d.value)}/></Field>
            {!valid && <span>Choose a start and end date in order.</span>}
          </>}
          <Button appearance="subtle" icon={<ArrowClockwise20Regular />} onClick={answer.again} disabled={!q || answer.loading}>Refresh</Button>
        </div>
        <State loading={answer.loading} error={answer.error}>
          {r && (
            <>
              <RunDashboard report={r} source={source} select={setSource} slot={slot} onSlot={setSlot} />
              <Section title="Failing most" sub="Flows and plug-ins by number of failures in the period." flush>
                <DataTable rows={r.top} columns={TOP_COLUMNS} viewOwner={me} label="Failing most" rowKey={(g) => `${g.kind}:${g.name}`} initialSort={{ key: "failures", desc: true }} empty="Nothing failed in this period." />
              </Section>
              {!!r.problems.length && <Section title={"Recurring errors · "+env?.name} sub="Grouped by component and first error line. Latest shows the most recent recorded outcome for that component.">
          <DataTable label="Recurring errors" rows={r.problems} rowKey={row=>String(r.problems.indexOf(row))} empty="No failures in the available records." columns={[
            {key:"name",label:"Component",head:true,value:r=>r.name},{key:"owner",label:"Flow owner",value:r=>r.owner || "—"},
            {key:"error",label:"Error",value:r=>r.error},{key:"count",label:"Failures",numeric:true,value:r=>r.count},
            {key:"first",label:"First seen",value:r=>r.first,render:r=>when(r.first)},
            {key:"last",label:"Last seen",value:r=>r.last,render:r=>when(r.last)},
            {key:"latest",label:"Latest",value:r=>r.latest}
          ]}/>
        </Section>}
              <Section title="Cloud flow runs" sub={n(runs.length, failedOnly ? "failed run" : "run")} flush
                actions={<>
                  <Checkbox label="Failures only" disabled={slot !== undefined} checked={failedOnly || slot !== undefined} onChange={(_, d) => setFailedOnly(!!d.checked)} />
                  <Button icon={<ArrowDownload20Regular />} disabled={csv.busy} onClick={() => csv.run(() => download(`/api/runs/csv?${q}`, "run-history.csv"), "Downloaded.")}>All failures CSV</Button>
                  <Button icon={<ArrowDownload20Regular />} disabled={csv.busy} onClick={()=>csv.run(()=>download("/api/runs/workbook?"+q,"run-history.xlsx"),"Downloaded.")}>All environments Excel</Button>
                </>}>
                {csv.note}
                <DataTable rows={runs} columns={FLOW_COLUMNS} viewOwner={me} label="Cloud flow runs" rowKey={(x) => x.id} initialSort={{ key: "start", desc: true }} empty={r.flows.available ? "No runs to show." : "Flow run history isn't available in this environment."} />
              </Section>
              {change.feedback}
              {r.canChange && env && r.plugins.setting && <div className="row-form">
                <strong>Plug-in tracing</strong>
                {["off","exceptions","all"].map(action=><Button key={action} disabled={action===r.plugins.setting}
                  onClick={()=>change.ask("Change tracing · "+env.name,
                    "Change plug-in tracing from "+r.plugins.setting+" to "+action+" across the environment. Logging all runs can increase storage use and capture sensitive details.",
                    "/api/runs/trace",{environment:env.id,before:r.plugins.setting!,action},true)}>{TRACE[action]}</Button>)}
              </div>}
              <Section title="Plug-in trace logs" sub={failedOnly ? n(logs.length, "error") : n(logs.length, "entry", "entries")} flush>
                <DataTable rows={logs} columns={LOG_COLUMNS} viewOwner={me} label="Plug-in trace logs" rowKey={(x) => x.id} initialSort={{ key: "at", desc: true }} empty={r.plugins.setting === "off" ? "The plug-in trace log is off, so plug-in errors aren't logged." : "No plug-in errors in this period."} />
              </Section>
            </>
          )}
        </State>
      </State>
    </section>
  );
}

/* ------------------------------------------------------------------ Solutions */

interface Publisher { uniqueName: string; friendlyName: string; prefix: string }
interface SolutionRow { uniqueName: string; friendlyName: string; publisher: Publisher; isMicrosoft: boolean; differs: boolean; versions: Record<string, { version: string; isManaged: boolean; installedOn?: string } | null> }
interface Solutions { environments: MatrixEnv[]; rows: SolutionRow[]; publishers: { publisher: Publisher; isMicrosoft: boolean; count: number }[]; errors: Record<string, string> }

/** The Solutions page: every solution in every environment, with its version. */
export function Solutions({ me, client }: Readonly<PageProps>) {
  const data = useData<Solutions>(client ? "/api/solutions/all" : null);
  const [ms, setMs] = useState(false);
  const [diff, setDiff] = useState(false);
  const [pubs, setPubs] = useState<Set<string>>(new Set());
  const csv = useAction();
  const d = data.data;
  const envs = d?.environments ?? [];
  const key = (p: Publisher) => p.uniqueName || p.friendlyName;
  const rows = useMemo(() => (d?.rows ?? []).filter((r) => {
    const picked = pubs.has(key(r.publisher));
    if (pubs.size && !picked) return false;
    if (r.isMicrosoft && !ms && !picked) return false;
    return !diff || r.differs;
  }), [d, ms, diff, pubs]);
  if (!client) return <NeedClient me={me} />;
  const hiddenMs = ms ? 0 : (d?.rows ?? []).filter((r) => r.isMicrosoft && !pubs.has(key(r.publisher))).length;
  const shownPubs = (d?.publishers ?? []).filter((p) => ms || !p.isMicrosoft || pubs.has(key(p.publisher)));
  const subValue = () => {
    if (hiddenMs) return `${hiddenMs} Microsoft ${hiddenMs === 1 ? "solution" : "solutions"} hidden. M = managed, U = unmanaged, — = not installed.`;
    return "M = managed, U = unmanaged, — = not installed.";
  };
  return (
    <section>
      <Head crumb={CRUMB} title="Solutions" lede="Every solution in every environment, with its version, whether it's managed there, and when it was installed or last updated. Rows marked Differs aren't the same everywhere." />
      <State loading={data.loading} error={data.error} empty={d && !envs.length && "This client has no Dataverse environments yet."}>
        <EnvNotices envs={envs} errors={d?.errors} />
        {shownPubs.length > 0 && (
          <div className="env-buttons pills" role="group" aria-label="Publisher">
            {shownPubs.map((p) => {
              const k = key(p.publisher);
              return (
                <Button key={k} size="small" appearance={pubs.has(k) ? "primary" : "secondary"} aria-pressed={pubs.has(k)} onClick={() => { const n = new Set(pubs); if (n.has(k)) n.delete(k); else { n.add(k); } setPubs(n); }}>
                  {p.publisher.friendlyName || k} <span className="tile-sub">&nbsp;{p.count}</span>
                </Button>
              );
            })}
            {pubs.size > 0 && <Button size="small" appearance="subtle" onClick={() => setPubs(new Set())}>Clear</Button>}
          </div>
        )}
        <Section title={rows.length === 1 ? "1 solution" : `${rows.length} solutions`} sub={subValue()} flush
          actions={<Button icon={<ArrowDownload20Regular />} disabled={csv.busy || !envs.length} onClick={() => csv.run(() => download("/api/solutions/csv", "solutions.csv"), "Downloaded.")}>Download CSV</Button>}>
          {csv.note}
          <EnvMatrix
            rows={rows}
            envs={envs}
            label="Solutions"
            rowKey={(r) => r.uniqueName}
            differs={(r) => r.differs}
            headSub={(e) => (d?.errors[e.id] ? "Couldn't read" : `${(d?.rows ?? []).filter((r) => r.versions[e.id]).length} installed`)}
            empty="No solutions match these filters."
            toolbar={<>
              <Checkbox label="Only where versions differ" checked={diff} onChange={(_, x) => setDiff(!!x.checked)} />
              <Checkbox label="Show Microsoft solutions" checked={ms} onChange={(_, x) => setMs(!!x.checked)} />
            </>}
            columns={[
              { key: "name", label: "Solution", value: (r) => `${r.friendlyName} ${r.uniqueName}`, render: (r) => <>{r.friendlyName}<div className="mono muted">{r.uniqueName}</div></> },
              { key: "publisher", label: "Publisher", value: (r) => `${r.publisher.friendlyName} ${r.publisher.prefix}`, render: (r) => <>{r.publisher.friendlyName}<div className="mono muted">{r.publisher.prefix}</div></> }
            ]}
            cell={(r, e) => {
              if (d?.errors[e.id]) return <span className="tile-sub">Not read</span>;
              const v = r.versions[e.id];
              if (!v) return <span className="tile-sub" aria-label="Not installed">—</span>;
              return (
                <div>
                  <span className="mono">{v.version}</span> <span className={`chip${v.isManaged ? "" : " warn"}`} title={v.isManaged ? "Managed" : "Unmanaged"}>{v.isManaged ? "M" : "U"}</span>
                  {v.installedOn && <div className="tile-sub">{day(v.installedOn)}</div>}
                </div>
              );
            }}
          />
        </Section>
      </State>
    </section>
  );
}

/* ------------------------------------------------------------------ Apps & features */

interface Feature { key: string; label: string; group: string; value: boolean | number | string | null; description?: string }
interface AppsFeatures { products: { name: string; version: string; solution: string; installedOn?: string }[]; apps: { name: string; uniqueName: string; managed: boolean; publishedOn?: string }[]; microsoftSolutions: number; features: Feature[]; errors: string[] }
interface AllApps { environments: MatrixEnv[]; results: Record<string, AppsFeatures>; errors: Record<string, string> }
interface Line { key: string; name: string; sub?: string; cells: Record<string, string | undefined>; on: Record<string, boolean | undefined> }

const show = (v: Feature["value"] | undefined) => {
  if (v === undefined || v === null) return "";
  if (v === true) return "On";
  if (v === false) return "Off";
  return String(v);
};

function lines(d: AllApps | undefined, part: "products" | "apps" | string): Line[] {
  if (!d) return [];
  const envs = d.environments.filter((e) => d.results[e.id]);
  const out = new Map<string, Line>();
  for (const e of envs) {
    const r = d.results[e.id]!;
    if (part === "products") for (const p of r.products) { const l = out.get(p.name) ?? { key: p.name, name: p.name, sub: p.solution, cells: {}, on: {} }; l.cells[e.id] = p.version; l.on[e.id] = true; out.set(p.name, l); }
    else if (part === "apps") for (const a of r.apps) { const l = out.get(a.uniqueName) ?? { key: a.uniqueName, name: a.name, sub: a.uniqueName, cells: {}, on: {} }; l.cells[e.id] = a.publishedOn ? `Published ${day(a.publishedOn)}` : "Yes"; l.on[e.id] = true; out.set(a.uniqueName, l); }
    else for (const f of r.features.filter((x) => x.group === part)) { const l = out.get(f.key) ?? { key: f.key, name: f.label, ...(f.description ? { sub: f.description } : {}), cells: {}, on: {} }; l.cells[e.id] = show(f.value); if (f.value === true) l.on[e.id] = true;
    else if (f.value === false) l.on[e.id] = false;
    else l.on[e.id] = undefined; out.set(f.key, l); }
  }
  return [...out.values()];
}

/** The Apps & features page: Microsoft apps installed and product features on, in every environment. */
export function AppsFeaturesPage({ me, client }: Readonly<PageProps>) {
  const data = useData<AllApps>(client ? "/api/appsfeatures/all" : null);
  const [part, setPart] = useState("products");
  const [diff, setDiff] = useState(false);
  const csv = useAction();
  const d = data.data;
  const envs = d?.environments ?? [];
  const groups = useMemo(() => [...new Set(Object.values(d?.results ?? {}).flatMap((r) => r.features.map((f) => f.group)))], [d]);
  const rows = useMemo(() => lines(d, part), [d, part]);
  if (!client) return <NeedClient me={me} />;
  const readable = envs.filter((e) => d?.results[e.id]);
  const differs = (l: Line) => new Set(readable.map((e) => l.cells[e.id] ?? "")).size > 1;
  const shown = diff ? rows.filter(differs) : rows;
  const notes = Object.fromEntries(readable.filter((e) => d!.results[e.id]!.errors.length).map((e) => [e.id, d!.results[e.id]!.errors.join(" ")]));
  const PARTS = [{ value: "products", label: "Microsoft apps" }, { value: "apps", label: "Model-driven apps" }, ...groups.map((g) => ({ value: g, label: g }))];
  return (
    <section>
      <Head crumb={CRUMB} title="Apps & features" lede="Which Microsoft apps each environment has, its model-driven apps, and which product features and settings are on. Spot capability a client has but doesn't use. Read only." />
      <State loading={data.loading} error={data.error} empty={d && !envs.length && "This client has no Dataverse environments yet."}>
        <EnvNotices envs={envs} errors={d?.errors} notes={notes} />
        <Choice label="Show" value={part} onChange={setPart} options={PARTS} />
        <Section title={PARTS.find((p) => p.value === part)?.label ?? "Apps"} sub={(() => {
          if (part === "products") return "Version installed in each environment; — means not installed.";
          if (part === "apps") return "— means the app isn't in that environment.";
          return "On or off, or the value set, in each environment.";
        })()} flush
          actions={<Button icon={<ArrowDownload20Regular />} disabled={csv.busy || !readable.length} onClick={() => csv.run(() => download("/api/appsfeatures/csv", "apps-and-features.csv"), "Downloaded.")}>Download CSV</Button>}>
          {csv.note}
          <EnvMatrix
            rows={shown}
            envs={envs}
            label="Apps and features"
            rowKey={(l) => l.key}
            differs={differs}
            headSub={(e) => {
              if (d?.errors[e.id]) return "Couldn't read";
              if (part === "products") return `${d?.results[e.id]?.products.length ?? 0} installed`;
              return "";
            }}
            empty="Nothing to show here."
            toolbar={<Checkbox label="Only where environments differ" checked={diff} onChange={(_, x) => setDiff(!!x.checked)} />}
            columns={[{ key: "name", label: "Name", value: (l) => `${l.name} ${l.sub ?? ""}`, render: (l) => <>{l.name}{l.sub && <div className="tile-sub">{l.sub}</div>}</> }]}
            cell={(l, e) => {
              if (d?.errors[e.id]) return <span className="tile-sub">Not read</span>;
              const v = l.cells[e.id];
              if (!v) return <span className="tile-sub">—</span>;
              return l.on[e.id] === false ? <span className="tile-sub">{v}</span> : <span>{v}</span>;
            }}
          />
        </Section>
      </State>
    </section>
  );
}

/** A Choice with its label shown above it (the pills otherwise carry it only for screen readers). */
export function Labelled(props: Parameters<typeof Choice>[0] & { label: string }) {
  return (
    <div className="picked">
      <div className="picked-label" aria-hidden="true">{props.label}</div>
      <Choice {...props} />
    </div>
  );
}

/* ------------------------------------------------------------------ Environment compare */

interface Difference { kind: "onlyA" | "onlyB" | "different"; group: string; name: string; a?: string; b?: string }
interface CompareSection { id: string; name: string; counts?: { a: number; b: number }; differences: Difference[]; same?: number; error?: string; note?: string }
interface Comparison { a: string; b: string; comparedAt: string; sections: CompareSection[]; total: number }

/** The Environment compare page: two environments, the sections chosen, and every difference. */
export function EnvCompare({ me, client }: Readonly<PageProps>) {
  const { list, loading, error } = useEnvironment(client);
  const sections = useData<{ sections: { id: string; name: string }[] }>(client ? "/api/envcompare/sections" : null);
  const [a, setA] = useState("");
  const [b, setB] = useState("");
  const [chosen, setChosen] = useState<Set<string> | null>(null);
  const [ask, setAsk] = useState<string | null>(null);
  const [show, setShow] = useState("all");
  const csv = useAction();
  const result = useData<Comparison>(ask);
  if (!client) return <NeedClient me={me} />;
  const envs = list;
  const A = a || envs[0]?.id || "";
  const B = b || envs.find((e) => e.id !== A)?.id || "";
  const all = sections.data?.sections ?? [];
  const picked = chosen ?? new Set(all.map((s) => s.id));
  const q = `a=${A}&b=${B}${picked.size === all.length ? "" : ("&sections=" + [...picked].join(","))}`;
  const r = ask ? result.data : undefined;
  const reset = () => setAsk(null);
  const what = { onlyA: `Only in ${r?.a}`, onlyB: `Only in ${r?.b}`, different: "Different" };
  const columns: Column<Difference>[] = [
    { key: "group", label: "Group", value: (d) => d.group },
    { key: "name", label: "Name", value: (d) => d.name },
    { key: "kind", label: "Difference", value: (d) => what[d.kind], render: (d) => <span className={`chip${d.kind === "different" ? " warn" : ""}`}>{what[d.kind]}</span> },
    { key: "a", label: r?.a ?? "A", value: (d) => d.a ?? "", render: (d) => <span className="small">{d.a ?? "—"}</span> },
    { key: "b", label: r?.b ?? "B", value: (d) => d.b ?? "", render: (d) => <span className="small">{d.b ?? "—"}</span> }
  ];
  const opts = envs.map((e) => ({ value: e.id, label: e.name }));
  return (
    <section>
      <Head crumb={CRUMB} title="Environment compare" lede="Two environments side by side on everything the console reads: settings, Microsoft and model-driven apps, solutions, processes on or off, the data model column by column, security roles, environment variables, connection references and Power Pages. Read only." />
      <State loading={loading || sections.loading} error={error || sections.error} empty={envs.length < 2 && "Add a second Dataverse environment to this client to compare."}>
        <Section title="What to compare">
          <Labelled label="Compare" value={A} onChange={(v) => { setA(v); if (v === B) { setB(envs.find((e) => e.id !== v)?.id ?? ""); } reset(); }} options={opts} />
          <Labelled label="With" value={B} onChange={(v) => { setB(v); reset(); }} options={opts.filter((o) => o.value !== A)} />
          <div className="checks inline-checks" role="group" aria-label="Sections">
            {all.map((s) => (
              <Checkbox key={s.id} label={s.name} checked={picked.has(s.id)} onChange={(_, d) => { const n = new Set(picked); if (d.checked) n.add(s.id); else { n.delete(s.id); } setChosen(n); reset(); }} />
            ))}
          </div>
          <div className="row-form">
            <Button appearance="primary" disabled={!A || !B || A === B || !picked.size || (!!ask && result.loading)} onClick={() => setAsk(`/api/envcompare/run?${q}&t=${Date.now()}`)}>{ask && result.loading ? "Comparing…" : "Compare"}</Button>
            <Button icon={<ArrowDownload20Regular />} disabled={!r || csv.busy} onClick={() => csv.run(() => download(`/api/envcompare/csv?${q}`, "environment-compare.csv"), "Downloaded.")}>Download CSV</Button>
          </div>
          {csv.note}
          {!ask && <p className="tile-sub">Each section is read from both environments. A full comparison can take a minute or two.</p>}
        </Section>
        {ask && (
          <State loading={result.loading} error={result.error}>
            {r && (
              <>
                <p><strong>{r.total === 1 ? "1 difference" : `${r.total} differences`}</strong> between {r.a} and {r.b}. Look closer at <Link href={`#/solutioncompare?a=${A}&b=${B}`}>one solution, component by component</Link>, or check <Link href={`#/readiness?env=${B}&source=${A}`}>whether {r.b} is ready for a deployment from {r.a}</Link>.</p>
                <div className="tiles cards" aria-label="Summary">
                  {r.sections.map((s) => (
                    <a key={s.id} className="tile" href={`#ec-${s.id}`} onClick={(e) => { e.preventDefault(); document.getElementById(`ec-${s.id}`)?.scrollIntoView({ behavior: "smooth" }); }}>
                      <div className="tile-label">{s.name}</div>
                      <div className="tile-value">{s.error ? "—" : s.differences.length}</div>
                      <div className="tile-sub">{(() => {
                        if (s.error) return "Couldn't be read";
                        if (s.differences.length) return "different";
                        return "the same";
                      })()}</div>
                    </a>
                  ))}
                </div>
                <Labelled label="Show" value={show} onChange={setShow} options={[{ value: "all", label: "Every difference" }, { value: "onlyA", label: `Only in ${r.a}` }, { value: "onlyB", label: `Only in ${r.b}` }, { value: "different", label: "Different" }]} />
                {r.sections.map((s) => {
                  const rows = s.differences.filter((d) => show === "all" || d.kind === show);
                  const valueFor = () => {
                    if (s.counts) return `${r.a}: ${s.counts.a} · ${r.b}: ${s.counts.b}${s.same != null ? (" · " + s.same + " the same") : ""}`;
                    return "";
                  };
                  return (
                    <div id={`ec-${s.id}`} key={s.id}>
                      <Section title={s.name} sub={[(() => {
                        if (s.error) return `Couldn't be read: ${s.error}`;
                        if (s.differences.length) return n(s.differences.length, "difference");
                        return "The same in both";
                      })(), valueFor(), s.note ?? ""].filter(Boolean).join(". ")} flush>
                        {!s.error && s.differences.length > 0 && <DataTable rows={rows} columns={columns} viewOwner={me} label={s.name} rowKey={(d) => `${d.kind}:${d.group}:${d.name}`} empty="None of this kind." />}
                      </Section>
                    </div>
                  );
                })}
              </>
            )}
          </State>
        )}
      </State>
    </section>
  );
}

/* ------------------------------------------------------------------ Solution compare */

type CmpStatus = "same" | "different" | "layer" | "onlyA" | "onlyB" | "present";
interface CmpRow { objectId: string; idA?: string; idB?: string; type: number; typeName: string; name: string; parent?: string; inA: boolean; inB: boolean; layerA: boolean; layerB: boolean; status: CmpStatus; diffable: boolean }
interface CmpResult { solution: string; a: { env: string; version?: string; installed: boolean }; b: { env: string; version?: string; installed: boolean }; rows: CmpRow[]; counts: Record<CmpStatus, number>; contentLimited: boolean; note?: string }
interface DiffResult { lines: { t: "ctx" | "add" | "del" | "skip"; text: string }[]; changed: boolean; tooLarge?: boolean; supported: boolean }
interface SolChoice { uniqueName: string; friendlyName: string; version: string; isManaged: boolean; microsoft: boolean }

const hashParams = () => new URLSearchParams(location.hash.split("?")[1] ?? "");
const CMP_CHIP: Record<CmpStatus, string> = { layer: " warn", different: " warn", onlyA: " bad", onlyB: " bad", present: "", same: " ok" };

/** The Solution compare page: one solution in two environments, component by component, with a line-by-line diff. */
export function SolutionCompare({ me, client }: Readonly<PageProps>) {
  const { list: envs, loading, error } = useEnvironment(client);
  const start = useMemo(hashParams, []);
  const [a, setA] = useState(start.get("a") ?? "");
  const [b, setB] = useState(start.get("b") ?? "");
  const [solution, setSolution] = useState(start.get("solution") ?? "");
  const [ms, setMs] = useState(false);
  const [ask, setAsk] = useState<string | null>(null);
  const [show, setShow] = useState("changes");
  const [sel, setSel] = useState<CmpRow | null>(null);
  const csv = useAction();
  const A = a && envs.some((e) => e.id === a) ? a : envs[0]?.id ?? "";
  const B = b && b !== A && envs.some((e) => e.id === b) ? b : envs.find((e) => e.id !== A)?.id ?? "";
  const sols = useData<{ solutions: SolChoice[] }>(client && A && B ? `/api/solutioncompare/solutions?a=${A}&b=${B}` : null);
  const result = useData<CmpResult>(ask);
  const q = `a=${A}&b=${B}&solution=${encodeURIComponent(solution)}`;
  const diff = useData<DiffResult>(sel ? `/api/solutioncompare/diff?a=${A}&b=${B}&type=${sel.type}&id=${sel.idA ?? sel.objectId}&idB=${sel.idB ?? sel.objectId}` : null);
  if (!client) return <NeedClient me={me} />;
  const r = ask ? result.data : undefined;
  const reset = () => { setAsk(null); setSel(null); };
  const nameOf = (id: string) => envs.find((e) => e.id === id)?.name ?? id;
  const label = (s: CmpStatus) => {
    if (s === "onlyA") return `Only in ${r?.a.env}`;
    if (s === "onlyB") return `Only in ${r?.b.env}`;
    return { layer: "Unmanaged change", different: "Different", present: "In both", same: "Same" }[s];
  };
  const opts = envs.map((e) => ({ value: e.id, label: e.name }));
  const solOpts = (sols.data?.solutions ?? []).filter((s) => ms || !s.microsoft || s.uniqueName === solution).map((s) => ({ value: s.uniqueName, label: `${s.friendlyName} (${s.uniqueName})` }));
  const rows = r ? r.rows.filter((x) => show === "all" || (show === "changes" ? ["layer", "different", "onlyA", "onlyB"].includes(x.status) : x.status === show)) : [];
  const columns: Column<CmpRow>[] = [
    { key: "status", label: "Status", value: (x) => label(x.status), render: (x) => <span className={`chip${CMP_CHIP[x.status]}`}>{label(x.status)}</span> },
    { key: "typeName", label: "Type", value: (x) => x.typeName },
    { key: "name", label: "Name", value: (x) => x.name },
    { key: "parent", label: "Belongs to", value: (x) => x.parent ?? "" },
    { key: "diff", label: "", value: () => "", render: (x) => (x.diffable && x.inA && x.inB ? <Button size="small" onClick={() => { setSel(x); setTimeout(() => document.getElementById("sc-diff")?.scrollIntoView({ behavior: "smooth", block: "nearest" }), 50); }}>View diff</Button> : null) }
  ];
  return (
    <section>
      <Head crumb={CRUMB} title="Solution compare" lede="Compares every component of a solution between two environments: what is missing, what differs, and what was changed directly in a managed environment. Read only." />
      <State loading={loading} error={error} empty={envs.length < 2 && "Add a second Dataverse environment to this client to compare."}>
        <Section title="What to compare">
          <Labelled label="From" value={A} onChange={(v) => { setA(v); if (v === B) { setB(envs.find((e) => e.id !== v)?.id ?? ""); } reset(); }} options={opts} />
          <Labelled label="To" value={B} onChange={(v) => { setB(v); reset(); }} options={opts.filter((o) => o.value !== A)} />
          <Labelled label="Solution" value={solution} onChange={(v) => { setSolution(v); reset(); }} options={solOpts} placeholder={sols.loading ? "Loading solutions…" : "Choose a solution…"} />
          <Checkbox label="Include Microsoft solutions in the list" checked={ms} onChange={(_, d) => setMs(!!d.checked)} />
          {sols.error && <p className="tile-sub">Solutions couldn't be listed: {sols.error}</p>}
          <div className="row-form">
            <Button appearance="primary" disabled={!solution || !A || !B || (!!ask && result.loading)} onClick={() => { setSel(null); setAsk(`/api/solutioncompare/run?${q}&t=${Date.now()}`); }}>{ask && result.loading ? "Comparing…" : "Compare"}</Button>
            <Button icon={<ArrowDownload20Regular />} disabled={!r || csv.busy} onClick={() => csv.run(() => download(`/api/solutioncompare/csv?${q}`, `${solution}-compare.csv`), "Downloaded.")}>Download CSV</Button>
          </div>
          {csv.note}
          {!ask && <p className="tile-sub">Large solutions can take a minute: forms, views, scripts and other definitions are read from both environments.</p>}
        </Section>
        {ask && (
          <State loading={result.loading} error={result.error}>
            {r && (
              <>
                <p>
                  <strong>{r.solution}</strong>: {r.a.env} {r.a.installed ? r.a.version : "not installed"} → {r.b.env} {r.b.installed ? r.b.version : "not installed"}.{" "}
                  <Link href={`#/readiness?env=${B}&source=${A}&solution=${encodeURIComponent(r.solution)}`}>Is {nameOf(B)} ready for it?</Link>
                </p>
                <div className="tiles cards" aria-label="Summary">
                  {([["different", "Different"], ["layer", "Unmanaged changes"], ["onlyA", `Only in ${r.a.env}`], ["onlyB", `Only in ${r.b.env}`], ["same", "Same"], ["present", "In both, not compared"]] as [CmpStatus, string][]).map(([k, t]) => (
                    <div className="tile" key={k}>
                      <div className="tile-label">{t}</div>
                      <div className="tile-value">{r.counts[k]}</div>
                    </div>
                  ))}
                </div>
                {r.note && <p className="tile-sub">{r.note}</p>}
                {r.contentLimited && <p className="tile-sub">This solution is large: only the first 400 components were compared line by line. The rest show as "In both".</p>}
                <Labelled label="Show" value={show} onChange={setShow} options={[{ value: "changes", label: "Differences" }, { value: "layer", label: "Unmanaged changes" }, { value: "onlyA", label: `Only in ${r.a.env}` }, { value: "onlyB", label: `Only in ${r.b.env}` }, { value: "same", label: "Same" }, { value: "all", label: "All" }]} />
                <Section title="Components" sub={n(rows.length, "component")} flush>
                  <DataTable rows={rows} columns={columns} viewOwner={me} label="Solution compare" rowKey={(x) => `${x.type}:${x.objectId}`} empty={show === "changes" ? "No differences. The two environments match for this solution." : "Nothing in this view."} />
                </Section>
                {sel && (
                  <div id="sc-diff">
                    <Section title={sel.name} sub={`${sel.typeName}${sel.parent ? (" · " + sel.parent) : ""}. Red lines are only in ${r.a.env}, green only in ${r.b.env}.`} actions={<Button size="small" onClick={() => setSel(null)}>Close</Button>}>
                      {(sel.layerA || sel.layerB) && <p className="tile-sub">Someone changed this directly in {sel.layerA ? r.a.env : r.b.env}, which is managed. That hides what the next import brings. Removing the change will be offered through Approvals.</p>}
                      <State loading={diff.loading} error={diff.error}>
                        {diff.data && (() => {
                          if (diff.data.tooLarge) return <p>These definitions are too large to show line by line, but they are different.</p>;
                          if (!diff.data.changed) return <p>The definitions are identical.</p>;
                          return <div className="code diff" role="region" aria-label="Line differences">{diff.data.lines.map((l, i) => <div key={i} className={l.t === "ctx" ? "" : l.t}>{(() => {
                            if (l.t === "add") return "+ ";
                            if (l.t === "del") return "- ";
                            if (l.t === "skip") return "";
                            return "  ";
                          })() + l.text}</div>)}</div>;
                        })()}
                      </State>
                    </Section>
                  </div>
                )}
              </>
            )}
          </State>
        )}
      </State>
    </section>
  );
}

/* ------------------------------------------------------------------ Deployment readiness */

interface Finding { severity: "blocked" | "warning" | "info"; category: string; name: string; detail: string }
interface Readiness { environment: string; checkedAt: string; status: "blocked" | "warnings" | "ready"; findings: Finding[]; source?: { environment: string; solution: string }; counts: { blocked: number; warnings: number; info: number } }

const CATEGORY: Record<string, string> = { connections: "Connection reference", variables: "Environment variable", layers: "Unmanaged change", solutions: "Solution", inspection: "Couldn't check", source: "From the source" };
const SEVERITY: Record<string, [string, string]> = { blocked: ["Blocked", " bad"], warning: ["Check", " warn"], info: ["Note", ""] };
const VERDICT: Record<string, string> = { blocked: "Blocked", warnings: "Ready, with things to check", ready: "Ready" };

/** The Deployment readiness page: a read-only preflight of one environment, optionally against a solution from another. */
export function ReadinessPage({ me, client }: Readonly<PageProps>) {
  const { list: envs, loading, error } = useEnvironment(client);
  const start = useMemo(hashParams, []);
  const [env, setEnv] = useState(start.get("env") ?? "");
  const [source, setSource] = useState(start.get("source") ?? "");
  const [solution, setSolution] = useState(start.get("solution") ?? "");
  const [ask, setAsk] = useState<string | null>(null);
  const E = env && envs.some((e) => e.id === env) ? env : envs[envs.length - 1]?.id ?? "";
  const S = source && source !== E && envs.some((e) => e.id === source) ? source : "";
  const sols = useData<{ solutions: SolChoice[] }>(client && S ? `/api/readiness/solutions?env=${S}` : null);
  const result = useData<Readiness>(ask);
  if (!client) return <NeedClient me={me} />;
  const r = ask ? result.data : undefined;
  const q = `env=${E}${S && solution ? ("&source=" + S + "&solution=" + encodeURIComponent(solution)) : ""}`;
  const opts = envs.map((e) => ({ value: e.id, label: e.name }));
  const columns: Column<Finding>[] = [
    { key: "severity", label: "Result", value: (f) => ["blocked", "warning", "info"].indexOf(f.severity).toString(), render: (f) => <span className={`chip${SEVERITY[f.severity]?.[1] ?? ""}`}>{SEVERITY[f.severity]?.[0] ?? f.severity}</span> },
    { key: "category", label: "What", value: (f) => CATEGORY[f.category] ?? f.category },
    { key: "name", label: "Name", value: (f) => f.name },
    { key: "detail", label: "Detail", value: (f) => f.detail, render: (f) => <span className="small">{f.detail}</span> }
  ];
  return (
    <section>
      <Head crumb={CRUMB} title="Deployment readiness" lede="Read-only checks for missing connections, environment variables and unmanaged changes, and optionally a solution from a source environment. Microsoft still checks everything again during import." />
      <State loading={loading} error={error} empty={!envs.length && "Add a Dataverse environment to this client first."}>
        <Section title="What to check">
          <Labelled label="Environment to deploy to" value={E} onChange={(v) => { setEnv(v); if (v === S) { setSource(""); } setAsk(null); }} options={opts} />
          <Labelled label="Compare with a solution from (optional)" value={S} onChange={(v) => { setSource(v); setSolution(""); setAsk(null); }} options={[{ value: "", label: "No source" }, ...opts.filter((o) => o.value !== E)]} />
          {S && <Labelled label="Solution" value={solution} onChange={(v) => { setSolution(v); setAsk(null); }} options={(sols.data?.solutions ?? []).filter((s) => !s.microsoft).map((s) => ({ value: s.uniqueName, label: `${s.friendlyName} ${s.version}` }))} placeholder={sols.loading ? "Loading solutions…" : "Choose a solution…"} />}
          {sols.error && <p className="tile-sub">Solutions couldn't be listed: {sols.error}</p>}
          <div className="row-form">
            <Button appearance="primary" icon={<ArrowClockwise20Regular />} disabled={!E || (!!S && !solution) || (!!ask && result.loading)} onClick={() => setAsk(`/api/readiness/check?${q}&t=${Date.now()}`)}>{ask && result.loading ? "Checking…" : "Check"}</Button>
          </div>
          {S && <p className="tile-sub">With a source, the check also compares the solution's version, the other solutions it needs, and its new environment variables and connection references.</p>}
        </Section>
        {ask && (
          <State loading={result.loading} error={result.error}>
            {r && (
              <>
                <div className="tiles cards" aria-label="Summary">
                  <div className="tile"><div className="tile-label">Result</div><div className="tile-value">{VERDICT[r.status]}</div><div className="tile-sub">{r.environment}{r.source ? `, for ${r.source.solution} from ${r.source.environment}` : ""}</div></div>
                  <div className="tile"><div className="tile-label">Blocked</div><div className="tile-value">{r.counts.blocked}</div><div className="tile-sub">fix before deploying</div></div>
                  <div className="tile"><div className="tile-label">To check</div><div className="tile-value">{r.counts.warnings}</div><div className="tile-sub">review first</div></div>
                  <div className="tile"><div className="tile-label">Notes</div><div className="tile-value">{r.counts.info}</div><div className="tile-sub">for information</div></div>
                </div>
                {r.findings.some((f) => f.category === "inspection") && <p><strong>Some checks couldn't be completed.</strong> Don't read this as a full go-ahead.</p>}
                <Section title="Findings" sub={`Checked ${when(r.checkedAt)}.`} flush>
                  <DataTable rows={r.findings} columns={columns} viewOwner={me} label="Deployment readiness" rowKey={(f) => `${f.severity}:${f.category}:${f.name}:${f.detail}`} initialSort={{ key: "severity" }} empty="Nothing found. Nothing here stops the deployment." />
                </Section>
              </>
            )}
          </State>
        )}
      </State>
    </section>
  );
}
