/**
 * Record investigation: paste a record's id and see every flow run, plug-in log and system job that
 * touched it, with the steps of any run. Read live; nothing is kept.
 */
import { Button, Field, Input } from "@fluentui/react-components";
import { Search20Regular } from "@fluentui/react-icons";
import { useState, type FormEvent } from "react";
import { api } from "./api.js";
import { Choice } from "./choice.js";
import { DataTable, Section, useEnvironment } from "./kit.js";
import { Head, NeedClient, State, useAction, type PageProps } from "./pages.js";

interface Run { flowId: string; flowName: string; runId: string; status: string; rawStatus: string; start: string; end?: string; durationMs?: number; trigger?: string; errorCode?: string; errorMessage?: string; link?: string }
interface FlowChecked { flowId: string; name: string; trigger: string; on: boolean; runsChecked: number; matched: number; more: boolean; error?: string }
interface Flows { runs: Run[]; flows: FlowChecked[]; totals: Record<string, number>; notes: string[] }
interface Log { id: string; typeName: string; message: string; table?: string; at: string; durationMs?: number; depth?: number; mode: string; failed: boolean; exception?: string; correlationId?: string }
interface Job { id: string; name: string; type: string; status: string; failed: boolean; created: string; completed?: string; error?: string }
interface Plugins { jobs: Job[]; logs: Log[]; traceSetting?: string; notes: string[] }
interface Answer { environment: string; recordId: string; days: number; flows: Flows | { error: string }; plugins: Plugins | { error: string } }
interface Step { name: string; status: string; start?: string; end?: string; errorCode?: string; errorMessage?: string }

const when = (s?: string) => (s ? new Date(s).toLocaleString("en-GB", { dateStyle: "short", timeStyle: "medium" }) : "");
const tone = (s: string) => {
  if (/fail/i.test(s)) return "bad";
  if (/succe/i.test(s)) return "good";
  if (/run|wait/i.test(s)) return "warn";
  return "";
};
const failed = <T,>(x: T | { error: string }): x is { error: string } => typeof x === "object" && !!x && "error" in x && typeof (x as { error: unknown }).error === "string" && !("runs" in x) && !("logs" in x);

/** The Record investigation page. */
export function InvestigatePage(p: PageProps) {
  return p.me.client ? <Investigate {...p} /> : <NeedClient me={p.me} />;
}

