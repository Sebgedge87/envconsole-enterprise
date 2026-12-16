import { randomUUID } from "node:crypto";
import { DATAVERSE_HOSTS, DATAVERSE, dataverseReader } from "../../../connectors/dataverse/index.js";
import { POWER_AUTOMATE, adminReader } from "../../../connectors/power-automate/index.js";
import { parseCsv } from "../../../legacy/src/core/checklist.js";
import { HttpError, type RouteCall } from "../../../platform/http/server.js";
import { powerPlatformId, tableCounts } from "./counts.js";
import { capacityFile } from "./tenantFiles.js";

interface Meter {capacityType?:string;capacityUnit?:string;actualConsumption?:number;ratedConsumption?:number;updatedOn?:string}
interface Resource {name:string;properties?:{displayName?:string;environmentSku?:string;linkedEnvironmentMetadata?:{instanceUrl?:string};capacity?:Meter[]}}
interface Space {database:number|null;file:number|null;log:number|null}
interface Summary extends Space {id:string;name:string;kind:string;updated:string;records:number|null;coverage:string;total:number|null}
interface Detail extends Space {id:string;environment:string;table:string;name:string;records:number|null;measured:string}
export interface Snapshot {at:string;client:string;tenant:string;warnings:string[];environments:Summary[];tables:Detail[];totals:Space & {records:number|null;total:number|null}}
const blank=():Space=>({database:null,file:null,log:null});
const kinds=["database","file","log"] as const;
function sum(values:(number|null)[]) {
  const known=values.filter((n):n is number=>n!==null);
  return known.length?known.reduce((a,b)=>a+b,0):null;
}
function storage(meters:Meter[]) {
  const sizes=blank();
  let updated="";
  for(const m of meters){
    const kind=kinds.find(k=>k===m.capacityType?.toLowerCase());
    const n=m.actualConsumption??m.ratedConsumption;
    const scale=new Map([["mb",1],["gb",1024],["kb",1/1024],["tb",1024*1024],["bytes",1/1048576]]).get((m.capacityUnit??"MB").toLowerCase());
    if (!kind || !scale || typeof n!=="number" || !Number.isFinite(n) || n<0) continue;
    sizes[kind]=n*scale;
    if(m.updatedOn && m.updatedOn>updated) updated=m.updatedOn;
  }
  return {...sizes,updated,total:sum(Object.values(sizes))};
}
const validId=(id:string)=>/^[a-z0-9-]{1,80}$/i.test(id);
const host=(url?:string)=>url && URL.canParse(url)?new URL(url).hostname:"";
interface Progress {detail:string;done?:number;total?:number}
const running=new Map<string,Progress>();
async function collect(c:RouteCall,clientId:string,progress:Progress):Promise<Snapshot> {
  const hub=await c.systems();
  const admin=adminReader(hub.use(POWER_AUTOMATE));
  const warnings:string[]=[];
  const resources=new Map<string,Resource>();
  try {
    const inventory=await admin.all<Resource>("environments?api-version=2021-04-01&$expand=properties.capacity",100000);
    for(const r of inventory) if(r.name && validId(r.name)) resources.set(r.name.toLowerCase(),r);
  } catch { warnings.push("Tenant discovery failed. Check the Power Platform administrator role."); }
  if(!resources.size) warnings.push("Only environments registered in this client could be checked.");
  const registered=new Map<string,string>();
  for(const e of (await c.directory.environments(clientId)).filter(e=>e.kind==="dataverse")){
    const match=[...resources.values()].find(r=>host(r.properties?.linkedEnvironmentMetadata?.instanceUrl)===host(e.address));
    const pp=match?.name??await powerPlatformId(dataverseReader(e.address,hub.use(DATAVERSE))).catch(()=>undefined);
    const key=pp?.toLowerCase()??"local:"+e.id;
    if(registered.has(key)){warnings.push(e.name+" shares a Power Platform ID with another entry and is counted once.");continue;}
    registered.set(key,e.address);
    if(!resources.has(key))resources.set(key,{name:pp??key,properties:{displayName:e.name}});
    if(!pp)warnings.push(e.name+" could not be matched to a Power Platform ID.");
  }
  const environments:Summary[]=[],tables:Detail[]=[];
  // For newly discovered Dataverse endpoints verify both the connector host and Power Platform ID.
  for(const [key,r] of resources){
    const id=r.name,name=r.properties?.displayName||id;
    Object.assign(progress,{done:environments.length,total:resources.size,detail:name});
    let meters=r.properties?.capacity;
    if(!meters?.length && validId(id)){
      const detail=await admin.get<Resource>("environments/"+encodeURIComponent(id)+"?api-version=2021-04-01&$expand=properties.capacity").catch(()=>undefined);
      meters=detail?.properties?.capacity;
    }
    const space=storage(meters??[]);
    const notes:string[]=[];
    if(kinds.some(k=>space[k]===null))notes.push("Storage incomplete");
    let address=registered.get(key);
    const url=r.properties?.linkedEnvironmentMetadata?.instanceUrl;
    if(!address && url && URL.canParse(url)){
      const u=new URL(url);
      if(u.protocol==="https:" && !u.port && !u.username && !u.password && DATAVERSE_HOSTS.some(re=>re.test(u.hostname))) {
        const found=await powerPlatformId(dataverseReader(u.origin,hub.use(DATAVERSE))).catch(()=>undefined);
        if(found?.toLowerCase()===key)address=u.origin;
      }
    }
    const counts=address?await tableCounts(dataverseReader(address,hub.use(DATAVERSE))).catch(()=>[]):[];
    if(!address)notes.push("Dataverse endpoint unavailable or unverified");
    else if(!counts.length)notes.push("Table counts unavailable");
    else if(counts.some(t=>t.records===null))notes.push("Record counts incomplete");
    if(counts.length>=100000)notes.push("Table limit reached");
    for(const t of counts)tables.push({...t,id,environment:name,...blank(),measured:""});
    environments.push({...space,id,name,kind:r.properties?.environmentSku??"",records:sum(counts.map(t=>t.records)),coverage:notes.join(" · ")||"Read"});
  }
  if(environments.some(e=>e.coverage!=="Read"))warnings.push("Totals include only reported values. Missing readings are unknown.");
  if(!environments.length)throw new HttpError(422,"No environments could be read. Check tenant access and client setup.");
  const total=(k:keyof Space|"records"|"total")=>sum(environments.map(e=>e[k]));
  return {at:new Date().toISOString(),client:(await c.directory.client(clientId))!.name,tenant:hub.tenantId()??"",warnings,environments,tables,
    totals:{database:total("database"),file:total("file"),log:total("log"),records:total("records"),total:total("total")}};
}

