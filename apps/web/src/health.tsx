import { ProgressDialog, notify, watchUntilDone } from "./progress.js";
import { Advisor, Checker, Auditing, UnmanagedLayers, BuildChecklist, SynapseLink } from "./health-details.js";
import { HealthDownload } from "./health-download.js";
import { ActionDialog, useReview } from "./dialog.js";
import { Button, Checkbox, Field, Input } from "@fluentui/react-components";
import { useEffect, useRef, useState } from "react";
import { ApiError, api, download } from "./api.js";
import { ArrowDownload20Regular } from "@fluentui/react-icons";
import { DataTable, EnvMatrix, type Env, LineChart, Section, useEnvironment } from "./kit.js";
import { Head, NeedClient, State, useAction, useData, type PageProps } from "./pages.js";
import { Choice } from "./choice.js";

interface Result {
  id: string;
  at: string;
  incomplete: boolean;
  checks?: { id: string }[];
  subset?: boolean;
  coverage: { ran: number; total: number; score: number | null };
  findings: { id: string; title: string; rating: "red" | "amber" | "green" | "not-run"; change?: string; detail: string; rule?: string }[];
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

interface Check { legacy:string[]; id: string; area: string; name: string }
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
function CheckPicker({ available, envs, current, close, run }: Readonly<{
  available: Check[]; envs: Env[]; current: string; close: () => void; run: (ids: string[], targets: Env[]) => void;
}>) {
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
    <div className="pills">
      {Object.entries({"Plug-ins and integrations":["c4","c5","c11","c12","c47","c49","c51"],"Auditing":["c19"],"Unmanaged layers":["c59"]}).map(([label,ids])=>{
        const subset=available.filter(c=>c.legacy.some(id=>ids.includes(id)));
        if (!subset.length) return null;
        return <Button key={label} size="small" onClick={()=>{
          pick(subset.map(c=>c.id)); searchFor(""); expand(subset.map(c=>c.area));
        }}>Select only {label}</Button>;
      })}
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
      if (!checks.length) return null;
      return <div key={area} className="health-pick">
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

type HealthTab = "checks" | "trend" | "rules" | "advisor" | "synapse" | "checker" | "audit" | "layers" | "checklist";
const DRILLDOWN: Record<string, { tab: HealthTab; label: string }> = {
  "configuration.unmanaged-layers-in-a-managed-environment": { tab: "layers", label: "Inspect layers" },
  "security.auditing": { tab: "audit", label: "Inspect auditing" },
  "microsoft.microsoft-health-rule-sets": { tab: "checker", label: "Inspect Solution Checker" },
  "microsoft.advisor-and-managed-environments": { tab: "advisor", label: "Inspect Advisor" },
  "integrations.synapse-link-and-data-export": { tab: "synapse", label: "Inspect Synapse Link" }
};

/** One finding across the saved runs on this page: rating and what was said each time (summaries only). */
function FindingHistory({ finding, runs, current, close }: Readonly<{ finding: Result["findings"][number]; runs: Result[]; current: string; close: () => void }>) {
  const rows = runs.flatMap((run) => { const f = run.findings.find((x) => x.id === finding.id); return f ? [{ run, f }] : []; });
  return <ActionDialog title={finding.title} close={close} finished>
    <p>{ratings[finding.rating]}. {finding.detail}</p>
    <strong>History in recent runs</strong>
    <DataTable label="Finding history" rows={rows} rowKey={(r) => r.run.id} empty="This check wasn't in any other saved run." columns={[
      { key: "at", label: "Date", head: true, value: (r) => r.run.at, render: (r) => date(r.run.at) + (r.run.id === current ? " · Showing" : "") },
      { key: "rating", label: "Rating", value: (r) => ratings[r.f.rating] },
      { key: "change", label: "Change", value: (r) => r.f.change ?? "—" },
      { key: "detail", label: "What it found", value: (r) => r.f.detail }
    ]} />
  </ActionDialog>;
}

function Findings({ result, runs, available, envId, me, onInspect }: Readonly<{ me: PageProps["me"]; result: Result; runs: Result[]; available: Check[]; envId: string; onInspect: (tab: HealthTab) => void }>) {
  const [history, showHistory] = useState<Result["findings"][number] | null>(null);
  const dl = useAction();
  const [format, get] = useState("");
  const [rating, selectRating] = useState("");
  const allowed = (path: string) => me.menu.some(p => p.route === path);
  const env = encodeURIComponent(envId);
  const extra = (label: string, path: string) => <Button disabled={dl.busy} onClick={() => dl.run(() => download(path, label), "Downloaded.")}>{label}</Button>;
  const [area, choose] = useState("");
  const group = (id: string) => available.find((c) => c.id === id)?.area ?? "configuration";
  const rows = [...result.findings].sort((a, b) => rank[a.rating] - rank[b.rating]);
  const areas = [...new Set(rows.map((f) => group(f.id)))];
  const selected = result.checks?.length ?? 1;
  const needed = Math.ceil(result.coverage.total / 2);
  return <Section title="Health findings" sub={date(result.at)} actions={result.incomplete ? undefined : <>
      <Button appearance="primary" icon={<ArrowDownload20Regular />} onClick={() => get("zip")}>Download pack</Button>
      {["docx", "xlsx", "html"].map((f,i) => <Button key={f} onClick={() => get(f)}>{["Word", "Excel", "HTML"][i]}</Button>)}
    </>}>
    {format && <HealthDownload me={me} format={format} close={() => get("")}
      path={`/api/health/report?environment=${env}&id=${encodeURIComponent(result.id)}&format=${format}`} />}
    <div className="health-metrics">
      <div className="score-readout"><span>Health score</span><strong>{result.coverage.score ?? "Unscored"}</strong>
        <small>{result.coverage.ran} of {selected} selected checks ran · {result.coverage.total} eligible</small></div>
      {(["red","amber","green","not-run"] as const).map(key => {
        const count = rows.filter(f => f.rating === key).length;
        return <button key={key} className={`metric ${key}`} aria-pressed={rating === key}
          onClick={() => { choose(""); selectRating(rating === key ? "" : key); }}>
          <span>{ratings[key]}</span><strong>{count}</strong><span className="meter"><i style={{ width: (100 * count / Math.max(1, rows.length)) + "%" }} /></span>
        </button>;
      })}
    </div>
    {result.incomplete ? <p>Stopped early. Excluded from comparisons.</p> : result.coverage.score === null && <p>Scoring requires at least {needed} checks and a measured area with positive weight.</p>}
    <details className="support-files"><summary>More downloads</summary>
      <p>Power BI includes full saved checks across this client’s environments.</p>
      <div className="pills">{extra("Power BI Excel", "/api/health/powerbi")}{extra("Power BI JSON", "/api/health/powerbi?format=download-json")}</div>
      {(allowed("#/licences") || allowed("#/auditexplorer") || allowed("#/jobs")) && <>
        <p>Live reads for internal use. These files may contain personal data and are separate from the saved report.</p>
        <div className="pills">
          {allowed("#/licences") && extra("Tenant licences · Excel", "/api/licences/workbook")}
          {allowed("#/auditexplorer") && extra("Sign-ins & audit · Excel", "/api/auditexplorer/summary?format=xlsx&environment=" + env)}
          {allowed("#/auditexplorer") && extra("Sign-ins & audit · HTML", "/api/auditexplorer/summary?format=html&environment=" + env)}
          {allowed("#/jobs") && extra("Background jobs · CSV", "/api/jobs/csv?days=7&environment=" + env)}
        </div>
      </>}
      {dl.note}
    </details>
    {rows.some((f) => f.id === "dialogs") && <p className="small muted">Dialog definitions, Responsible Contact and retired products count as one check.</p>}
    <div className="pills" role="group" aria-label="Findings by area">
      {["", ...areas].map((a) => <Button size="small" key={a} aria-pressed={a === area} appearance={a === area ? "primary" : "secondary"}
        onClick={() => { choose(a); if (!a) selectRating(""); }}>{a ? labels[a] ?? a : "All areas"} · {rows.filter(f => (!rating || rating === f.rating) && (!a || group(f.id) === a)).length}</Button>)}
    </div>
    <DataTable label="Findings" rows={rows.filter(f => (!rating || rating === f.rating) && (!area || group(f.id) === area))} rowKey={(f) => f.id} columns={[
      { key: "title", label: "Feature", head: true, value: (f) => f.title, render: (f) => <Button appearance="transparent" size="small" className="link-button" title="See this finding in earlier runs" onClick={() => showHistory(f)}>{f.title}</Button> },
      { key: "rating", label: "Rating", value: (f) => ratings[f.rating], render: (f) =>
        <span className="health-rating"><span className={`dot ${(() => {
          if (f.rating === "green") return "good";
          if (f.rating === "not-run") return "grey";
          return f.rating;
        })()}`} />{ratings[f.rating]}</span> },
      { key: "change", label: "Change", value: (f) => result.incomplete ? "—" : f.change ?? "—" },
      { key: "detail", label: "What to do", value: (f) => f.detail, render: (f) => {
        const drill = DRILLDOWN[f.id];
        if (f.rule) return <div className="finding-detail"><span>{f.detail}</span> <em>{f.rule}</em></div>;
        return drill ? <div className="finding-detail"><span>{f.detail}</span> <Button size="small" onClick={() => onInspect(drill.tab)}>{drill.label}</Button></div> : <>{f.detail}</>;
      } }
    ]} />
    {history && <FindingHistory finding={history} runs={runs} current={result.id} close={() => showHistory(null)} />}
  </Section>;
}

interface ReviewRow { env: Env; result?: Result; error?: string }
function Comparison({ reviews }: Readonly<{ reviews: ReviewRow[] }>) {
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
        return reading ? <details><summary>{ratings[reading.rating]}</summary>{reading.detail}</details> : <>—</>;
      }} />}
  </Section>;
}

