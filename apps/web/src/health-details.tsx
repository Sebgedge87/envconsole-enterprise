import { api } from "./api.js";
import { ActionDialog } from "./dialog.js";
import { Choice } from "./choice.js";
import { Button, Field, Textarea } from "@fluentui/react-components";
import { useState } from "react";
import { DataTable, Section } from "./kit.js";
import { State, useAction, useData } from "./pages.js";

interface Run {id:string;kind:string;solution:string;name:string;ranAt:string;status:string;by?:string}
interface Issue {severity:string;rule:string;message:string;component?:string;location?:string;howToFix?:string}
export function Checker({id}:{id:string}) {
  const path="/api/health/checker?environment="+encodeURIComponent(id);
  const {data,loading,error,again}=useData<{runs:Run[];latest:Run[]}>(path);
  const [all,toggle]=useState(false);
  const [run,select]=useState<Run>();
  return <>
    <Section title="Solution Checker" sub="Read existing Microsoft results for each solution or rule set. No analysis job is started."
      actions={<Button onClick={()=>{select(undefined);again();}}>Refresh</Button>}>
      <State loading={loading} error={error}>
        <div className="pills">{["Latest per solution","All runs"].map((label,i)=>
          <Button key={label} aria-pressed={all===!!i} appearance={all===!!i?"primary":"secondary"} onClick={()=>{toggle(!!i);select(undefined);}}>{label}</Button>)}</div>
        <DataTable label="Analysis jobs" rows={(all?data?.runs:data?.latest)??[]} rowKey={r=>r.id} empty="No analysis jobs found." columns={[
          {key:"solution",label:"Solution or rule set",head:true,value:r=>r.solution||r.name||r.id,render:r=><Button aria-pressed={run?.id===r.id} onClick={()=>select(r)}>{r.solution||r.name||r.id}</Button>},
          {key:"kind",label:"Source",value:r=>r.kind==="checker"?"Solution Checker":"Health Hub"},
          {key:"date",label:"Run date",value:r=>r.ranAt},
          {key:"status",label:"Status",value:r=>r.status},
          {key:"by",label:"Started by",value:r=>r.by}
        ]}/>
      </State>
    </Section>
    {run && <Issues key={run.id} path={path+"&run="+encodeURIComponent(run.id)} run={run}/>}
  </>;
}

function Issues({path,run}:{path:string;run:Run}) {
  const {data,loading,error}=useData<{issues:Issue[];counts:Record<string,number>}>(path);
  return <Section title={run.solution||run.name||run.id} sub={run.ranAt}>
    <State loading={loading} error={error}>
      <p>{Object.entries(data?.counts??{}).map(([k,n])=>k+" "+n).join(" · ")}</p>
      <DataTable label="Checker issues" rows={(data?.issues??[]).map((r,i)=>({...r,i}))} rowKey={r=>String(r.i)} empty="No issues recorded for this run." columns={[
        {key:"severity",label:"Severity",value:r=>r.severity},
        {key:"rule",label:"Rule",head:true,value:r=>r.rule,render:r=>r.howToFix && /^https:\/\/(learn|docs)\.microsoft\.com\//i.test(r.howToFix)?
          <a href={r.howToFix} target="_blank" rel="noreferrer">{r.rule||"Guidance"}</a>:r.rule},
        {key:"message",label:"Finding",value:r=>r.message},
        {key:"component",label:"Component",value:r=>r.component},
        {key:"location",label:"Location",value:r=>r.location}
      ]}/>
    </State>
  </Section>;
}

interface Entry {logicalName:string;displayName:string;auditEnabled:boolean;canChange:boolean;type?:string}
interface System {auditEnabled:boolean;userAccessAudit:boolean;readAudit?:boolean;retentionDays?:number}
const status=(value?:boolean)=>value===undefined?"Unknown":value?"On":"Off";
export function Auditing({id}:{id:string}) {
  const path="/api/health/auditing?environment="+encodeURIComponent(id);
  const {data,loading,error,again}=useData<{system:System;tables:Entry[]}>(path);
  const [table,pick]=useState("");
  const s=data?.system;
  return <>
    <Section title="Auditing" sub="Table and column settings take effect only when environment auditing is on."
      actions={<Button onClick={()=>{pick("");again();}}>Refresh</Button>}>
      <State loading={loading} error={error}>
        {s && <p>Environment {status(s.auditEnabled)} · Sign-ins {status(s.userAccessAudit)} · Reads {status(s.readAudit)} · Retention {s.retentionDays===undefined?"unknown":s.retentionDays<0?"forever":s.retentionDays+" days"}</p>}
        <DataTable label="Table auditing" rows={data?.tables??[]} rowKey={r=>r.logicalName} columns={[
          {key:"name",label:"Table",head:true,value:r=>r.displayName,render:r=><Button onClick={()=>pick(r.logicalName)} aria-pressed={table===r.logicalName}>{r.displayName}</Button>},
          {key:"logical",label:"Logical name",value:r=>r.logicalName},
          {key:"enabled",label:"Auditing",value:r=>status(r.auditEnabled)},
          {key:"editable",label:"Customisable",value:r=>r.canChange?"Yes":"No"}
        ]}/>
      </State>
    </Section>
    {table && <Columns key={table} table={table} path={path+"&table="+encodeURIComponent(table)}/>}
  </>;
}
function Columns({table,path}:{table:string;path:string}) {
  const {data,loading,error}=useData<Entry[]>(path);
  return <Section title={"Columns in "+table}>
    <State loading={loading} error={error}>
      <DataTable label="Column auditing" rows={data??[]} rowKey={r=>r.logicalName} columns={[
        {key:"name",label:"Column",head:true,value:r=>r.displayName},
        {key:"logical",label:"Logical name",value:r=>r.logicalName},
        {key:"type",label:"Type",value:r=>r.type},
        {key:"enabled",label:"Auditing",value:r=>status(r.auditEnabled)}
      ]}/>
    </State>
  </Section>;
}

