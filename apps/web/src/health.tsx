import { ActionDialog, useReview } from "./dialog.js";
import { Button, Checkbox, Input } from "@fluentui/react-components";
import { useEffect, useRef, useState } from "react";
import { api, currentClientId, download } from "./api.js";
import { ArrowDownload20Regular } from "@fluentui/react-icons";
import { DataTable, EnvMatrix, type Env, LineChart, Section, useEnvironment } from "./kit.js";
import { Head, NeedClient, State, useAction, useData, type PageProps } from "./pages.js";

interface Result {
  id: string;
  at: string;
  incomplete: boolean;
  checks?: { id: string }[];
  subset?: boolean;
  coverage: { ran: number; total: number; score: number | null };
  findings: { id: string; title: string; rating: "red" | "amber" | "green" | "not-run"; change?: string; detail: string }[];
}
interface History {
  runs: Result[];
  available: Check[];
  total: number;
  active?: { id: string; token?: string; done: number; stop: boolean };
  steps: number;
  canRun: boolean;
}

const date = (iso: string) => new Date(iso).toLocaleString("en-GB");
const ratings = { red: "Red", amber: "Amber", green: "Green", "not-run": "Not run" };
const rank = { red: 0, amber: 1, "not-run": 2, green: 3 };

interface Check { id: string; area: string; name: string }
const labels: Record<string, string> = {
  storage: "Data and storage", processes: "Processes", security: "Security and access", design: "Process design", configuration: "ALM and configuration",
  portals: "Power Pages", integrations: "Integrations and plug-ins", scripts: "Scripts", microsoft: "Microsoft rule sets"
};
const areaInfo: Record<string, string> = {
  security: "Review who can access the environment and which permissions they have.",
  processes: "Find jobs and flows that fail, stall or take too long.",
  design: "Spot workflow and plug-in patterns that can slow down everyday work.",
  configuration: "Review solution layers, connection ownership and deployment settings.",
  storage: "Find growing tables, missing data and indexing problems.",
  portals: "Review Power Pages sites and how visitors can access data.",
  integrations: "Check plug-in settings, service endpoints and expiring credentials.",
  scripts: "Review JavaScript web resources for compatibility issues.",
  microsoft: "See results from Microsoft’s built-in solution health rules."
};
function CheckPicker({ available, envs, current, close, run }: {
  available: Check[]; envs: Env[]; current: string; close: () => void; run: (ids: string[], targets: Env[]) => void;
}) {
  const [targets, setTargets] = useState([current]);
  const [filter, searchEnvs] = useState("");
  const chosen = envs.filter((e) => targets.includes(e.id));
  const all = available.map((c) => c.id);
  const [picked, pick] = useState(all);
  const [search, searchFor] = useState("");
  const [expanded, expand] = useState<string[]>([]);
  const areas = [...new Set(available.map((c) => c.area))];
  const visible = available.filter((c) => (c.name + " " + labels[c.area]).toLowerCase().includes(search.trim().toLowerCase()));
  const visibleAreas = [...new Set(visible.map(c => c.area))];
  const allOpen = visibleAreas.every(area => expanded.includes(area));
  const toggle = (ids: string[]) => pick(ids.every((id) => picked.includes(id))
    ? picked.filter((id) => !ids.includes(id)) : [...new Set([...picked, ...ids])]);
  return <ActionDialog title="Run health check" close={close} actions={<Button appearance="primary" disabled={!picked.length || !chosen.length}
    onClick={() => run(picked, chosen)}>Run</Button>}>
    <div>Read-only review. Environments run one at a time. Only selected results will be saved.</div>
    <details open={envs.length > 1} className="env-picker">
      <summary>Environments · {chosen.length} of {envs.length}</summary>
      <div className="pills">
        <Button size="small" onClick={() => setTargets(envs.map((e) => e.id))}>All environments</Button>
        <Button size="small" onClick={() => setTargets([])}>Clear environments</Button>
      </div>
      <Input type="search" aria-label="Find an environment" placeholder="Find an environment" value={filter} onChange={(_, d) => searchEnvs(d.value)} />
      <div className="env-buttons" role="group" aria-label="Environments to check">
        {envs.map((e, i) => e.name.toLowerCase().includes(filter.trim().toLowerCase()) &&
          <Button key={e.id} aria-pressed={targets.includes(e.id)} appearance={targets.includes(e.id) ? "primary" : "secondary"}
            onClick={() => setTargets(targets.includes(e.id) ? targets.filter((v) => v !== e.id) : [...targets, e.id])}>
            <span className="dot" style={{ backgroundColor: 'var(--env' + (i % 6 + 1) + ')' }} />{e.name}{e.production && " (production)"}
          </Button>)}
      </div>
    </details>
    <div className="small">Selected environments · {chosen.map((e) => e.name).join(", ") || "None"}</div>
    <div className="pills">
      <Button size="small" onClick={() => pick(all)}>Select all</Button>
      <Button size="small" onClick={() => pick([])}>Clear all</Button>
      <span aria-live="polite">{picked.length} of {all.length} selected</span>
    </div>
    <Input type="search" aria-label="Find a check" placeholder="Find a check" value={search} onChange={(_, d) => { searchFor(d.value); expand(d.value.trim() ? areas : []); }} />
    {visible.length > 0 && <div className="check-tools">
      <strong>{search.trim() ? "Matching checks" : "Check areas"}</strong>
      <Button size="small" appearance="subtle" onClick={() => expand(allOpen ? [] : visibleAreas)}>
        {allOpen ? "Collapse all" : "Expand all"}
      </Button>
    </div>}
    {!visible.length && <p>No checks match your search.</p>}
    {areas.map((area) => {
      const checks = visible.filter((c) => c.area === area);
      const ids = checks.map((c) => c.id);
      const n = ids.filter((id) => picked.includes(id)).length;
      const open = expanded.includes(area);
      const name = labels[area] ?? area;
      return checks.length > 0 && <div key={area} className="health-pick">
        <div className="check-head">
          <Checkbox aria-label={`Select ${search.trim() ? "matching " : ""}checks in ${name}`}
            checked={n === ids.length || (n ? "mixed" : false)} onChange={() => toggle(ids)} />
          <button type="button" aria-expanded={open} aria-controls={`checks-${area}`}
            onClick={() => expand(open ? expanded.filter(a => a !== area) : [...expanded, area])}>
            <strong>{name}</strong><span className="check-count">{n} / {ids.length}</span>
            <span aria-hidden="true" className="check-arrow" />
            <span className="check-info">{areaInfo[area]}</span>
          </button>
        </div>
        <div id={`checks-${area}`} hidden={!open} className="check-list">
          {checks.map((c) => <Checkbox key={c.id} label={c.name} checked={picked.includes(c.id)} onChange={() => toggle([c.id])} />)}
        </div>
      </div>;
    })}
  </ActionDialog>;
}

