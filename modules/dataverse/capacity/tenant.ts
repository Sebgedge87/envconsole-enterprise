import { randomUUID } from "node:crypto";
import { DATAVERSE_HOSTS, DATAVERSE, dataverseReader } from "../../../connectors/dataverse/index.js";
import { POWER_AUTOMATE, adminReader, powerPlatformReader } from "../../../connectors/power-automate/index.js";
import { parseCsv } from "../../../legacy/src/core/checklist.js";
import { HttpError, type RouteCall } from "../../../platform/http/server.js";
import { powerPlatformId, tableCounts } from "./counts.js";
import { buildCapacityRecommendations, readLastSignIn, type AllowanceMeter, type CapacityRecommendation, type SignInActivity, type TenantAllowance } from "./recommendations.js";
import { capacityFile } from "./tenantFiles.js";

interface Meter {capacityType?:string;capacityUnit?:string;actualConsumption?:number;ratedConsumption?:number;updatedOn?:string}
interface Resource {name:string;properties?:{displayName?:string;environmentSku?:string;linkedEnvironmentMetadata?:{instanceUrl?:string};capacity?:Meter[]}}
interface Space {database:number|null;file:number|null;log:number|null}
interface Summary extends Space, SignInActivity {id:string;name:string;kind:string;updated:string;records:number|null;coverage:string;total:number|null}
interface Detail extends Space {id:string;environment:string;table:string;name:string;records:number|null;measured:string}
export interface Snapshot {at:string;client:string;tenant:string;warnings:string[];environments:Summary[];tables:Detail[];totals:Space & {records:number|null;total:number|null};allowance?:TenantAllowance|null;recommendations:CapacityRecommendation[]}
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
interface TableStorageItem {
  tableName?: string;
  logicalName?: string;
  name?: string;
  databaseSizeInMb?: number;
  databaseMb?: number;
  fileSizeInMb?: number;
  fileMb?: number;
  logSizeInMb?: number;
  logMb?: number;
  measuredOn?: string;
  updatedOn?: string;
}

const normTableName = (raw: string) => raw.trim().toLowerCase().replace(/base$/, "");
const nonNeg = (n: unknown): number | null => (typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : null);

async function autoTableStorage(admin: ReturnType<typeof adminReader>, envId: string): Promise<Map<string, Space & { measured: string }>> {
  const out = new Map<string, Space & { measured: string }>();
  if (!validId(envId)) return out;
  const res = await admin.get<{ value?: TableStorageItem[] }>(`environments/${encodeURIComponent(envId)}/storage/tables?api-version=2021-04-01`).catch(() => undefined);
  for (const row of res?.value ?? []) {
    const raw = row.logicalName ?? row.tableName ?? row.name ?? "";
    const table = normTableName(raw);
    if (!table || !/^[a-z0-9_]{1,128}$/.test(table)) continue;
    const database = nonNeg(row.databaseSizeInMb ?? row.databaseMb);
    const file = nonNeg(row.fileSizeInMb ?? row.fileMb);
    const log = nonNeg(row.logSizeInMb ?? row.logMb);
    if (database === null && file === null && log === null) continue;
    const measured = (row.measuredOn ?? row.updatedOn ?? new Date().toISOString()).slice(0, 10);
    out.set(table, { database, file, log, measured });
  }
  return out;
}

interface TenantCapacityEntry {
  capacityType?: string;
  capacityUnits?: string;
  totalCapacity?: number;
  consumption?: { actual?: number; rated?: number };
}

const unitScaleMb = (u?: string) => new Map([["mb", 1], ["gb", 1024], ["kb", 1 / 1024], ["tb", 1024 * 1024], ["bytes", 1 / 1048576]]).get((u ?? "MB").toLowerCase());

