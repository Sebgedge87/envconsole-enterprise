import { Button } from "@fluentui/react-components";
import { useState } from "react";
import { download } from "./api.js";
import { ReadingChart } from "./charts.js";
import { Choice } from "./choice.js";
import { DataTable, Section } from "./kit.js";
import { State, useAction, useData } from "./pages.js";

type Person = {name:string;guest:boolean;email?:string};
type Library = {name:string;id:string;listId?:string;size?:number;files:number;uniqueMore?:boolean;
  folders:Folder[];unique:{id:number;path:string}[]};
type Check = {id:string;rag:string;title:string;summary:string;criteria:string;recommendation?:string;effort?:string};
type Report = {history:{at:string;v:number}[];site:{name:string};storage?:string;limit?:string;daysLeft?:number;perMonthMb?:number;sharing:string;
  settings:{shareByLink?:boolean;shareByEmail?:boolean;readOnly?:boolean;label?:string};
  checked:number;more?:boolean;errors:string[];owners:Person[];guests:{name:string;where:string}[];
  groups:{role:string;people:Person[]}[];links:{library:string;path:string;scope:string;roles:string;expires?:string}[];
  score?:{value:number|null;label:string};checks:Check[];tenantChecks:Check[];libraries:Library[]};
const yes = (v?:boolean)=>v===undefined?"Unknown":v?"Yes":"No";

function ItemRoles({path}:{path:string}) {
  const [open,set] = useState(false);
  const {data,loading,error} = useData<{person:Person;roles:string[]}[]>(open?path:null);
  return <details onToggle={e=>set(e.currentTarget.open)}><summary>View access</summary>
    <State loading={loading} error={error} empty={!data?.length && "No assignments returned."}>
      {data?.map((x,i)=><p key={i}>{x.person.name} · {x.roles.join(", ")}</p>)}
    </State>
  </details>;
}

function Access({r,query}:{r:Report;query:string}) {
  const people = r.groups.flatMap(g=>g.people.map(p=>({...p,role:g.role})));
  const unique = r.libraries.flatMap(l=>l.unique.map(u=>({...u,list:l.listId,library:l.name})));
  return <>
    <p>Tenant sharing · {r.sharing}. Site sharing by link · {yes(r.settings.shareByLink)}. By email · {yes(r.settings.shareByEmail)}.</p>
    <p>Checked {r.checked} items for sharing links. {r.more && "More items remain outside the sample."}</p>
    <Section title="Sharing links">
      <DataTable label="Sharing links" rows={r.links} rowKey={x=>String(r.links.indexOf(x))} columns={[
        {key:"scope",label:"Scope",value:x=>x.scope},{key:"library",label:"Library",value:x=>x.library},
        {key:"path",label:"Path",value:x=>x.path},{key:"roles",label:"Roles",value:x=>x.roles},{key:"expires",label:"Expires",value:x=>x.expires}
      ]}/>
    </Section>
    <Section title="Guests"><DataTable label="Guests" rows={r.guests} rowKey={x=>String(r.guests.indexOf(x))} columns={[
      {key:"name",label:"Guest",value:x=>x.name},{key:"where",label:"Access through",value:x=>x.where}
    ]}/></Section>
    <Section title="Site groups"><DataTable label="Site groups" rows={people} rowKey={x=>String(people.indexOf(x))} columns={[
      {key:"role",label:"Role",value:x=>x.role},{key:"name",label:"Member",value:x=>x.name},
      {key:"email",label:"Email",value:x=>x.email},{key:"guest",label:"Guest",value:x=>yes(x.guest)}
    ]}/></Section>
    <Section title="Items with their own permissions">
      {r.libraries.some(l=>l.uniqueMore) && <p>The item scan reached its limit.</p>}
      <DataTable label="Unique permissions" rows={unique} rowKey={x=>x.library+x.id} columns={[
        {key:"library",label:"Library",value:x=>x.library},{key:"item",label:"Path",value:x=>x.path},
        {key:"access",label:"Access",value:x=>x.id,render:x=>x.list && <ItemRoles path={"/api/sharepoint/access?"+query+"&list="+encodeURIComponent(x.list)+"&item="+x.id}/>}
      ]}/>
    </Section>
  </>;
}

type Folder={id:string;name:string;size:number;items:number};
type Location={drive:string;library:string;path:Folder[]};