function Findings({ result, available, envId }: { result: Result; available: Check[]; envId: string }) {
  const dl = useAction();
  const get = (format: "docx" | "xlsx") => dl.run(() => download(`/api/health/report?environment=${envId}&id=${result.id}&format=${format}`, `health.${format}`), "Downloaded.");
  const [area, choose] = useState("");
  const group = (id: string) => available.find((c) => c.id === id)?.area ?? "configuration";
  const rows = [...result.findings].sort((a, b) => rank[a.rating] - rank[b.rating]);
  const areas = [...new Set(rows.map((f) => group(f.id)))];
  const selected = result.checks?.length ?? 1;
  const needed = Math.ceil(result.coverage.total / 2);
  return <Section title="Health findings" sub={date(result.at)} actions={result.incomplete ? undefined : <>
      <Button size="small" icon={<ArrowDownload20Regular />} disabled={dl.busy} onClick={() => get("docx")}>Word</Button>
      <Button size="small" icon={<ArrowDownload20Regular />} disabled={dl.busy} onClick={() => get("xlsx")}>Excel</Button>
    </>}>
    {dl.note}
    <p>{result.incomplete ? "Stopped. This incomplete run is excluded from comparisons." :
      `${result.coverage.ran} of ${selected} selected ${selected === 1 ? "check" : "checks"} ran. ${result.coverage.score === null ? "A score requires at least " + needed + " of " + result.coverage.total + " checks." : "Score " + result.coverage.score + " from " + result.coverage.ran + " of " + result.coverage.total + " checks."}`}</p>
    {rows.some((f) => f.id === "dialogs") && <p className="small muted">Dialog definitions, Responsible Contact and retired products count as one check.</p>}
    <div className="pills" role="group" aria-label="Findings by area">
      {["", ...areas].map((a) => <Button size="small" key={a} aria-pressed={a === area} appearance={a === area ? "primary" : "secondary"}
        onClick={() => choose(a)}>{a ? labels[a] ?? a : "All areas"} · {rows.filter((f) => !a || group(f.id) === a).length}</Button>)}
    </div>
    <DataTable label="Findings" rows={rows.filter((f) => !area || group(f.id) === area)} rowKey={(f) => f.id} columns={[
      { key: "title", label: "Feature", head: true, value: (f) => f.title },
      { key: "rating", label: "Rating", value: (f) => ratings[f.rating], render: (f) =>
        <span className="health-rating"><span className={`dot ${f.rating === "green" ? "good" : f.rating === "not-run" ? "grey" : f.rating}`} />{ratings[f.rating]}</span> },
      { key: "change", label: "Change", value: (f) => result.incomplete ? "—" : f.change ?? "—" },
      { key: "detail", label: "What to do", value: (f) => f.detail }
    ]} />
  </Section>;
}

