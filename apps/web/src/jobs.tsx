/**
 * Background jobs (function 14): system jobs that need attention in one environment. These are jobs
 * that failed, are suspended, are waiting to start, or have run long. Cancel and Resume go through
 * the guarded change route.
 */
import { Button, Link } from "@fluentui/react-components";
import { ArrowDownload20Regular } from "@fluentui/react-icons";
import { useState } from "react";
import { download } from "./api.js";
import { useReview } from "./dialog.js";
import { Head, NeedClient, State, useAction, useData, type PageProps } from "./pages.js";
import { Choice } from "./choice.js";
import { DataTable, Section, useChange, useEnvironment, type Column } from "./kit.js";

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

/** The Background jobs page. */
export function Jobs({ me, client }: Readonly<PageProps>) {
  const { env, picker, loading, error } = useEnvironment(client);
  const [days, setDays] = useState("7");
  const csv = useAction();
  const q = env ? `environment=${env.id}&days=${days}` : "";
  const answer = useData<{ jobs: JobRow[]; canChange?: boolean }>(env ? `/api/jobs/list?${q}` : null);
  const jobAction = useChange(env ? `/api/jobs/action?environment=${encodeURIComponent(env.id)}` : "/api/jobs/action", answer.again);
  const review = useReview();
  if (!client) return <NeedClient me={me} />;
  const jobs = answer.data?.jobs ?? [];
  const canChange = !!answer.data?.canChange;
  const count = (p: string) => jobs.filter((j) => j.problem === p).length;
  const columns: Column<JobRow>[] = [
    { key: "problem", label: "Problem", value: (j) => j.problemLabel },
    { key: "name", label: "Job", head: true, value: (j) => j.name, render: (j) => <><Link href={j.link} target="_blank" rel="noreferrer">{j.name}</Link>{j.regarding && <div className="muted small">{j.regarding}</div>}</> },
    { key: "type", label: "Type", value: (j) => j.type },
    { key: "created", label: "Created", value: (j) => j.created, render: (j) => when(j.created) },
    { key: "message", label: "Message", value: (j) => j.message ?? "", render: (j) => <span className="small">{firstLine(j.message)}</span> },
    ...(canChange ? [{
      key: "action", label: "Action", value: () => "", render: (j: JobRow) => (
        <div className="row-form">
          {j.problem === "suspended" && (
            <Button size="small" style={{ whiteSpace: "nowrap", minWidth: "max-content" }} disabled={jobAction.busy}
              onClick={() => review.open({
                title: `Resume job: ${j.name}`,
                detail: `Resumes suspended system job ${j.name} in ${env?.name ?? "this environment"}.`,
                action: "Resume job",
                field: "Reason",
                required: false,
                submit: (reason) => jobAction.send({ action: "resume", items: [{ id: j.id, name: j.name }], ...(reason ? { reason } : {}) })
              })}>Resume</Button>
          )}
          {j.problem !== "failed" && (
            <Button size="small" style={{ whiteSpace: "nowrap", minWidth: "max-content" }} disabled={jobAction.busy}
              onClick={() => review.open({
                title: `Cancel job: ${j.name}`,
                detail: `Cancels system job ${j.name} in ${env?.name ?? "this environment"}. Requires a reason; in production, waits for approval.`,
                action: "Cancel job",
                field: "Reason",
                required: true,
                submit: (reason) => jobAction.send({ action: "cancel", items: [{ id: j.id, name: j.name }], reason })
              })}>Cancel</Button>
          )}
        </div>
      )
    }] : [])
  ];
  return (
    <section>
      <Head crumb="Dataverse & Power Platform" title="Background jobs" lede="System jobs that failed, are waiting (suspended), are waiting to start, or have been running far too long. Cancel and Resume go through the guarded change route." />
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
            actions={<>
              <Button icon={<ArrowDownload20Regular />} disabled={!env || csv.busy} onClick={() => csv.run(() => download(`/api/jobs/csv?${q}`, "background-jobs.csv"), "Downloaded.")}>Download CSV</Button>
              <Button disabled={answer.loading} onClick={answer.again}>Refresh</Button>
            </>}>
            {csv.note}
            {jobAction.outcome}
            <DataTable rows={jobs} columns={columns} viewOwner={me} label="Background jobs" rowKey={(j) => j.id} initialSort={{ key: "created", desc: true }} empty="No background jobs need attention." />
          </Section>
        </State>
      </State>
      {review.dialog}
    </section>
  );
}
