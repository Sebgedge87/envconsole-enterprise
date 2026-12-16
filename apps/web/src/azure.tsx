import { Button } from "@fluentui/react-components";
import { useState } from "react";
import { Choice } from "./choice.js";
import { DataTable, Section } from "./kit.js";
import { download } from "./api.js";
import { Head, State, useAction, useData } from "./pages.js";

type Expiry = {errors:string[];items:{key:string;status:string;owner?:string;name:string;kind:string;date?:string;days?:number}[]};
type AzureReport = {errors:string[];counts:Record<string,number>;findings:{rag:string;resource:string;kind:string;where:string;title:string;recommendation:string}[]};

function Review({id,health}:{id:string;health:boolean}) {
  const action=useAction();
  const {data,loading,error,again} = useData<AzureReport|Expiry>("/api/azure/"+(health?"health":"expiry")+"?env="+encodeURIComponent(id));
  return <Section title={health?"Resource inventory":"Key Vault expiry"} actions={<Button onClick={again}>Refresh</Button>}>
    {health && <Button disabled={action.busy} onClick={()=>action.run(()=>download("/api/azure/client?env="+encodeURIComponent(id),"azure-review.docx"),"Downloaded.")}>Client Word summary</Button>}
    {action.note}
    <State loading={loading} error={error}>
      {!!data?.errors.length && <div role="alert">Some checks were unavailable. Results are incomplete.
        <ul>{data.errors.map((e,i)=><li key={i}>{e}</li>)}</ul></div>}
      {data && ("counts" in data ? <>
        <DataTable label="Resource counts" rows={Object.entries(data.counts)} rowKey={x=>x[0]} columns={[
          {key:"kind",label:"Resource type",value:x=>x[0]},{key:"count",label:"Returned",value:x=>x[1]}
        ]}/>
        <h3>Health findings</h3>
        <DataTable label="Health findings" rows={data.findings} rowKey={x=>String(data.findings.indexOf(x))} columns={[
          {key:"rating",label:"Rating",value:x=>x.rag},{key:"resource",label:"Resource",value:x=>x.resource},
          {key:"kind",label:"Type",value:x=>x.kind},{key:"where",label:"Location",value:x=>x.where},
          {key:"finding",label:"Finding",value:x=>x.title},{key:"action",label:"Recommendation",value:x=>x.recommendation}
        ]}/>
      </> : <DataTable label="Vault items" rows={data.items} rowKey={x=>x.key} columns={[
        {key:"status",label:"Status",value:x=>x.status},{key:"owner",label:"Vault",value:x=>x.owner??""},
        {key:"name",label:"Item",value:x=>x.name},{key:"kind",label:"Type",value:x=>x.kind},
        {key:"date",label:"Expires",value:x=>x.date?.slice(0,10)??"No expiry"},{key:"days",label:"Days left",value:x=>x.days??""}
      ]}/>)}
    </State>
  </Section>;
}

export function Azure() {
  const {data,loading,error} = useData<{id:string;name:string;kind:string}[]>("/api/admin/environments");
  const [selected,select] = useState("");
  const [view,choose] = useState("Health");
  const subs = data?.filter(x=>x.kind==="azure")??[];
  const id = subs.find(x=>x.id===selected)?.id??subs[0]?.id;
  return <>
    <Head crumb="Azure" title="Health and expiry" lede="Review one subscription at a time. Key Vault checks read names and expiry dates only."/>
    <State loading={loading} error={error} empty={!id && "Add an Azure subscription ID under the client’s environments to begin."}>
      {id && <>
        <Choice label="Subscription" value={id} onChange={select} options={subs.map(x=>({value:x.id,label:x.name}))}/>
        <Choice label="Review" value={view} onChange={choose} options={["Health","Key Vault"].map(value=>({value,label:value}))}/>
        <Review key={id+":"+view} id={id} health={view==="Health"}/>
      </>}
    </State>
  </>;
}