interface ReviewRow { env: Env; result?: Result; error?: string }
interface Progress { env: Env; token: string; index: number; total: number }

function ProgressDialog({ progress, cancel }: { progress: Progress; cancel: () => void }) {
  const { env, token, index, total } = progress;
  const query = "?environment=" + encodeURIComponent(env.id);
  const { data, again, error } = useData<Pick<History, "active" | "steps">>("/api/health/history" + query + "&progress=1");
  const [confirm, ask] = useState(false);
  const stop = useAction();
  const job = data?.active?.token === token ? data.active : undefined;
  useEffect(() => {
    const timer = setInterval(again, 1000);
    return () => clearInterval(timer);
  }, [again]);
  return <ActionDialog title={confirm ? "Stop health check" : "Checking environments"} close={() => ask(false)} busy={!confirm || stop.busy}
    actions={confirm ? <Button disabled={stop.busy || job?.stop} onClick={() => {
      cancel();
      if (!job) { ask(false); return; }
      void stop.run(async () => {
        await api("/api/health/stop" + query + "&id=" + job.id, { method: "POST", body: {} });
        again();
      }, "Stop requested.");
    }}>{job ? "Stop now" : "Skip remaining"}</Button> : <Button disabled={job?.stop} onClick={() => ask(true)}>Stop</Button>}>
    <p aria-live="polite">{env.name} · Environment {index} of {total}</p>
    {job && <p>{job.stop ? "Stopping" : "Running"} · {job.done} of {data?.steps} sources read</p>}
    {error && <p role="alert">{error}</p>}
    {confirm && <p>{job ? "Save this review as incomplete and skip any remaining environments?" : "Let the current review finish and skip the remaining environments?"}</p>}
    {stop.note}
  </ActionDialog>;
}

function Comparison({ reviews }: { reviews: ReviewRow[] }) {
  const [onlyDifferences, filter] = useState(false);
  const complete = reviews.filter((r) => r.result && !r.result.incomplete);
  const findings = new Map(complete.flatMap(({ result }) => result!.findings.map((f) => [f.id, f] as const)));
  const lookup = (id: string, env: string) => complete.find((r) => r.env.id === env)?.result?.findings.find((f) => f.id === id);
  const differs = (f: Result["findings"][number]) => new Set(complete.map(({ env }) => lookup(f.id, env.id)?.rating)).size > 1;
  return <Section title="Environment comparison" sub="Results from this selection. Open an environment’s recent runs to see its saved review.">
    {reviews.filter((r) => !r.result || r.result.incomplete).map(({ env, error, result }) =>
      <p key={env.id} role="status">{env.name} · {error ?? (result ? "Stopped" : "Skipped")}</p>)}
    {!!complete.length && <EnvMatrix label="Health comparison" envs={complete.map((r) => r.env)}
      rows={[...findings.values()].filter((f) => !onlyDifferences || differs(f))} rowKey={(f) => f.id}
      columns={[{ key: "name", label: "Feature", value: (f) => f.title }]} differs={differs}
      toolbar={<Checkbox label="Only different ratings" checked={onlyDifferences} onChange={(_, d) => filter(!!d.checked)} />}
      empty="No matching findings."
      headSub={(env) => {
        const c = complete.find((r) => r.env.id === env.id)!.result!.coverage;
        return `${c.ran} of ${c.total} checks · ${c.score === null ? "No score" : "Score " + c.score}`;
      }}
      cell={(f, env) => {
        const reading = lookup(f.id, env.id);
        return reading ? <details><summary>{ratings[reading.rating]}</summary>{reading.detail}</details> : "—";
      }} />}
  </Section>;
}