function FolderBrowser({libraries,query}:{libraries:Library[];query:string}) {
  const [location,go]=useState<Location>();
  const here=location?.path.at(-1);
  const {data,loading,error}=useData<{folders:Folder[];files:number;filesSize:number}>(location && here?
    "/api/sharepoint/folders?"+query+"&drive="+encodeURIComponent(location.drive)+"&item="+encodeURIComponent(here.id):null);
  const rows=location?(data?.folders??[]).map(f=>({...f,drive:location.drive,library:location.library})):
    libraries.flatMap(l=>l.folders.map(f=>({...f,drive:l.id,library:l.name})));
  return <>
    <h3>{location?location.library:"Top-level folders"}</h3>
    {location && <nav aria-label="Folder path" className="row-form">
      <Button onClick={()=>go(undefined)}>All libraries</Button>
      {location.path.map((f,i)=><Button key={f.id} disabled={i===location.path.length-1}
        onClick={()=>go({...location,path:location.path.slice(0,i+1)})}>{f.name}</Button>)}
    </nav>}
    <State loading={!!location && loading} error={location?error:""}>
      {location && data && <p>{data.files} direct files · {data.filesSize.toLocaleString()} bytes</p>}
      <DataTable label="Folders" rows={rows} rowKey={f=>f.drive+":"+f.id} columns={[
        {key:"library",label:"Library",value:f=>f.library},
        {key:"name",label:"Folder",value:f=>f.name,render:f=><Button appearance="transparent" onClick={()=>go({
          drive:f.drive,library:f.library,path:[...(location?.path??[]),f]})}>{f.name}</Button>},
        {key:"size",label:"Size (bytes)",value:f=>f.size,numeric:true},{key:"items",label:"Items",value:f=>f.items,numeric:true}
      ]}/>
    </State>
  </>;
}

/** Selected site review. Sharing samples and missing permissions are visible with results. */
export function SiteReview({id}:{id:string}) {
  const query = "site="+encodeURIComponent(id);
  const {data:r,loading,error,again} = useData<Report>("/api/sharepoint/report?"+query);
  const [view,choose] = useState("Storage");
  const action = useAction();

  const readings = r?[...r.checks,...r.tenantChecks]:[];
  return <Section title={r?.site.name ?? "Site review"} actions={<Button disabled={loading} onClick={again}>Refresh review</Button>}>
    <State loading={loading} error={error}>{r && <>
      <div className="row-form">
        <Choice label="Site review" value={view} onChange={choose} options={["Storage","Access and sharing","Health"].map(value=>({value,label:value}))}/>
        <Button disabled={action.busy} onClick={()=>action.run(()=>download("/api/sharepoint/workbook?"+query,"sharepoint.xlsx"),"Downloaded.")}>Export to Excel</Button>
        <Button disabled={action.busy} onClick={()=>action.run(()=>download("/api/sharepoint/client?"+query,"review.docx"),"Downloaded.")}>Client Word summary</Button>
      </div>{action.note}
      {r.errors.map((e,i)=><p key={i} role="alert">{e}</p>)}
      {view==="Storage"?<>
        <p>Owners · {r.owners.map(p=>p.name).join(", ") || "None returned"}</p>
        <p>Used · {r.storage ?? "Unknown"} · Limit · {r.limit ?? "Unknown"}</p>
        <p>{r.perMonthMb===undefined?"Growth needs at least two readings a week apart.":r.perMonthMb.toFixed(1)+" MB per 30 days."}
          {r.daysLeft!==undefined && " Estimated time to capacity · "+r.daysLeft+" days."}</p>
        <DataTable label="Document libraries" rows={r.libraries} rowKey={l=>l.id} columns={[
          {key:"library",label:"Library",value:l=>l.name},{key:"size",label:"Size (bytes)",value:l=>l.size,numeric:true},
          {key:"files",label:"Root files",value:l=>l.files,numeric:true}
        ]}/>
        <FolderBrowser libraries={r.libraries} query={query}/>
      </>:view==="Access and sharing"?<Access r={r} query={query}/>:<>
        <h3>Site score · {r.score?.value==null?"Unavailable":r.score.value+" / 100 · "+r.score.label}</h3>
        {r.history.length>1 && <ReadingChart label="Site health score" points={r.history} format={n=>n+" / 100"}/>}
        <p>Tenant findings provide context and are excluded from the site score.</p>
        <DataTable label="SharePoint health" rows={readings} rowKey={f=>f.id} columns={[
          {key:"rag",label:"Rating",value:f=>f.rag},{key:"title",label:"Check",value:f=>f.title},
          {key:"summary",label:"Summary",value:f=>f.summary,render:f=><details><summary>{f.summary}</summary>{f.criteria}</details>},
          {key:"effort",label:"Effort",value:f=>f.effort},{key:"fix",label:"Recommendation",value:f=>f.recommendation}
        ]}/>
      </>}
    </>}</State>
  </Section>;
}
