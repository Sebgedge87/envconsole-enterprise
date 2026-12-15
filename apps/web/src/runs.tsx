import { FailureHeatmap } from "./charts.js";
import { useActivity } from "./activity.js";
import { Button, Checkbox, Field, Input, Link } from "@fluentui/react-components";
import { useState } from "react";
import { Choice } from "./choice.js";
import { ReportActions } from "./inventory.js";
import { Head, NeedClient, State, useData, type PageProps } from "./pages.js";
import { DataTable, EnvMatrix, LineChart, Section, useEnvironment, type MatrixEnv } from "./kit.js";

type Flow = {id?:string; runId?:string; flowId?:string; flowName:string; start:string; status:string; durationMs?:number;
  errorCode?:string; errorMessage?:string; trigger?:string; link?:string};
type Log = {id:string; typeName:string; message:string; table?:string; at:string; failed:boolean; durationMs?:number; exception?:string; trace?:string; mode:string};
type Problem = {name:string; error:string; first:string; last:string; count:number; latest:string; owner?:string};
type Report = MatrixEnv & {error?:string; data?: {
  canChange:boolean;
  flows:{available:boolean;error?:string;runs:Flow[]}; plugins:{setting?:string;error?:string;logs:Log[]};
  totals:{flowRuns:number;flowFailed:number;pluginLogged:number;pluginFailed:number};
  daily:{day:string;flowFailed:number;pluginFailed:number;flowSucceeded:number;pluginSucceeded:number}[];
  problems:Problem[];
}};
interface RecordResult {
  errors:string[];
  flows?:{runs:Flow[];notes:string[];flows:{flowId:string;name:string;trigger:string;runsChecked:number;matched:number;more:boolean;error?:string}[]};
  logs?:{notes:string[];logs:Log[];jobs:{id:string;name:string;type:string;status:string;created:string;error?:string}[]};
}
const when = (s:string) => s ? new Date(s).toLocaleString("en-GB") : "—";
const format = (n:number) => n.toLocaleString("en-GB");
const params = (fields:Record<string,string>) => new URLSearchParams(fields).toString();

function Steps({path}:{path:string}) {
  const {data,loading,error} = useData<{name:string;status:string;start?:string;errorCode?:string;errorMessage?:string}[]>(path);
  return <State loading={loading} error={error} empty={!data?.length && "No steps returned."}>
    <ol>{data?.map((s,i)=><li key={i}>{s.name} · {s.status} {s.start && when(s.start)} {s.errorMessage || s.errorCode}</li>)}</ol>
  </State>;
}

function FlowDetails({row,env}:{row:Flow;env:string}) {
  const [open,set] = useState(false);
  return <details onToggle={e=>set(e.currentTarget.open)}><summary>{row.flowName}</summary>
    {row.trigger && <p>{row.trigger}</p>}
    {row.link?.startsWith("https://make.powerautomate.com/") && <Link target="_blank" rel="noreferrer" href={row.link}>Open in Power Automate</Link>}
    {open && row.flowId && row.runId && <Steps path={"/api/runs/steps?"+params({environment:env,flow:row.flowId,run:row.runId})}/>}
  </details>;
}

function Flows({rows,env}:{rows:Flow[];env:string}) {
  return <DataTable label="Flow runs" rows={rows} rowKey={r=>r.id || r.flowId + "/" + r.runId} initialSort={{key:"start",desc:true}} columns={[
    {key:"flow",label:"Flow",head:true,value:r=>r.flowName,render:r=><FlowDetails row={r} env={env}/>},
    {key:"start",label:"Started",value:r=>r.start,render:r=>when(r.start)},
    {key:"status",label:"Status",value:r=>r.status},
    {key:"duration",label:"Duration (ms)",numeric:true,value:r=>r.durationMs},
    {key:"error",label:"Error",value:r=>r.errorMessage || r.errorCode || ""}
  ]}/>;
}

function Logs({rows}:{rows:Log[]}) {
  return <DataTable label="Plug-in traces" rows={rows} rowKey={r=>r.id} initialSort={{key:"at",desc:true}} columns={[
    {key:"plugin",label:"Plug-in",head:true,value:r=>r.typeName},
    {key:"at",label:"Time",value:r=>r.at,render:r=>when(r.at)},
    {key:"table",label:"Table",mono:true,value:r=>r.table},
    {key:"operation",label:"Operation",value:r=>r.message+" · "+r.mode},
    {key:"duration",label:"Duration (ms)",numeric:true,value:r=>r.durationMs},
    {key:"detail",label:"Result",value:r=>r.exception || r.trace || "",render:r=><details><summary>{r.failed?"Failed":"Logged"}</summary>
      <div className="trace-message">{r.exception || r.trace ? [r.exception,r.trace].filter(Boolean).join("\n") : "No trace text."}</div></details>}
  ]}/>;
}