function Results({ id, name, envs, client }: { id: string; name: string; envs: Env[]; client: string }) {
  const [progress, update] = useState<Progress>();
  const [reviews, show] = useState<ReviewRow[]>([]);
  const cancelled = useRef(false);
  useEffect(() => () => { cancelled.current = true; }, []);
  const query = "?environment=" + encodeURIComponent(id);
  const { data, error, loading, again } = useData<History>("/api/health/history" + query);
  const [selected, select] = useState("");
  const [picking, showPicker] = useState(false);
  const start = useAction();
  const review = useReview();
  const stop = useAction();
  const job = data?.active;
  const running = start.busy || !!job;
  useEffect(() => {
    if (!running || progress) return;
    const timer = setInterval(again, 1000);
    return () => clearInterval(timer);
  }, [running, again, progress]);
  const result = data?.runs.find((r) => r.id === selected) ?? data?.runs[0];
  return (
    <>
      {review.dialog}
      {progress && <ProgressDialog key={progress.token} progress={progress} cancel={() => { cancelled.current = true; }} />}
      {data && <p className="muted">{data.available.length} of {data.total} checks available in this build.</p>}
      <div className="row-form">
        {data?.canRun && <Button appearance="primary" disabled={running} onClick={() => showPicker(true)}>Run health check</Button>}
        {data?.canRun && picking && <CheckPicker available={data.available} current={id} envs={envs} close={() => showPicker(false)} run={(checks, targets) => {
          showPicker(false);
          show([]);
          if (targets.length > 1 || targets[0]?.id !== id) {
            cancelled.current = false;
            stop.clear();
            start.clear();
            void (async () => {
              const rows: ReviewRow[] = targets.map((env) => ({ env }));
              for (const [index, row] of rows.entries()) {
                if (cancelled.current || currentClientId() !== client) break;
                const token = Array.from(crypto.getRandomValues(new Uint8Array(18)), (b) => b.toString(16).padStart(2, "0")).join("");
                update({ env: row.env, token, index: index + 1, total: rows.length });
                try {
                  row.result = await api<Result>("/api/health/run?environment=" + encodeURIComponent(row.env.id), { method: "POST", body: { checks, token } });
                  if (row.result.incomplete) break;
                } catch (e) {
                  row.error = (e as Error).message;
                }
              }
              show(rows);
              update(undefined);
              if (rows.some((r) => r.env.id === id && r.result)) select("");
              again();
            })();
            return;
          }
          void start.run(async () => {
            stop.clear();
            select("");
            try {
              await api("/api/health/run" + query, { method: "POST", body: { checks } });
            } finally {
              again();
            }
          }, "Run saved.");
        }} />}
        {job && <span>{job.stop ? "Stopping" : "Running"} · {job.done} of {data.steps} sources read</span>}
        {job && data.canRun && <Button disabled={stop.busy || job.stop} onClick={() => review.open({ title: "Stop health check", detail: `Save the run in ${name} as incomplete?`, action: "Stop", submit: () => stop.run(async () => {
          await api("/api/health/stop" + query + "&id=" + job.id, { method: "POST", body: {} });
          again();
        }, "Stop requested.") })}>Stop</Button>}
        <Button onClick={again}>Refresh</Button>
      </div>
      {!!reviews.length && <Comparison reviews={reviews} />}
      {start.note}
      {stop.note}
      <State loading={loading && !data} error={error} empty={!result && "No saved checks for this environment."}>
        {result && <Findings key={result.id} result={result} available={data?.available ?? []} envId={id} />}
        <Section title="Recent runs" sub="The last 30 runs for this environment.">
          <DataTable label="Recent runs" rows={data?.runs ?? []} rowKey={(r) => r.id} columns={[
            { key: "date", label: "Date", head: true, value: (r) => r.at, render: (r) => date(r.at) },
            { key: "coverage", label: "Checks run", value: (r) => r.incomplete ? "Stopped" : `${r.coverage.ran} of ${r.checks?.length ?? 1}${r.subset ? " selected" : ""}` },
            { key: "red", label: "Red findings", numeric: true, value: (r) => r.findings.filter((f) => f.rating === "red").length },
            { key: "amber", label: "Amber findings", numeric: true, value: (r) => r.findings.filter((f) => f.rating === "amber").length },
            { key: "show", label: "Findings", value: () => "", render: (r) =>
              <Button size="small" aria-pressed={r.id === result?.id} onClick={() => select(r.id)}>{r.id === result?.id ? "Showing" : "Show"}</Button> }
          ]} />
        </Section>
      </State>
    </>
  );
}

