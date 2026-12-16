import { ProgressDialog } from "./progress.js";
import { Button, Field } from "@fluentui/react-components";
import { useEffect, useState } from "react";
import { api, download, remember, remembered } from "./api.js";
import { DataTable, Section } from "./kit.js";
import { State, useAction, useData } from "./pages.js";

type Measure=number|null;
type Unit="MB"|"GB";
interface Volume {database:Measure;file:Measure;log:Measure;records:Measure}
interface Environment extends Volume {id:string;name:string;kind:string;total:Measure;coverage:string;updated:string}
interface Table extends Volume {id:string;environment:string;table:string;name:string;measured:string}
interface Report {snapshot:string;at:string;client:string;warnings:string[];totals:Volume & {total:Measure};environments:Environment[];tables:Table[]}
const count=(n:Measure)=>n===null?"—":n.toLocaleString("en-GB",{maximumFractionDigits:0});
/** Sizes arrive in MB; GB divides by 1024. */
const size=(n:Measure,unit:Unit)=>n===null?"—":(unit==="GB"?n/1024:n).toLocaleString("en-GB",unit==="GB"?{minimumFractionDigits:2,maximumFractionDigits:3}:{maximumFractionDigits:3});
const path="/api/capacity/tenant";
const unitKey="tenant-capacity-unit";
const metricsFor=(unit:Unit)=>(["database","file","log","records"] as const).map((key,i)=>({
  key,label:["Database "+unit,"File "+unit,"Log "+unit,"Records"][i]!,numeric:true,
  value:(r:Volume)=>r[key]??undefined,render:(r:Volume)=>key==="records"?count(r[key]):size(r[key],unit)
}));
function CollectionProgress({url}:{url:string}){
  const [started]=useState(Date.now);
  const [visible,show]=useState(false);
  const [hidden,hide]=useState(false);
  const [status,set]=useState<{detail:string;done?:number;total?:number}>();
  useEffect(()=>{
    if(hidden)return;
    let live=true;
    let timer=setTimeout(()=>{show(true);void poll();},1200);
    async function poll(){
      try{
        const response=await api<{progress:typeof status}>(url+"&progress=1");
        if(live)set(response.progress??undefined);
      }catch{if(live)set(undefined);}
      if(live)timer=setTimeout(poll,1500);
    }
    return ()=>{live=false;clearTimeout(timer);};
  },[hidden,url]);
  if(hidden)return <Button onClick={()=>hide(false)}>Show progress</Button>;
  return visible?<ProgressDialog title="Collecting tenant capacity" started={started}
    done={status?.done} total={status?.total} hide={()=>hide(true)}
    detail={status?.total?status.done+" of "+status.total+" environments checked · "+status.detail:
      status?.detail??"Collecting environment storage and table record counts"}/>:null;
}
const requestUrl=()=>path+"?request="+Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-");
export function TenantCapacity() {
  const [url,refresh]=useState(requestUrl);
  const {data,loading,error}=useData<Report>(url);
  const [imported,set]=useState<Report>();
  const [filter,select]=useState("");
  const action=useAction();
  const d=imported??data;
  const source=path+"?snapshot="+d?.snapshot;
  const save=(format:string)=>action.run(()=>download(source+"&format="+format,"tenant-capacity."+format),"Downloaded.");
  const [unit,setUnit]=useState<Unit>(()=>remembered(unitKey)==="GB"?"GB":"MB");
  const pickUnit=(u:Unit)=>{setUnit(u);remember(unitKey,u);};
  const metrics=metricsFor(unit);
  return <Section title="Tenant capacity report" sub="Environment totals are measured separately from Dataverse daily record counts. A dash means the measurement is unavailable."
    actions={<>
      <div className="pills" role="group" aria-label="Size unit">
        {(["MB","GB"] as const).map(u=><Button key={u} size="small" aria-pressed={unit===u} appearance={unit===u?"primary":"secondary"} onClick={()=>pickUnit(u)}>{u}</Button>)}
      </div>
      <Button disabled={loading||action.busy} onClick={()=>{set(undefined);select("");action.clear();refresh(requestUrl());}}>Refresh tenant</Button>
    </>}>
    {loading && <CollectionProgress key={url} url={url}/>}
    <State loading={loading} error={error}>
      {d && <>
        <p>{d.client} · {d.environments.length} environments · {new Date(d.at).toLocaleString()}</p>
        {d.warnings.map(w=><p key={w} role="status" className="banner warn">{w}</p>)}
        <div className="tiles cards">
          {([["Reported "+unit,d.totals.total,false],...metrics.map(m=>[m.label,d.totals[m.key],m.key==="records"] as const)] as const).map(([label,n,records])=>
            <div key={label} className="tile"><div className="tile-sub">{label}</div><strong className="tile-value">{records?count(n):size(n,unit)}</strong></div>)}
        </div>
        <div className="pills">
          {Object.entries({docx:"Word",xlsx:"Excel",powerbi:"Power BI"}).map(([fmt,label])=>
            <Button key={fmt} disabled={action.busy} onClick={()=>save(fmt)}>Download {label}</Button>)}
        </div>
        {action.note}
        <DataTable<Environment> rows={d.environments} rowKey={r=>r.id} label="Environment storage" initialSort={{key:"total",desc:true}} columns={[
          {key:"environment",label:"Environment",head:true,value:r=>r.name,render:r=><Button aria-pressed={filter===r.id} onClick={()=>select(filter===r.id?"":r.id)}>{r.name}</Button>},
          {key:"kind",label:"Type",value:r=>r.kind},
          {key:"total",label:"Reported "+unit,numeric:true,value:r=>r.total??undefined,render:r=>size(r.total,unit)},...metrics,
          {key:"status",label:"Coverage",value:r=>r.coverage},
          {key:"date",label:"Updated",value:r=>r.updated?.slice(0,10)},
          {key:"id",label:"Environment ID",value:r=>r.id}
        ]}/>
        <details>
          <summary>Add measured table sizes</summary>
          <p>Table sizes are populated automatically where Microsoft exposes them. Otherwise, download the template (or select an environment above and drop a CSV downloaded directly from Power Platform Admin Center › Licensing › Dataverse). Leave unknown sizes blank.</p>
          <Button onClick={()=>save("template")} disabled={action.busy}>Download size template</Button>
          <Field label="Import completed CSV or PPAC table export">
            <input style={{maxWidth:"100%"}} type="file" accept=".csv" disabled={action.busy} onChange={e=>{
              const file=e.target.files?.[0];e.target.value="";
              if(file)void action.run(async()=>{
                if(file.size>950000)throw new Error("Keep the CSV below 950 KB. Remove rows without measurements.");
                set(await api<Report>(source,{method:"POST",body:{csv:await file.text(),...(filter?{environment:filter}:{})}}));
              },"Measured sizes included in this report and its downloads.");
            }}/>
          </Field>
        </details>
        <h3>Tables · {d.environments.find(e=>e.id===filter)?.name??"All environments"}</h3>
        {filter?<Button onClick={()=>select("")}>Show all environments</Button>:<p>Choose an environment above to restrict the table list. Downloads always cover the tenant.</p>}
        <DataTable<Table> pageSize={50} key={filter} rows={filter?d.tables.filter(r=>r.id===filter):d.tables} rowKey={r=>r.id+"/"+r.table} label="Table storage" initialSort={{key:"records",desc:true}} columns={[
          {key:"environment",label:"Environment",value:r=>r.environment},
          {key:"table",label:"Table",head:true,value:r=>r.name},
          {key:"logical",label:"Logical name",value:r=>r.table},...metrics,
          {key:"measured",label:"Size measured",value:r=>r.measured}
        ]}/>
      </>}
    </State>
  </Section>;
}
