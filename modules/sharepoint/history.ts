import { spItemAccess,spSiteReport,type SpSite } from "../../legacy/src/core/sharepoint.js";
import { spGraphUrl,spRestUrl,type SpRead } from "../../legacy/src/core/spread.js";
import { HttpError } from "../../platform/http/server.js";
import type { Observation } from "../../platform/storage/comparison.js";

type Page<T>={value:T[];"odata.nextLink"?:string;"@odata.nextLink"?:string};
// The interactive review can display a sample. A comparison must reject a sample.
async function complete<T>(path:string,url:(p:string)=>URL,get:(p:string)=>Promise<Page<T>>,limit:number){
  const rows:T[]=[];
  const first=url(path);
  let next:string|undefined=path;
  for(let i=0;next && i<limit;i++){
    const u=url(next);
    if(u.origin!==first.origin||u.pathname!==first.pathname||u.username||u.password)throw new Error("Unexpected continuation");
    const page:Page<T>=await get(next);
    if(!Array.isArray(page.value))throw new Error("Incomplete list");
    rows.push(...page.value);
    next=page["@odata.nextLink"]??page["odata.nextLink"];
  }
  if(next)throw new Error("Incomplete list");
  return rows;
}
interface Assignment {Member?:{LoginName?:string;Email?:string;Title?:string};RoleDefinitionBindings?:{Name:string}[]}
export async function accessSnapshot(read:SpRead,site:SpSite):Promise<Observation[]>{
  const lists=new Set<string>();
  const strict:SpRead={...read,
    graphAll:<T>(path:string,pages=100)=>complete<T>(path,spGraphUrl,p=>read.graph(p),pages),
    async restAll<T>(address:string,path:string,pages=20){
      const rows=await complete<T>(path,p=>spRestUrl(address,p),p=>read.rest(address,p),pages);
      return {rows,more:false};
    },
    async rest<T>(address:string,path:string){
      const result=await read.rest<T>(address,path);
      if(path.includes("/lists?")||path.includes("/RoleAssignments")){
        const page=result as Page<{Id?:string}>;
        if(!Array.isArray(page.value)||page["@odata.nextLink"]||page["odata.nextLink"])throw new Error("Incomplete list");
        if(path.includes("/lists?"))for(const l of page.value)lists.add(String(l.Id));
      }
      return result;
    }
  };
  const r=await spSiteReport(strict,site);
  if(r.errors.length || r.sharingMore || r.groups.length<4 || r.libraries.some(l=>!l.listId||l.uniqueMore) ||
    [...lists].some(id=>!r.libraries.some(l=>l.listId===id)))throw new HttpError(422,"Access coverage is incomplete. Check group, library and sharing access. Sampled reviews cannot be saved.");
  const entries=new Map<string,{subject:string;category:string;roles:string[]}>();
  function add(category:string,scope:string,person:string,role:string){
    if(!person || !role)throw new Error("Missing identity or role");
    const key=JSON.stringify([category,scope,person.toLowerCase()]);
    const entry=entries.get(key)??{subject:person+" · "+scope,category,roles:[]};
    entry.roles.push(role);
    entries.set(key,entry);
  }
  const roles=await strict.restAll<Assignment>(site.url,"/_api/web/RoleAssignments?$expand=Member,RoleDefinitionBindings");
  for(const a of roles.rows){
    if(!a.Member||!Array.isArray(a.RoleDefinitionBindings))throw new Error("Incomplete assignments");
    for(const role of a.RoleDefinitionBindings)if(role.Name!=="Limited Access")
      add("Site permission","Site",a.Member.Email||a.Member.LoginName||a.Member.Title||"",role.Name);
  }
  for(const g of r.groups)for(const p of g.people)add("Membership","Site",p.email||p.login||p.name,g.role);
  for(const lib of r.libraries)for(const item of lib.unique){
    const permissions=await spItemAccess(strict,site.url,lib.listId!,item.id);
    for(const {person,roles} of permissions)for(const role of roles)
      add("Item permission",lib.name+"/"+item.path,person.email||person.login||person.name,role);
  }
  for(const l of r.links)add("Sharing link",l.library+"/"+l.path,l.scope,l.roles+(l.expires?" until "+l.expires:""));
  for(const p of r.outside)add("External recipient",p.library+"/"+p.path,p.email||p.name,"Shared");
  return [...entries].map(([key,{subject,category,roles}])=>({key,subject,category,value:[...roles].sort((a,b)=>a.localeCompare(b)).join(", ")}));
}