async function readTenantAllowance(
  pp: ReturnType<typeof powerPlatformReader>,
  fallbackUsed: Space & { total: number | null }
): Promise<TenantAllowance | null> {
  const res = await pp.get<{ tenantCapacities?: TenantCapacityEntry[] }>("licensing/tenantCapacity?api-version=2024-10-01").catch(() => undefined);
  const rows = res?.tenantCapacities ?? [];
  if (!rows.length) return null;
  const meterFor = (kind: "database" | "file" | "log"): AllowanceMeter => {
    const entry = rows.find((r) => r.capacityType?.toLowerCase() === kind);
    const scale = unitScaleMb(entry?.capacityUnits);
    const total = entry && scale && typeof entry.totalCapacity === "number" && Number.isFinite(entry.totalCapacity) && entry.totalCapacity >= 0
      ? entry.totalCapacity * scale : null;
    const rawUsed = entry?.consumption?.actual ?? entry?.consumption?.rated;
    const used = scale && typeof rawUsed === "number" && Number.isFinite(rawUsed) && rawUsed >= 0
      ? rawUsed * scale : fallbackUsed[kind];
    const remaining = total !== null && used !== null ? total - used : null;
    return { used, total, remaining };
  };
  const database = meterFor("database");
  const file = meterFor("file");
  const log = meterFor("log");
  if (database.total === null && file.total === null && log.total === null) return null;
  const totalCap = sum([database.total, file.total, log.total]);
  const totalUsed = sum([database.used, file.used, log.used]) ?? fallbackUsed.total;
  const total: AllowanceMeter = { used: totalUsed, total: totalCap, remaining: totalCap !== null && totalUsed !== null ? totalCap - totalUsed : null };
  return { database, file, log, total };
}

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
    const dvReader=address?dataverseReader(address,hub.use(DATAVERSE)):undefined;
    const [counts,signIn,measuredTables]=await Promise.all([
      dvReader?tableCounts(dvReader).catch(()=>[]):Promise.resolve([]),
      dvReader?readLastSignIn(dvReader):Promise.resolve<SignInActivity>({lastSignIn:null,signInSource:"unavailable",inactiveDays:null}),
      autoTableStorage(admin,id)
    ]);
    if(!address)notes.push("Dataverse endpoint unavailable or unverified");
    else if(!counts.length)notes.push("Table counts unavailable");
    else if(counts.some(t=>t.records===null))notes.push("Record counts incomplete");
    if(counts.length>=100000)notes.push("Table limit reached");
    const seen=new Set<string>();
    for(const t of counts){
      const m=measuredTables.get(t.table);
      seen.add(t.table);
      tables.push({...t,id,environment:name,...(m?{database:m.database,file:m.file,log:m.log,measured:m.measured}:{...blank(),measured:""})});
    }
    for(const [table,m] of measuredTables){
      if(!seen.has(table))tables.push({id,environment:name,table,name:table,records:null,database:m.database,file:m.file,log:m.log,measured:m.measured});
    }
    environments.push({...space,...signIn,id,name,kind:r.properties?.environmentSku??"",records:sum(counts.map(t=>t.records)),coverage:notes.join(" · ")||"Read"});
  }
  if(environments.some(e=>e.coverage!=="Read"))warnings.push("Totals include only reported values. Missing readings are unknown.");
  if(!environments.length)throw new HttpError(422,"No environments could be read. Check tenant access and client setup.");
  const total=(k:keyof Space|"records"|"total")=>sum(environments.map(e=>e[k]));
  const totals={database:total("database"),file:total("file"),log:total("log"),records:total("records"),total:total("total")};
  const allowance=await readTenantAllowance(powerPlatformReader(hub.use(POWER_AUTOMATE)),totals);
  const recommendations=buildCapacityRecommendations(environments,tables,allowance);
  return {at:new Date().toISOString(),client:(await c.directory.client(clientId))!.name,tenant:hub.tenantId()??"",warnings,environments,tables,
    totals,allowance,recommendations};
}

const parseMb = (raw: string, unitScale = 1): number | null => {
  const s = raw.trim().replace(/,/g, "");
  if (!s || s === "-" || s === "—") return null;
  const m = /^(\d+(?:\.\d+)?)\s*(mb|gb|kb|bytes)?$/i.exec(s);
  if (!m) return Number.NaN;
  const num = Number(m[1]);
  if (!Number.isFinite(num) || !Number.isSafeInteger(Math.trunc(num))) return Number.NaN;
  const suffix = m[2]?.toLowerCase();
  let scale;
  if (suffix === "gb") scale = 1024;
  else if (suffix === "kb") scale = 1 / 1024;
  else if (suffix === "bytes") scale = 1 / 1048576;
  else if (suffix === "mb") scale = 1;
  else scale = unitScale;
  return num * scale;
};

