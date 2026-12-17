import { Button, Field, Input } from "@fluentui/react-components";
import { useState } from "react";
import { api, download } from "./api.js";
import { Head, State, useAction, useData } from "./pages.js";
import { ReadingChart } from "./charts.js";
import { DataTable, Section } from "./kit.js";

type Settings={currency:string;hourlyRate:number;licenceCost:number;minutesPerFix:Record<string,number>};
type End={at:string;score:number|null};
type Report={settings:Settings;canEdit:boolean;value:{
  licences?:{from:number;to:number;freed:number};cumulative:{month:string;saving:number}[];
  performance:{env:string;fromMs:number;toMs:number;changePct:number}[];
  process:{env:string;fromRate:number;toRate:number}[];
  bc:{env:string;from:number|null;to:number|null;fixed:number}[];
  empty:boolean;headline:string;time:{hoursPerMonth:number};risk:{fixed:number;worse:number};
  money:{what:string;how:string;perYear:number}[]};
  envs:{name:string;health?:{from:End;to:End;worse:number;fixed:{title:string;id:string;from:string;area:string}[]}}[]};

function Estimates({initial,refresh}: Readonly<{initial:Settings;refresh:()=>void}>) {
  const a=useAction();
  const [s,set]=useState(initial);
  return <details><summary>Edit estimates for this client</summary>
    <Field label="Currency"><Input value={s.currency} maxLength={3} onChange={(_,d)=>set({...s,currency:d.value})}/></Field>
    <Field label="Cost per hour"><Input type="number" min={0} value={String(s.hourlyRate)} onChange={(_,d)=>set({...s,hourlyRate:Number(d.value)})}/></Field>
    <Field label="Monthly cost per licence"><Input type="number" min={0} value={String(s.licenceCost)} onChange={(_,d)=>set({...s,licenceCost:Number(d.value)})}/></Field>
    {Object.entries(s.minutesPerFix).map(([area,n])=><Field key={area} label={"Minutes saved per week per fix · "+area}>
      <Input type="number" min={0} value={String(n)} onChange={(_,d)=>set({...s,minutesPerFix:{...s.minutesPerFix,[area]:Number(d.value)}})}/>
    </Field>)}
    <Button disabled={a.busy} onClick={async()=>{if(await a.run(()=>api("/api/health/value-settings",{method:"PUT",body:s}))) refresh();}}>Save estimates</Button>{a.note}
  </details>;
}

export function Value() {
  const now=new Date();
  const [from,start]=useState(new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth()-11,1)).toISOString().slice(0,7));
  const [to,end]=useState(now.toISOString().slice(0,7));
  const path="/api/health/value?from="+from+"&to="+to;
  const valid=!!from && !!to && from<=to;
  const {data,loading,error,again}=useData<Report>(valid?path:null);
  const a=useAction();
  const v=data?.value;
  const metrics=[
    ...(v?.performance??[]).map(x=>({env:x.env,name:"Average page load",from:x.fromMs+" ms",to:x.toMs+" ms"})),
    ...(v?.process??[]).map(x=>({env:x.env,name:"Flow success on recorded days",from:(x.fromRate*100).toFixed(1)+"%",to:(x.toRate*100).toFixed(1)+"%"})),
    ...(v?.bc??[]).map(x=>({env:x.env,name:"Business Central score · "+x.fixed+" fixed",from:String(x.from??"—"),to:String(x.to??"—")})),
    ...(v?.licences?[{env:"Tenant",name:"Licence holders",from:String(v.licences.from),to:String(v.licences.to)}]:[])
  ];
  const rows=data?.envs??[];
  const fixed=rows.flatMap(e=>e.health?.fixed.map(f=>({...f,env:e.name}))??[]);
  const describe=(x?:End)=>x?x.at.slice(0,10)+" · "+(x.score??"Unscored"):"—";
  return <>
    <Head crumb="Health and monitoring" title="Value delivered" lede="Compare saved health, performance and licence readings. Savings are estimates."/>
    <Section title="Review period" actions={<Button onClick={again} disabled={!valid}>Refresh</Button>}>
      <div style={{display:"flex",gap:12,flexWrap:"wrap"}}>
        <Field label="From"><Input type="month" value={from} onChange={(_,d)=>start(d.value)}/></Field>
        <Field label="Through"><Input type="month" value={to} onChange={(_,d)=>end(d.value)}/></Field>
      </div>
      {!valid && <p role="alert">Choose both months in chronological order.</p>}
    </Section>
    {valid && <State loading={loading} error={error}>{data && <>
      <Section title="Improvements">
        {metrics.length || rows.some(e=>e.health)?<>
          <h3>{data.value.empty?"Saved readings":data.value.headline}</h3>
          {rows.some(e=>e.health) && <p>{data.value.risk.fixed} fixed · {data.value.risk.worse} worsened · {data.value.time.hoursPerMonth} estimated hours saved per month</p>}
          {data.value.money.map(m=><p key={m.what}>{m.what} · {data.settings.currency} {m.perYear} annually. {m.how}</p>)}
          {["docx","xlsx","csv"].map((format,i)=><Button key={format} disabled={a.busy}
            onClick={()=>a.run(()=>download(path+"&format="+format,"value."+format),"Downloaded.")}>{["Word","Excel","Improvements CSV"][i]}</Button>)}
          <Button onClick={()=>window.print()}>Print</Button>{a.note}
        </>:<p>Two completed full health checks are needed for a comparison. At least one must fall in the selected period.</p>}
        {!!metrics.length && <DataTable label="Monthly comparisons" rows={metrics} rowKey={r=>String(metrics.indexOf(r))} columns={[
          {key:"env",label:"Scope",value:r=>r.env},{key:"name",label:"Measure",value:r=>r.name},
          {key:"from",label:"First",value:r=>r.from},{key:"to",label:"Last",value:r=>r.to}
        ]}/>}
        {v?.licences && <p>A fall in holder count is an estimate of licences freed. Confirm actual costs against billing.</p>}
        {v && v.cumulative.length>1 && data.settings.licenceCost>0 && <ReadingChart label={"Cumulative licence savings · "+data.settings.currency}
          points={v.cumulative.map(x=>({at:x.month+"-01",v:x.saving}))} format={n=>n.toLocaleString()}/>}
        <DataTable label="Environment comparisons" rows={rows} rowKey={r=>String(rows.indexOf(r))} columns={[
          {key:"name",label:"Environment",value:r=>r.name},{key:"start",label:"Baseline · score",value:r=>describe(r.health?.from)},
          {key:"end",label:"Latest · score",value:r=>describe(r.health?.to)},{key:"fixed",label:"Fixed",value:r=>r.health?.fixed.length??"—"},
          {key:"worse",label:"Worsened",value:r=>r.health?.worse??"—"}
        ]}/>
        {data.canEdit && <Estimates initial={data.settings} refresh={again}/>}
      </Section>
      {!!fixed.length && <Section title="Checks now green"><DataTable label="Fixed checks" rows={fixed} rowKey={r=>String(fixed.indexOf(r))} columns={[
        {key:"env",label:"Environment",value:r=>r.env},{key:"title",label:"Check",value:r=>r.title},
        {key:"from",label:"Previous rating",value:r=>r.from},{key:"minutes",label:"Estimated minutes per week",value:r=>data.settings.minutesPerFix[r.area]??0}
      ]}/></Section>}
    </>}</State>}
  </>;
}
