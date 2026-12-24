import { Button } from "@fluentui/react-components";
import { useState } from "react";
import { ReadingChart } from "./charts.js";
import { Choice } from "./choice.js";
import { DataTable, Section } from "./kit.js";
import { download } from "./api.js";
import { Head, State, useAction, useData } from "./pages.js";

type Expiry = {errors:string[];items:{key:string;status:string;owner?:string;name:string;kind:string;date?:string;days?:number}[]};
type AzureFindingRow = {rag:string;resource:string;kind:string;where:string;title:string;recommendation:string;usedByDataverse?:boolean};
type AzureReport = {errors:string[];counts:Record<string,number>;findings:AzureFindingRow[];dataverseHosts?:string[];score?:{value:number|null;label:string};history?:{at:string;v:number}[]};
type Inventory = {count:number;resources:{id:string;name:string;type:string;location:string;resourceGroup:string;kind?:string;sku?:string}[]};
type Insights = {components:{name:string;resourceGroup:string;appId:string;exceptions24h?:number;requests24h?:number;failedRequests24h?:number;p95Ms?:number;error?:string}[]};
type View = "Integrations" | "Health" | "Resources" | "Insights" | "Key Vault" | "Every subscription";
type Estate = {subscriptions:string[];count:number;byType:{name:string;count:number}[];bySubscription:{name:string;count:number}[];resources:{id:string;name:string;type:string;location:string;resourceGroup:string;subscription:string;sku?:string}[]};

/** Every resource across the client's subscriptions, from one Resource Graph query. */
function EstateView() {
  const {data,loading,error,again}=useData<Estate>("/api/azure/estate");
  return <Section title="Every subscription" flush sub="One Resource Graph query across all of the client's subscriptions. Reads only." actions={<Button onClick={again}>Refresh</Button>}>
    <State loading={loading} error={error}>
      {data && <>
        <div className="flush-pad"><div className="tiles cards" aria-label="Azure estate">
          <div className="tile"><div className="tile-label">Resources</div><div className="tile-value">{data.count.toLocaleString("en-GB")}</div><div className="tile-sub">in {data.subscriptions.length} subscription{data.subscriptions.length===1?"":"s"}</div></div>
          <div className="tile"><div className="tile-label">Types</div><div className="tile-value">{data.byType.length}</div><div className="tile-sub">{data.byType.slice(0,2).map(t=>t.name.split("/").pop()).join(", ")}</div></div>
        </div></div>
        <DataTable label="Resources by subscription" rows={data.bySubscription} rowKey={r=>r.name} columns={[{key:"name",label:"Subscription",head:true,value:r=>r.name},{key:"count",label:"Resources",numeric:true,value:r=>r.count}]}/>
        <DataTable label="Every Azure resource" rows={data.resources} rowKey={r=>r.id} pageSize={50} columns={[
          {key:"name",label:"Name",head:true,value:r=>r.name},
          {key:"sub",label:"Subscription",value:r=>r.subscription},
          {key:"group",label:"Resource group",value:r=>r.resourceGroup},
          {key:"type",label:"Type",mono:true,value:r=>r.type},
          {key:"location",label:"Location",value:r=>r.location}
        ]}/>
      </>}
    </State>
  </Section>;
}

