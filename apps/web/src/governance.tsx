import { Button, Checkbox } from "@fluentui/react-components";
import { useState } from "react";
import { api, download } from "./api.js";
import { useReview } from "./dialog.js";
import { Head, NeedClient, State, useAction, useData, type PageProps } from "./pages.js";
import { DataTable, Section } from "./kit.js";
import { Choice } from "./choice.js";

type Environment = {id:string;name:string;url?:string;type:string;region:string;state?:string;expiresAt?:string;createdBy?:string;owner?:string;lastUsed?:string;
  policies:string[];inConsole:boolean;localId?:string;managed:boolean;securityGroup:boolean};
type Policy = {id:string;name:string;scope:string;environments:string[];defaultGroup:string;connectors:Record<string,{name:string}[]>};
type Report = {environments:Environment[];policies:Policy[];canAdd:boolean;environmentsError?:string;policiesError?:string;
  findings:{title:string;rag:string;recommendation:string;environments:string[]}[]};
type Move = {connector:string;group:string};
type Matches = {flows:number;unresolved:number;policies:number;inUse?:string[];matches:{flow:string;active:boolean;connector:string;policy:string}[];
  whatIf?:{moves:Move[];breaks:{flow:string;active:boolean;policy:string;reason:string}[];fixes:{flow:string;policy:string}[]}};
const GROUPS = [{value:"blocked",label:"Blocked"},{value:"nonBusiness",label:"Non-business"},{value:"business",label:"Business"}];