function ForRecord({env,query}:{env:string;query:string}) {
  const [record,setRecord] = useState("");
  const [table,setTable] = useState("");
  const [url,search] = useState("");
  const {data,loading,error,again} = useData<RecordResult>(url || null);
  return <Section title="For a record" sub="Use a Dynamics record link from the selected environment or a record GUID. A logical table name narrows the search.">
    <form className="row-form" onSubmit={event=>{
      event.preventDefault();
      const next = "/api/runs/record?"+query+"&"+params({environment:env,record:record.trim(),table:table.trim()});
      if (next===url) again(); else search(next);
    }}>
      <Field label="Record link or GUID"><Input required value={record} onChange={(_,d)=>{setRecord(d.value);search("");}}/></Field>
      <Field label="Table (optional)"><Input value={table} onChange={(_,d)=>{setTable(d.value);search("");}}/></Field>
      <Button appearance="primary" type="submit" disabled={!record.trim() || !!url && loading}>Find runs</Button>
    </form>
    {url && <State loading={loading} error={error}>
      {data && <>
        {[...data.errors,...(data.flows?.notes ?? []),...(data.logs?.notes ?? [])].map((note,i)=><p key={i}>{note}</p>)}
        {data.flows && <><h3>Matching flow runs</h3><Flows rows={data.flows.runs} env={env}/>
          <h3>Flows checked</h3><DataTable label="Flows checked" rows={data.flows.flows} rowKey={r=>r.flowId} columns={[
            {key:"name",label:"Flow",head:true,value:r=>r.name},{key:"trigger",label:"Trigger",value:r=>r.trigger},
            {key:"checked",label:"Checked",numeric:true,value:r=>r.runsChecked},{key:"matched",label:"Matched",numeric:true,value:r=>r.matched},
            {key:"note",label:"Coverage",value:r=>r.error || (r.more?"Partial":"Complete")}
          ]}/></>}
        {data.logs && <><h3>System jobs</h3><DataTable label="Record jobs" rows={data.logs.jobs} rowKey={r=>r.id} columns={[
          {key:"name",label:"Job",head:true,value:r=>r.name},{key:"created",label:"Created",value:r=>r.created,render:r=>when(r.created)},
          {key:"type",label:"Type",value:r=>r.type},{key:"status",label:"Status",value:r=>r.status},{key:"error",label:"Error",value:r=>r.error}
        ]}/><h3>Plug-in traces</h3><Logs rows={data.logs.logs}/></>}
      </>}
    </State>}
  </Section>;
}

const metrics = [
  {key:"flowRuns",label:"Flow runs"},{key:"flowFailed",label:"Flow failures"},
  {key:"pluginLogged",label:"Plug-in traces"},{key:"pluginFailed",label:"Plug-in failures"}
] as const;

