/**
 * Dataverse pages wired through the bridge to the original console's code: Run history (13),
 * Solutions (9) and Apps & features (10). Content and behaviour follow the original's
 * public/pages/runs.js, solutions.js and appsfeatures.js; the layout uses the Fluent kit.
 */
import { Button, Checkbox, Link } from "@fluentui/react-components";
import { ArrowDownload20Regular, ArrowClockwise20Regular } from "@fluentui/react-icons";
import { useMemo, useState } from "react";
import { download } from "./api.js";
import { Choice } from "./choice.js";
import { DataTable, EnvMatrix, EnvNotices, LineChart, Section, useEnvironment, type Column, type MatrixEnv } from "./kit.js";
import { Head, NeedClient, State, useAction, useData, type PageProps } from "./pages.js";

const CRUMB = "Dataverse & Power Platform";
const when = (iso?: string) => (iso ? new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "");
const day = (iso?: string) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "");
const firstLine = (s = "", n = 220) => { const l = s.split(/\r?\n/).find((x) => x.trim()) ?? ""; return l.length > n ? `${l.slice(0, n)}…` : l; };
const PERIODS = [{ value: "1", label: "Last day" }, { value: "7", label: "Last 7 days" }, { value: "30", label: "Last 30 days" }];

/* ------------------------------------------------------------------ Run history */

interface FlowRun { id: string; flowName: string; status: string; start: string; durationMs?: number; trigger?: string; errorCode?: string; errorMessage?: string; link?: string }
interface PluginLog { id: string; typeName: string; message: string; table?: string; at: string; durationMs?: number; mode: string; failed: boolean; exception?: string }
interface FailureGroup { kind: "flow" | "plugin"; name: string; failures: number; total: number; lastError?: string; lastAt?: string }
interface RunReport {
  flows: { available: boolean; error?: string; runs: FlowRun[] };
  plugins: { setting?: "off" | "exceptions" | "all"; error?: string; logs: PluginLog[] };
  daily: { day: string; flowSucceeded: number; flowFailed: number; flowOther: number; pluginFailed: number; pluginSucceeded: number }[];
  top: FailureGroup[];
  totals: { flowRuns: number; flowFailed: number; pluginLogged: number; pluginFailed: number };
}

const TRACE: Record<string, string> = { off: "Off", exceptions: "Exceptions", all: "All" };
const TRACE_SUB: Record<string, string> = { off: "Plug-in errors aren't logged", exceptions: "Only failures are logged", all: "Everything is logged" };
const n = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
const secs = (ms?: number) => (ms === undefined ? "" : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);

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