interface HealthBatch {
  id: string;
  startedAt: string;
  finishedAt?: string;
  status: "running" | "completed" | "stopped";
  stop: boolean;
  items: { envId: string; envName: string; status: "queued" | "running" | "done" | "error" | "stopped"; runId?: string; score?: number | null; red?: number; amber?: number; error?: string }[];
}

function Results({ id, name, envs, me, onInspect }: Readonly<{ me: PageProps["me"]; id: string; name: string; envs: Env[]; client: string; onInspect: (tab: HealthTab) => void }>) {
  const query = "?environment=" + encodeURIComponent(id);
  const { data, error, loading, again } = useData<History>("/api/health/history" + query);
  const batchData = useData<{ batch: HealthBatch | null }>("/api/health/batch");
  const [selected, select] = useState("");
  const [picking, showPicker] = useState(false);
  const start = useAction("");
  const [started,begin]=useState(Date.now);
  const [hidden,hide]=useState(false);
  const review = useReview();
  const stop = useAction();
  const batch = batchData.data?.batch ?? null;
  const batchRunning = batch?.status === "running";
  const job = data?.active;
  const running = start.busy || !!job || batchRunning;
  const finished=batch?.items.filter(i=>!["running","queued"].includes(i.status)).length??0;
  const current=batch?.items.find(i=>i.status==="running");
  const prevBatchRunning = useRef(false);
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => { again(); batchData.again(); }, 1200);
    return () => clearInterval(timer);
  }, [running, again, batchData.again]);
  useEffect(() => {
    if (prevBatchRunning.current && !batchRunning) {
      again();
    }
    prevBatchRunning.current = batchRunning;
  }, [batchRunning, again]);
  const result = data?.runs.find((r) => r.id === selected) ?? data?.runs[0];
  // A health check runs once a day per environment. If it already ran, say so and offer to run again with a reason.
  const post = async (path: string, body: Record<string, unknown>, after: () => void) => {
    try {
      await api(path, { method: "POST", body });
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && /today/.test(e.message)) review.open({
        title: "Already checked today", detail: e.message, action: "Run again", field: "Reason", required: true,
        // The dialog closes at once; the run's progress and any refusal (limit, permission) show under the Run button.
        submit: async (reason) => {
          void start.run(async () => {
            const pending = api(path, { method: "POST", body: { ...body, again: true, reason } });
            const early = setTimeout(after, 800);
            try { await pending; } finally { clearTimeout(early); after(); }
          }, "");
        }
      });
      throw e;
    }
  };
  const valueFor = () => {
    if (batchRunning) return (batch.stop?"Stopping · ":"")+finished+" of "+batch.items.length+" environments finished"+(current?" · "+current.envName:"");
    const valueFor2 = () => {
      if (job) return (job.stop?"Stopping · ":"")+job.done+" of "+data?.steps+" sources read";
      return "Starting checks…";
    };
    return name+" · "+valueFor2();
  };
  return (
    <>
      {review.dialog}
      {data && <p className="muted">{data.available.length} of {data.total} checks available in this build.</p>}
      <div className="row-form">
        {data?.canRun && <Button appearance="primary" disabled={running} onClick={() => showPicker(true)}>Run health check</Button>}
        {data?.canRun && picking && <CheckPicker available={data.available} current={id} envs={envs} close={() => showPicker(false)} run={(checks, targets) => {
          showPicker(false);
          begin(Date.now());
          hide(false);
          if (targets.length > 1 || targets[0]?.id !== id) {
            void start.run(async () => {
              stop.clear();
              const watch = () => { batchData.again(); watchUntilDone("health-batch", "#/health", async () => {
                const b = (await api<{ batch: HealthBatch | null }>("/api/health/batch")).batch;
                if (!b || b.status === "running") return { done: false };
                const failed = b.items.filter((i) => i.status === "error").length;
                return { done: true, error: failed > 0, text: `Health check finished for ${b.items.length} environment${b.items.length === 1 ? "" : "s"}${failed ? (" · " + failed + " failed") : ""}.` };
              }); };
              await post("/api/health/batch", { environments: targets.map((t) => t.id), checks }, watch);
              watch();
            }, "Multi-environment run queued on the server. You can close this tab and remaining environments will still finish.");
            return;
          }
          void start.run(async () => {
            stop.clear();
            select("");
            try {
              await post("/api/health/run" + query, { checks }, again);
              if (!location.hash.startsWith("#/health")) notify("Health check finished.", "success", "#/health");
            } catch (e) {
              if (!location.hash.startsWith("#/health")) notify(`Health check failed: ${e instanceof Error ? e.message : "it stopped"}`, "error", "#/health");
              throw e;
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
        <Button onClick={() => { again(); batchData.again(); }}>Refresh</Button>
      </div>
      {running && hidden && <Button onClick={()=>hide(false)}>Show progress</Button>}
      {running && !hidden && <ProgressDialog
        title={batchRunning?"Checking environments":"Running health check"}
        started={batchRunning?Date.parse(batch.startedAt):started}
        done={batchRunning?finished:job?.done} total={batchRunning?batch.items.length:data?.steps}
        detail={batchData.error || error || valueFor()}
        hide={()=>hide(true)}/>}
      {batch && (
        <Section title={`Multi-environment run queue (${batch.status})`}
          sub={`Started ${date(batch.startedAt)}. Runs sequentially on the server so closing this tab does not interrupt remaining environments.`}
          actions={batchRunning && data?.canRun ? <Button disabled={stop.busy || batch.stop} onClick={() => void stop.run(async () => {
            await api("/api/health/batch/stop", { method: "POST", body: {} });
            batchData.again();
          }, "Stop requested for queue.")}>Stop queue</Button> : undefined}>
          <DataTable label="Multi-environment health queue" rows={batch.items} rowKey={(i) => i.envId} columns={[
            { key: "env", label: "Environment", head: true, value: (i) => i.envName },
            { key: "status", label: "Status", value: (i) => i.status, render: (i) =>
              <span className={`chip ${(() => {
                if (i.status === "done") return "ok";
                if (i.status === "error") return "bad";
                if (i.status === "running") return "info";
                return "warn";
              })()}`}>{i.status}</span> },
            { key: "score", label: "Score", numeric: true, value: (i) => i.score ?? "" },
            { key: "red", label: "Red", numeric: true, value: (i) => i.red ?? "" },
            { key: "amber", label: "Amber", numeric: true, value: (i) => i.amber ?? "" },
            { key: "error", label: "Note", value: (i) => i.error ?? "" }
          ]} />
        </Section>
      )}
      {start.note}
      {stop.note}
      <State loading={loading && !data} error={error} empty={!result && "No saved checks for this environment."}>
        {result && <Findings me={me} key={result.id} result={result} runs={data?.runs ?? []} available={data?.available ?? []} envId={id} onInspect={onInspect} />}
        <Section title="Recent runs" sub="The last 30 runs for this environment.">
          <DataTable label="Recent runs" rows={data?.runs ?? []} rowKey={(r) => r.id} columns={[
            { key: "date", label: "Date", head: true, value: (r) => r.at, render: (r) => date(r.at) },
            { key: "coverage", label: "Checks run", value: (r) => {
              if (r.incomplete) return "Stopped";
              return `${r.coverage.ran} of ${r.checks?.length ?? 1}${r.subset ? " selected" : ""}`;
            } },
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
function Trends({ id }: Readonly<{ id: string }>) {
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

type Model = { overrides?: Record<string, { red: number; amber: number }>; weights: Record<string, number>; red: number; amber: number; securityCap: number };
const AREA_LABELS: Record<string, string> = { security: "Security", processes: "Processes and jobs", configuration: "Configuration and ALM", integrations: "Integrations and plug-ins", design: "Design", storage: "Data and storage", portals: "Power Pages", scripts: "Scripts", microsoft: "Microsoft rule sets" };

type Rule = { check: string; kind: "off" } | { check: string; kind: "at-least"; rating: "amber" | "red" } | { check: string; kind: "points"; red: number; amber: number } | { check: string; kind: "count-over"; over: number; rating: "amber" | "red" };
interface Preview { at: string; before: { score: number | null; ran: number; total: number }; after: { score: number | null; ran: number; total: number }; changed: { id: string; title: string; from?: string; to: string; rule?: string }[] }
const KINDS = [{ value: "off", label: "Turn off" }, { value: "at-least", label: "At least" }, { value: "points", label: "Points" }, { value: "count-over", label: "Count over" }];

/** The client's own health rules, with a preview of the score before and after on the latest full run. */
function Rules({ id }: Readonly<{ id: string }>) {
  const { data, loading, error, again } = useData<{ rules: Rule[]; catalogue: Check[]; canEdit: boolean }>("/api/health/rules");
  const [rules, setRules] = useState<Rule[]>();
  const [adding, add] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const act = useAction();
  useEffect(() => { if (data) setRules(data.rules); }, [data]);
  const name = (check: string) => data?.catalogue.find((c) => c.id === check)?.name ?? check;
  const set = (i: number, r: Rule) => { setRules(rules!.map((x, j) => (j === i ? r : x))); setPreview(null); };
  const make = (check: string, kind: string): Rule => {
    if (kind === "off") return { check, kind };
    if (kind === "points") return { check, kind, red: 15, amber: 5 };
    if (kind === "count-over") return { check, kind, over: 10, rating: "amber" };
    return { check, kind: "at-least", rating: "amber" };
  };
  const n = (v: string) => Math.max(0, Math.round(Number(v) || 0));
  return <State loading={loading} error={error}>
    {rules && data && <Section title="Rules for this client" sub="Rules change how this client's checks are rated and scored from the next run: turn a check off, never rate it better than amber or red, change the points it costs, or raise it when the count it finds goes over a number. They never change what is read. Changed findings say which rule changed them.">
      <DataTable label="Rules" rows={rules.map((r, i) => ({ r, i }))} rowKey={(x) => String(x.i)} empty="No rules: checks are rated as they are found." columns={[
        { key: "check", label: "Check", head: true, value: (x) => name(x.r.check) },
        { key: "kind", label: "Rule", value: (x) => x.r.kind, render: (x) => <Choice size="small" label="Rule" value={x.r.kind} options={KINDS} onChange={(k) => set(x.i, make(x.r.check, k))} /> },
        { key: "detail", label: "Setting", value: () => "", render: (x) => {
          const r = x.r;
          const rating = (v: "amber" | "red", on: (v: "amber" | "red") => void) => <Choice size="small" label="Rating" value={v} options={[{ value: "amber", label: "Amber" }, { value: "red", label: "Red" }]} onChange={(v) => on(v as "amber" | "red")} />;
          if (r.kind === "off") return <>Not rated or scored</>;
          if (r.kind === "at-least") return rating(r.rating, (v) => set(x.i, { ...r, rating: v }));
          if (r.kind === "points") return <div className="row-form">
            <Field label="Red"><Input type="number" min={0} max={100} value={String(r.red)} onChange={(_, d) => set(x.i, { ...r, red: Math.min(100, n(d.value)) })} /></Field>
            <Field label="Amber"><Input type="number" min={0} max={100} value={String(r.amber)} onChange={(_, d) => set(x.i, { ...r, amber: Math.min(100, n(d.value)) })} /></Field>
          </div>;
          return <div className="row-form">
            <Field label="More than"><Input type="number" min={0} value={String(r.over)} onChange={(_, d) => set(x.i, { ...r, over: n(d.value) })} /></Field>
            {rating(r.rating, (v) => set(x.i, { ...r, rating: v }))}
          </div>;
        } },
        { key: "remove", label: "", value: () => "", render: (x) => data.canEdit && <Button size="small" appearance="subtle" onClick={() => { setRules(rules.filter((_, j) => j !== x.i)); setPreview(null); }}>Remove</Button> }
      ]} />
      {data.canEdit && <div className="row-form">
        <Field label="Add a rule for"><Choice list label="Check" placeholder="Choose a check" value={adding} options={data.catalogue.map((c) => ({ value: c.id, label: `${AREA_LABELS[c.area] ?? c.area} · ${c.name}` }))} onChange={(c) => { setRules([...rules, make(c, "at-least")]); add(""); setPreview(null); }} /></Field>
      </div>}
      <div className="row-form">
        <Button disabled={act.busy} onClick={() => act.run(async () => setPreview(await api<Preview>("/api/health/rules/preview?environment=" + encodeURIComponent(id), { method: "POST", body: { rules } })), "")}>Preview on the latest run</Button>
        {data.canEdit && <Button appearance="primary" disabled={act.busy} onClick={() => act.run(async () => { await api("/api/health/rules", { method: "PUT", body: { rules } }); again(); }, "Saved. The next run uses these rules.")}>Save rules</Button>}
      </div>
      {!data.canEdit && <p className="tile-sub">A client admin can change the rules.</p>}
      {act.note}
      {preview && <>
        <p><strong>Score on {date(preview.at)}: {preview.before.score ?? "—"} now, {preview.after.score ?? "—"} with these rules</strong> ({preview.after.ran} of {preview.after.total} checks scored).</p>
        <DataTable label="Findings the rules change" rows={preview.changed} rowKey={(c) => c.id} empty="These rules don't change any finding in that run." columns={[
          { key: "title", label: "Finding", head: true, value: (c) => c.title },
          { key: "from", label: "Was", value: (c) => ratings[c.from as keyof typeof ratings] ?? c.from ?? "" },
          { key: "to", label: "Becomes", value: (c) => ratings[c.to as keyof typeof ratings] ?? c.to },
          { key: "rule", label: "Rule", value: (c) => c.rule ?? "" }
        ]} />
      </>}
    </Section>}
  </State>;
}

/** The health score model: area weights and points lost, used by every later run. */
export function ScoreModel() {
  const { data, loading, error, again } = useData<{ model: Model; default: Model; catalogue: Check[]; canEdit: boolean }>("/api/health/model");
  const [draft, setDraft] = useState<Model>();
  const save = useAction();
  const [filter, search] = useState("");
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
      <Head title="Health score" lede="These settings apply to future Dataverse checks across the organisation. Previous scores stay unchanged." />
      <Section title="Area weights and default deductions" sub="How the health score is worked out. Each area starts at 100 and loses points for each red and amber check; the score is the weighted average of the areas, capped while a security check is red. Each run keeps the model it was scored with, so a change only affects later runs.">
        <div className="model-grid">
          {Object.keys(data.default.weights).map((a) => field(`${AREA_LABELS[a] ?? a} (${totalWeight ? Math.round((m.weights[a]! / totalWeight) * 100) : 0}%)`, m.weights[a] ?? 0, (n) => setDraft({ ...m, weights: { ...m.weights, [a]: n } })))}
        </div>
        <div className="model-grid">
          {field("Points lost for a red check", m.red, (n) => setDraft({ ...m, red: n }))}
          {field("Points lost for an amber check", m.amber, (n) => setDraft({ ...m, amber: n }))}
          {field("Highest score while a security check is red", m.securityCap, (n) => setDraft({ ...m, securityCap: n }))}
        </div>
      </Section>
      <Section title="Deductions by check" sub="Each check uses the defaults until you customise it. Amber cannot cost more than red.">
        <Input type="search" aria-label="Find a scoring rule" placeholder="Find a check" value={filter} onChange={(_,d) => search(d.value)} />
        {Object.entries(AREA_LABELS).map(([key, label]) => {
          const checks = data.catalogue.filter(c => c.area === key && (label + " " + c.name).toLowerCase().includes(filter.trim().toLowerCase()));
          if (!checks.length) return null;
          return <details className="score-group" key={key} open={!!filter.trim()}>
            <summary>{label} · {checks.filter(c => m.overrides?.[c.id]).length} custom / {checks.length}</summary>
            {checks.map(c => {
              const cost = m.overrides?.[c.id];
              const update = (next?: { red: number; amber: number }) => {
                const overrides = { ...m.overrides };
                if (next) overrides[c.id] = next;
                else delete overrides[c.id];
                setDraft({ ...m, overrides });
              };
              return <div key={c.id} className="score-row" role="group" aria-label={c.name}>
                <strong>{c.name}</strong>
                {cost ? <>
                  {field("Red", cost.red, red => update({ ...cost, red }))}
                  {field("Amber", cost.amber, amber => update({ ...cost, amber }))}
                </> : <span>Red {m.red} · Amber {m.amber}</span>}
                <Button size="small" disabled={!data.canEdit} onClick={() => update(cost ? undefined : { red: m.red, amber: m.amber })}>{cost ? "Use defaults" : "Customise"}</Button>
              </div>;
            })}
          </details>;
        })}
        {data.canEdit ? <div className="row-form">
          <Button appearance="primary" disabled={save.busy} onClick={() => save.run(async () => { await api("/api/health/model", { method: "PUT", body: { model: m } }); again(); }, "Saved. The next run uses this model.")}>Save</Button>
          <Button disabled={save.busy} onClick={() => save.run(async () => { await api("/api/health/model", { method: "PUT", body: { reset: true } }); again(); }, "Put back to the default.")}>Use the default</Button>
        </div> : <p className="tile-sub">An organisation admin can change the model.</p>}
        {save.note}
      </Section>
    </>}
  </State>;
}

const HEALTH_TABS = new Set<HealthTab>(["checks", "trend", "rules", "advisor", "synapse", "checker", "audit", "layers", "checklist"]);
/** The tab named in the address (#/health?tab=…), or Checks. */
function tabFromHash(): HealthTab {
  const t = new URLSearchParams((location.hash.split("?")[1] ?? "")).get("tab") as HealthTab | null;
  return t && HEALTH_TABS.has(t) ? t : "checks";
}

/** Read-only Dataverse health findings and previous runs for the selected client. */
export function Health({ me, client }: Readonly<PageProps>) {
  const power = useAction();
  const [tab, setTab] = useState<HealthTab>(tabFromHash);
  // A link such as #/health?tab=checklist (from Go to) opens that tab, also when already on the page.
  useEffect(() => {
    const on = () => setTab(tabFromHash());
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  const { env, list, picker, loading, error } = useEnvironment(client);
  if (!client) return <NeedClient me={me} />;
  return (
    <section>
      <Head crumb="Dataverse & Power Platform" title="Health check"
        lede="Review access, automation, storage, performance, mailboxes and configuration. Checks are read-only. Review the findings or download a report and supporting detail." />
      <State loading={loading} error={error} empty={!env && "No Dataverse environments yet."}>
        {picker}
        <div className="row-form">
          {([
            ["checks", "Checks"],
            ["trend", "Trend"],
            ["rules", "Rules"],
            ["advisor", "Advisor"],
            ["synapse", "Synapse Link"],
            ["checker", "Solution Checker"],
            ["audit", "Auditing"],
            ["layers", "Unmanaged layers"],
            ["checklist", "Build checklist"]
          ] as const).map(([k, l]) =>
            <Button key={k} appearance={tab === k ? "primary" : "secondary"} aria-pressed={tab === k} onClick={() => setTab(k)}>{l}</Button>)}
          <Button appearance="subtle" disabled={power.busy} onClick={() => power.run(() => download("/api/health/powerbi", "health-powerbi.xlsx"), "Downloaded.")}>Power BI Excel</Button>
          <Button disabled={power.busy}
            onClick={() => power.run(() => download("/api/health/powerbi?format=project", "Health-Power-BI.zip"),
              "Extract the ZIP and open Health.pbip in Power BI Desktop. All data is embedded inside the project — no live connection is needed.")}>Power BI project (offline)</Button>
        </div>
        {power.note}
        {env && (() => {
            if (tab === "advisor") return <Advisor key={env.id} id={env.id} />;
            if (tab === "synapse") return <SynapseLink key={env.id} id={env.id} />;
            if (tab === "checker") return <Checker key={env.id} id={env.id} />;
            if (tab === "audit") return <Auditing key={env.id} id={env.id} />;
            if (tab === "layers") return <UnmanagedLayers key={env.id} id={env.id} />;
            if (tab === "checklist") return <BuildChecklist key={env.id} id={env.id} />;
            if (tab === "trend") return <Trends key={env.id} id={env.id} />;
            if (tab === "rules") return <Rules key={JSON.stringify([client, env.id])} id={env.id} />;
            return <Results me={me} key={JSON.stringify([client, env.id])} id={env.id} name={env.name} envs={list} client={client} onInspect={setTab} />;
          })()}
      </State>
    </section>
  );
}