function History({env,query}:{env:string;query:string}) {
  const {data,loading,error,again} = useData<Report[]>("/api/runs/list?"+query);
  const change = useActivity(again);
  const [only,failures] = useState(true);
  const [metric,choose] = useState("flowFailed");
  const report = data?.find(e=>e.id===env);
  const current = report?.data;
  return <>
    <ReportActions path={"runs/workbook?"+query} refresh={again}/>
    <State loading={loading} error={error}>
      <Section title="Environments" sub="Only recorded activity is counted. Trace settings can limit what appears.">
        <EnvMatrix label="Run totals" rows={[...metrics]} envs={data ?? []} rowKey={m=>m.key}
          columns={[{key:"metric",label:"Activity",value:m=>m.label}]}
          headSub={e=>"Tracing · " + (data?.find(d=>d.id===e.id)?.data?.plugins.setting ?? "Unknown")}
          cell={(m,e)=>{
            const d = data?.find(x=>x.id===e.id)?.data;
            return !d || (m.key.startsWith("flow") ? !d.flows.available : !!d.plugins.error) ? "Unavailable" : format(d.totals[m.key]);
          }}/>
      </Section>
      {[report?.error,current?.flows.error,current?.plugins.error].filter(Boolean).map((msg,i)=><p role="alert" key={i}>{msg}</p>)}
      {current && <>
        <Section title={"Recurring errors · "+report?.name} sub="Grouped by component and first error line. Latest shows the most recent recorded outcome for that component.">
          <DataTable label="Recurring errors" rows={current.problems} rowKey={r=>String(current.problems.indexOf(r))} empty="No failures in the available records." columns={[
            {key:"name",label:"Component",head:true,value:r=>r.name},{key:"owner",label:"Flow owner",value:r=>r.owner || "—"},
            {key:"error",label:"Error",value:r=>r.error},{key:"count",label:"Failures",numeric:true,value:r=>r.count},
            {key:"first",label:"First seen",value:r=>r.first,render:r=>when(r.first)},
            {key:"last",label:"Last seen",value:r=>r.last,render:r=>when(r.last)},
            {key:"latest",label:"Latest",value:r=>r.latest}
          ]}/>
        </Section>
        <Section title="Daily activity" sub="UTC days">
          <Choice label="Daily measure" value={metric} onChange={choose} options={[
            {value:"flowFailed",label:"Flow failures"},{value:"flowSucceeded",label:"Flow successes"},
            {value:"pluginFailed",label:"Plug-in failures"},{value:"pluginSucceeded",label:"Plug-in successes"}]}/>
          {(metric.startsWith("flow") ? !current.flows.available : current.plugins.error) ? <p>Reading unavailable.</p> :
            <LineChart key={metric} label="Daily activity" format={format} integer points={current.daily.map(d=>({at:d.day,v:d[metric as Exclude<keyof typeof d,"day">]}))}/>}
        </Section>
        <Section title="When failures happen" sub="Failed flows and plug-in errors by weekday and hour in your local time.">
          <FailureHeatmap times={[...current.flows.runs.filter(r=>r.status==="failed").map(r=>r.start),...current.plugins.logs.filter(l=>l.failed).map(l=>l.at)]}/>
        </Section>
        <Checkbox label="Failures only" checked={only} onChange={(_,d)=>failures(!!d.checked)}/>
        <Section title="Flow runs"><Flows env={env} rows={current.flows.runs.filter(r=>!only || r.status==="failed")}/></Section>
        <Section title="Plug-in traces">
          {change.feedback}
          {current.canChange && current.plugins.setting && <div className="row-form">Tracing for {report?.name}
            {["off","exceptions","all"].map(action=><Button key={action} disabled={action===current.plugins.setting}
              onClick={()=>change.ask("Change tracing · "+report?.name,
                "Change plug-in tracing from "+current.plugins.setting+" to "+action+" across the environment. Logging all runs can increase storage use and capture sensitive details.",
                "/api/runs/trace",{environment:env,before:current.plugins.setting!,action},true)}>{action==="off"?"Off":action==="all"?"All":"Exceptions"}</Button>)}
          </div>}
          <Logs rows={current.plugins.logs.filter(r=>!only || r.failed)}/></Section>
      </>}
    </State>
  </>;
}

/** Run history with a separate record investigation on the selected environment. */
export function Runs({client,me}:PageProps) {
  const {env,picker,loading,error} = useEnvironment(client);
  const [days,setDays] = useState("7");
  const [from,start] = useState("");
  const [to,end] = useState("");
  const valid = from && to && from<=to && Number.isFinite(Date.parse(from)) && Number.isFinite(Date.parse(to));
  const range = valid ? from+".."+new Date(Date.parse(to)+86400000).toISOString() : "";
  const query = days==="custom" ? range && params({range}) : params({days});
  const [tab,setTab] = useState("history");
  if (!client) return <NeedClient me={me}/>;
  const key = JSON.stringify([client,env?.id,query]);
  return <section><Head crumb="Dataverse & Power Platform" title="Run history" lede="Compare flow runs and plug-in traces or investigate activity for one record."/>
    <State loading={loading} error={error} empty={!env && "No Dataverse environments."}>
      {picker}
      <Choice label="View" value={tab} onChange={setTab} options={[{value:"history",label:"History"},{value:"record",label:"For a record"}]}/>
      <Choice label="Period" value={days} onChange={setDays} options={[...[1,7,14,30].map(n=>({value:String(n),label:n===1?"Last day":"Last "+n+" days"})),{value:"custom",label:"Custom"}]}/>
      {days==="custom" && <div className="row-form">
        <Field label="From (UTC)"><Input type="date" value={from} onChange={(_,d)=>start(d.value)}/></Field>
        <Field label="Through (UTC)"><Input type="date" value={to} onChange={(_,d)=>end(d.value)}/></Field>
        {!query && <p role="status">Choose a start date and the last day to include.</p>}
      </div>}
      {env && query && (tab==="record" ? <ForRecord key={key} env={env.id} query={query}/> : <History key={key} env={env.id} query={query}/>)}
    </State>
  </section>;
}
