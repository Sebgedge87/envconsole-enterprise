import { Button, Checkbox } from "@fluentui/react-components";
import { useState } from "react";
import { download } from "./api.js";
import { Choice } from "./choice.js";
import { EnvMatrix, Section, type MatrixEnv } from "./kit.js";
import { Head, NeedClient, State, useAction, useData, type PageProps } from "./pages.js";

type Environment = MatrixEnv & { error?:string };
type Publisher = { uniqueName:string; friendlyName:string; prefix:string };
type Solution = { friendlyName:string; uniqueName:string; publisher:Publisher; differs:boolean; isMicrosoft:boolean;
  versions:Record<string,{version:string; isManaged:boolean; modified?:string; installedOn?:string}|null> };
interface Inventory {
  envs: Environment[];
  rows: Solution[];
  publishers: { publisher:Publisher; count:number; isMicrosoft:boolean }[];
}

/** Shared refresh and full workbook actions, independent of on-screen filters. */
export function ReportActions({ path, refresh }: { path:string; refresh:()=>void }) {
  const action = useAction();
  return <div className="row-form"><Button onClick={refresh}>Refresh</Button>
    <Button disabled={action.busy} onClick={() => action.run(() => download("/api/" + path, "report.xlsx"),"Downloaded.")}>Export all to Excel</Button>{action.note}</div>;
}

function Stats({ values }: { values:[string,number][] }) {
  return <div className="tiles cards">{values.map(([label,n]) => <div className="tile" key={label}>
    <div className="tile-label">{label}</div><div className="tile-value">{n.toLocaleString("en-GB")}</div>
  </div>)}</div>;
}

/** Compare installed versions and deployment types across the selected client. */
export function Solutions({client,me}:PageProps) {
  const {data,loading,error,again} = useData<Inventory>(client ? "/api/solutions/list" : null);
  const [ms,include] = useState(false);
  const [diff,only] = useState(false);
  const [publisher,pick] = useState("");
  if (!client) return <NeedClient me={me}/>;
  const rows = (data?.rows ?? []).filter(r => publisher ? r.publisher.uniqueName === publisher : ms || !r.isMicrosoft);
  const differs = (r:Solution) => r.differs || new Set(Object.values(r.versions).map(s => s?.isManaged)).size > 1;
  return <section>
    <Head crumb="Dataverse & Power Platform" title="Solutions" lede="Compare versions, installation dates and managed status across environments."/>
    <ReportActions path="solutions/workbook" refresh={again}/>
    <State loading={loading} error={error} empty={!data?.envs.length && "No Dataverse environments."}>
      {data?.envs.filter(e => e.error).map(e => <p role="alert" key={e.id}>{e.name} · {e.error}</p>)}
      <Stats values={[["Solutions",rows.length],["Differences",rows.filter(differs).length],["Publishers",new Set(rows.map(r=>r.publisher.uniqueName)).size]]}/>
      <Section title="Installed solutions" sub="An unavailable environment is excluded from comparisons. Choosing a publisher includes its Microsoft solutions.">
        <Choice list label="Publisher" value={publisher} onChange={pick} options={[{value:"",label:"All publishers"},
          ...(data?.publishers ?? []).filter(p=>p.publisher.uniqueName).map(p=>({value:p.publisher.uniqueName,label:(p.publisher.friendlyName || p.publisher.uniqueName) + " ("+p.count+")"}))]}/>
        <EnvMatrix label="Installed solutions" rows={diff ? rows.filter(differs) : rows} envs={data?.envs ?? []} rowKey={r=>r.uniqueName}
          toolbar={<><Checkbox label="Include Microsoft" checked={ms} disabled={!!publisher} onChange={(_,d)=>include(!!d.checked)}/>
            <Checkbox label="Only differences" checked={diff} onChange={(_,d)=>only(!!d.checked)}/></>}
          columns={[{key:"name",label:"Solution",value:r=>r.friendlyName},{key:"id",label:"Unique name",mono:true,value:r=>r.uniqueName},
            {key:"publisher",label:"Publisher",value:r=>r.publisher.friendlyName || r.publisher.uniqueName}]}
          differs={differs} cell={(r,e)=>{
            const s = r.versions[e.id];
            if (!s) return s === null ? "Not installed" : "Unavailable";
            return <><strong>{s.version}</strong><div>{s.isManaged?"Managed":"Unmanaged"}</div>
              {s.modified && <div className="small">Modified {s.modified.slice(0,10)}</div>}
              {s.installedOn && <div className="small">Installed {s.installedOn.slice(0,10)}</div>}</>;
          }}/>
      </Section>
    </State>
  </section>;
}