/** The Run history page. */
export function Runs({ me, client }: PageProps) {
  const { env, picker, loading, error } = useEnvironment(client);
  const [days, setDays] = useState("7");
  const [failedOnly, setFailedOnly] = useState(true);
  const csv = useAction();
  const q = env ? `environment=${env.id}&days=${days}` : "";
  const answer = useData<RunReport>(env ? `/api/runs/report?${q}` : null);
  if (!client) return <NeedClient me={me} />;
  const r = answer.data;
  const runs = (r?.flows.runs ?? []).filter((x) => !failedOnly || x.status === "failed");
  const logs = (r?.plugins.logs ?? []).filter((x) => !failedOnly || x.failed);
  const rate = r && r.totals.flowRuns ? Math.round((100 * (r.totals.flowRuns - r.totals.flowFailed)) / r.totals.flowRuns) : undefined;
  return (
    <section>
      <Head crumb={CRUMB} title="Run history" lede="Cloud flow runs and plug-in errors in one environment, with the error behind each failure and the components failing most. Read only." />
      <State loading={loading} error={error} empty={!env && "This client has no Dataverse environments yet."}>
        {picker}
        <div className="row-form">
          <Choice label="Period" value={days} onChange={setDays} options={PERIODS} />
          <Button appearance="subtle" icon={<ArrowClockwise20Regular />} onClick={answer.again} disabled={answer.loading}>Refresh</Button>
        </div>
        <State loading={answer.loading && !r} error={answer.error}>
          {r && (
            <>
              <div className="tiles cards" aria-label="Totals">
                <div className="tile"><div className="tile-label">Flow runs</div><div className="tile-value">{r.totals.flowRuns}</div><div className="tile-sub">{rate === undefined ? "None in this period" : `${rate}% succeeded`}</div></div>
                <div className="tile"><div className="tile-label">Failed flow runs</div><div className="tile-value">{r.totals.flowFailed}</div></div>
                <div className="tile"><div className="tile-label">Plug-in errors</div><div className="tile-value">{r.totals.pluginFailed}</div><div className="tile-sub">of {r.totals.pluginLogged} logged</div></div>
                <div className="tile"><div className="tile-label">Plug-in trace log</div><div className="tile-value">{r.plugins.setting ? TRACE[r.plugins.setting] : "Unknown"}</div><div className="tile-sub">{r.plugins.setting ? TRACE_SUB[r.plugins.setting] : "Couldn't be read"}</div></div>
              </div>
              {r.flows.error && <p className="tile-sub matrix-note">{r.flows.error}</p>}
              {r.plugins.error && <p className="tile-sub matrix-note">Plug-in trace logs couldn't be read: {r.plugins.error}</p>}
              <Section title="Failures per day" sub="Failed flow runs and plug-in errors together, by day (UTC).">
                <LineChart label="Failures" integer format={(v) => String(Math.round(v))} points={r.daily.map((d) => ({ at: d.day.slice(5), v: d.flowFailed + d.pluginFailed }))} />
              </Section>
              <Section title="Failing most" sub="Flows and plug-ins by number of failures in the period." flush>
                <DataTable rows={r.top} columns={TOP_COLUMNS} viewOwner={me} label="Failing most" rowKey={(g) => `${g.kind}:${g.name}`} initialSort={{ key: "failures", desc: true }} empty="Nothing failed in this period." />
              </Section>
              <Section title="Cloud flow runs" sub={n(runs.length, failedOnly ? "failed run" : "run")} flush
                actions={<>
                  <Checkbox label="Failures only" checked={failedOnly} onChange={(_, d) => setFailedOnly(!!d.checked)} />
                  <Button icon={<ArrowDownload20Regular />} disabled={csv.busy} onClick={() => csv.run(() => download(`/api/runs/csv?${q}`, "run-history.csv"), "Downloaded.")}>Download CSV</Button>
                </>}>
                {csv.note}
                <DataTable rows={runs} columns={FLOW_COLUMNS} viewOwner={me} label="Cloud flow runs" rowKey={(x) => x.id} initialSort={{ key: "start", desc: true }} empty={r.flows.available ? "No runs to show." : "Flow run history isn't available in this environment."} />
              </Section>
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
export function Solutions({ me, client }: PageProps) {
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
                <Button key={k} size="small" appearance={pubs.has(k) ? "primary" : "secondary"} aria-pressed={pubs.has(k)} onClick={() => { const n = new Set(pubs); if (n.has(k)) n.delete(k); else n.add(k); setPubs(n); }}>
                  {p.publisher.friendlyName || k} <span className="tile-sub">&nbsp;{p.count}</span>
                </Button>
              );
            })}
            {pubs.size > 0 && <Button size="small" appearance="subtle" onClick={() => setPubs(new Set())}>Clear</Button>}
          </div>
        )}
        <Section title={rows.length === 1 ? "1 solution" : `${rows.length} solutions`} sub={hiddenMs ? `${hiddenMs} Microsoft ${hiddenMs === 1 ? "solution" : "solutions"} hidden. M = managed, U = unmanaged, — = not installed.` : "M = managed, U = unmanaged, — = not installed."} flush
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

const show = (v: Feature["value"] | undefined) => (v === undefined || v === null ? "" : v === true ? "On" : v === false ? "Off" : String(v));

function lines(d: AllApps | undefined, part: "products" | "apps" | string): Line[] {
  if (!d) return [];
  const envs = d.environments.filter((e) => d.results[e.id]);
  const out = new Map<string, Line>();
  for (const e of envs) {
    const r = d.results[e.id]!;
    if (part === "products") for (const p of r.products) { const l = out.get(p.name) ?? { key: p.name, name: p.name, sub: p.solution, cells: {}, on: {} }; l.cells[e.id] = p.version; l.on[e.id] = true; out.set(p.name, l); }
    else if (part === "apps") for (const a of r.apps) { const l = out.get(a.uniqueName) ?? { key: a.uniqueName, name: a.name, sub: a.uniqueName, cells: {}, on: {} }; l.cells[e.id] = a.publishedOn ? `Published ${day(a.publishedOn)}` : "Yes"; l.on[e.id] = true; out.set(a.uniqueName, l); }
    else for (const f of r.features.filter((x) => x.group === part)) { const l = out.get(f.key) ?? { key: f.key, name: f.label, ...(f.description ? { sub: f.description } : {}), cells: {}, on: {} }; l.cells[e.id] = show(f.value); l.on[e.id] = f.value === true ? true : f.value === false ? false : undefined; out.set(f.key, l); }
  }
  return [...out.values()];
}