function WhatIf({env,inUse}: Readonly<{env:Environment;inUse:string[]}>) {
  const [connector,setConnector] = useState(inUse[0] ?? "");
  const [group,setGroup] = useState("blocked");
  const [moves,setMoves] = useState<Move[]>([]);
  const path = moves.length ? "/api/governance/flows?environment="+encodeURIComponent(env.localId!)+moves.map(m=>"&move="+encodeURIComponent(m.connector+":"+m.group)).join("") : null;
  const {data,error,loading} = useData<Matches>(path);
  const label = (g:string)=>GROUPS.find(x=>x.value===g)?.label ?? g;
  return <Section title="What a DLP change would break" sub="Move connectors between groups in the policies that cover this environment and see which flows would stop. Nothing is changed in the policy.">
    {inUse.length ? <div style={{display:"flex",flexWrap:"wrap",gap:8,alignItems:"end"}}>
      <Choice label="Connector" list value={connector} options={inUse.map(c=>({value:c,label:c}))} onChange={setConnector}/>
      <Choice label="Move to" value={group} options={GROUPS} onChange={setGroup}/>
      <Button appearance="primary" disabled={!connector} onClick={()=>setMoves([...moves.filter(m=>m.connector!==connector),{connector,group}])}>Add</Button>
      {moves.length ? <Button onClick={()=>setMoves([])}>Clear</Button> : null}
    </div> : <p>No connectors could be read from this environment's flows.</p>}
    {moves.length ? <p>Proposed: {moves.map(m=>`${m.connector} to ${label(m.group)}`).join("; ")}.</p> : null}
    <State loading={loading} error={error}>
      {data?.whatIf && <>
        <p><strong>{data.whatIf.breaks.length ? `${data.whatIf.breaks.length} ${data.whatIf.breaks.length===1 ? "flow" : "flows"} would stop.` : "No flows would stop."}</strong>{data.whatIf.fixes.length ? ` ${data.whatIf.fixes.length} blocked today would work.` : ""}</p>
        {data.whatIf.breaks.length ? <DataTable label="Flows that would stop" rows={data.whatIf.breaks} rowKey={r=>r.flow+r.policy} columns={[
          {key:"flow",label:"Flow",head:true,value:r=>r.flow,render:r=><><strong>{r.flow}</strong><div className="tile-sub">{r.active?"On":"Off"}</div></>},
          {key:"policy",label:"Policy",value:r=>r.policy},{key:"reason",label:"Why",value:r=>r.reason}
        ]}/> : null}
      </>}
    </State>
  </Section>;
}

function FlowCheck({env}: Readonly<{env:Environment}>) {
  const {data,error,loading} = useData<Matches>("/api/governance/flows?environment="+encodeURIComponent(env.localId!));
  return <Section title={"Blocked connectors · "+env.name}>
    <State loading={loading} error={error}>
      {data && <><p>{data.flows} flows · {data.policies} policies · {data.unresolved} unresolved flows or references</p>
        <DataTable label="Blocked connectors" rows={data.matches} rowKey={r=>String(data.matches.indexOf(r))}
          empty="No matches among resolved references." columns={[
            {key:"flow",label:"Flow",value:r=>r.flow},{key:"active",label:"State",value:r=>r.active?"On":"Off"},
            {key:"connector",label:"Connector",value:r=>r.connector},{key:"policy",label:"Policy",value:r=>r.policy}
          ]}/>
        {data.policies ? <WhatIf env={env} inUse={data.inUse ?? []}/> : <p>No data policy covers this environment, so a policy change can't stop its flows. Add it to a policy first.</p>}</>}
    </State>
  </Section>;
}

/** Tenant inventory, policy scopes and connector exceptions. */
export function Governance({client,me}: Readonly<PageProps>) {
  const {data,loading,error,again} = useData<Report>(client?"/api/governance/report":null);
  const [missing,filter] = useState(false);
  const [selected,select] = useState("");
  const review = useReview();
  const file = useAction();
  if (!client) return <NeedClient me={me}/>;
  const envs = data?.environments ?? [];
  const current = envs.find(e=>e.localId===selected);
  function add(e:Environment) {
    const production = !/^(sandbox|developer|trial|teams)$/i.test(e.type);
    review.open({title:"Add "+e.name,action:"Add environment",
      detail:"Track "+e.url+" as "+(production?"production":"non-production")+" for this client. This saves a console record only.",
      submit:async ()=>{
        await api("/api/admin/environments",{method:"POST",body:{kind:"dataverse",name:e.name,address:e.url,production,
          id:e.id.toLowerCase().replace(/[^a-z0-9-]/g,"-").slice(0,60)}});
        again();
      }});
  }
  return <section><Head title="Environments & DLP" crumb="Tenant" lede="Find environments outside the console and check which data loss prevention policies apply."/>
    {review.dialog}
    <div className="row-form"><Button onClick={()=>{select("");again();}}>Refresh</Button>
      <Button disabled={!data || file.busy} onClick={()=>file.run(()=>download("/api/governance/workbook","governance.xlsx"),"Downloaded.")}>Export to Excel</Button>{file.note}</div>
    <State loading={loading} error={error}>
      {data && <>
        {[data.environmentsError,data.policiesError].map((e,i)=>e && <p role="alert" key={i}>{e}</p>)}
        <div className="tiles cards">{[["Environments",data.environmentsError?"—":envs.length],["Outside console",data.environmentsError?"—":envs.filter(e=>!e.inConsole).length],
          ["Policies",data.policiesError?"—":data.policies.length],["Findings",data.environmentsError?"—":data.findings.length]].map(([name,n])=>
          <div className="tile" key={name}><div className="tile-label">{name}</div><div className="tile-value">{n}</div></div>)}</div>
        {!data.environmentsError && <Section title="Tenant environments">
          <DataTable label="Tenant environments" rows={envs.filter(e=>!missing || !e.inConsole)} rowKey={e=>e.id} viewOwner={me}
            toolbar={<Checkbox label="Outside console only" checked={missing} onChange={(_,d)=>filter(!!d.checked)}/>} columns={[
              {key:"name",label:"Environment",value:e=>e.name,render:e=><>{e.name}<div className="small muted">{e.url}</div></>},
              {key:"type",label:"Type",value:e=>e.type},{key:"region",label:"Region",value:e=>e.region},
              {key:"console",label:"Console",value:e=>e.inConsole?"Tracked":"Outside",render:e=>{
                if (e.inConsole) {
                  if (data.policiesError) return "Tracked";
                  return <Button size="small" onClick={()=>select(e.localId!)}>Check flows</Button>;
                }
                if (!e.url) return "No Dataverse";
                if (data.canAdd) return <Button size="small" onClick={()=>add(e)}>Add environment</Button>;
                return "Outside";
              }},
              {key:"policies",label:"Policies",value:e=>data.policiesError?"Unavailable":e.policies.join(", ") || "None"},
              {key:"owner",label:"Owner",value:e=>e.owner ?? "Unknown"},{key:"used",label:"Last used",value:e=>e.lastUsed?.slice(0,10) ?? "Unknown"},
              {key:"by",label:"Created by",value:e=>e.createdBy},{key:"state",label:"State",value:e=>e.state},
              {key:"managed",label:"Managed",value:e=>e.managed?"Yes":"No"},{key:"group",label:"Security group",value:e=>e.securityGroup?"Yes":"No"},
              {key:"expiry",label:"Trial ends",value:e=>e.expiresAt?.slice(0,10)}
            ]}/>
        </Section>}
        {current && <FlowCheck key={client+selected} env={current}/>}
        {!data.policiesError && <Section title="Data policies">
          <DataTable label="Data policies" rows={data.policies} rowKey={p=>p.id} columns={[
            {key:"name",label:"Policy",value:p=>p.name},{key:"scope",label:"Scope",value:p=>[p.scope,...p.environments.map(id=>envs.find(e=>e.id===id)?.name ?? id)].join(" ")},
            {key:"default",label:"New connectors",value:p=>p.defaultGroup},
            ...["blocked","business","nonBusiness"].map((key,i)=>({key,label:["Blocked","Business","Non-business"][i]!,value:(p:Policy)=>p.connectors[key]!.map(c=>c.name).join(", ")}))
          ]}/>
        </Section>}
        {!data.environmentsError && <Section title="Findings"><DataTable label="Governance findings" rows={data.findings} rowKey={f=>String(data.findings.indexOf(f))} columns={[
          {key:"rating",label:"Rating",value:f=>f.rag},{key:"finding",label:"Finding",value:f=>f.title},
          {key:"envs",label:"Environments",value:f=>f.environments.join(", ")},{key:"action",label:"Recommendation",value:f=>f.recommendation}
        ]}/></Section>}
      </>}
    </State>
  </section>;
}