interface AppsReport extends Environment {
  data?: {
    products:{name:string;version:string;solution:string;installedOn?:string}[];
    apps:{name:string;uniqueName:string;managed:boolean;publishedOn?:string}[];
    features:{label:string;key:string;group:string;description?:string;value:boolean|string|number|null}[];
    errors:string[];
  };
}
type Item = {key:string;label:string;group:string;description?:string;values:Map<string,string>};

/** Align products, model-driven apps and organisation settings by their original stable keys. */
export function AppsFeatures({me,client}:PageProps) {
  const {data,loading,error,again} = useData<AppsReport[]>(client ? "/api/appsfeatures/list" : null);
  const [tab,select] = useState("products");
  const [group,pick] = useState("");
  const [diff,only] = useState(false);
  if (!client) return <NeedClient me={me}/>;
  const reports = data ?? [];
  const items = new Map<string,Item>();
  for (const e of reports) {
    if (!e.data) continue;
    const add = (key:string,label:string,value:string,group="",description="") => {
      const item = items.get(key) ?? {key,label,group,description,values:new Map<string,string>()};
      item.values.set(e.id,value);
      items.set(key,item);
    };
    if (tab === "products") for (const p of e.data.products)
      add(p.name,p.name,[p.version,p.solution,p.installedOn?.slice(0,10)].filter(Boolean).join(" · "));
    if (tab === "apps") for (const a of e.data.apps)
      add(a.uniqueName,a.name,[a.managed?"Managed":"Unmanaged",a.publishedOn?.slice(0,10)].filter(Boolean).join(" · "));
    if (tab === "features") for (const f of e.data.features)
      add(f.key,f.label,f.value === null ? "Not set" : typeof f.value === "boolean" ? f.value?"On":"Off" : String(f.value),f.group,f.description);
  }
  const rows = [...items.values()];
  const groups = [...new Set(rows.map(r=>r.group))].sort();
  const differs = (r:Item) => new Set(reports.filter(e=>e.data && (r.values.has(e.id) || !e.data.errors.length)).map(e=>r.values.get(e.id))).size > 1;
  const tabs = [{value:"products",label:"Products"},{value:"apps",label:"Model-driven apps"},{value:"features",label:"Features"}];
  const title = tabs.find(t=>t.value===tab)!.label;
  return <section>
    <Head crumb="Dataverse & Power Platform" title="Apps & features" lede="Compare recognised products, published apps and organisation settings. Installation alone does not establish usage or licence coverage."/>
    <ReportActions path="appsfeatures/workbook" refresh={again}/>
    <State loading={loading} error={error} empty={!reports.length && "No Dataverse environments."}>
      {reports.map(e=>[e.error,...(e.data?.errors ?? [])].filter(Boolean).map((msg,i)=><p role="alert" key={e.id+i}>{e.name} · {msg}</p>))}
      <Choice label="Inventory" value={tab} options={tabs} onChange={v=>{select(v);pick("");}}/>
      <Section title={title} sub={tab==="products"?"Recognised by the original console’s solution catalogue.":"Compare the values reported in each environment."}>
        {tab==="features" && <Choice list label="Group" value={group} onChange={pick} options={[{value:"",label:"All groups"},...groups.map(g=>({value:g,label:g}))]}/>}
        <EnvMatrix key={tab} label={title} envs={reports} rowKey={r=>r.key} differs={differs}
          rows={rows.filter(r=>(!group || group===r.group) && (!diff || differs(r)))}
          toolbar={<Checkbox label="Only differences" checked={diff} onChange={(_,d)=>only(!!d.checked)}/>}
          columns={[{key:"name",label:title,value:r=>[r.label,r.key,r.description,r.group].join(" "),render:r=><>
            <strong>{r.label}</strong>{r.key!==r.label && <div className="mono small">{r.key}</div>}
            {r.description && <details><summary>{r.group}</summary>{r.description}</details>}</>}]}
          cell={(r,e)=>r.values.get(e.id) ?? (reports.find(x=>x.id===e.id)?.data?.errors.length===0?"Not listed":"Unavailable")}/>
      </Section>
    </State>
  </section>;
}
