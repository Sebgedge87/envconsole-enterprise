import { armGet,type AzureDeps } from "../../legacy/src/core/azure.js";

type Deps=AzureDeps & {subscription:string};
interface Resource {id:string;name:string;properties?:{AppId?:string}}
interface Queue {name:string;properties?:{countDetails?:{deadLetterMessageCount?:number}}}
interface Run {name:string;properties?:{status?:string;startTime?:string;endTime?:string}}
export async function integrations(deps:Deps){
  const base="/subscriptions/"+deps.subscription;
  const warnings:string[]=[];
  const since=new Date(Date.now()-86400000).toISOString();
  const runs:{workflow:string;run:string;status:string;start?:string;end?:string}[]=[];
  const queues:{name:string;deadLetters:number|null}[]=[];
  const functions:{component:string;app:string;operation:string;invocations:number;failures:number}[]=[];
  async function read<T>(path:string,label:string):Promise<T[]>{
    try{return await armGet<T>(path,deps);}
    catch{warnings.push("Could not read "+label+".");return [];}
  }
  async function resources(provider:string,version:string){
    const rows=await read<Resource>(base+"/providers/"+provider+"?api-version="+version,provider);
    const good=rows.filter(r=>{
      const parts=r.id?.split("/");
      return parts?.length===9 && parts.slice(0,3).join("/").toLowerCase()===base.toLowerCase() &&
        parts[3]?.toLowerCase()==="resourcegroups" && parts[5]?.toLowerCase()==="providers" &&
        parts.slice(6,8).join("/").toLowerCase()===provider.toLowerCase() &&
        [parts[4],parts[8]].every(p=>p && /^[a-z0-9_().-]+$/i.test(p) && p!=="." && p!=="..");
    });
    if(good.length!==rows.length)warnings.push("Ignored an invalid resource in "+provider+".");
    if(good.length>50)warnings.push("Only the first 50 resources were checked in "+provider+".");
    return good.slice(0,50);
  }
  const workflows=async()=>{
    for(const w of await resources("Microsoft.Logic/workflows","2016-06-01")){
      const path=w.id+"/runs?api-version=2016-06-01&$filter="+encodeURIComponent("StartTime ge "+since);
      const rows=await read<Run>(path,w.name+" runs");
      if(rows.length>500)warnings.push(w.name+" shows only the first 500 runs.");
      for(const r of rows.slice(0,500))runs.push({workflow:w.name,run:r.name,status:r.properties?.status??"Unknown",start:r.properties?.startTime,end:r.properties?.endTime});
    }
  };
  const bus=async()=>{
    const version="?api-version=2024-01-01";
    for(const ns of await resources("Microsoft.ServiceBus/namespaces","2024-01-01")){
      const append=(prefix:string,q:Queue)=>{
        const n=q.properties?.countDetails?.deadLetterMessageCount;
        queues.push({name:prefix+"/"+q.name,deadLetters:typeof n==="number"&&n>=0?n:null});
      };
      for(const q of await read<Queue>(ns.id+"/queues"+version,ns.name+" queues"))append(ns.name,q);
      const topics=await read<{name:string}>(ns.id+"/topics"+version,ns.name+" topics");
      if(topics.length>50)warnings.push(ns.name+" shows only the first 50 topics.");
      for(const t of topics.slice(0,50)){
        if(!t.name || t.name===".." || t.name==="."){warnings.push("Invalid topic in "+ns.name);continue;}
        const path=ns.id+"/topics/"+encodeURIComponent(t.name)+"/subscriptions"+version;
        for(const q of await read<Queue>(path,ns.name+"/"+t.name))append(ns.name+"/"+t.name,q);
      }
    }
  };
  const telemetry=async()=>{
    const origin="https://api.applicationinsights.io";
    const query="requests | where timestamp > ago(1d) | where sdkVersion startswith 'azurefunctions:' or isnotempty(customDimensions['InvocationId']) | summarize Invocations=count(), Failures=countif(success == false) by cloud_RoleName, operation_Name | order by Failures desc";
    for(const component of await resources("Microsoft.Insights/components","2020-02-02")){
      try{
        const id=component.properties?.AppId;
        if(!id || !/^[a-f0-9-]{36}$/i.test(id))throw new Error();
        const token=await deps.token!(origin);
        const response=await deps.fetchImpl!(origin+"/v1/apps/"+id+"/query?query="+encodeURIComponent(query),
          {method:"GET",headers:{Authorization:"Bearer "+token,Accept:"application/json"},signal:AbortSignal.timeout(30000)});
        if(!response.ok)throw new Error();
        const result=JSON.parse(await response.text());
        const rows=result.tables?.[0]?.rows;
        if(result.error || !Array.isArray(rows))throw new Error();
        if(!rows.length)warnings.push("No function telemetry in "+component.name+".");
        for(const [app,operation,invocations,failures] of rows){
          if(typeof invocations!=="number"||typeof failures!=="number")throw new Error();
          functions.push({component:component.name,app:String(app??""),operation:String(operation??""),invocations,failures});
        }
      }catch{warnings.push("Function telemetry unavailable for "+component.name+".");}
    }
  };
  await Promise.all([workflows(),bus(),telemetry()]);
  return {since,runs,queues,functions,warnings};
}
