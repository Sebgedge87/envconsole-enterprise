import { Button, Checkbox, Field } from "@fluentui/react-components";
import { useState } from "react";
import { api, download } from "./api.js";
import { Choice } from "./choice.js";
import { DataTable, Section } from "./kit.js";
import { Head, State, useAction, useData } from "./pages.js";

type Env={id:string;name:string;kind:string};
type Post={id:string;title:string;updated:string;actBy?:string;services:string[];summary:string;isMajorChange:boolean};
type Edition={weeks:string[];roles:string[];departments:string[];canRun:boolean;checkedAt?:string;
  messages:Post[];errors:{source:string;error:string}[];message?:{title:string;intro:string;sections:{heading:string;lines:string[]}[]}};
type Plan={canRun:boolean;snapshotAt?:string;products:string[];missing:string[];mc:Post[];meta?:{count:number;importedAt:string;source?:string};
  impacts:{item:{id:string;feature:string;product:string;enabledFor:string};automatic:boolean;because:string;next?:{stage:string;date:string};
    components:{type:string;name:string}[];more:number}[]};

function Posts({posts}: Readonly<{posts:Post[]}>) {
  return <DataTable label="Message Center posts" rows={posts} rowKey={p=>p.id} columns={[
    {key:"date",label:"Updated",value:p=>p.updated},{key:"due",label:"Act by",value:p=>p.actBy??"—"},
    {key:"title",label:"Message",value:p=>p.title,render:p=><details><summary>{p.isMajorChange?"Major · ":""}{p.title}</summary>{p.id} · {p.summary}</details>},
    {key:"services",label:"Services",value:p=>p.services.join(", ")}
  ]}/>;
}
function Exports({path,other}: Readonly<{path:string;other:string}>) {
  const a=useAction();
  return <>{["docx",other].map(f=>{
    const content = () => {
      if (f==="docx") return "Word";
      if (f==="md") return "Markdown";
      return "Excel";
    };
    return <Button key={f} disabled={a.busy} onClick={()=>a.run(()=>download(path+"&format="+f,"report."+f),"Downloaded.")}>
    {content()}</Button>;
  })}<Button onClick={()=>window.print()}>Print</Button>{a.note}</>;
}

export function Digest() {
  const [week,select]=useState("");
  const [audience,choose]=useState("team");
  const envs=useData<Env[]>("/api/admin/environments");
  const q=new URLSearchParams({week});
  if(audience!=="team") q.set(audience.split(":")[0]!,audience.slice(audience.indexOf(":")+1));
  const path="/api/supportview/updates/digest?"+q;
  const {data:d,loading,error,again}=useData<Edition>(path);
  const a=useAction();
  async function refresh(op:string) {
    if(await a.run(()=>api("/api/supportview/updates/"+op,{method:"POST"}),"Updated.")) {
      if(op==="collect") select("");
      again();
    }
  }
  return <>
    <Head crumb="Health and monitoring" title="Weekly digest" lede="Review public updates alongside Microsoft notices for this client. Collect a week on demand."/>
    {a.note}
    {error && <Button onClick={()=>{choose("team");select("");again();}}>Return to latest team edition</Button>}
    <State loading={loading} error={error}>{d && <>
      <Section title="Saved editions" actions={<Button onClick={again}>Refresh</Button>}>
        {d.canRun && <Button appearance="primary" disabled={a.busy} onClick={()=>refresh("collect")}>Collect this week</Button>}
        {!d.weeks.length?<p>No edition saved yet.</p>:<>
          <Choice list label="Week beginning" value={week||d.weeks[0]!} onChange={select} options={d.weeks.map(value=>({value,label:value}))}/>
          <Choice list label="Audience" value={audience} onChange={choose} options={[
            {value:"team",label:"Whole team"},...d.roles.map(x=>({value:"role:"+x,label:"Role · "+x})),
            ...d.departments.map(x=>({value:"department:"+x,label:"Department · "+x})),
            ...(envs.data??[]).filter(e=>e.kind==="dataverse").map(e=>({value:"env:"+e.id,label:"Client · "+e.name}))
          ]}/>
        </>}
        {!!d.errors.length && <p role="alert">Unavailable feeds · {d.errors.map(x=>x.source).join(", ")}</p>}
      </Section>
      {d.message && <Section title={d.message.title} actions={<Exports path={path} other="md"/>}>
        <p>{d.message.intro}</p>
        {d.message.sections.map((s,i)=><details key={i} open={i===0}><summary>{s.heading}</summary>
          <ul style={{overflowWrap:"anywhere"}}>{s.lines.map((line,j)=><li key={j}>{line}</li>)}</ul></details>)}
      </Section>}
      <Section title="Message Center" actions={d.canRun?<Button disabled={a.busy} onClick={()=>refresh("messages")}>Read Message Center</Button>:undefined}>
        <p>{d.checkedAt?"Last checked "+new Date(d.checkedAt).toLocaleString():"No saved Microsoft notices yet."}</p>
        {!!d.checkedAt && <Posts posts={d.messages}/>}
      </Section>
    </>}</State>
  </>;
}