interface Trend {
  points: { id: string; at: string; score: number | null; ran: number; total: number; red: number; amber: number; areas: Record<string, number> }[];
  changes: { id: string; title: string; from?: keyof typeof ratings; to: keyof typeof ratings; change: string }[];
}
const number = (v: number) => v.toLocaleString("en-GB");
function Trends({ id }: { id: string }) {
  const { data, loading, error, again } = useData<Trend>("/api/health/trend?environment=" + encodeURIComponent(id));
  const [metric, choose] = useState<"red" | "amber" | "score">("red");
  const points = data?.points ?? [];
  const values = [...points].reverse().flatMap((p) => {
    const v = p[metric];
    return v === null ? [] : [{ at: date(p.at), v }];
  });
  const areas = [...new Set(points.flatMap((p) => Object.keys(p.areas)))];
  return <State loading={loading} error={error} empty={!points.length && "Run all available checks to start a trend."}>
    <Section title="Health trends" actions={<Button onClick={again}>Refresh</Button>}
      sub="All-check reviews from the last 100 runs. Stopped, targeted and entirely unreadable runs are excluded. Compare coverage before interpreting a change.">
      <div className="pills">{(["red", "amber", "score"] as const).map((m) =>
        <Button key={m} size="small" aria-pressed={metric === m} appearance={metric === m ? "primary" : "secondary"}
          onClick={() => choose(m)}>{m === "score" ? "Score" : ratings[m] + " findings"}</Button>)}</div>
      {metric === "score" && !values.length ? <p>No saved review reached the minimum coverage for a score.</p>
        : <LineChart key={metric} label={metric + " over time"} points={values} format={number} integer />}
      <DataTable label="Health over time" rows={points} rowKey={(p) => p.id} columns={[
        { key: "at", label: "Reviewed", head: true, value: (p) => p.at, render: (p) => date(p.at) },
        { key: "ran", label: "Coverage", value: (p) => p.ran, render: (p) => p.ran + " of " + p.total },
        { key: "red", label: "Red", numeric: true, value: (p) => p.red },
        { key: "amber", label: "Amber", numeric: true, value: (p) => p.amber },
        { key: "score", label: "Score", numeric: true, value: (p) => p.score ?? "—" },
        ...areas.map((a) => ({ key: a, label: labels[a] ?? a, value: (p: Trend["points"][number]) => ["Green", "Amber", "Red"][p.areas[a] ?? -1] ?? "—" }))
      ]} />
    </Section>
    {points[0] && points[1] && <Section title="What changed" sub={date(points[1].at) + " → " + date(points[0].at)}>
      <DataTable label="Rating changes" rows={data?.changes ?? []} rowKey={(f) => f.id} empty="No rating changes among comparable findings." columns={[
        { key: "title", label: "Finding", head: true, value: (f) => f.title },
        { key: "from", label: "Previous", value: (f) => f.from ? ratings[f.from] : "—" },
        { key: "to", label: "Latest", value: (f) => ratings[f.to] },
        { key: "change", label: "Change", value: (f) => f.change }
      ]} />
    </Section>}
  </State>;
}

type Model = { weights: Record<string, number>; red: number; amber: number; securityCap: number };
const AREA_LABELS: Record<string, string> = { security: "Security", processes: "Processes and jobs", configuration: "Configuration and ALM", integrations: "Integrations and plug-ins", design: "Design", storage: "Data and storage", portals: "Power Pages", scripts: "Scripts", microsoft: "Microsoft rule sets" };

