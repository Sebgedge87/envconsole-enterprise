import { Snapshots } from "./snapshots.js";
import { Button, Field, Input } from "@fluentui/react-components";
import { useState } from "react";
import { api, download } from "./api.js";
import { Choice } from "./choice.js";
import { useReview } from "./dialog.js";
import { DataTable, LineChart, Section } from "./kit.js";
import { State, useAction, useData } from "./pages.js";

type App = {id:string;name:string;publisher:string;version:string;state?:string;publishedAs?:string;installed?:boolean};
type Finding = {id:string;title:string;rag:string;progress:string;summary:string;effort?:string;recommendation?:string;
  criteria:string;error?:string;evidence:{label:string;detail?:string}[]};
type Report = {admin:boolean;apps:App[];extensions:App[];updates:App[];errors:string[];checks:Finding[];canCapture:boolean;
  score:{value:number|null;label:string};history:{id:string;score:number|null;red:number;amber:number}[];previous?:string;
  update?:{date?:string;targetVersion:string;latestDate?:string};window?:{start:string;end:string;timeZone:string};
  usedKb?:number;capacityKb?:number;companies:{name:string;id:string}[]};
const base = "/api/business-central/";
const options = (names:string[])=>names.map(value=>({value,label:value}));
const storage = (kb?:number)=>kb===undefined?"—":(kb/1048576).toFixed(2)+" GB";

function Inventory({query,health}: Readonly<{query:string;health:boolean}>) {
  const {data:r,error,loading,again} = useData<Report>(base+"report?"+query);
  const file = useAction();
  const review = useReview();
  const apps = r?.apps ?? [];
  return <State loading={loading} error={error}>{r && <>
    <div className="row-form">
      <Button onClick={again}>Refresh details</Button>
      <Button disabled={file.busy} onClick={()=>file.run(()=>download(base+"workbook?"+query,"business-central.xlsx"),"Downloaded.")}>Export review to Excel</Button>
        <Button disabled={file.busy} onClick={()=>file.run(()=>download(base+"client?"+query,"review.docx"),"Downloaded.")}>Client Word summary</Button>
      {health && r.canCapture && <Button onClick={()=>review.open({title:"Save monthly review",detail:"Read the environment again and replace this month’s saved health summary. Earlier months are kept.",
        action:"Save review",submit:async()=>{await api(base+"capture?"+query,{method:"POST",body:{}});again();}})}>Save monthly review</Button>}
      {file.note}{review.dialog}
    </div>
    {r.errors.map((e,i)=><p key={i} role="alert">{e}</p>)}
    {health?<><Section title={"Health · "+(r.score.value===null?"Unrated":r.score.value+" / 100 · "+r.score.label)}
      sub={r.previous?"Compared with "+r.previous:"Save a monthly review to track progress."}>
      <DataTable label="Health checks" rows={r.checks} rowKey={f=>f.id} columns={[
        {key:"rating",label:"Rating",value:f=>f.error?"Unavailable":f.rag},{key:"title",label:"Check",value:f=>f.title},
        {key:"progress",label:"Progress",value:f=>f.progress},{key:"effort",label:"Effort",value:f=>f.effort},
        {key:"summary",label:"Evidence",value:f=>f.summary,render:f=><details><summary>{f.error || f.summary}</summary><p>{f.criteria}</p>
          {f.evidence.map((item,i)=><p key={i}>{item.label} · {item.detail}</p>)}</details>},
        {key:"action",label:"Recommendation",value:f=>f.recommendation}
      ]}/>
    </Section>
    <Section title="Monthly history">
      <DataTable label="Monthly history" rows={r.history} rowKey={h=>h.id} columns={[
        {key:"month",label:"Month",value:h=>h.id},{key:"score",label:"Score",value:h=>h.score ?? "Unrated"},
        {key:"red",label:"Red",value:h=>h.red},{key:"amber",label:"Amber",value:h=>h.amber}
      ]}/>
    </Section></>:<>
      <Section title="Updates and storage">
        <p>Update window · {r.window?[r.window.start,r.window.end,r.window.timeZone].join(" "):"Unavailable or unset"}</p>
        <p>Next update · {r.update?[r.update.targetVersion,r.update.date ?? "Date unavailable",r.update.latestDate && "Latest "+r.update.latestDate].filter(Boolean).join(" · "):"None returned"}</p>
        <p>Database · {storage(r.usedKb)} · Tenant capacity · {storage(r.capacityKb)}</p>
        <p>Companies · {r.companies.map(x=>x.name).join(", ") || "None returned"}</p>
      </Section>
      <Section title="Apps">
        <DataTable label="Apps" rows={apps} rowKey={a=>a.id || a.name} columns={[
          {key:"name",label:"App",value:a=>a.name},{key:"publisher",label:"Publisher",value:a=>a.publisher},
          {key:"version",label:"Version",value:a=>a.version},{key:"state",label:"State",value:a=>a.state},
          {key:"update",label:"Available update",value:a=>r.updates.find(u=>u.id===a.id && a.id)?.version}
        ]}/>
      </Section>
      <Section title="Extensions">
        <DataTable label="Extensions" rows={r.extensions} rowKey={x=>x.id || x.name} columns={[
          {key:"name",label:"Extension",value:a=>a.name},{key:"publisher",label:"Publisher",value:a=>a.publisher},
          {key:"version",label:"Version",value:a=>a.version},{key:"as",label:"Published as",value:a=>a.publishedAs},
          {key:"installed",label:"Installed",value:a=>a.installed?"Yes":"No"}
        ]}/>
      </Section>
    </>}
  </>}</State>;
}

