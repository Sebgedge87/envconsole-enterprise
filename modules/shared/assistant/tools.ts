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

const ENTERPRISE_TOOLS: {
  name: string;
  title: string;
  description: string;
  module: string;
  inputSchema: { type: "object"; properties: Record<string, { type: "string" | "number" | "boolean" | "array"; description: string; enum?: string[] }>; required?: string[]; additionalProperties: false };
  run: (c: RouteCall, client: string, args: Record<string, unknown>) => Promise<unknown>;
}[] = [
  {
    name: "client_alerts",
    title: "Client alerts",
    description: "Read open saved alerts for the selected client across Dataverse, Azure, Synapse Link and MSRC.",
    module: "alerts",
    inputSchema: {
      type: "object",
      properties: { severity: { type: "string", enum: ["critical", "warning"], description: "Optional severity filter." } },
      additionalProperties: false
    },
    run: async (c, client, args) => {
      const latest = (await c.store.getRecord<{ alerts?: Record<string, unknown>[] }>(`client/${client}/alerts/latest`, "latest"))?.alerts ?? [];
      const ext = (await c.store.listRecords<Record<string, unknown>[]>(`client/${client}/alerts/external`, 200)).flatMap((r) => Array.isArray(r.data) ? r.data : []);
      const all = [...latest, ...ext];
      const sev = typeof args.severity === "string" ? args.severity : "";
      const alerts = sev ? all.filter((a) => a.severity === sev) : all;
      return { count: alerts.length, alerts: alerts.slice(0, 100) };
    }
  },
  {
    name: "security_advisories",
    title: "Security advisories and disclosures",
    description: "Read cached MSRC security advisories and authorised disclosures tracked for the selected client.",
    module: "vulnerabilities",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    run: async (c, client) => {
      const releases = (await c.store.listRecords<{ releaseId: string; title: string; fetchedAt: string; advisories: { cve: string; severity: string; exploited: boolean; title: string; platforms: string[] }[] }>("msrc/releases", 10))
        .map((r) => r.data)
        .sort((a, b) => (b.fetchedAt || b.releaseId).localeCompare(a.fetchedAt || a.releaseId));
      const latest = releases[0];
      const disclosures = (await c.store.listRecords<Record<string, unknown>>(`client/${client}/vulnerabilities/disclosures`, 100)).map((r) => r.data);
      return {
        latestRelease: latest ? { releaseId: latest.releaseId, title: latest.title, fetchedAt: latest.fetchedAt, total: latest.advisories.length, critical: latest.advisories.filter((a) => a.severity === "Critical").length, exploited: latest.advisories.filter((a) => a.exploited).length } : null,
        disclosuresCount: disclosures.length,
        disclosures: disclosures.slice(0, 50)
      };
    }
  },
  {
    name: "capacity_summary",
    title: "Capacity summary",
    description: "Read the latest saved Dataverse storage readings (database, file, log MB) for each environment of the selected client.",
    module: "capacity",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    run: async (c, client) => {
      const envs = (await c.directory.environments(client)).filter((e) => e.kind === "dataverse");
      const readings = await Promise.all(envs.map(async (e) => {
        const rows = (await c.store.listRecords<{ date: string; databaseMb: number; fileMb: number; logMb: number }>(`client/${client}/capacity/${e.id}`, 365))
          .map((r) => r.data)
          .sort((a, b) => a.date.localeCompare(b.date));
        return { environment: e.name, id: e.id, latest: rows.at(-1) ?? null, readings: rows.length };
      }));
      return { environments: readings };
    }
  },
  {
    name: "risk_register",
    title: "Risk register",
    description: "Read tracked risks for the selected client.",
    module: "risks",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    run: async (c, client) => {
      const risks = (await c.store.listRecords<Record<string, unknown>>(`client/${client}/risks`, 200)).map((r) => r.data);
      return { count: risks.length, risks: risks.slice(0, 100) };
    }
  }
];

/** List all read-only Assistant and MCP tools the caller is permitted and entitled to use. */
export function catalogue(c:RouteCall) {
  const legacy = MCP_TOOLS.filter(t=>sources[t.name]?.every(id=>allowed(c,id))).map(({name,title,description,inputSchema})=>{
    if (name==="page_performance" && !allowed(c,"business-central")) {
      inputSchema=structuredClone(inputSchema);
      inputSchema.properties.source!.enum=["dataverse","site"];
    }
    return {name,title,description,inputSchema,annotations:{readOnlyHint:true}};
  });
  const enterprise = ENTERPRISE_TOOLS
    .filter((t) => allowed(c, t.module))
    .map(({ name, title, description, inputSchema }) => ({ name, title, description, inputSchema, annotations: { readOnlyHint: true } }));
  return [...legacy, ...enterprise];
}

interface Saved { incomplete:boolean; subset:boolean; coverage:{ran:number} }
/** Execute one permitted read-only tool scoped strictly to the authenticated client. */
export function runner<R extends Saved>(point:(run:R)=>HealthTrendPoint) {
  return async (c:RouteCall,name:unknown,input:unknown) => {
    const client=c.ctx.clientId;
    const tool=catalogue(c).find(t=>t.name===name);
    if (!client || !tool) throw new HttpError(400,"Choose an available tool and client.");
    let args;
    try { args=checkArgs(tool.inputSchema,input); }
    catch { throw new HttpError(400,"Check the required fields and permitted values."); }
    const ent = ENTERPRISE_TOOLS.find((t) => t.name === name);
    if (ent) {
      try { return await ent.run(c, client, args); }
      catch { throw new HttpError(400, "Unable to read this tool."); }
    }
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
