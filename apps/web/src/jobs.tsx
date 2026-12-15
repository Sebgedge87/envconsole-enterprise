import { useActivity } from "./activity.js";
import { ReportActions } from "./inventory.js";
import { Button, Link } from "@fluentui/react-components";
import { ArrowDownload20Regular } from "@fluentui/react-icons";
import { useState } from "react";
import { download } from "./api.js";
import { Head, NeedClient, State, useAction, useData, type PageProps } from "./pages.js";
import { Choice } from "./choice.js";
import { DataTable, EnvMatrix, type MatrixEnv, Section, useEnvironment, type Column } from "./kit.js";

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
  const answer = useData<{envs:(MatrixEnv & {data?:JobRow[];error?:string})[];canChange:boolean}>(env ? "/api/jobs/all?days="+days : null);
  const change = useActivity(answer.again);
  const envs = answer.data?.envs ?? [];
  const current = envs.find(e=>e.id===env?.id);
  const jobs = current?.data ?? [];
  const problems = [["failed","Failed"],["suspended","Waiting (suspended)"],["waiting","Waiting over 1 hour"],["long-running","Running over 2 hours"],["queued","Queued"]] as const;
  function action(j:JobRow,op:"cancel"|"resume") {
    if (!env) return null;
    const label = op==="cancel"?"Cancel":"Resume";
    return <Button size="small" onClick={()=>change.ask(label+" "+j.name+" · "+env.name,
      j.problemLabel+" · "+jobs.length+" jobs needing attention before this change. "+(op==="cancel"?"Cancelling stops this job.":"Resuming returns this job to the queue."),
      "/api/jobs/state",{environment:env.id,id:j.id,before:j.problem,action:op},env.production)}>{label}</Button>;
  }
  const columns:Column<JobRow>[] = [...COLUMNS];
  if (answer.data?.canChange) columns.push({key:"actions",label:"Actions",value:()=>"",render:j=>
    ["failed","queued"].includes(j.problem) ? "—" : <>{action(j,"cancel")}{j.problem==="suspended" && action(j,"resume")}</>});
  if (!client) return <NeedClient me={me} />;
  return (
    <section>
      <Head crumb="Dataverse & Power Platform" title="Background jobs" lede="System jobs that failed, are waiting (suspended), are waiting to start, or have been running far too long." />
      <State loading={loading} error={error} empty={!env && "This client has no Dataverse environments yet."}>
        {picker}
        <Choice label="Period" value={days} onChange={setDays} options={[{ value: "1", label: "Last day" }, { value: "7", label: "Last 7 days" }, { value: "30", label: "Last 30 days" }]} />
        <State loading={answer.loading && !answer.data} error={answer.error}>
          <ReportActions path={"jobs/workbook?days="+days} refresh={answer.again}/>
          {change.feedback}
          <Section title="Jobs by problem">
            <EnvMatrix label="Jobs by problem" rows={[...problems]} envs={envs} rowKey={p=>p[0]}
              columns={[{key:"problem",label:"Problem",value:p=>p[1]}]}
              cell={(p,e)=>envs.find(x=>x.id===e.id)?.data?.filter(j=>j.problem===p[0]).length ?? "Unavailable"}/>
          </Section>
          <Section title="Jobs" sub={current?.error ?? env?.name+" · "+jobs.length+" needing attention"} flush
            actions={<Button icon={<ArrowDownload20Regular />} disabled={!env || csv.busy} onClick={() => csv.run(() => download(`/api/jobs/csv?${q}`, "background-jobs.csv"), "Downloaded.")}>Download CSV</Button>}>
            {csv.note}
            <DataTable rows={jobs} columns={columns} viewOwner={me} label="Background jobs" rowKey={(j) => j.id} initialSort={{ key: "created", desc: true }} empty={current?.error ?? "No background jobs need attention."} />
          </Section>
        </State>
      </State>
    </section>
  );
}
