import { createHash,randomUUID } from "node:crypto";
import { writeAudit } from "../audit/audit.js";
import { HttpError,type RouteCall } from "../http/server.js";
import { can } from "../identity/permissions.js";

export interface Observation {key:string;category:string;subject:string;value:string}
interface Capture {at:string;count:number;parts:number;digest:string}
const hash=(s:string)=>createHash("sha256").update(s).digest("hex");

/** Write the index last. An interrupted or truncated capture cannot become a comparison baseline. */
export async function comparison(c:RouteCall,area:"bc"|"sharepoint",target:string,capture?:()=>Promise<Observation[]>){
  const client=c.ctx.clientId;
  if(!client)throw new HttpError(400,"Choose a client.");
  const tenant=(await c.systems()).tenantId();
  const root="client/"+client+"/"+area+"-captures/"+hash(JSON.stringify([tenant,target.toLowerCase()]));
  const permission=area+".run";
  if(capture){
    if(!can(c.ctx,c.access,permission))throw new HttpError(403,"Capture permission required.");
    let rows:Observation[];
    try{rows=await capture();}
    catch(e){if(e instanceof HttpError) {throw e; }throw new HttpError(422,"Incomplete read. No snapshot saved. Check access to all required sources.");}
    if(new Set(rows.map(r=>r.key)).size!==rows.length || rows.some(r=>!r.key||!r.subject||!r.value))
      throw new HttpError(422,"Incomplete or ambiguous data. No snapshot saved.");
    const at=new Date().toISOString(),id=Date.now()+"-"+randomUUID();
    const meta:Capture={at,count:rows.length,parts:Math.ceil(rows.length/100),digest:hash(JSON.stringify(rows))};
    for(let i=0;i<meta.parts;i++)await c.store.putRecord(root+"/"+id,String(i),rows.slice(i*100,i*100+100));
    await c.store.putRecord(root,id,meta);
    await writeAudit(c.store,c.ctx,{what:area+".snapshot",clientId:client,environment:target,result:"ok",detail:{id,count:rows.length}});
    return {id,at,count:rows.length};
  }
  const list=(await c.store.listRecords<Capture>(root,10000)).map(({id,data})=>({id,at:data.at,count:data.count})).reverse();
  const from=c.query.get("from"),to=c.query.get("to");
  const base={list,canCapture:can(c.ctx,c.access,permission)};
  if(!from&&!to)return base;
  if(!from||!to||from>=to||![from,to].every(id=>list.some(x=>x.id===id)))throw new HttpError(400,"Choose two saved snapshots in chronological order.");
  const load=async(id:string)=>{
    const meta=(await c.store.getRecord<Capture>(root,id))!;
    const rows:Observation[]=[];
    for(let i=0;i<meta.parts;i++)rows.push(...(await c.store.getRecord<Observation[]>(root+"/"+id,String(i))??[]));
    if(rows.length!==meta.count || hash(JSON.stringify(rows))!==meta.digest)throw new HttpError(409,"Snapshot incomplete. Comparison stopped.");
    return new Map(rows.map(r=>[r.key,r]));
  };
  const [old,current]=await Promise.all([load(from),load(to)]);
  if(area==="bc" && old.has("platform")!==current.has("platform"))throw new HttpError(409,"Platform version coverage differs. Choose comparable snapshots.");
  const changes=[];
  for(const key of new Set([...old.keys(),...current.keys()])){
    const before=old.get(key),after=current.get(key);
    if(before?.value===after?.value)continue;
    const {category,subject}=after??before!;
    const changeValue = () => {
      if (!before) return "Added";
      if (!after) return "Removed";
      return "Changed";
    };
    changes.push({category,subject,before:before?.value,after:after?.value,change:changeValue()});
  }
  return {...base,changes};
}