function Investigate({ me, client }: Readonly<PageProps>) {
  const { env, picker, loading, error } = useEnvironment(client);
  const a = useAction();
  const [id, setId] = useState(() => new URLSearchParams(location.hash.split("?")[1] ?? "").get("id") ?? "");
  const [table, setTable] = useState("");
  const [days, setDays] = useState("7");
  const [res, setRes] = useState<Answer | null>(null);
  const [steps, setSteps] = useState<{ run: Run; steps: Step[] } | null>(null);
  const go = async (e: FormEvent) => {
    e.preventDefault();
    setRes(null); setSteps(null);
    await a.run(async () => setRes(await api<Answer>("/api/investigate/record", { method: "POST", body: { environment: env?.id, recordId: id, table, days: Number(days) } })));
  };
  const open = (run: Run) => a.run(async () => setSteps({ run, steps: (await api<{ steps: Step[] }>(`/api/investigate/steps?environment=${env!.id}&flowId=${run.flowId}&runId=${run.runId}`)).steps }));
  const f = res && !failed(res.flows) ? res.flows : null;
  const p = res && !failed(res.plugins) ? res.plugins : null;
  return <section>
    <Head crumb="Apps & automation" title="Record investigation" lede="Paste a record's id to see every cloud flow run, plug-in trace log and system job that touched it, and where a failed run stopped. Reads only; nothing about the record is kept." />
    <State loading={loading} error={error}>
      {picker}
      <form className="row-form" onSubmit={go}>
        <Field label="Record id" required hint="The GUID after ?id= in the record's address."><Input value={id} onChange={(_, v) => setId(v.value)} placeholder="00000000-0000-0000-0000-000000000000" style={{ minWidth: 300 }} /></Field>
        <Field label="Table (optional)" hint="Logical name, such as account. Faster."><Input value={table} onChange={(_, v) => setTable(v.value)} placeholder="account" /></Field>
        <Field label="Look back"><Choice value={days} onChange={setDays} options={[["1", "1 day"], ["7", "7 days"], ["14", "14 days"], ["28", "28 days"]].map(([value, label]) => ({ value: value!, label: label! }))} /></Field>
        <Button appearance="primary" type="submit" icon={<Search20Regular />} disabled={!env || !id.trim() || a.busy}>{a.busy ? "Reading…" : "Investigate"}</Button>
      </form>
      {a.note}
      {res && <>
        <div className="tiles cards">
          <div className="tile"><div className="tile-label">Flow runs</div><div className="tile-value">{f ? f.runs.length : "—"}</div><div className="tile-sub">{f ? `${f.totals.failed ?? 0} failed, ${f.totals.running ?? 0} running` : "Couldn't read Power Automate"}</div></div>
          <div className="tile"><div className="tile-label">Flows checked</div><div className="tile-value">{f ? f.flows.length : "—"}</div><div className="tile-sub">{f ? `${f.flows.filter((x) => x.matched).length} touched this record` : ""}</div></div>
          <div className="tile"><div className="tile-label">Plug-in logs</div><div className={`tile-value${p?.logs.some((l) => l.failed) ? " tone-bad" : ""}`}>{p ? p.logs.length : "—"}</div><div className="tile-sub">{p ? `${p.logs.filter((l) => l.failed).length} with errors · tracing ${p.traceSetting ?? "unknown"}` : "Couldn't read trace logs"}</div></div>
          <div className="tile"><div className="tile-label">System jobs</div><div className={`tile-value${p?.jobs.some((j) => j.failed) ? " tone-bad" : ""}`}>{p ? p.jobs.length : "—"}</div><div className="tile-sub">{p ? `${p.jobs.filter((j) => j.failed).length} failed` : ""}</div></div>
        </div>
        {[...(f?.notes ?? []), ...(p?.notes ?? []), ...(failed(res.flows) ? [`Flow runs: ${res.flows.error}`] : []), ...(failed(res.plugins) ? [`Plug-in logs: ${res.plugins.error}`] : [])].map((n) => <div key={n} className="banner warn" role="status">{n}</div>)}
        {f && <Section title="Cloud flow runs" sub="Newest first. Choose a run to see its steps." flush>
          <DataTable viewOwner={me} label="Flow runs" rows={f.runs} rowKey={(r) => r.runId} initialSort={{ key: "start", desc: true }} empty="No flow runs touched this record in that time." columns={[
            { key: "status", label: "Status", value: (r) => r.rawStatus, render: (r) => <span className={`chip ${tone(r.rawStatus)}`}>{r.rawStatus}</span>, width: "120px" },
            { key: "flow", label: "Flow", head: true, value: (r) => r.flowName, render: (r) => <>{r.flowName}{r.errorMessage && <div className="tile-sub">{r.errorCode ? `${r.errorCode}: ` : ""}{r.errorMessage.slice(0, 240)}</div>}</> },
            { key: "start", label: "Started", value: (r) => r.start, render: (r) => when(r.start) },
            { key: "dur", label: "Took", numeric: true, value: (r) => r.durationMs ?? -1, render: (r) => r.durationMs == null ? "" : `${(r.durationMs / 1000).toFixed(1)} s` },
            { key: "steps", label: "", width: "170px", value: () => "", render: (r) => <span className="row-form tight"><Button size="small" onClick={() => open(r)}>Steps</Button>{r.link && <a href={r.link} target="_blank" rel="noopener noreferrer">Open →</a>}</span> }
          ]} />
        </Section>}
        {steps && <Section title={`Steps of ${steps.run.flowName}, ${when(steps.run.start)}`} sub="In the order they started. The first failed step is where the run stopped." flush>
          <DataTable viewOwner={me} label="Run steps" rows={steps.steps} rowKey={(s) => s.name + s.start} empty="No steps returned." columns={[
            { key: "status", label: "Status", value: (s) => s.status, render: (s) => <span className={`chip ${tone(s.status)}`}>{s.status}</span>, width: "120px" },
            { key: "name", label: "Step", head: true, value: (s) => s.name, render: (s) => <>{s.name}{s.errorMessage && <div className="tile-sub">{s.errorCode ? `${s.errorCode}: ` : ""}{s.errorMessage.slice(0, 400)}</div>}</> },
            { key: "start", label: "Started", value: (s) => s.start ?? "", render: (s) => when(s.start) }
          ]} />
        </Section>}
        {p && <Section title="Plug-in trace logs" sub="Matched on the record's jobs, or the record id in the trace." flush>
          <DataTable viewOwner={me} label="Plug-in logs" rows={p.logs} rowKey={(l) => l.id} initialSort={{ key: "created", desc: true }} empty={p.traceSetting === "off" ? "Plug-in tracing is off, so nothing is recorded." : "No plug-in logs for this record."} columns={[
            { key: "ok", label: "Result", value: (l) => (l.failed ? "Error" : "OK"), render: (l) => <span className={`chip ${l.failed ? "bad" : "good"}`}>{l.failed ? "Error" : "OK"}</span>, width: "90px" },
            { key: "type", label: "Plug-in", head: true, value: (l) => l.typeName, render: (l) => <>{l.typeName}{l.exception && <details className="fine-checks"><summary>Error</summary><pre className="trace">{l.exception.slice(0, 4000)}</pre></details>}</> },
            { key: "msg", label: "Message", value: (l) => `${l.message} ${l.table ?? ""} (${l.mode})`.trim() },
            { key: "created", label: "When", value: (l) => l.at, render: (l) => when(l.at) },
            { key: "ms", label: "Took", numeric: true, value: (l) => l.durationMs ?? -1, render: (l) => l.durationMs == null ? "" : `${l.durationMs} ms` }
          ]} />
        </Section>}
        {p && p.jobs.length > 0 && <Section title="System jobs" flush>
          <DataTable viewOwner={me} label="System jobs" rows={p.jobs} rowKey={(j) => j.id} initialSort={{ key: "created", desc: true }} columns={[
            { key: "status", label: "Status", value: (j) => j.status, render: (j) => <span className={`chip ${j.failed ? "bad" : tone(j.status)}`}>{j.status}</span>, width: "120px" },
            { key: "name", label: "Job", head: true, value: (j) => j.name, render: (j) => <>{j.name}{j.error && <div className="tile-sub">{j.error.slice(0, 300)}</div>}</> },
            { key: "type", label: "Type", value: (j) => j.type },
            { key: "created", label: "Created", value: (j) => j.created, render: (j) => when(j.created) }
          ]} />
        </Section>}
        {f && f.flows.length > 0 && <Section title="Flows checked" sub="Flows triggered by this record's table." flush>
          <DataTable viewOwner={me} label="Flows checked" rows={f.flows} rowKey={(x) => x.flowId} columns={[
            { key: "name", label: "Flow", head: true, value: (x) => x.name, render: (x) => <>{x.name}{!x.on && <span className="chip">Off</span>}{x.error && <div className="tile-sub">{x.error}</div>}</> },
            { key: "trigger", label: "Starts when", value: (x) => x.trigger },
            { key: "runs", label: "Runs read", numeric: true, value: (x) => x.runsChecked, render: (x) => `${x.runsChecked}${x.more ? "+" : ""}` },
            { key: "matched", label: "This record", numeric: true, value: (x) => x.matched }
          ]} />
        </Section>}
      </>}
    </State>
  </section>;
}
