import { ActionDialog, useReview } from "./dialog.js";
import { Button, Checkbox, Input } from "@fluentui/react-components";
import { useEffect, useState } from "react";
import { api } from "./api.js";
import { DataTable, LineChart, Section, useEnvironment } from "./kit.js";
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
  active?: { id: string; done: number; stop: boolean };
  steps: number;
  canRun: boolean;
}

const date = (iso: string) => new Date(iso).toLocaleString("en-GB");
const ratings = { red: "Red", amber: "Amber", green: "Green", "not-run": "Not run" };
const rank = { red: 0, amber: 1, "not-run": 2, green: 3 };

interface Check { id: string; area: string; name: string }
const labels: Record<string, string> = {
  storage: "Data and storage", processes: "Processes", security: "Security and access", design: "Process design", configuration: "ALM and configuration"
};
function CheckPicker({ available, name, close, run }: {
  available: Check[]; name: string; close: () => void; run: (ids: string[]) => void;
}) {
  const all = available.map((c) => c.id);
  const [picked, pick] = useState(all);
  const [search, searchFor] = useState("");
  const areas = [...new Set(available.map((c) => c.area))];
  const visible = available.filter((c) => (c.name + " " + labels[c.area]).toLowerCase().includes(search.trim().toLowerCase()));
  const toggle = (ids: string[]) => pick(ids.every((id) => picked.includes(id))
    ? picked.filter((id) => !ids.includes(id)) : [...new Set([...picked, ...ids])]);
  return <ActionDialog title="Run health check" close={close} actions={<Button appearance="primary" disabled={!picked.length}
    onClick={() => run(picked)}>Run</Button>}>
    <div>Read-only review of <strong>{name}</strong>. Related checks can share a read. Only selected results will be saved.</div>
    <div className="pills">
      <Button size="small" onClick={() => pick(all)}>All</Button>
      <Button size="small" onClick={() => pick([])}>None</Button>
      <span aria-live="polite">{picked.length} of {all.length} selected</span>
    </div>
    <Input type="search" aria-label="Find a check" placeholder="Find a check" value={search} onChange={(_, d) => searchFor(d.value)} />
    {!visible.length && <p>No checks match your search.</p>}
    {areas.map((area) => {
      const checks = visible.filter((c) => c.area === area);
      const ids = checks.map((c) => c.id);
      const n = ids.filter((id) => picked.includes(id)).length;
      return checks.length > 0 && <div key={area} className="health-pick">
        <Checkbox label={labels[area] ?? area} checked={n === ids.length || (n ? "mixed" : false)} onChange={() => toggle(ids)} />
        {checks.map((c) => <Checkbox key={c.id} label={c.name} checked={picked.includes(c.id)} onChange={() => toggle([c.id])} />)}
      </div>;
    })}
  </ActionDialog>;
}

function Findings({ result, available }: { result: Result; available: Check[] }) {
  const [area, choose] = useState("");
  const group = (id: string) => available.find((c) => c.id === id)?.area ?? "configuration";
  const rows = [...result.findings].sort((a, b) => rank[a.rating] - rank[b.rating]);
  const areas = [...new Set(rows.map((f) => group(f.id)))];
  const selected = result.checks?.length ?? 1;
  const needed = Math.ceil(result.coverage.total / 2);
  return <Section title="Health findings" sub={date(result.at)}>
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

function Results({ id, name }: { id: string; name: string }) {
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
    if (!running) return;
    const timer = setInterval(again, 1000);
    return () => clearInterval(timer);
  }, [running, again]);
  const result = data?.runs.find((r) => r.id === selected) ?? data?.runs[0];
  return (
    <>
      {review.dialog}
      {data && <p className="muted">{data.available.length} of {data.total} checks available in this build.</p>}
      <div className="row-form">
        {data?.canRun && <Button appearance="primary" disabled={running} onClick={() => showPicker(true)}>Run health check</Button>}
        {data?.canRun && picking && <CheckPicker available={data.available} name={name} close={() => showPicker(false)} run={(checks) => {
          showPicker(false);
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
      {start.note}
      {stop.note}
      <State loading={loading && !data} error={error} empty={!result && "No saved checks for this environment."}>
        {result && <Findings key={result.id} result={result} available={data?.available ?? []} />}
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

/** Read-only Dataverse health findings and previous runs for the selected client. */
export function Health({ me, client }: PageProps) {
  const [trend, setTrend] = useState(false);
  const { env, picker, loading, error } = useEnvironment(client);
  if (!client) return <NeedClient me={me} />;
  return (
    <section>
      <Head crumb="Dataverse & Power Platform" title="Health check"
        lede="Review access, automation, storage, performance, mailboxes and configuration. Checks are read-only and cover part of the Dataverse catalogue." />
      <State loading={loading} error={error} empty={!env && "No Dataverse environments yet."}>
        {picker}
        <div className="row-form">
          <Button appearance={trend ? "secondary" : "primary"} aria-pressed={!trend} onClick={() => setTrend(false)}>Checks</Button>
          <Button appearance={trend ? "primary" : "secondary"} aria-pressed={trend} onClick={() => setTrend(true)}>Trend</Button>
        </div>
        {env && (trend ? <Trends key={env.id} id={env.id} /> : <Results key={JSON.stringify([client, env.id])} id={env.id} name={env.name} />)}
      </State>
    </section>
  );
}