const headerScale = (h: string) => {
  if (/\(gb\)|\bgb\b/i.test(h)) return 1024;
  if (/\(kb\)|\bkb\b/i.test(h)) return 1 / 1024;
  return 1;
};

/** Merge measured per-table storage sizes from the console CSV template or a Power Platform Admin Center table storage CSV. */
export function withSizes(data:Snapshot,csv:string,environmentId?:string):Snapshot {
  const [header,...rows]=parseCsv(csv);
  if(!header?.length || !rows.length) throw new HttpError(400,"Use the CSV template or a Power Platform Admin Center table CSV with at least one measured table.");
  const cols=header.map(c=>c.trim().toLowerCase());
  const isTemplate=cols.join(",")==="environmentid,table,databasemb,filemb,logmb,measuredon";
  const tables=data.tables.map(t=>({...t}));
  const index=new Map(tables.map(t=>[t.id.toLowerCase()+"/"+t.table,t]));
  const envs=new Map(data.environments.map(e=>[e.id.toLowerCase(),e]));
  let added=0;

  if(isTemplate){
    for(const t of tables) Object.assign(t,{...blank(),measured:""});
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
  } else {
    // Power Platform Admin Center "Download all tables" CSV for a chosen environment (or single-env snapshot).
    let targetEnv;
    if (environmentId) targetEnv = envs.get(environmentId.toLowerCase());
    else if (data.environments.length===1) targetEnv = data.environments[0];
    else targetEnv = undefined;
    const tableIdx=cols.findIndex(c=>/^(table|table name|entity|entity name|logical name)$/.test(c));
    const dbIdx=cols.findIndex(c=>/database|^(size|storage)(\s*\((mb|gb|kb)\))?$/.test(c));
    const fileIdx=cols.findIndex(c=>/\bfile\b/.test(c));
    const logIdx=cols.findIndex(c=>/\blog\b/.test(c));
    const dateIdx=cols.findIndex(c=>/date|measured/.test(c));
    if(tableIdx<0 || (dbIdx<0 && fileIdx<0 && logIdx<0))
      throw new HttpError(400,"Use the CSV template with at least one measured table, or select an environment and import a Power Platform Admin Center table storage CSV.");
    if(!targetEnv)
      throw new HttpError(400,"Choose an environment in the table above before importing a Power Platform Admin Center table CSV.");
    const today=new Date().toISOString().slice(0,10);
    const dbScale=dbIdx>=0?headerScale(cols[dbIdx]!):1;
    const fileScale=fileIdx>=0?headerScale(cols[fileIdx]!):1;
    const logScale=logIdx>=0?headerScale(cols[logIdx]!):1;
    const seen=new Set<string>();
    for(const [i,row] of rows.entries()){
      const rawTable=row[tableIdx]?.trim()??"";
      if(!rawTable)continue;
      const table=normTableName(rawTable);
      if(!/^[a-z0-9_]{1,128}$/.test(table))continue;
      const db=dbIdx>=0?parseMb(row[dbIdx]??"",dbScale):null;
      const file=fileIdx>=0?parseMb(row[fileIdx]??"",fileScale):null;
      const log=logIdx>=0?parseMb(row[logIdx]??"",logScale):null;
      if(Number.isNaN(db)||Number.isNaN(file)||Number.isNaN(log))
        throw new HttpError(400,"Check the size values on CSV row "+(i+2)+".");
      if(db===null && file===null && log===null)continue;
      const rawDate=dateIdx>=0?(row[dateIdx]?.trim()??""):"";
      const date=/^\d{4}-\d{2}-\d{2}$/.test(rawDate)?rawDate:today;
      const key=targetEnv.id.toLowerCase()+"/"+table;
      if(seen.has(key))continue;
      seen.add(key);
      const t=index.get(key)??{id:targetEnv.id,environment:targetEnv.name,table,name:table,records:null,...blank(),measured:""};
      Object.assign(t,{database:db??t.database,file:file??t.file,log:log??t.log,measured:date});
      if(!index.has(key)){tables.push(t);index.set(key,t);}
      added++;
    }
  }
  if(!added)throw new HttpError(400,"Enter at least one table size in MB.");
  return {...data,tables,recommendations:buildCapacityRecommendations(data.environments,tables,data.allowance)};
}