function Review({id,view,dataverse}: Readonly<{id:string;view:View;dataverse:string}>) {
  const action=useAction();
  const q="env="+encodeURIComponent(id)+(dataverse?"&dataverse="+encodeURIComponent(dataverse):"");
  let endpoint;
  if (view==="Health") endpoint = "health";
  else if (view==="Resources") endpoint = "inventory";
  else if (view==="Insights") endpoint = "insights";
  else endpoint = "expiry";
  const {data,loading,error,again} = useData<AzureReport|Inventory|Insights|Expiry>(`/api/azure/${endpoint}?${q}`);
  let title;
  if (view==="Health") title = "Subscription health";
  else if (view==="Resources") title = "Resource inventory";
  else if (view==="Insights") title = "Application Insights (last 24 hours)";
  else title = "Key Vault expiry";
  return <Section title={title} actions={<>
    {view==="Health" && <>
      <Button disabled={action.busy} onClick={()=>action.run(()=>download("/api/azure/workbook?"+q,"azure-review.xlsx"),"Downloaded.")}>Export to Excel</Button>
      <Button disabled={action.busy} onClick={()=>action.run(()=>download("/api/azure/client?"+q,"azure-review.docx"),"Downloaded.")}>Client Word summary</Button>
    </>}
    <Button onClick={again}>Refresh</Button>
  </>}>
    {action.note}
    <State loading={loading} error={error}>
      {data && "errors" in data && !!data.errors.length && <div role="alert">Some checks were unavailable. Results are incomplete.
        <ul>{data.errors.map((e,i)=><li key={i}>{e}</li>)}</ul></div>}
      {data && (() => {
        if ("counts" in data) return <>
        <h3>Subscription score · {data.score?.value==null?"Unavailable":`${data.score.value} / 100 · ${data.score.label}`}</h3>
        {data.history && data.history.length>1 && <ReadingChart label="Azure health score" points={data.history} format={n=>n+" / 100"}/>}
        {!!data.dataverseHosts?.length && <p className="muted small">Dataverse endpoints matched: {data.dataverseHosts.join(", ")}</p>}
        <DataTable label="Resource counts" rows={Object.entries(data.counts)} rowKey={x=>x[0]} columns={[
          {key:"kind",label:"Resource type",value:x=>x[0]},{key:"count",label:"Returned",numeric:true,value:x=>x[1]}
        ]}/>
        <h3>Health findings</h3>
        <DataTable label="Health findings" rows={data.findings} rowKey={x=>String(data.findings.indexOf(x))} columns={[
          {key:"rating",label:"Rating",value:x=>x.rag},{key:"resource",label:"Resource",head:true,value:x=>x.resource},
          {key:"dv",label:"Dataverse",value:x=>x.usedByDataverse?"Linked":""},
          {key:"kind",label:"Type",value:x=>x.kind},{key:"where",label:"Location",value:x=>x.where},
          {key:"finding",label:"Finding",value:x=>x.title},{key:"action",label:"Recommendation",value:x=>x.recommendation}
        ]}/>
      </>;
        if ("resources" in data) return <DataTable label="Azure resources" rows={data.resources} rowKey={r=>r.id} empty="No resources returned for this subscription." columns={[
          {key:"name",label:"Name",head:true,value:r=>r.name},
          {key:"group",label:"Resource group",value:r=>r.resourceGroup},
          {key:"type",label:"Type",mono:true,value:r=>r.type},
          {key:"location",label:"Location",value:r=>r.location},
          {key:"sku",label:"SKU",value:r=>r.sku??""}
        ]}/>;
        if ("components" in data) return <DataTable label="Application Insights components" rows={data.components} rowKey={r=>r.appId} empty="No Application Insights components found in this subscription." columns={[
          {key:"name",label:"Component",head:true,value:r=>r.name},
          {key:"group",label:"Resource group",value:r=>r.resourceGroup},
          {key:"exc",label:"Exceptions (24h)",numeric:true,value:r=>r.exceptions24h??""},
          {key:"req",label:"Requests (24h)",numeric:true,value:r=>r.requests24h??""},
          {key:"fail",label:"Failed (24h)",numeric:true,value:r=>r.failedRequests24h??""},
          {key:"p95",label:"P95 (ms)",numeric:true,value:r=>r.p95Ms??""},
          {key:"note",label:"Status",value:r=>r.error??"OK"}
        ]}/>;
        return <DataTable label="Vault items" rows={data.items} rowKey={x=>x.key} columns={[
        {key:"status",label:"Status",value:x=>x.status},{key:"owner",label:"Vault",value:x=>x.owner??""},
        {key:"name",label:"Item",head:true,value:x=>x.name},{key:"kind",label:"Type",value:x=>x.kind},
        {key:"date",label:"Expires",value:x=>x.date?.slice(0,10)??"No expiry"},{key:"days",label:"Days left",numeric:true,value:x=>x.days??""}
      ]}/>;
      })()}
    </State>
  </Section>;
}