type User = {id:string;userName:string;displayName:string;enabled:boolean;entraEnabled?:boolean;last?:string;lastBcSignIn?:string;permissions:{roleId:string;company:string}[]};
function Users({query}: Readonly<{query:string}>) {
  const {data,loading,error,again} = useData<{users:User[];companies:{name:string;id:string}[];warnings:string[]}>(base+"users?"+query);
  return <Section title="Users and permissions" sub="Last BC sign-in comes from Business Central Entra sign-in logs; Last Entra sign-in covers all applications. A blank date gives no evidence of inactivity."
    actions={<Button disabled={loading} onClick={again}>Refresh</Button>}>
    <State loading={loading} error={error}>
      {data?.warnings.map((w,i)=><p role="alert" key={i}>{w}</p>)}
      <DataTable label="Business Central users" rows={data?.users ?? []} rowKey={u=>u.id || u.userName} columns={[
        {key:"name",label:"Person",head:true,value:u=>u.displayName},{key:"login",label:"Sign-in",mono:true,value:u=>u.userName},
        {key:"bc",label:"BC",value:u=>u.enabled?"Enabled":"Disabled"},
        {key:"entra",label:"Entra",value:u=>{
          if (u.entraEnabled===undefined) return "Unknown";
          if (u.entraEnabled) return "Enabled";
          return "Disabled";
        }},
        {key:"bcLast",label:"Last BC sign-in",value:u=>u.lastBcSignIn?.slice(0,10)},
        {key:"last",label:"Last Entra sign-in",value:u=>u.last?.slice(0,10)},
        ...[{name:"",id:"all"},...(data?.companies ?? [])].map(company=>({key:company.id,label:company.name || "All companies",
          value:(u:User)=>u.permissions.filter(p=>p.company===company.name).map(p=>p.roleId).join(", ")}))
      ]}/>
    </State>
  </Section>;
}

function Comparison({query,names}: Readonly<{query:string;names:string[]}>) {
  const [selected,pick] = useState("");
  const target = names.includes(selected)?selected:names[0];
  return <Section title="Compare environments">
    {!target?<p>Add a second Business Central environment to compare.</p>:<>
      <Choice label="Target" options={options(names)} value={target} onChange={pick}/>
      <Differences key={target} path={base+"compare?"+query+"&target="+encodeURIComponent(target)}/>
    </>}
  </Section>;
}

type Blocker = {severity:"blocker"|"warning";area:string;item:string;evidence:string;action:string};
type Difference = {name:string;kind:string;impact:string;blocker?:boolean;a?:string;b?:string};
function Differences({path}: Readonly<{path:string}>) {
  const {data,error,loading,again} = useData<{errors:string[];blockers?:Blocker[];rows:Difference[]}>(path);
  const blockers = data?.blockers ?? [];
  return <State loading={loading} error={error}>
    <div className="row-form"><Button disabled={loading} onClick={again}>Refresh comparison</Button></div>
    {data?.errors.map((e,i)=><p key={i} role="alert">{e}</p>)}
    {blockers.length > 0 ? <>
      <h3>Deployment blockers and warnings ({blockers.length})</h3>
      <DataTable label="Deployment blockers" rows={blockers.map((b,i)=>({...b,k:`${b.area}-${b.item}-${i}`}))} rowKey={r=>r.k} columns={[
        {key:"severity",label:"Severity",value:r=>r.severity==="blocker"?"Blocker":"Warning",render:r=><span className={`chip ${r.severity==="blocker"?"bad":"warn"}`}>{r.severity==="blocker"?"Blocker":"Warning"}</span>},
        {key:"area",label:"Area",value:r=>r.area},
        {key:"item",label:"Item",head:true,value:r=>r.item},
        {key:"evidence",label:"Evidence",value:r=>r.evidence},
        {key:"action",label:"Recommended action",value:r=>r.action}
      ]}/>
    </> : data && <p className="muted small">No deployment blockers detected between these environments.</p>}
    <h3>Differences</h3>
    <DataTable label="Differences" rows={data?.rows ?? []} rowKey={r=>r.kind+r.name} empty="No differences in available data." columns={[
      {key:"impact",label:"Review",value:r=>r.blocker?"Blocker":r.impact},{key:"kind",label:"Area",value:r=>r.kind},
      {key:"name",label:"Item",head:true,value:r=>r.name},{key:"a",label:"Source",value:r=>r.a ?? "—"},{key:"b",label:"Target",value:r=>r.b ?? "—"}
    ]}/>
  </State>;
}

