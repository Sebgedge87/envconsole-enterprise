import { Button, Checkbox } from "@fluentui/react-components";
import { useState } from "react";
import { api } from "./api.js";
import { Head, NeedClient, State, useAction, useData, type PageProps } from "./pages.js";
import { DataTable, Section } from "./kit.js";

interface Service {id:string;service:string;status:string;relevant?:boolean}
interface Issue {id:string;service:string;title:string;status:string;impact?:string;start:string;updated:string;end?:string;resolved:boolean;relevant?:boolean;isNew?:boolean;firstSeen?:string}
interface Health {at:string;services:Service[];incidents:Issue[];knownIssues?:Issue[];products?:string[]}
const readable=(s:string)=>{const t=s.replace(/([a-z])([A-Z])/g,"$1 $2").toLowerCase();return t.charAt(0).toUpperCase()+t.slice(1);};
const date=(s:string)=>new Date(s).toLocaleString("en-GB",{dateStyle:"medium",timeStyle:"short"});
const NEW=<span className="chip warn">New</span>;

/** The Microsoft service health page: status, incidents and known issues, for the client's products first. */
export function ServiceHealth({me,client}:PageProps){
  return client?<><Head crumb="Tenant" title="Microsoft service health" lede="Microsoft's current service status, incidents and known issues for this tenant, for the products this client uses first. New since the last check is marked; the daily check passes open ones on the client's products to Alerts."/>
    <Incidents/></>:<NeedClient me={me}/>;
}

/** One table of incidents or known issues. */
function IssueTable({rows,label,empty}:Readonly<{rows:Issue[];label:string;empty:string}>){
  return <DataTable rows={rows} pageSize={25} label={label} rowKey={r=>r.id} empty={empty} columns={[
    {key:"id",label:"ID",head:true,value:r=>r.id,render:r=><span style={{whiteSpace:"nowrap"}}>{r.id} {r.isNew&&NEW}</span>},
    {key:"service",label:"Service",value:r=>r.service},
    {key:"issue",label:"Issue",value:r=>r.title,render:r=><>{r.title}{r.impact&&<div className="tile-sub">{r.impact}</div>}</>},
    {key:"status",label:"Status",value:r=>readable(r.status),render:r=><span className={`chip ${r.resolved?"ok":"warn"}`}>{r.resolved?"Resolved":readable(r.status)}</span>},
    {key:"start",label:"Started",value:r=>r.start,render:r=>date(r.start)},
    {key:"updated",label:"Updated",value:r=>r.updated,render:r=>date(r.updated)}
  ]}/>;
}

/** Status, incidents and known issues; `compact` (Support view) shows open incidents and known issues for the client's products only. */
export function Incidents({compact=false}: Readonly<{compact?:boolean}>){
  const {data,loading,error,again}=useData<Health>("/api/servicehealth/status");
  const [resolved,show]=useState(false);
  const [every,all]=useState(false);
  const [service,filter]=useState("");
  const mine=(x:{relevant?:boolean})=>every||x.relevant!==false;
  const pick=(l:Issue[])=>l.filter(i=>mine(i)&&(resolved||!i.resolved)&&(!service||service===i.service));
  const incidents=pick(data?.incidents??[]);
  const known=pick(data?.knownIssues??[]);
  const open=(l:Issue[]|undefined)=>(l??[]).filter(i=>mine(i)&&!i.resolved);
  const fresh=[...(data?.incidents??[]),...(data?.knownIssues??[])].filter(i=>mine(i)&&i.isNew).length;
  return <><Section title={compact?"Microsoft service health":"Service status"} sub={data?`Checked ${date(data.at)}.${data.products?` The client's products: ${data.products.join(", ")}.`:""}`:"Requires Microsoft Graph ServiceHealth.Read.All."}
    actions={<Button disabled={loading} onClick={again}>Refresh</Button>}>
    <State loading={loading} error={error}>
      {data && <>
        <div className="tiles">
          <div className="tile"><div className="tile-label">Open incidents</div><div className="tile-value">{open(data.incidents).length}</div><div className="tile-sub">{every?"All Microsoft services":"On the client's products"}</div></div>
          <div className="tile"><div className="tile-label">Known issues</div><div className="tile-value">{open(data.knownIssues).length}</div><div className="tile-sub">Open advisories</div></div>
          <div className="tile"><div className="tile-label">New since last check</div><div className="tile-value">{fresh}</div><div className="tile-sub">Incidents and known issues</div></div>
        </div>
        {compact?<a href="#/servicehealth">View all services, known issues and resolved incidents</a>:<>
          <div className="row-form wrap">
            <Checkbox label="Every Microsoft service, not only the client's products" checked={every} onChange={(_,d)=>all(!!d.checked)}/>
            <Checkbox label="Include resolved" checked={resolved} onChange={(_,d)=>show(!!d.checked)}/>
            {service && <Button onClick={()=>filter("")}>{service} · Show all services</Button>}
          </div>
          <DataTable rows={data.services.filter(mine)} label="Microsoft services" rowKey={r=>r.id} columns={[
            {key:"service",label:"Service",head:true,value:r=>r.service,render:r=><Button onClick={()=>filter(r.service===service?"":r.service)} aria-pressed={r.service===service}>{r.service}</Button>},
            {key:"status",label:"Status",value:r=>readable(r.status),render:r=><span className={`chip ${r.status==="serviceOperational"?"ok":"warn"}`}>{readable(r.status)}</span>},
            {key:"active",label:"Open incidents",numeric:true,value:r=>open(data.incidents).filter(i=>i.service===r.service).length},
            {key:"known",label:"Known issues",numeric:true,value:r=>open(data.knownIssues).filter(i=>i.service===r.service).length}
          ]}/>
        </>}
      </>}
    </State>
  </Section>
  {data && <>
    <Section title="Incidents" sub="Something is broken or degraded now. Newest change first." flush>
      <IssueTable rows={incidents} label="Microsoft incidents" empty="No matching incidents reported."/>
    </Section>
    <Section title="Known issues" sub="Microsoft's advisories: problems it knows about that affect some people or features, usually with a workaround. Newest change first." flush>
      <IssueTable rows={known} label="Microsoft known issues" empty="No matching known issues reported."/>
    </Section>
  </>}
  </>;
}

interface Review {at:string;rows:{connector:string;target:string;status:string;reason:string}[]}
export function ConnectionReview(){
  const [result,set]=useState<Review>();
  const action=useAction();
  return <Section title="What can this connection read?" sub="Each result applies to the listed read only. No consent, configuration or client data is changed."
    actions={<Button disabled={action.busy} onClick={()=>{set(undefined);void action.run(async()=>set(await api<Review>("/api/connectionreview/check")),"");}}>
      {action.busy?"Checking…":"Check read access"}</Button>}>
    {action.note}
    {result && <>
      <p>Checked {date(result.at)}</p>
      <DataTable label="Connection read access" rows={result.rows.map((row,i)=>({...row,i}))} rowKey={r=>String(r.i)} columns={[
        {key:"connector",label:"Connector",head:true,value:r=>r.connector},
        {key:"target",label:"Target",value:r=>r.target},
        {key:"status",label:"Result",value:r=>r.status,render:r=><span className="chip">{r.status}</span>},
        {key:"reason",label:"Detail",value:r=>r.reason}
      ]}/>
    </>}
  </Section>;
}
