/**
 * Background jobs (function 14): system jobs that need attention in one environment. These are jobs
 * that failed, are suspended, are waiting to start, or have run long. Read only. It follows the
 * original console's public/pages/jobs.js; Cancel and Resume (through the change route) are still to come.
 */
import { Button, Link } from "@fluentui/react-components";
import { ArrowDownload20Regular } from "@fluentui/react-icons";
import { useState } from "react";
import { download } from "./api.js";
import { Head, NeedClient, State, useAction, useData, type PageProps } from "./pages.js";
import { Choice } from "./choice.js";
import { DataTable, Section, useEnvironment, type Column } from "./kit.js";

interface JobRow {
  id: string;
  name: string;
  type: string;
  status: string;
  problem: string;
  problemLabel: string;
  created: string;
  message?: string;
  regarding?: string;
  link: string;
}

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const firstLine = (s = "", n = 200) => { const l = s.split(/\r?\n/)[0] ?? ""; return l.length > n ? `${l.slice(0, n)}…` : l; };

const COLUMNS: Column<JobRow>[] = [
  { key: "problem", label: "Problem", value: (j) => j.problemLabel },
  { key: "name", label: "Job", value: (j) => j.name, render: (j) => <><Link href={j.link} target="_blank" rel="noreferrer">{j.name}</Link>{j.regarding && <div className="muted small">{j.regarding}</div>}</> },
  { key: "type", label: "Type", value: (j) => j.type },
  { key: "created", label: "Created", value: (j) => j.created, render: (j) => when(j.created) },
  { key: "message", label: "Message", value: (j) => j.message ?? "", render: (j) => <span className="small">{firstLine(j.message)}</span> }
];

/** The Background jobs page. */
export function Jobs({ me, client }: PageProps) {
  const { env, picker, loading, error } = useEnvironment(client);
  const [days, setDays] = useState("7");
  const csv = useAction();
  const q = env ? `environment=${env.id}&days=${days}` : "";
  const answer = useData<{ jobs: JobRow[] }>(env ? `/api/jobs/list?${q}` : null);
  if (!client) return <NeedClient me={me} />;
  const jobs = answer.data?.jobs ?? [];
  const count = (p: string) => jobs.filter((j) => j.problem === p).length;
  return (
    <section>
      <Head crumb="Dataverse & Power Platform" title="Background jobs" lede="System jobs that failed, are waiting (suspended), are waiting to start, or have been running far too long. Read only: nothing is changed." />
      <State loading={loading} error={error} empty={!env && "This client has no Dataverse environments yet."}>
        {picker}
        <Choice label="Period" value={days} onChange={setDays} options={[{ value: "1", label: "Last day" }, { value: "7", label: "Last 7 days" }, { value: "30", label: "Last 30 days" }]} />
        <State loading={answer.loading && !answer.data} error={answer.error}>
          <div className="tiles cards" aria-label="Jobs by problem">
            {[["failed", "Failed"], ["suspended", "Waiting (suspended)"], ["waiting", "Waiting over 1 hour"], ["long-running", "Running over 2 hours"]].map(([k, label]) => (
              <div className="tile" key={k}><div className="tile-label">{label}</div><div className="tile-value">{count(k!)}</div></div>
            ))}
          </div>
          <Section title="Jobs" sub={`${jobs.length} needing attention`} flush
            actions={<Button icon={<ArrowDownload20Regular />} disabled={!env || csv.busy} onClick={() => csv.run(() => download(`/api/jobs/csv?${q}`, "background-jobs.csv"), "Downloaded.")}>Download CSV</Button>}>
            {csv.note}
            <DataTable rows={jobs} columns={COLUMNS} viewOwner={me} label="Background jobs" rowKey={(j) => j.id} initialSort={{ key: "created", desc: true }} empty="No background jobs need attention." />
          </Section>
        </State>
      </State>
    </section>
  );
}
