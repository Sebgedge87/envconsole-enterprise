import { useReview } from "./dialog.js";
import { Button } from "@fluentui/react-components";
import { useEffect, useState } from "react";
import { api } from "./api.js";
import { DataTable, Section, useEnvironment } from "./kit.js";
import { Head, NeedClient, State, useAction, useData, type PageProps } from "./pages.js";

interface Result {
  id: string;
  at: string;
  incomplete: boolean;
  coverage: { ran: number; total: number; score: number | null };
  findings: { id: string; title: string; rating: "red" | "amber" | "green" | "not-run"; change?: string; detail: string }[];
}
interface History {
  runs: Result[];
  active?: { id: string; done: number; stop: boolean };
  steps: number;
  canRun: boolean;
}

const date = (iso: string) => new Date(iso).toLocaleString("en-GB");
const ratings = { red: "Red", amber: "Amber", green: "Green", "not-run": "Not run" };
const rank = { red: 0, amber: 1, "not-run": 2, green: 3 };

function Results({ id, name }: { id: string; name: string }) {
  const query = "?environment=" + encodeURIComponent(id);
  const { data, error, loading, again } = useData<History>("/api/health/history" + query);
  const [selected, select] = useState("");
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
      <div className="row-form">
        {data?.canRun && <Button appearance="primary" disabled={running} onClick={() => review.open({ title: "Run health check", detail: `Read processes, access assignments, mailbox status, plug-in traces, solutions and retired features in ${name}? No records will be changed.`, action: "Run", submit: async () => { void start.run(async () => {
          stop.clear();
          select("");
          try {
            await api("/api/health/run" + query, { method: "POST", body: {} });
          } finally {
            again();
          }
        }, "Run saved."); } })}>Run health check</Button>}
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
        {result && (
          <Section title="Health findings" sub={date(result.at)}>
            <p>{result.incomplete ? "Stopped. This incomplete run is excluded from comparisons." :
              `${result.coverage.ran} of ${result.coverage.total} checks ran. ${result.coverage.score === null ? "Not enough checks ran for a score." : "Score: " + result.coverage.score}`}</p>
            <DataTable label="Findings" rows={[...result.findings].sort((a, b) => rank[a.rating] - rank[b.rating])} rowKey={(f) => f.id} columns={[
              { key: "title", label: "Feature", head: true, value: (f) => f.title },
              { key: "rating", label: "Rating", value: (f) => ratings[f.rating], render: (f) =>
                <><span className={`dot ${f.rating === "green" ? "good" : f.rating === "not-run" ? "grey" : f.rating}`} />{ratings[f.rating]}</> },
              { key: "change", label: "Change", value: (f) => result.incomplete ? "—" : f.change ?? "—" },
              { key: "detail", label: "What to do", value: (f) => f.detail }
            ]} />
          </Section>
        )}
        <Section title="Recent runs" sub="The last 30 runs for this environment.">
          <DataTable label="Recent runs" rows={data?.runs ?? []} rowKey={(r) => r.id} columns={[
            { key: "date", label: "Date", head: true, value: (r) => r.at, render: (r) => date(r.at) },
            { key: "coverage", label: "Checks run", value: (r) => r.incomplete ? "Stopped" : `${r.coverage.ran} of ${r.coverage.total}` },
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

/** Read-only Dataverse health findings and previous runs for the selected client. */
export function Health({ me, client }: PageProps) {
  const { env, picker, loading, error } = useEnvironment(client);
  if (!client) return <NeedClient me={me} />;
  return (
    <section>
      <Head crumb="Dataverse & Power Platform" title="Health check"
        lede="Review access, automation, plug-ins, mailboxes and solution imports. Checks are read-only and cover part of the Dataverse catalogue." />
      <State loading={loading} error={error} empty={!env && "No Dataverse environments yet."}>
        {picker}
        {env && <Results key={JSON.stringify([client, env.id])} id={env.id} name={env.name} />}
      </State>
    </section>
  );
}
