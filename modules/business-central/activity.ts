import { BC_HOST,type BcRead } from "../../legacy/src/core/bcread.js";
import type { BcEnvironment } from "../../legacy/src/core/businesscentral.js";
import { HttpError } from "../../platform/http/server.js";
import type { Observation } from "../../platform/storage/comparison.js";

type Row=Record<string,unknown>;
async function all(read:BcRead,path:string) {
  const rows:Row[]=[];
  let next:string|undefined=path;
  for(let i=0;next && i<200;i++){
    const body:{value?:Row[];"@odata.nextLink"?:string}=await read(next);
    if(!Array.isArray(body.value))throw new Error("Missing collection");
    rows.push(...body.value);
    next=body["@odata.nextLink"];
    if(next){
      const u=new URL(next);
      if(u.origin!=="https://"+BC_HOST || u.pathname!==path || u.username||u.password)throw new Error("Unexpected continuation");
    }
  }
  if(next)throw new Error("Truncated collection");
  return rows;
}
async function companies(read:BcRead,env:BcEnvironment){
  const base="/v2.0/"+encodeURIComponent(env.name)+"/api";
  const rows=await all(read,base+"/v2.0/companies");
  return rows.map(c=>{
    if(typeof c.id!=="string"||!/^[a-z0-9-]+$/i.test(c.id))throw new Error("Invalid company ID");
    return {name:String(c.displayName||c.name||c.id),id:c.id,path:base+"/microsoft/automation/v2.0/companies("+c.id+")/"};
  });
}
const time=(v:unknown)=>typeof v==="string" && !v.startsWith("0001-") && Number.isFinite(Date.parse(v))?v:undefined;
export async function queues(read:BcRead,env:BcEnvironment){
  const jobs=[],coverage=[];
  for(const company of await companies(read,env)){
    try{
      const rows=await all(read,company.path+"scheduledJobs");
      const byId=new Map<string,Row>();
      for(const row of rows){
        if(!row.id || typeof row.status!=="string")throw new Error();
        byId.set(String(row.id),row);
      }
      coverage.push({company:company.name,id:company.id,count:byId.size});
      for(const [id,row] of byId){
        const status=String(row.status);
        jobs.push({company:company.name,companyId:company.id,id,description:String(row.description||row.objectCaption||id),status,
          stopped:/error|fail|hold|stop|suspend|blocked|disabled|cancel/i.test(status),
          last:time(row.lastRunDateTime)??time(row.lastExecutionDateTime)??time(row.lastRun),
          due:time(row.nextRunDateTime)??time(row.earliestStartDateTime)});
      }
    }catch{coverage.push({company:company.name,id:company.id,error:"Job queue unavailable. Check API support and permissions."});}
  }
  return {jobs,coverage};
}
export async function versions(read:BcRead,env:BcEnvironment):Promise<Observation[]>{
  if(!env.version)throw new HttpError(422,"Application version unavailable. Check Business Central admin centre access.");
  const first=(await companies(read,env))[0];
  if(!first)throw new HttpError(422,"A company is required to read installed extensions.");
  const rows=await all(read,first.path+"extensions");
  const items:Observation[]=[{category:"Version",subject:"Application",key:"app",value:env.version}];
  if(env.platformVersion)items.push({category:"Version",subject:"Platform",key:"platform",value:env.platformVersion});
  for(const row of rows){
    if(row.isInstalled===false)continue;
    const id=row.appId??row.id;
    if(!id || !row.displayName || row.versionMajor==null || typeof row.isInstalled!=="boolean")throw new Error("Incomplete extension");
    const version=[row.versionMajor,row.versionMinor??0,row.versionBuild??0,row.versionRevision??0];
    if(!version.every(n=>/^\d+$/.test(String(n))))throw new Error("Invalid version");
    items.push({category:"Extension",subject:[row.displayName,row.publisher].filter(Boolean).join(" · "),key:"extension/"+String(id).toLowerCase(),value:version.join(".")});
  }
  return items;
}
