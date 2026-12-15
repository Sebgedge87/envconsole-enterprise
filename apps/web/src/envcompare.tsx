import { Button, Checkbox, Field, Input, Link } from "@fluentui/react-components";
import { useState } from "react";
import { Choice } from "./choice.js";
import { ReportActions } from "./inventory.js";
import { DataTable, Section, useEnvironment } from "./kit.js";
import { Head, NeedClient, State, useData, type PageProps } from "./pages.js";

type Row = {definition?:string;name:string;group:string;source?:string;target?:string;result:string;impact:string};
type Report = {source:string;target:string;at:string;parts:{
  id:string;name:string;summary:string;note?:string;error?:string;rows:Row[]
}[]};

function Definition({query}:{query:string}) {
  const [open,toggle] = useState(false);
  const {data,error,loading} = useData<{lines:{t:string;text:string}[];changed:boolean;tooLarge?:boolean}>(
    open ? "/api/envcompare/definition?"+query : null);
  return <details onToggle={e=>toggle(e.currentTarget.open)}><summary>Compare definitions</summary>
    {open && <State loading={loading} error={error}>
      {data?.tooLarge?"Different, but too large for a line comparison.":data?.changed?
        <div className="trace-message">{data.lines.map(l=>(l.t==="add"?"+ ":l.t==="del"?"− ":"  ")+l.text).join("\n")}</div>:"Definitions match."}
    </State>}
  </details>;
}

function Results({query,select}:{query:string;select:(name:string)=>void}) {
  const {data,loading,error,again} = useData<Report>("/api/envcompare/review?"+query);
  const [filter,set] = useState("All");
  const choices = ["All",...new Set(data?.parts.flatMap(p=>p.rows.map(r=>r.impact)))];
  if (error) return <><p role="alert">{error}</p><Button onClick={again}>Retry</Button></>;
  return <State loading={loading} error={error}>
    {data && <>
      <ReportActions path={"envcompare/workbook?"+query} refresh={again}/>
      <Section title={data.source+" → "+data.target} sub={new Date(data.at).toLocaleString()}>
        <div className="tiles cards">{data.parts.map(p=><div className="tile" key={p.id}>
          <div className="tile-label">{p.name}</div><strong>{p.summary}</strong>
        </div>)}</div>
        {choices.length>2 && <Choice label="Impact" value={filter} onChange={set} options={choices.map(value=>({value,label:value}))}/>}
      </Section>
      {data.parts.map(p=><Section key={p.id} title={p.name} sub={p.note}>
        {p.error ? <p role="alert">{p.error}</p> :
          <DataTable label={p.name} rows={p.rows.filter(r=>filter==="All" || r.impact===filter)} rowKey={r=>String(p.rows.indexOf(r))}
            empty={p.rows.length?"No items match the filter.":p.id==="release"?"No findings returned.":p.id==="solution"?"No components returned.":"No differences found."}
            columns={[
              {key:"group",label:"Group",value:r=>r.group},
              {key:"name",label:"Item",value:r=>r.name,render:r=>p.id==="solutions"?<Link onClick={()=>select(r.name)}>{r.name}</Link>:r.name},
              {key:"result",label:"Result",value:r=>r.result,render:r=><>{r.result}
                {r.definition && <Definition query={query+"&"+r.definition}/>}</>},
              ...(p.id==="release"?[]:[
                {key:"source",label:data.source,value:(r:Row)=>r.source ?? "—"},
                {key:"target",label:data.target,value:(r:Row)=>r.target ?? "—"}
              ]),
              {key:"impact",label:"Impact",value:r=>r.impact}
            ]}/>}
        {p.id==="processes" && <Link href="#/components">Open Flows &amp; plug-ins</Link>}
      </Section>)}
    </>}
  </State>;
}

function CompareForm({client}:PageProps) {
  const {env,list,picker,loading,error} = useEnvironment(client);
  const sections = useData<{id:string;name:string}[]>("/api/envcompare/sections");
  const [target,choose] = useState("");
  const [mode,view] = useState("overview");
  const [solution,pick] = useState("");
  const [prefix,narrow] = useState("");
  const [all,include] = useState(false);
  const [excluded,omit] = useState<string[]>([]);
  const [submitted,submit] = useState("");
  const targets = list.filter(e=>e.id!==env?.id);
  const b = targets.find(e=>e.id===target) ?? targets[0];
  const ids = sections.data?.filter(s=>!excluded.includes(s.id)).map(s=>s.id) ?? [];
  const params = new URLSearchParams({mode,a:env?.id ?? "",b:b?.id ?? ""});
  if (mode==="overview") params.set("sections",ids.join(","));
  if (mode==="solution" || mode==="release") params.set("solution",solution.trim());
  if (mode==="model") params.set(all?"everything":"prefix",all?"1":prefix.trim());
  const query = params.toString();
  function openSolution(name:string) {
    pick(name);
    view("solution");
    submit(new URLSearchParams({mode:"solution",a:env!.id,b:b!.id,solution:name}).toString());
  }
  return <State loading={loading || sections.loading} error={error || sections.error} empty={list.length<2 && "Add two Dataverse environments to this client to compare them."}>
    <Section title="Source">{picker}</Section>
    <Section title="Target">
      <Choice label="Target" value={b?.id ?? ""} onChange={choose}
        options={targets.map(e=>({value:e.id,label:e.name+(e.production?" (production)":"")}))}/>
    </Section>
    <Section title="What to compare">
      <Choice label="View" value={mode} onChange={view} options={[
        {value:"overview",label:"Overview"},{value:"solution",label:"Solution components"},
        {value:"model",label:"Data model drift"},{value:"release",label:"Release readiness"}]}/>
      {mode==="overview" && <>
        <Button size="small" onClick={()=>omit(excluded.length?[]:sections.data!.map(s=>s.id))}>{excluded.length?"Select all":"Clear all"}</Button>
        <div className="row-form">{sections.data?.map(s=><Checkbox key={s.id} label={s.name} checked={!excluded.includes(s.id)}
          onChange={(_,d)=>omit(d.checked?excluded.filter(id=>id!==s.id):[...excluded,s.id])}/>)}</div>
      </>}
      {(mode==="solution" || mode==="release") && <Field label={"Solution unique name"+(mode==="release"?" (optional)":"")}>
        <Input value={solution} onChange={(_,d)=>pick(d.value)}/></Field>}
      {mode==="model" && <>
        <Field label="Publisher prefix (optional)"><Input disabled={all} value={prefix} onChange={(_,d)=>narrow(d.value)}/></Field>
        <Checkbox label="Include all publishers" checked={all} onChange={(_,d)=>include(!!d.checked)}/>
      </>}
      <Button appearance="primary" disabled={!b || (mode==="overview" && !ids.length) || (mode==="solution" && !solution.trim()) || submitted===query}
        onClick={()=>submit(query)}>Compare</Button>
    </Section>
    {query===submitted && <Results key={query} query={query} select={openSolution}/>}
  </State>;
}

/** Read-only comparison of two Dataverse environments scoped to one client. */
export function EnvironmentCompare(props:PageProps) {
  if (!props.client) return <NeedClient me={props.me}/>;
  return <section><Head crumb="Dataverse & Power Platform" title="Environment compare"
    lede="Check differences and review the target before deploying. This page only reads data."/>
    <CompareForm key={props.client} {...props}/>
  </section>;
}
