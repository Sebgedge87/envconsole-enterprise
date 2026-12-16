import { Button, Field, Input } from "@fluentui/react-components";
import { useState } from "react";
import { api, download } from "./api.js";
import { Head, State, useAction, useData } from "./pages.js";
import { DataTable, Section } from "./kit.js";

type Settings={currency:string;hourlyRate:number;licenceCost:number;minutesPerFix:Record<string,number>};
type End={at:string;score:number|null};
type Report={settings:Settings;canEdit:boolean;value:{headline:string;time:{hoursPerMonth:number};risk:{fixed:number;worse:number};
  money:{what:string;how:string;perYear:number}[]};
  envs:{name:string;health?:{from:End;to:End;worse:number;fixed:{title:string;id:string;from:string;area:string}[]}}[]};

function Estimates({initial,refresh}:{initial:Settings;refresh:()=>void}) {
  const a=useAction();
  const [s,set]=useState(initial);
  return <details><summary>Edit estimates for this client</summary>
    <Field label="Currency"><Input value={s.currency} maxLength={3} onChange={(_,d)=>set({...s,currency:d.value})}/></Field>
    <Field label="Cost per hour"><Input type="number" min={0} value={String(s.hourlyRate)} onChange={(_,d)=>set({...s,hourlyRate:Number(d.value)})}/></Field>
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
  const rows=data?.envs??[];
  const fixed=rows.flatMap(e=>e.health?.fixed.map(f=>({...f,env:e.name}))??[]);
  const describe=(x?:End)=>x?x.at.slice(0,10)+" · "+(x.score??"Unscored"):"—";
  return <>
    <Head crumb="Health and monitoring" title="Value delivered" lede="Compare saved Dataverse health checks. Time and money are estimates based on checks that turned green."/>
    <Section title="Review period" actions={<Button onClick={again} disabled={!valid}>Refresh</Button>}>
      <div style={{display:"flex",gap:12,flexWrap:"wrap"}}>
        <Field label="From"><Input type="month" value={from} onChange={(_,d)=>start(d.value)}/></Field>
        <Field label="Through"><Input type="month" value={to} onChange={(_,d)=>end(d.value)}/></Field>
      </div>
      {!valid && <p role="alert">Choose both months in chronological order.</p>}
    </Section>
    {valid && <State loading={loading} error={error}>{data && <>
      <Section title="Improvements">
        {rows.some(e=>e.health)?<>
          <h3>{data.value.headline}</h3>
          <p>{data.value.risk.fixed} fixed · {data.value.risk.worse} worsened · {data.value.time.hoursPerMonth} estimated hours saved per month</p>
          {data.value.money.map(m=><p key={m.what}>{m.what} · {data.settings.currency} {m.perYear} annually. {m.how}</p>)}
          {["docx","xlsx","csv"].map((format,i)=><Button key={format} disabled={a.busy}
            onClick={()=>a.run(()=>download(path+"&format="+format,"value."+format),"Downloaded.")}>{["Word","Excel","Improvements CSV"][i]}</Button>)}
          <Button onClick={()=>window.print()}>Print</Button>{a.note}
        </>:<p>Two completed full health checks are needed for a comparison. At least one must fall in the selected period.</p>}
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