export function Wave() {
  const {data,loading,error}=useData<Env[]>("/api/admin/environments");
  const envs=data?.filter(e=>e.kind==="dataverse")??[];
  const [selected,select]=useState("");
  const id=envs.find(e=>e.id===selected)?.id??envs[0]?.id;
  const [days,change]=useState("180");
  const [auto,setAuto]=useState(false);
  const path="/api/supportview/updates/wave?env="+encodeURIComponent(id??"")+"&days="+days;
  const wave=useData<Plan>(id?path:null);
  const d=wave.data;
  const a=useAction();
  async function importPlans(file?:File) {
    if(await a.run(()=>api("/api/supportview/updates/plans"+(file?"?name="+encodeURIComponent(file.name):"?fetch=1"),{method:"POST",body:file}),"Roadmap updated.")) wave.again();
  }
  return <>
    <Head crumb="Change and release" title="Release wave impact" lede="Match Microsoft's AI at Work roadmap (which replaced release plans and release waves in late 2026) to the apps and components in the latest saved discovery. The month-by-month view is on Roadmap."/>
    <State loading={loading} error={error} empty={!id && "Choose a client with a Dataverse environment."}>
      {id && <Section title="Review scope" actions={<Button onClick={wave.again}>Refresh</Button>}>
        <Choice label="Environment" value={id} onChange={select} options={envs.map(e=>({value:e.id,label:e.name}))}/>
        <Choice label="Look ahead" value={days} onChange={change} options={["30","90","180","365"].map(value=>({value,label:value+" days"}))}/>
      </Section>}
      {a.note}
      <State loading={wave.loading} error={wave.error}>{d && <>
        <Section title="Microsoft roadmap" sub="Dynamics 365 and Power Platform items from the AI at Work roadmap. Fetch reads its public feed; or export it from the roadmap site as CSV and import the file. Old release planner downloads still import.">
          <p>{d.meta?d.meta.count+" items from "+(d.meta.source??"an import")+", loaded on "+d.meta.importedAt.slice(0,10):"No roadmap loaded."}</p>
          {d.canRun && <><Button disabled={a.busy} onClick={()=>importPlans()}>Fetch from Microsoft</Button>
            <Field label="Replace from an AI at Work export (CSV) or a release planner download"><input style={{maxWidth:"100%"}} type="file" aria-label="Roadmap file" accept=".csv,.xlsx,.json" disabled={a.busy}
              onChange={e=>{const f=e.target.files?.[0];e.target.value="";if(f) void importPlans(f);}}/></Field></>}
          {!d.snapshotAt?<p>Run discovery in <a href="#/supportview">Support view</a> first.</p>:<p>Snapshot from {d.snapshotAt.slice(0,10)} · {d.products.join(", ")||"Platform only"}</p>}
          {!!d.missing.length && <p role="alert">Incomplete discovery · {d.missing.join(", ")}</p>}
        </Section>
        {d.meta && d.snapshotAt && <Section title="Matching features" actions={<Exports path={path} other="xlsx"/>}>
          <Button disabled={a.busy} onClick={()=>a.run(()=>download(path+"&all=1&format=xlsx","release-wave-all.xlsx"),"Downloaded.")}>Excel · all environments</Button>
          <Checkbox label="Show automatic changes only in the table" checked={auto} onChange={(_,v)=>setAuto(!!v.checked)}/>
          <DataTable label="Release impacts" rows={d.impacts.filter(i=>!auto||i.automatic)} rowKey={i=>i.item.id} columns={[
            {key:"next",label:"Next stage",value:i=>i.next?i.next.date+" · "+i.next.stage:"No date"},
            {key:"product",label:"Product",value:i=>i.item.product},{key:"feature",label:"Feature",value:i=>i.item.feature},
            {key:"enabled",label:"Enabled for",value:i=>i.item.enabledFor},{key:"why",label:"Why it matters",value:i=>i.because},
            {key:"components",label:"Components",value:i=>i.components.map(c=>c.name).join(", ")+(i.more?" +"+i.more:"")}
          ]}/>
          {!!d.mc.length && <Posts posts={d.mc}/>}
        </Section>}
      </>}</State>
    </State>
  </>;
}