const RETENTION_DAYS = 30;
const DAY_ID = /^\d{4}-\d{2}-\d{2}$/;
const historyCollection = (clientId: string) => `client/${clientId}/capacity-tenant`;

export interface SavedCapacitySummary {
  date: string;
  at: string;
  environments: number;
  total: number | null;
}

async function listSavedHistory(c: RouteCall, clientId: string, nowMs: number): Promise<{ date: string; data: Snapshot }[]> {
  const cutoff = new Date(nowMs - RETENTION_DAYS * 86_400_000).toISOString().slice(0, 10);
  const rows = await c.store.listRecords<Snapshot>(historyCollection(clientId), 90);
  const kept: { date: string; data: Snapshot }[] = [];
  for (const r of rows) {
    if (!DAY_ID.test(r.id) || r.id < cutoff) {
      await c.store.deleteRecord(historyCollection(clientId), r.id).catch(() => undefined);
    } else {
      kept.push({ date: r.id, data: r.data });
    }
  }
  return kept.sort((a, b) => b.date.localeCompare(a.date));
}

function summarizeHistory(rows: { date: string; data: Snapshot }[]): SavedCapacitySummary[] {
  return rows.map(({ date, data }) => ({
    date,
    at: data.at,
    environments: data.environments.length,
    total: data.totals.total
  }));
}

async function saveSnapshot(c: RouteCall, clientId: string, data: Snapshot, nowMs: number): Promise<SavedCapacitySummary[]> {
  const day = data.at.slice(0, 10);
  if (DAY_ID.test(day)) {
    await c.store.putRecord(historyCollection(clientId), day, data);
  }
  return summarizeHistory(await listSavedHistory(c, clientId, nowMs));
}

// Short-lived export copies keep all three downloads consistent without collecting the tenant again.
const copies=new Map<string,{scope:string;until:number;data:Snapshot}>();
interface TenantJob {
  status:"running"|"done"|"error";
  startedAt:number;
  progress:Progress;
  snapshot?:string;
  data?:Snapshot;
  history?:SavedCapacitySummary[];
  error?:string;
  until:number;
}
const jobs=new Map<string,TenantJob>();

function storeCopy(scope:string,data:Snapshot) {
  const snapshot=randomUUID();
  while(copies.size>=12)copies.delete(copies.keys().next().value!);
  copies.set(snapshot,{scope,until:Date.now()+900000,data});
  return snapshot;
}

function jobView(job:TenantJob|undefined) {
  if(!job)return {status:"idle" as const};
  if(job.status==="running")return {status:"running" as const,startedAt:job.startedAt,progress:job.progress};
  if(job.status==="done" && job.data && job.snapshot)return {status:"done" as const,startedAt:job.startedAt,report:{...job.data,snapshot:job.snapshot,history:job.history??[]}};
  return {status:"error" as const,startedAt:job.startedAt,error:job.error??"Collection failed."};
}