/** The health score model: area weights and points lost, used by every later run. */
function ScoreModel() {
  const { data, loading, error, again } = useData<{ model: Model; default: Model; canEdit: boolean }>("/api/health/model");
  const [draft, setDraft] = useState<Model>();
  const save = useAction();
  const dl = useAction();
  useEffect(() => { if (data) setDraft(data.model); }, [data]);
  const m = draft;
  const num = (v: string) => Math.max(0, Math.min(100, Math.round(Number(v) || 0)));
  const field = (label: string, value: number, set: (n: number) => void) => (
    <label className="model-field" key={label}><span>{label}</span>
      <Input type="number" min={0} max={100} value={String(value)} disabled={!data?.canEdit} onChange={(_, d) => set(num(d.value))} /></label>
  );
  const totalWeight = m ? Object.values(m.weights).reduce((a, b) => a + b, 0) : 0;
  return <State loading={loading} error={error}>
    {m && data && <>
      <Section title="Score model" sub="How the health score is worked out. Each area starts at 100 and loses points for each red and amber check; the score is the weighted average of the areas, capped while a security check is red. Each run keeps the model it was scored with, so a change only affects later runs.">
        <div className="model-grid">
          {Object.keys(data.default.weights).map((a) => field(`${AREA_LABELS[a] ?? a} (${totalWeight ? Math.round((m.weights[a]! / totalWeight) * 100) : 0}%)`, m.weights[a] ?? 0, (n) => setDraft({ ...m, weights: { ...m.weights, [a]: n } })))}
        </div>
        <div className="model-grid">
          {field("Points lost for a red check", m.red, (n) => setDraft({ ...m, red: n }))}
          {field("Points lost for an amber check", m.amber, (n) => setDraft({ ...m, amber: n }))}
          {field("Highest score while a security check is red", m.securityCap, (n) => setDraft({ ...m, securityCap: n }))}
        </div>
        {data.canEdit ? <div className="row-form">
          <Button appearance="primary" disabled={save.busy} onClick={() => save.run(async () => { await api("/api/health/model", { method: "PUT", body: { model: m } }); again(); }, "Saved. The next run uses this model.")}>Save</Button>
          <Button disabled={save.busy} onClick={() => save.run(async () => { await api("/api/health/model", { method: "PUT", body: { reset: true } }); again(); }, "Put back to the default.")}>Use the default</Button>
        </div> : <p className="tile-sub">A client admin can change the model.</p>}
        {save.note}
      </Section>
      <Section title="Power BI" sub="Every Dataverse environment's full runs as two flat tables (runs and checks), to load into a Power BI report.">
        <Button icon={<ArrowDownload20Regular />} disabled={dl.busy} onClick={() => dl.run(() => download("/api/health/powerbi", "health-powerbi.xlsx"), "Downloaded.")}>Download for Power BI</Button>
        {dl.note}
      </Section>
    </>}
  </State>;
}

/** Read-only Dataverse health findings and previous runs for the selected client. */
export function Health({ me, client }: PageProps) {
  const [tab, setTab] = useState<"checks" | "trend" | "model">("checks");
  const { env, list, picker, loading, error } = useEnvironment(client);
  if (!client) return <NeedClient me={me} />;
  return (
    <section>
      <Head crumb="Dataverse & Power Platform" title="Health check"
        lede="Review access, automation, storage, performance, mailboxes and configuration. Checks are read-only. Download a run as Word or Excel, and set how the score is worked out." />
      <State loading={loading} error={error} empty={!env && "No Dataverse environments yet."}>
        {picker}
        <div className="row-form">
          {([["checks", "Checks"], ["trend", "Trend"], ["model", "Score model & Power BI"]] as const).map(([k, l]) =>
            <Button key={k} appearance={tab === k ? "primary" : "secondary"} aria-pressed={tab === k} onClick={() => setTab(k)}>{l}</Button>)}
        </div>
        {env && (tab === "trend" ? <Trends key={env.id} id={env.id} /> : tab === "model" ? <ScoreModel /> : <Results key={JSON.stringify([client, env.id])} id={env.id} name={env.name} envs={list} client={client} />)}
      </State>
    </section>
  );
}