/** Azure subscription health, resource inventory, Application Insights telemetry, Dataverse link matching and Key Vault expiry metadata. */
export function Azure() {
  const {data,loading,error} = useData<{id:string;name:string;kind:string}[]>("/api/admin/environments");
  const [selected,select] = useState("");
  const [dataverse,pickDv] = useState("");
  const [view,choose] = useState<View>("Health");
  const subs = data?.filter(x=>x.kind==="azure")??[];
  const dvs = data?.filter(x=>x.kind==="dataverse")??[];
  const id = subs.find(x=>x.id===selected)?.id??subs[0]?.id;
  return <>
    <Head crumb="Azure" title="Health and expiry" lede="Review one subscription at a time. Key Vault checks read names and expiry dates only."/>
    <State loading={loading} error={error} empty={!id && "Add an Azure subscription ID under the client’s environments to begin."}>
      {id && <>
        <div className="row-form">
          <Choice label="Subscription" value={id} onChange={select} options={subs.map(x=>({value:x.id,label:x.name}))}/>
          <Choice label="Review" value={view} onChange={(v)=>choose(v as View)} options={["Health","Resources","Insights","Integrations","Key Vault",...(subs.length>1?["Every subscription"]:[])].map(value=>({value,label:value}))}/>
          {view==="Health" && !!dvs.length && <Choice label="Match Dataverse links" value={dataverse} onChange={pickDv} options={[{value:"",label:"None"},...dvs.map(x=>({value:x.id,label:x.name}))]}/>}
        </div>
        {view==="Every subscription" && <EstateView/>}
        {view==="Integrations" && <Integrations key={id} id={id}/>}
        {view!=="Integrations" && view!=="Every subscription" && <Review key={`${id}:${view}:${dataverse}`} id={id} view={view} dataverse={dataverse}/>}
      </>}
    </State>
  </>;
}

interface IntegrationStatus {
  warnings:string[];
  runs:{workflow:string;run:string;status:string;start?:string;end?:string}[];
  functions:{component:string;app:string;operation:string;invocations:number;failures:number}[];
  queues:{name:string;deadLetters:number|null}[];
}
function Integrations({id}: Readonly<{id:string}>){
  const {data,loading,error,again}=useData<IntegrationStatus>("/api/azure/integrations?env="+encodeURIComponent(id));
  const [attention,filter]=useState(false);
  return <Section title="Integration activity" sub="Consumption workflows and function telemetry cover the last 24 hours. Service Bus counts are current."
    actions={<Button disabled={loading} onClick={again}>Refresh</Button>}>
    <State loading={loading} error={error}>
      {data && <>
        {data.warnings.map((w,i)=><p className="banner warn" key={i}>{w}</p>)}
        <Choice label="Integration status" value={attention?"attention":"all"} onChange={v=>filter(v==="attention")}
          options={[{value:"all",label:"All results"},{value:"attention",label:"Needs attention"}]}/>
        <h3>Logic App runs</h3>
        <DataTable rows={data.runs.filter(r=>!attention||!["Succeeded","Skipped","Running"].includes(r.status))} pageSize={25} label="Logic App runs" rowKey={r=>r.workflow+r.run} columns={[
          {key:"workflow",label:"Workflow",head:true,value:r=>r.workflow},
          {key:"status",label:"Outcome",value:r=>r.status},
          {key:"start",label:"Started",value:r=>r.start},
          {key:"end",label:"Finished",value:r=>r.end},
          {key:"run",label:"Run",value:r=>r.run}
        ]}/>
        <h3>Function failures</h3>
        <DataTable rows={data.functions.filter(r=>!attention||r.failures)} pageSize={25} label="Function failures" rowKey={r=>JSON.stringify([r.component,r.app,r.operation])} columns={[
          {key:"app",label:"Function app",head:true,value:r=>r.app},
          {key:"name",label:"Function",value:r=>r.operation},
          {key:"insights",label:"Insights resource",value:r=>r.component},
          {key:"invocations",label:"Invocations",value:r=>r.invocations},
          {key:"failures",label:"Failures",value:r=>r.failures}
        ]}/>
        <h3>Service Bus dead letters</h3>
        <DataTable rows={data.queues.filter(r=>!attention||r.deadLetters!==0)} pageSize={25} label="Service Bus" rowKey={r=>r.name} columns={[
          {key:"queue",label:"Queue or subscription",head:true,value:r=>r.name},
          {key:"dead",label:"Dead letters",value:r=>r.deadLetters??"Unknown"}
        ]}/>
      </>}
    </State>
  </Section>;
}
