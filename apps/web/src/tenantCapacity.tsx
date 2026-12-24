import { ProgressDialog } from "./progress.js";
import { Button, Field } from "@fluentui/react-components";
import { useEffect, useState } from "react";
import { api, download, remember, remembered } from "./api.js";
import { Choice } from "./choice.js";
import { DataTable, Section } from "./kit.js";
import { State, useAction } from "./pages.js";

type Measure=number|null;
type Unit="MB"|"GB";
interface Volume {database:Measure;file:Measure;log:Measure;records:Measure}
interface Environment extends Volume {id:string;name:string;kind:string;total:Measure;coverage:string;updated:string;lastSignIn?:string|null;signInSource?:"signin"|"audit"|"unavailable";inactiveDays?:number|null}
interface Table extends Volume {id:string;environment:string;table:string;name:string;measured:string}
interface Recommendation {id:string;priority:"high"|"medium"|"low";category:string;environment:string;reclaimableMb:Measure;title:string;detail:string;action:string}
interface SavedSummary {date:string;at:string;environments:number;total:Measure}
interface AllowanceMeter {used:Measure;total:Measure;remaining:Measure}
interface TenantAllowance {database:AllowanceMeter;file:AllowanceMeter;log:AllowanceMeter;total:AllowanceMeter}
interface Report {snapshot:string;at:string;client:string;warnings:string[];totals:Volume & {total:Measure};allowance?:TenantAllowance|null;environments:Environment[];tables:Table[];recommendations?:Recommendation[];history?:SavedSummary[]}
interface JobStatus {
  status:"idle"|"running"|"done"|"error";
  startedAt?:number;
  progress?:{detail:string;done?:number;total?:number};
  report?:Report;
  error?:string;
}
const count=(n:Measure)=>n===null?"—":n.toLocaleString("en-GB",{maximumFractionDigits:0});
/** Sizes arrive in MB; GB divides by 1024. */
const size=(n:Measure,unit:Unit)=>{
  if (n===null) return "—";
  return (unit==="GB"?n/1024:n).toLocaleString("en-GB",unit==="GB"?{minimumFractionDigits:2,maximumFractionDigits:3}:{maximumFractionDigits:3});
};
const path="/api/capacity/tenant";
const unitKey="tenant-capacity-unit";
const metricsFor=(unit:Unit)=>(["database","file","log","records"] as const).map((key,i)=>({
  key,label:["Database "+unit,"File "+unit,"Log "+unit,"Records"][i]!,numeric:true,
  value:(r:Volume)=>r[key]??undefined,render:(r:Volume)=>key==="records"?count(r[key]):size(r[key],unit)
}));
/** Tenant capacity report backed by a server-side job so navigating away never cancels collection. */
export function TenantCapacity() {
  const [runNonce,setRunNonce]=useState(0);
  const [forceRefresh,setForceRefresh]=useState(false);
  const [data,setData]=useState<Report>();
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState("");
  const [startedAt,setStartedAt]=useState(Date.now);
  const [progress,setProgress]=useState<{detail:string;done?:number;total?:number}>();
  const [visible,show]=useState(false);
  const [hidden,hide]=useState(false);
  const [imported,set]=useState<Report>();
  const [filter,select]=useState("");
  const action=useAction();

  useEffect(()=>{
    let live=true;
    let pollTimer:ReturnType<typeof setTimeout>|undefined;
    let showTimer:ReturnType<typeof setTimeout>|undefined;
    setLoading(true);
    setError("");
    show(false);
    hide(false);

    const apply=(res:JobStatus)=>{
      if(!live)return;
      if(res.startedAt)setStartedAt(res.startedAt);
      if(res.status==="done" && res.report){
        setData(res.report);
        setLoading(false);
        setProgress(undefined);
        show(false);
      } else if(res.status==="error"){
        setError(res.error||"Collection failed.");
        setLoading(false);
        setProgress(undefined);
        show(false);
      } else if(res.status==="running"){
        setProgress(res.progress);
        pollTimer=setTimeout(poll,1200);
      }
    };

    async function poll(){
      try{
        const res=await api<JobStatus>(path+"?job=status");
        apply(res);
      }catch(e){
        if(live){setError(e instanceof Error?e.message:"Could not read collection status.");setLoading(false);}
      }
    }

    async function start(){
      try{
        const res=await api<JobStatus>(path+"?job=start",{method:"POST",body:{refresh:forceRefresh}});
        if(!live)return;
        if(res.status==="running"){
          const elapsed=res.startedAt?Date.now()-res.startedAt:0;
          if(elapsed>=1200)show(true);
          else showTimer=setTimeout(()=>{if(live)show(true);},1200-elapsed);
        }
        apply(res);
      }catch(e){
        if(live){setError(e instanceof Error?e.message:"Could not start tenant capacity collection.");setLoading(false);}
      }
    }

    void start();
    return ()=>{live=false;clearTimeout(pollTimer);clearTimeout(showTimer);};
  },[runNonce,forceRefresh]);

  const d=imported??data;
  const source=path+"?snapshot="+d?.snapshot;
  const save=(format:string)=>action.run(()=>download(source+"&format="+format,"tenant-capacity."+format),"Downloaded.");
  const [unit,setUnit]=useState<Unit>(()=>remembered(unitKey)==="GB"?"GB":"MB");
  const pickUnit=(u:Unit)=>{setUnit(u);remember(unitKey,u);};
  const metrics=metricsFor(unit);
  const valueFor = () => {
    if (hidden) return <Button onClick={()=>hide(false)}>Show progress</Button>;
    if (visible) return <ProgressDialog title="Collecting tenant capacity" started={startedAt}
      done={progress?.done} total={progress?.total} hide={()=>hide(true)}
      detail={progress?.total?progress.done+" of "+progress.total+" environments checked · "+progress.detail:
        progress?.detail??"Collecting environment storage and table record counts"}/>;
    return null;
  };
  return <Section title="Tenant capacity report" sub="Environment totals are measured separately from Dataverse daily record counts. A dash means the measurement is unavailable. Collection continues on the server if you hide progress or move to another area."
    actions={<>
      <div className="pills" role="group" aria-label="Size unit">
        {(["MB","GB"] as const).map(u=><Button key={u} size="small" aria-pressed={unit===u} appearance={unit===u?"primary":"secondary"} onClick={()=>pickUnit(u)}>{u}</Button>)}
      </div>
      <Button disabled={loading||action.busy} onClick={()=>{set(undefined);setData(undefined);select("");action.clear();setForceRefresh(true);setRunNonce(n=>n+1);}}>Refresh tenant</Button>
    </>}>
    {loading && valueFor()}
    <State loading={loading} error={error}>
      {d && <>
        <p>{d.client} · {d.environments.length} environments · {new Date(d.at).toLocaleString()} · Kept for 30 days per client</p>
        {d.history && d.history.length > 1 && (
          <div className="row-form">
            <Choice
              label="Saved snapshot (30-day history)"
              value={d.at.slice(0,10)}
              onChange={(day)=>{
                void action.run(async()=>{
                  const loaded=await api<Report>(path+"?saved="+encodeURIComponent(day));
                  set(loaded);
                  select("");
                },"Loaded saved snapshot from "+day+".");
              }}
              options={d.history.map(h=>({value:h.date,label:`${h.date} (${h.environments} envs · ${size(h.total,unit)} ${unit})`}))}
            />
          </div>
        )}
        {d.warnings.map(w=><p key={w} role="status" className="banner warn">{w}</p>)}
        <div className="tiles cards">
          {([
            ["Reported "+unit, d.totals.total, false, d.allowance?.total],
            ["Database "+unit, d.totals.database, false, d.allowance?.database],
            ["File "+unit, d.totals.file, false, d.allowance?.file],
            ["Log "+unit, d.totals.log, false, d.allowance?.log],
            ["Records", d.totals.records, true, undefined]
          ] as const).map(([label, n, records, meter]) => {
            const hasCap = !records && meter && meter.total !== null;
            const usedVal = hasCap ? (meter.used ?? n) : n;
            const rem = hasCap ? meter.remaining : null;
            const content = () => {
              if (records) return count(n);
              if (hasCap) return `${size(usedVal, unit)} ${unit} used`;
              return size(n, unit);
            };
            return (
              <div key={label} className="tile">
                <div className="tile-sub">{label}</div>
                <strong className="tile-value">
                  {content()}
                </strong>
                {hasCap && rem !== null && meter.total ? (() => {
                  const pct = Math.round((Math.abs(rem) / meter.total) * 100);
                  const usedPct = Math.min(100, Math.round(((usedVal ?? 0) / meter.total) * 100));
                  const textPart2 = () => {
                    if (rem < 0) return " over";
                    if (usedPct >= 80) return " near";
                    return "";
                  };
                  return <>
                    <div className={`cap-meter${textPart2()}`} role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={usedPct} aria-label={`${label}: ${usedPct}% used`}><span style={{ width: `${usedPct}%` }} /></div>
                    <div className="tile-sub">
                      {rem < 0
                        ? <><span className="chip bad">{size(Math.abs(rem), unit)} {unit} over · {pct}% over</span></>
                        : <><span className="chip ok">{size(rem, unit)} {unit} remaining · {pct}% remaining</span></>}
                    </div>
                    <div className="tile-sub">Total {size(meter.total, unit)} {unit}</div>
                  </>;
                })() : null}
              </div>
            );
          })}
        </div>
        <div className="pills">
          {Object.entries({docx:"Word (with charts)",xlsx:"Excel (with chart)",powerbi:"Power BI (offline)",html:"HTML BI report (offline)"}).map(([fmt,label])=>
            <Button key={fmt} disabled={action.busy} onClick={()=>save(fmt)}>Download {label}</Button>)}
        </div>
        {action.note}
        {!!d.recommendations?.length && <>
          <h3>Suggested storage reductions ({d.recommendations.length})</h3>
          <p>Read-only suggestions based on measured storage, table record counts and environment sign-in recency. Non-production environments with no sign-in for more than 6 months are flagged to review for backup and removal.</p>
          <DataTable<Recommendation> rows={d.recommendations} rowKey={r=>r.id} label="Suggested storage reductions" columns={[
            {key:"priority",label:"Priority",value:r=>r.priority,render:r=>{
              const textPart = () => {
                if (r.priority==="high") return "bad";
                if (r.priority==="medium") return "warn";
                return "info";
              };
              return <span className={`chip ${textPart()}`}>{r.priority}</span>;
            }},
            {key:"category",label:"Area",value:r=>r.category},
            {key:"environment",label:"Environment",value:r=>r.environment},
            {key:"saving",label:"Potential "+unit,numeric:true,value:r=>r.reclaimableMb??undefined,render:r=>size(r.reclaimableMb,unit)},
            {key:"title",label:"Finding",head:true,value:r=>r.title+" — "+r.detail,render:r=><div><strong>{r.title}</strong><div className="tile-sub">{r.detail}</div></div>},
            {key:"action",label:"Recommended action",value:r=>r.action}
          ]}/>
        </>}
        <DataTable<Environment> rows={d.environments} rowKey={r=>r.id} label="Environment storage" initialSort={{key:"total",desc:true}} columns={[
          {key:"environment",label:"Environment",head:true,value:r=>r.name,render:r=><Button aria-pressed={filter===r.id} onClick={()=>select(filter===r.id?"":r.id)}>{r.name}</Button>},
          {key:"kind",label:"Type",value:r=>r.kind},
          {key:"total",label:"Reported "+unit,numeric:true,value:r=>r.total??undefined,render:r=>size(r.total,unit)},...metrics,
          {key:"lastSignIn",label:"Last sign-in",value:r=>r.lastSignIn?.slice(0,10)??"",render:r=>{
            if(!r.signInSource || r.signInSource==="unavailable")return <>—</>;
            const stale=r.kind.toLowerCase()!=="production" && (r.lastSignIn===null || (r.inactiveDays??0)>=180);
            return <>{r.lastSignIn?r.lastSignIn.slice(0,10):"None recorded"}{stale && <> <span className="chip warn">Inactive &gt; 6m</span></>}</>;
          }},
          {key:"status",label:"Coverage",value:r=>r.coverage},
          {key:"date",label:"Updated",value:r=>r.updated?.slice(0,10)},
          {key:"id",label:"Environment ID",value:r=>r.id}
        ]}/>
        <details>
          <summary>Add measured table sizes</summary>
          <p>Table sizes are populated automatically where Microsoft exposes them. Otherwise, download the template (or select an environment above and drop a CSV downloaded directly from Power Platform Admin Center › Licensing › Dataverse). Leave unknown sizes blank.</p>
          <Button onClick={()=>save("template")} disabled={action.busy}>Download size template</Button>
          <Field label="Import completed CSV or PPAC table export">
            <input style={{maxWidth:"100%"}} type="file" aria-label="Capacity CSV file" accept=".csv" disabled={action.busy} onChange={e=>{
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
