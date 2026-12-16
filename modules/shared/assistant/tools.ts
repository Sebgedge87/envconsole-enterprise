import { MCP_TOOLS, checkArgs, type McpDeps } from "../../../legacy/src/mcp/server.js";
import { Workspace } from "../../../legacy/src/core/environments.js";
import type { HealthTrendPoint } from "../../../legacy/src/core/healthtrend.js";
import { DATAVERSE } from "../../../connectors/dataverse/index.js";
import { legacyStore, legacyEnv } from "../../../platform/legacy/bridge.js";
import { can } from "../../../platform/identity/permissions.js";
import { isOn } from "../../../platform/entitlements/entitlements.js";
import { HttpError, type RouteCall } from "../../../platform/http/server.js";

const sources: Record<string,string[]> = {
  list_environments:["client"], health_summary:["health"], health_findings:["health"],
  release_wave:["supportview"], message_center:["supportview"], weekly_digest:["supportview"],
  expiring:["expiring"], changes:["whatchanged"], compare_environments:["envcompare"],
  improvements:["health","licences","runs","usage"], monthly_audit:["monthly"], page_performance:["usage"]
};
function allowed(c:RouteCall,id:string) {
  return can(c.ctx,c.access,(id==="business-central"?"bc":id)+".read") &&
    isOn({plan:id==="monthly"?"professional":"essentials",...(id==="business-central"?{addOn:"business-central" as const}:{})},
      id,c.entitled.org,c.entitled.client);
}

export function catalogue(c:RouteCall) {
  return MCP_TOOLS.filter(t=>sources[t.name]?.every(id=>allowed(c,id))).map(({name,title,description,inputSchema})=>{
    if (name==="page_performance" && !allowed(c,"business-central")) {
      inputSchema=structuredClone(inputSchema);
      inputSchema.properties.source!.enum=["dataverse","site"];
    }
    return {name,title,description,inputSchema,annotations:{readOnlyHint:true}};
  });
}

interface Saved { incomplete:boolean; subset:boolean; coverage:{ran:number} }
export function runner<R extends Saved>(point:(run:R)=>HealthTrendPoint) {
  return async (c:RouteCall,name:unknown,input:unknown) => {
    const client=c.ctx.clientId;
    const tool=catalogue(c).find(t=>t.name===name);
    if (!client || !tool) throw new HttpError(400,"Choose an available tool and client.");
    let args;
    try { args=checkArgs(tool.inputSchema,input); }
    catch { throw new HttpError(400,"Check the required fields and permitted values."); }
    const all=await c.directory.environments(client);
    const envs=all.filter(e=>e.kind==="dataverse");
    const store=legacyStore(c.store,c.ctx);
    const deps:McpDeps={
      config:{auth:{provider:"builtin"},environments:envs.map(e=>({...legacyEnv(e),name:e.id})),
        bcEnvironments:allowed(c,"business-central")?all.filter(e=>e.kind==="business-central").map(e=>e.address):[]},
      store:{...store,
        getState:key=>key==="expiring:latest"?c.store.getState("client/"+client+"/expiring/latest"):store.getState(key),
        async listRecords<T>(key:string,limit?:number) {
          const env=envs.find(e=>key==="healthtrend|"+new URL(e.address).hostname || key==="perf|"+new URL(e.address).host);
          if (!env) return store.listRecords<T>(key,limit);
          if (key.startsWith("perf|")) return c.store.listRecords<T>("client/"+client+"/usage-perf/"+env.id,limit);
          const rows=await c.store.listRecords<R>("client/"+client+"/health/dataverse/"+env.id,100);
          return rows.filter(({data:r})=>!r.incomplete && !r.subset && r.coverage.ran>0)
            .slice(0,limit??100).map(({id,data})=>({id,data:point(data) as T}));
        }
      }
    };
    if (name==="compare_environments") {
      const use=(await c.systems()).use(DATAVERSE);
      deps.ws=new Workspace(deps.config,use.tokens,{readOnly:true,...(use.fetch?{fetchImpl:use.fetch as never}:{})});
    }
    // The original schema calls this month, while the audit reader expects id.
    if (name==="monthly_audit" && args.month) args.id=args.month;
    try { return await MCP_TOOLS.find(t=>t.name===name)!.run(args,deps); }
    catch { throw new HttpError(400,"Unable to read this tool. Check the environment and date range."); }
  };
}
