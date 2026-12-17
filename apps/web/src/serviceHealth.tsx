import { Button, Checkbox } from "@fluentui/react-components";
import { useState } from "react";
import { api } from "./api.js";
import { Head, NeedClient, State, useAction, useData, type PageProps } from "./pages.js";
import { DataTable, Section } from "./kit.js";

interface Service {id:string;service:string;status:string}
interface Incident extends Service {title:string;impact?:string;start:string;updated:string;end?:string;resolved:boolean}
interface Health {at:string;services:Service[];incidents:Incident[]}
const readable=(s:string)=>s.replace(/([a-z])([A-Z])/g,"$1 $2");
const date=(s:string)=>new Date(s).toLocaleString();

export function ServiceHealth({me,client}:PageProps){
  return client?<><Head crumb="Tenant" title="Microsoft service health" lede="Microsoft’s current service status and reported incidents for this tenant."/>
    <Incidents/></>:<NeedClient me={me}/>;
}
export function Incidents({compact=false}: Readonly<{compact?:boolean}>){
  const {data,loading,error,again}=useData<Health>("/api/servicehealth/status");
  const [resolved,show]=useState(false);
  const [service,filter]=useState("");
  const active=data?.incidents.filter(i=>!i.resolved)??[];
  return <Section title={compact?"Microsoft service health":"Service status"} sub={data?"Checked "+date(data.at):"Requires Microsoft Graph ServiceHealth.Read.All."}
    actions={<Button disabled={loading} onClick={again}>Refresh</Button>}>
    <State loading={loading} error={error}>
      {data && <>
        {compact?<a href="#/servicehealth">View all services and resolved incidents</a>:
          <DataTable rows={data.services} label="Microsoft services" rowKey={r=>r.id} columns={[
            {key:"service",label:"Service",head:true,value:r=>r.service,render:r=><Button onClick={()=>filter(r.service===service?"":r.service)} aria-pressed={r.service===service}>{r.service}</Button>},
            {key:"status",label:"Status",value:r=>readable(r.status)},
            {key:"active",label:"Open incidents",value:r=>active.filter(i=>i.service===r.service).length}
          ]}/>}
        <h3>{active.length} open incidents across all services</h3>
        {service && <Button onClick={()=>filter("")}>{service} · Show all services</Button>}
        {!compact && <Checkbox label="Include resolved incidents" checked={resolved} onChange={(_,d)=>show(!!d.checked)}/>}
        <DataTable rows={(resolved?data.incidents:active).filter(i=>!service||service===i.service)} pageSize={25}
          label="Microsoft incidents" rowKey={r=>r.id} empty="No matching incidents reported." columns={[
            {key:"id",label:"Incident",head:true,value:r=>r.id},{key:"service",label:"Service",value:r=>r.service},
            {key:"issue",label:"Issue",value:r=>r.title},{key:"status",label:"Status",value:r=>readable(r.status)},
            {key:"impact",label:"Impact",value:r=>r.impact},
            {key:"start",label:"Started",value:r=>r.start,render:r=>date(r.start)},
            {key:"updated",label:"Updated",value:r=>r.updated,render:r=>date(r.updated)}
          ]}/>
      </>}
    </State>
  </Section>;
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