/** Collect or read a tenant capacity snapshot, persisting 30 days of snapshots per client and running in the background. */
export async function tenantCapacity(c:RouteCall) {
  const client=c.ctx.clientId;
  if(!client)throw new HttpError(400,"Choose a client.");
  const scope=JSON.stringify([c.ctx.orgId,client,c.ctx.principal.id]);
  const token=c.query.get("snapshot");
  const format=c.query.get("format");
  const savedDay=c.query.get("saved");
  const now=Date.now();
  for(const [id,copy] of copies)if(copy.until<=now)copies.delete(id);
  for(const [k,j] of jobs)if(j.status!=="running" && j.until<=now)jobs.delete(k);

  if(savedDay){
    if(!DAY_ID.test(savedDay))throw new HttpError(400,"Choose a valid saved date (YYYY-MM-DD).");
    const rows=await listSavedHistory(c,client,now);
    const hit=rows.find(r=>r.date===savedDay);
    if(!hit)throw new HttpError(404,"That saved snapshot is no longer available.");
    const snapshot=storeCopy(scope,hit.data);
    return {...hit.data,snapshot,history:summarizeHistory(rows)};
  }

  const jobAction=c.query.get("job");
  if(jobAction==="status")return jobView(jobs.get(scope));
  if(jobAction==="start"){
    const refresh=Boolean((c.body as {refresh?:unknown}|undefined)?.refresh);
    const existing=jobs.get(scope);
    if(existing?.status==="running")return jobView(existing);
    if(!refresh){
      const rows=await listSavedHistory(c,client,now);
      if(rows.length){
        const latest=rows[0]!.data;
        const snapshot=existing?.status==="done" && existing.data?.at===latest.at && existing.snapshot && copies.has(existing.snapshot)
          ? existing.snapshot : storeCopy(scope,latest);
        const history=summarizeHistory(rows);
        const restored:TenantJob={status:"done",startedAt:Date.parse(latest.at)||now,progress:{detail:"Loaded saved snapshot"},snapshot,data:latest,history,until:now+900000};
        jobs.set(scope,restored);
        return jobView(restored);
      }
    }
    const job:TenantJob={status:"running",startedAt:now,progress:{detail:"Discovering environments"},until:now+900000};
    jobs.set(scope,job);
    void collect(c,client,job.progress).then(
      async data=>{
        const snapshot=storeCopy(scope,data);
        const history=await saveSnapshot(c,client,data,Date.now()).catch(()=>[] as SavedCapacitySummary[]);
        job.status="done";
        job.data=data;
        job.snapshot=snapshot;
        job.history=history;
        job.until=Date.now()+900000;
      },
      err=>{
        job.status="error";
        job.error=err instanceof Error?err.message:"Collection failed.";
        job.until=Date.now()+120000;
      }
    );
    return jobView(job);
  }

  const saved=token?copies.get(token):undefined;
  if(token && saved?.scope!==scope)throw new HttpError(404,"Refresh the tenant report before downloading.");
  const request=c.query.get("request");
  const key=JSON.stringify([scope,request]);
  if(c.query.has("progress"))return {progress:running.get(key)??null};
  let data=saved?.data;
  let freshlyCollected=false;
  if(!data && !token && format && c.query.get("refresh")!=="1"){
    const today=new Date(now).toISOString().slice(0,10);
    const savedRows=await listSavedHistory(c,client,now).catch(()=>[]);
    if(savedRows[0]?.date===today)data=savedRows[0].data;
  }
  if(!data){
    const progress={detail:"Discovering environments"};
    if(request){
      if(running.has(key))throw new HttpError(409,"This collection is already running.");
      running.set(key,progress);
    }
    try{data=await collect(c,client,progress);freshlyCollected=true;}
    finally{if(request)running.delete(key);}
  }
  const body=(c.body ?? {}) as {csv?:unknown;environment?:unknown};
  if(body.csv!==undefined){
    if(typeof body.csv!=="string")throw new HttpError(400,"Choose a CSV file.");
    const envId=typeof body.environment==="string" && body.environment.trim()?body.environment.trim():undefined;
    data=withSizes(data,body.csv,envId);
  }
  if(format){
    if(freshlyCollected){
      const snapshot=storeCopy(scope,data);
      const history=await saveSnapshot(c,client,data,now).catch(()=>[] as SavedCapacitySummary[]);
      jobs.set(scope,{status:"done",startedAt:now,progress:{detail:"Done"},data,snapshot,history,until:now+900000});
    }
    return capacityFile(data,format);
  }
  const snapshot=storeCopy(scope,data);
  const history=await saveSnapshot(c,client,data,now).catch(()=>[] as SavedCapacitySummary[]);
  const currentJob=jobs.get(scope);
  if(currentJob?.status==="done"){
    currentJob.data=data;
    currentJob.snapshot=snapshot;
    currentJob.history=history;
    currentJob.until=Date.now()+900000;
  }
  return {...data,snapshot,history};
}