type Reading = {month:string;views:number;users:number;avgMs:number;p95Ms:number;signIns?:number};
function Performance({query}: Readonly<{query:string}>) {
  const {data,error,loading,again} = useData<{connected:boolean;canManage:boolean;pages:Reading[]}>(base+"usage?"+query);
  const [id,enter] = useState("");
  const action = useAction();
  return <Section title="Usage and performance" sub="Monthly readings from this environment’s Application Insights resource.">
    {action.note}
    <State loading={loading} error={error}>
      {data?.canManage && <div className="row-form"><Field label="Application Insights application ID"><Input value={id} onChange={(_,d)=>enter(d.value)}/></Field>
        <Button disabled={action.busy || !id.trim()} onClick={()=>action.run(async()=>{
          await api(base+"insights?"+query,{method:"PUT",body:{appId:id.trim()}});enter("");again();
        })}>Connect</Button></div>}
      {data?.connected?<><Button onClick={()=>action.run(()=>download(base+"usage?format=xlsx&"+query,"bc-usage.xlsx"),"Downloaded.")}>Export usage to Excel</Button>
        <LineChart label="Average page load" points={data.pages.map(p=>({at:p.month,v:p.avgMs}))} format={v=>v+" ms"}/>
        <DataTable label="Monthly usage" rows={data.pages} rowKey={p=>p.month} columns={[
          {key:"month",label:"Month",value:p=>p.month},{key:"views",label:"Pages",value:p=>p.views},
          {key:"users",label:"People",value:p=>p.users},{key:"signIns",label:"Sign-ins",value:p=>p.signIns},
          {key:"avg",label:"Average (ms)",value:p=>p.avgMs},{key:"p95",label:"95% within (ms)",value:p=>p.p95Ms}
        ]}/>
      </>:<p>Ask a client manager to connect Application Insights.</p>}
    </State>
  </Section>;
}

/** Business Central detail reads follow the current selection. */
export function BcReview({names}: Readonly<{names:string[]}>) {
  const [name,pick] = useState("");
  const [view,choose] = useState("Apps and updates");
  const current = names.includes(name)?name:names[0]!;
  const query = "environment="+encodeURIComponent(current);
  const content = () => {
    if (view==="Job queues") return <Queues query={query}/>;
    if (view==="What changed") return <Snapshots path={"/api/business-central/snapshots?"+query}/>;
    if (view==="Compare") return <Comparison query={query} names={names.filter(n=>n!==current)}/>;
    if (view==="Users") return <Users query={query}/>;
    if (view==="Usage") return <Performance query={query}/>;
    return <Inventory query={query} health={view==="Health"}/>;
  };
  return <Section title={"Review · "+current}>
    <Choice label="Business Central environment" value={current} onChange={pick} options={options(names)}/>
    <Choice label="Review" value={view} onChange={choose} options={options(["Apps and updates","Health","Users","Compare","Usage","Job queues","What changed"])}/>
    <div key={current}>
      {content()}
    </div>
  </Section>;
}

function Queues({query}: Readonly<{query:string}>){
  type Job={company:string;companyId:string;id:string;description:string;status:string;stopped:boolean;last?:string;due?:string};
  const {data,loading,error,again}=useData<{jobs:Job[];coverage:{company:string;id:string;count?:number;error?:string}[]}>("/api/business-central/queues?"+query);
  const [mode,choose]=useState("All jobs");
  return <Section title="Job queues" actions={<Button disabled={loading} onClick={again}>Refresh queues</Button>}>
    <State loading={loading} error={error}>
      {data?.coverage.map(c=><p key={c.id}>{c.company} · {c.error??c.count+" jobs"}</p>)}
      <Choice label="Job status" value={mode} onChange={choose} options={options(["All jobs","Stopped or blocked"])}/>
      <DataTable label="Scheduled jobs" rows={(data?.jobs??[]).filter(j=>mode==="All jobs"||j.stopped)} rowKey={j=>j.companyId+"/"+j.id} columns={[
        {key:"company",label:"Company",value:j=>j.company},{key:"job",label:"Job",value:j=>j.description},
        {key:"status",label:"Status",value:j=>j.status},{key:"last",label:"Last run",value:j=>j.last??"Unknown"},
        {key:"due",label:"Next due",value:j=>j.due??"Unknown"}
      ]}/>
    </State>
  </Section>;
}
