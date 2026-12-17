import { governanceReport, policiesFor } from "../../../legacy/src/core/governance.js";
import { trimChar } from "../../../platform/kernel/text.js";
import { flowEntries } from "../../../legacy/src/core/connectionhandover.js";
import { listConnectionRefs } from "../../../legacy/src/core/configdata.js";
import { legacyClient } from "../../../platform/legacy/bridge.js";
import { DATAVERSE } from "../../../connectors/dataverse/index.js";
import { POWER_AUTOMATE } from "../../../connectors/power-automate/index.js";
import { can } from "../../../platform/identity/permissions.js";
import { HttpError, type RouteCall, type RouteHandler } from "../../../platform/http/server.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";
import { buildXlsx } from "../../../platform/documents/xlsx.js";

const feature = "governance";
const permission = "governance.read";

/** Read-only tenant inventory and flow connector checks. */
export const GOVERNANCE_MANIFEST:ModuleManifest = {
  id:feature, name:"Environments & DLP", version:"1.0.0", dependsOn:[], useCases:[feature],
  permissions:[{id:permission,name:"Read tenant policies",description:"Review tenant environments and data loss prevention policies."}],
  features:[{id:feature,name:"Environments & DLP",plan:"essentials",useCases:[feature]}],
  pages:[{route:"#/governance",title:"Environments & DLP",group:"Tenant",feature,permission}],
  routes:["report","flows","workbook"].map(path=>({method:"GET",path:"/api/governance/"+path,feature,permission})),
  jobs:[],reports:[{id:"governance.workbook",name:"Environments and DLP",description:"Tenant environment inventory and data policies.",audience:"internal",formats:["xlsx"],feature,page:"#/governance",route:"/api/governance/workbook"}],mcpTools:[]
};

const normal = (s:string)=>trimChar(s, "/", "end").toLowerCase();
async function inventory(c:RouteCall) {
  if (!c.ctx.clientId) throw new HttpError(400,"Choose a client.");
  const envs = (await c.directory.environments(c.ctx.clientId)).filter(e=>e.kind==="dataverse");
  const admin = (await c.systems()).use(POWER_AUTOMATE);
  // Keep optional admin metadata which the original inventory omits. Never infer owner from creator.
  const extras = new Map<string,{owner?:string;lastUsed?:string}>();
  const result = await governanceReport(admin.tokens,envs.map(e=>e.address),{fetchImpl:async (url,init)=>{
    const response = await (admin.fetch ?? fetch)(url,init);
    admin.onRead?.(POWER_AUTOMATE.id);
    if (response.ok && new URL(url).pathname.endsWith("/environments")) {
      const body = await response.clone().json() as {value?:{name:string;properties?:{
        owner?:{displayName?:string};lastActivityDateTime?:string;lastUsedTime?:string
      }}[]};
      for (const e of body.value ?? []) {
        const p = e.properties;
        extras.set(e.name,{owner:p?.owner?.displayName,lastUsed:p?.lastActivityDateTime ?? p?.lastUsedTime});
      }
    }
    return response;
  }});
  return {...result,canAdd:can(c.ctx,c.access,"client.manage"),
    environments:result.environments.map(e=>({...e,...extras.get(e.id),localId:envs.find(x=>e.url && normal(x.address)===normal(e.url))?.id}))};
}

async function flows(c:RouteCall) {
  const env = await c.environment(c.query.get("environment"));
  if (env.kind!=="dataverse") throw new HttpError(400,"Choose a Dataverse environment.");
  const r = await inventory(c);
  const selected = r.environments.find(e=>e.localId===env.id);
  if (!selected || r.policiesError) throw new HttpError(400,"The environment and policies must both be available.");
  const policies = r.policies.filter(p=>policiesFor(selected.id,[p]).length);
  const dv = legacyClient(env,{hub:await c.systems(),connector:DATAVERSE});
  const [refs,rows] = await Promise.all([listConnectionRefs(dv),
    dv.getAll<{name:string;clientdata?:string;statecode:number}>("workflows?$select=name,clientdata,statecode&$filter=category eq 5 and type eq 1")]);
  const connectors = new Map(refs.map(x=>[x.logicalName.toLowerCase(),x.connector]));
  const key = (id:string)=>id.toLowerCase().split("/").pop()!.replace(/^shared_/,"");
  const matches = [];
  let unresolved = 0;
  for (const row of rows) {
    let entries;
    let direct:Record<string,{api?:{name?:string};id?:string}>;
    try {
      entries = flowEntries(row.clientdata ?? "");
      direct = JSON.parse(row.clientdata ?? "").properties?.connectionReferences ?? {};
    } catch { unresolved++; continue; }
    if (!entries.length) unresolved++;
    for (const entry of entries) {
      const raw = direct[entry.key];
      const api = raw?.api?.name ?? raw?.id;
      const connector = (entry.referenceLogicalName && connectors.get(entry.referenceLogicalName)) ||
        (typeof api==="string" && /^(?:.*\/apis\/)?shared_[a-z0-9_-]+$/i.test(api) ? key(api) : undefined);
      if (!connector) { unresolved++; continue; }
      for (const policy of policies) {
        const has = (group:keyof typeof policy.connectors)=>policy.connectors[group].some(x=>key(x.id || x.name)===key(connector));
        const blocked = has("blocked") || (policy.defaultGroup==="blocked" && !has("business") && !has("nonBusiness"));
        if (blocked) matches.push({flow:row.name,active:row.statecode===1,connector,policy:policy.name});
      }
    }
  }
  return {matches,unresolved,flows:rows.length,policies:policies.length};
}

/** Preserve the original report's independent environment and policy read errors. */
export const GOVERNANCE_HANDLERS:Record<string,RouteHandler> = {
  "GET /api/governance/report":inventory,
  "GET /api/governance/flows":flows,
  "GET /api/governance/workbook":async c=>{
    const r = await inventory(c);
    return {name:"governance.xlsx",type:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      file:buildXlsx([
        {name:"Environments",rows:[["Environment","Type","Region","Address","Created by","Owner","Last use","Managed","Security group","In console","Policies"],
          ...r.environments.map(e=>[e.name,e.type,e.region,e.url,e.createdBy,e.owner,e.lastUsed,e.managed?"Yes":"No",e.securityGroup?"Yes":"No",e.inConsole?"Yes":"No",r.policiesError ?? e.policies.join(", ")])]},
        {name:"Policies",rows:[["Policy","Scope","Default","Business","Non-business","Blocked"],
          ...r.policies.map(p=>[p.name,p.scope,p.defaultGroup,...[p.connectors.business,p.connectors.nonBusiness,p.connectors.blocked].map(group=>group.map(x=>x.name).join(", "))])]},
        {name:"Findings",rows:[["Rating","Observation","Recommendation","Environments"],
          ...r.findings.map(f=>[f.rag,f.title,f.recommendation,f.environments.join(", ")]),
          ...[r.environmentsError,r.policiesError].filter(Boolean).map(e=>["Unavailable",e])]}
      ],{title:"Environments & DLP",brand:(await c.directory.branding()).textColour!.replace("#","")})};
  }
};