interface Component {id:string;typeName:string;typeLabel:string;name:string;displayName?:string;table?:string;solutions?:string[]}
interface Layer {solution:string;publisher?:string;order:number;managed:boolean;changed?:string}
export function LayerReview({id}:{id:string}) {
  const path="/api/health/layers?environment="+encodeURIComponent(id);
  const {data,loading,error}=useData<{layers:Component[];note?:string}>(path);
  const [component,pick]=useState<Component>();
  if (component) return <>
    <Button onClick={()=>pick(undefined)}>All components</Button>
    <strong>{component.displayName||component.name}</strong>
    <LayerStack path={path+"&component="+encodeURIComponent(component.id)+"&type="+encodeURIComponent(component.typeName)}/>
  </>;
  return <State loading={loading} error={error}>
    <p>These live results may differ from the saved health check. Choose a component to see the layers underneath its active customisation.</p>
    {data?.note && <p>{data.note}</p>}
    <DataTable label="Active customisations" rows={data?.layers??[]} rowKey={r=>r.typeName+r.id} columns={[
      {key:"component",label:"Component",head:true,value:r=>r.displayName||r.name,render:r=><Button onClick={()=>pick(r)}>{r.displayName||r.name}</Button>},
      {key:"type",label:"Type",value:r=>r.typeLabel},
      {key:"table",label:"Table",value:r=>r.table},
      {key:"solutions",label:"Solutions",value:r=>r.solutions?.join(", ")}
    ]}/>
  </State>;
}
function LayerStack({path}:{path:string}) {
  const {data,loading,error}=useData<Layer[]>(path);
  return <State loading={loading} error={error}>
    <DataTable label="Component layers" rows={data??[]} rowKey={r=>r.solution+r.order} columns={[
      {key:"order",label:"Order",value:r=>r.order},
      {key:"solution",label:"Solution",head:true,value:r=>r.solution},
      {key:"publisher",label:"Publisher",value:r=>r.publisher},
      {key:"managed",label:"Layer",value:r=>r.managed?"Managed":"Unmanaged"},
      {key:"changed",label:"Changed",value:r=>r.changed}
    ]}/>
  </State>;
}

interface BuildItem {
  id:string;section:string;title:string;status:string;detail:string;guidance?:string;type:string;
  answer?:{status:string;note?:string;by?:string;at:string};
}
const labels:Record<string,string>={pass:"Passed",fail:"Failed",manual:"To confirm",done:"Done",na:"Not applicable",skipped:"Skipped"};
export function BuildChecklist({id}:{id:string}) {
  const query="?environment="+encodeURIComponent(id);
  const {data,loading,error,again}=useData<{checklistName:string;items:BuildItem[];totals:Record<string,number>;canAnswer:boolean}>("/api/health/checklist"+query);
  const [item,edit]=useState<BuildItem>();
  return <Section title={data?.checklistName??"Build checklist"} sub="Skipped checks need access or configuration. Manual answers are saved for this environment and checklist version."
    actions={<Button disabled={loading} onClick={again}>Refresh</Button>}>
    <State loading={loading} error={error}>
      <p>{Object.entries(data?.totals??{}).map(([k,n])=>labels[k]+" "+n).join(" · ")}</p>
      <DataTable label="Build checks" rows={data?.items??[]} rowKey={r=>r.id} columns={[
        {key:"area",label:"Section",value:r=>r.section},
        {key:"title",label:"Check",head:true,value:r=>r.title},
        {key:"status",label:"Status",value:r=>labels[r.status],render:r=>r.type==="manual" && data?.canAnswer?
          <Button onClick={()=>edit(r)}>{labels[r.status]}</Button>:labels[r.status]},
        {key:"detail",label:"Result",value:r=>r.detail,render:r=><>{r.detail}{r.answer && <p>{r.answer.by} · {new Date(r.answer.at).toLocaleString()}</p>}</>},
        {key:"guide",label:"Guidance",value:r=>r.guidance}
      ]}/>
    </State>
    {item && <Answer item={item} query={query} close={()=>edit(undefined)} again={again}/>}
  </Section>;
}
function Answer({item,query,close,again}:{item:BuildItem;query:string;close:()=>void;again:()=>void}) {
  const [status,set]=useState(item.answer?.status??"pending");
  const [note,write]=useState(item.answer?.note??"");
  const action=useAction();
  return <ActionDialog title={item.title} close={close} busy={action.busy} actions={
    <Button appearance="primary" disabled={action.busy} onClick={async()=>{
      if (await action.run(()=>api("/api/health/checklist/answer"+query,{method:"PUT",body:{item:item.id,status,note}}))) {
        close(); again();
      }
    }}>Save answer</Button>}>
    <p>{item.guidance}</p>
    <Choice label="Answer" value={status} onChange={set} options={[{label:"To confirm",value:"pending"},{label:"Done",value:"done"},{label:"Not applicable",value:"na"}]}/>
    <Field label="Note"><Textarea maxLength={1000} value={note} onChange={(_,d)=>write(d.value)}/></Field>
    {action.note}
  </ActionDialog>;
}