// A record count cannot be converted to bytes. Join measured sizes by immutable environment ID.
export function withSizes(data:Snapshot,csv:string):Snapshot {
  const [header,...rows]=parseCsv(csv);
  if(header?.map(c=>c.trim().toLowerCase()).join(",")!=="environmentid,table,databasemb,filemb,logmb,measuredon" || !rows.length)
    throw new HttpError(400,"Use the CSV template with at least one measured table.");
  const tables=data.tables.map(t=>({...t,...blank(),measured:""}));
  const index=new Map(tables.map(t=>[t.id.toLowerCase()+"/"+t.table,t]));
  const envs=new Map(data.environments.map(e=>[e.id.toLowerCase(),e]));
  let added=0;
  for(const [i,row] of rows.entries()){
    const [id="",table="",db="",file="",log="",date=""]=row.map(v=>v.trim());
    const e=envs.get(id.toLowerCase());
    const fail=()=>new HttpError(400,"Check the environment ID, logical table name, sizes and ISO date on CSV row "+(i+2)+". Each table can appear once per environment.");
    if(!db && !file && !log)continue;
    if(row.length!==6 || !e || !/^[a-z0-9_]{1,128}$/i.test(table) || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
       !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0,10)!==date)throw fail();
    const key=id.toLowerCase()+"/"+table.toLowerCase();
    const t=index.get(key)??{id:e.id,environment:e.name,table:table.toLowerCase(),name:table,records:null,...blank(),measured:""};
    if(t.measured)throw fail();
    const parse=(s:string)=>{
      if(!s)return null;
      if(!/^\d+(\.\d+)?$/.test(s)||!Number.isSafeInteger(Math.trunc(Number(s))))throw fail();
      return Number(s);
    };
    Object.assign(t,{database:parse(db),file:parse(file),log:parse(log),measured:date});
    if(!index.has(key)){tables.push(t);index.set(key,t);}
    added++;
  }
  if(!added)throw new HttpError(400,"Enter at least one table size in MB.");
  return {...data,tables};
}

// Short-lived export copies keep all three downloads consistent without collecting the tenant again.
const copies=new Map<string,{scope:string;until:number;data:Snapshot}>();
export async function tenantCapacity(c:RouteCall) {
  const client=c.ctx.clientId;
  if(!client)throw new HttpError(400,"Choose a client.");
  const scope=JSON.stringify([c.ctx.orgId,client,c.ctx.principal.id]);
  const token=c.query.get("snapshot");
  const format=c.query.get("format");
  const now=Date.now();
  for(const [id,copy] of copies)if(copy.until<=now)copies.delete(id);
  const saved=token?copies.get(token):undefined;
  if(token && saved?.scope!==scope)throw new HttpError(404,"Refresh the tenant report before downloading.");
  const request=c.query.get("request");
  const key=JSON.stringify([scope,request]);
  if(c.query.has("progress"))return {progress:running.get(key)??null};
  let data=saved?.data;
  if(!data){
    const progress={detail:"Discovering environments"};
    if(request){
      if(running.has(key))throw new HttpError(409,"This collection is already running.");
      running.set(key,progress);
    }
    try{data=await collect(c,client,progress);}
    finally{if(request)running.delete(key);}
  }
  const csv=(c.body as {csv?:unknown}|undefined)?.csv;
  if(csv!==undefined){
    if(typeof csv!=="string")throw new HttpError(400,"Choose a CSV file.");
    data=withSizes(data,csv);
  }
  if(format)return capacityFile(data,format);
  const snapshot=randomUUID();
  while(copies.size>=12)copies.delete(copies.keys().next().value!);
  copies.set(snapshot,{scope,until:Date.now()+900000,data});
  return {...data,snapshot};
}