/** The Apps & features page: Microsoft apps installed and product features on, in every environment. */
export function AppsFeaturesPage({ me, client }: PageProps) {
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
        <Section title={PARTS.find((p) => p.value === part)?.label ?? "Apps"} sub={part === "products" ? "Version installed in each environment; — means not installed." : part === "apps" ? "— means the app isn't in that environment." : "On or off, or the value set, in each environment."} flush
          actions={<Button icon={<ArrowDownload20Regular />} disabled={csv.busy || !readable.length} onClick={() => csv.run(() => download("/api/appsfeatures/csv", "apps-and-features.csv"), "Downloaded.")}>Download CSV</Button>}>
          {csv.note}
          <EnvMatrix
            rows={shown}
            envs={envs}
            label="Apps and features"
            rowKey={(l) => l.key}
            differs={differs}
            headSub={(e) => (d?.errors[e.id] ? "Couldn't read" : part === "products" ? `${d?.results[e.id]?.products.length ?? 0} installed` : "")}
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

/* ------------------------------------------------------------------ Environment compare */

interface Difference { kind: "onlyA" | "onlyB" | "different"; group: string; name: string; a?: string; b?: string }
interface CompareSection { id: string; name: string; counts?: { a: number; b: number }; differences: Difference[]; same?: number; error?: string; note?: string }
interface Comparison { a: string; b: string; comparedAt: string; sections: CompareSection[]; total: number }

/** The Environment compare page: two environments, the sections chosen, and every difference. */
export function EnvCompare({ me, client }: PageProps) {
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
  const q = `a=${A}&b=${B}${picked.size === all.length ? "" : `&sections=${[...picked].join(",")}`}`;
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
          <Choice label="Compare" value={A} onChange={(v) => { setA(v); if (v === B) setB(envs.find((e) => e.id !== v)?.id ?? ""); reset(); }} options={opts} />
          <Choice label="With" value={B} onChange={(v) => { setB(v); reset(); }} options={opts.filter((o) => o.value !== A)} />
          <div className="checks inline-checks" role="group" aria-label="Sections">
            {all.map((s) => (
              <Checkbox key={s.id} label={s.name} checked={picked.has(s.id)} onChange={(_, d) => { const n = new Set(picked); if (d.checked) n.add(s.id); else n.delete(s.id); setChosen(n); reset(); }} />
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
                <p><strong>{r.total === 1 ? "1 difference" : `${r.total} differences`}</strong> between {r.a} and {r.b}.</p>
                <div className="tiles cards" aria-label="Summary">
                  {r.sections.map((s) => (
                    <a key={s.id} className="tile" href={`#ec-${s.id}`} onClick={(e) => { e.preventDefault(); document.getElementById(`ec-${s.id}`)?.scrollIntoView({ behavior: "smooth" }); }}>
                      <div className="tile-label">{s.name}</div>
                      <div className="tile-value">{s.error ? "—" : s.differences.length}</div>
                      <div className="tile-sub">{s.error ? "Couldn't be read" : s.differences.length ? "different" : "the same"}</div>
                    </a>
                  ))}
                </div>
                <Choice label="Show" value={show} onChange={setShow} options={[{ value: "all", label: "Every difference" }, { value: "onlyA", label: `Only in ${r.a}` }, { value: "onlyB", label: `Only in ${r.b}` }, { value: "different", label: "Different" }]} />
                {r.sections.map((s) => {
                  const rows = s.differences.filter((d) => show === "all" || d.kind === show);
                  return (
                    <div id={`ec-${s.id}`} key={s.id}>
                      <Section title={s.name} sub={[s.error ? `Couldn't be read: ${s.error}` : s.differences.length ? n(s.differences.length, "difference") : "The same in both", s.counts ? `${r.a}: ${s.counts.a} · ${r.b}: ${s.counts.b}${s.same != null ? ` · ${s.same} the same` : ""}` : "", s.note ?? ""].filter(Boolean).join(". ")} flush>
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
