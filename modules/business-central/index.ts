import { clientReport } from "../../platform/legacy/clientReport.js";
import { BUSINESS_CENTRAL } from "../../connectors/business-central/index.js";
import { APP_INSIGHTS } from "../../connectors/app-insights/index.js";
import { GRAPH, graphReader } from "../../connectors/graph/index.js";
import { bcReader } from "../../legacy/src/core/bcread.js";
import { bcEnvironmentReport, bcEnvironmentsOrChosen, bcFindings, bcScore, bcStorage, compareBc, NO_ADMIN_NOTE } from "../../legacy/src/core/businesscentral.js";
import { bcMonthlyAudit, bcMonthlyAudits } from "../../legacy/src/core/bcmonthly.js";
import { getSourceAppInsights, setSourceAppInsights, sourceLoads, usageWorkbook } from "../../legacy/src/core/usage.js";
import { legacyStore } from "../../platform/legacy/bridge.js";
import { writeAudit } from "../../platform/audit/audit.js";
import { can } from "../../platform/identity/permissions.js";
import { buildXlsx } from "../../platform/documents/xlsx.js";
import type { ModuleManifest } from "../../platform/kernel/manifest.js";
import { HttpError, type RouteCall, type RouteHandler } from "../../platform/http/server.js";

const access = { permission: "bc.read", feature: "environments" };
const useCases = ["bc","bchealth","bcusers","bccompare","usage"];
/** Business Central review routes share one client add-on and read permission. */
export const BC_MANIFEST: ModuleManifest = {
  id: "business-central", version: "1.0.0", name: "Business Central", dependsOn: [],
  permissions: [{id:"bc.run",name:"Record BC health",description:"Save a monthly Business Central review."},{ id: access.permission, name: "Read Business Central", description: "Review environment health, users, permissions and performance." }],
  features: [{ id: access.feature, name: "Environments", plan: "essentials", addOn: "business-central", useCases }],
  pages: [{ route: "#/bc", title: "Environments", group: "Business Central", ...access }],
  routes: [
    ...["environments","report","compare","users","usage","workbook","client"].map(path=>({method:"GET" as const,path:"/api/business-central/"+path,...access})),
    {method:"POST",path:"/api/business-central/capture",permission:"bc.run",feature:access.feature,changesClientSystem:false},
    {method:"PUT",path:"/api/business-central/insights",permission:"client.manage",feature:access.feature,changesClientSystem:false}
  ],
  jobs: [], reports: [{id:"business-central.client",name:"Business Central client health summary",description:"Select the scope on the review page and download a Word summary.",page:"#/bc",formats:["docx"],audience:"client",feature:access.feature},{id:"business-central.review",name:"Business Central review",description:"Select a Business Central environment to export health findings and application details.",page:"#/bc",formats:["xlsx"],audience:"internal",feature:access.feature}], mcpTools: [], useCases
};

async function context(c:RouteCall) {
  if (!c.ctx.clientId) throw new HttpError(400,"Choose a client.");
  const hub = await c.systems();
  const bc = hub.use(BUSINESS_CENTRAL);
  const read = bcReader(bc.tokens,bc.fetch);
  const chosen = (await c.directory.environments(c.ctx.clientId)).filter(e=>e.kind==="business-central").map(e=>e.name);
  const {envs,admin} = await bcEnvironmentsOrChosen(read,chosen);
  if (!admin && !envs.length) throw new HttpError(403,NO_ADMIN_NOTE+" Add a named environment under Clients.");
  const select = (key:string)=>{
    const env = envs.find(e=>e.name===c.query.get(key));
    if (!env) throw new HttpError(400,"Choose an environment listed for this client.");
    return env;
  };
  return {read,hub,admin,envs,select,store:legacyStore(c.store,c.ctx)};
}

async function report(c:RouteCall) {
  const {read,admin,select,store} = await context(c);
  const env = select("environment");
  const [r,storage,history] = await Promise.all([bcEnvironmentReport(read,env,{admin}),
    admin ? bcStorage(read) : undefined,bcMonthlyAudits(store,env.name)]);
  const findings = bcFindings(r,storage);
  const previous = history.find(h=>h.id<new Date().toISOString().slice(0,7));
  const open = new Set(previous?.open.map(f=>f.id));
  const checks = findings.map(f=>({...f,progress:!previous || f.error?"":f.rag==="green" && open.has(f.id)?"Fixed":
    f.rag==="red" || f.rag==="amber"?open.has(f.id)?"Still open":"New":""}));
  return {env,admin,canCapture:can(c.ctx,c.access,"bc.run"),history:history.map(({id,score,red,amber})=>({id,score,red,amber})),apps:r.apps,updates:r.appUpdates,window:r.window,update:r.update,extensions:r.extensions,
    companies:r.companies,usedKb:storage?.usedKb[env.name],capacityKb:storage?.capacityKb,
    errors:[...r.errors,...(storage?.errors ?? []),...(admin?[]:[NO_ADMIN_NOTE])],
    checks,score:bcScore(findings.filter(f=>!f.error)),previous:previous?.id};
}

const book = (file:Buffer,name:string)=>({file,name:name+".xlsx",type:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"});

/** Live review reads only from the selected client's authorised environment list. */
export const BC_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/business-central/environments":async c=>(await context(c)).envs,
  "GET /api/business-central/report":report,
  "GET /api/business-central/client":async c=>{
    const r=await report(c);
    return clientReport(c,"Business Central",r.env.name,r.checks,!!r.errors.length,r.score.value);
  },
  "POST /api/business-central/capture":async c=>{
    const {store,read,admin,select} = await context(c);
    const env = select("environment");
    const month = new Date().toISOString().slice(0,7);
    const audit = await bcMonthlyAudit(store,read,env,month,{admin,storage:admin?await bcStorage(read):undefined});
    await store.putRecord("value-bc",encodeURIComponent(env.name.toLowerCase()),env.name);
    await writeAudit(c.store,c.ctx,{what:"bc.monthly",clientId:c.ctx.clientId,environment:env.name,result:"ok",detail:{month,score:audit.score}});
    return {month,errors:audit.errors};
  },
  "GET /api/business-central/workbook":async c=>{
    const r = await report(c);
    return book(buildXlsx([
      {name:"Summary",rows:[["Environment",r.env.name],["Version",r.env.version],["Score",r.score.value ?? "Unavailable"],
        ["Storage KB",r.usedKb],["Next version",r.update?.targetVersion],["Update date",r.update?.date],...r.errors.map(e=>["Unavailable",e])]},
      {name:"Findings",rows:[["Rating","Check","Summary","Recommendation","Effort","Progress"],
        ...r.checks.map(f=>[f.error?"Unavailable":f.rag,f.title,f.error || f.summary,f.recommendation,f.effort,f.progress])]},
      {name:"Apps",rows:[["App","Publisher","Version","State"],...r.apps.map(a=>[a.name,a.publisher,a.version,a.state])]},
      {name:"Extensions",rows:[["Extension","Publisher","Version","Published as"],...r.extensions.map(x=>[x.name,x.publisher,x.version,x.publishedAs])]}
    ],{title:"Business Central · "+r.env.name,brand:(await c.directory.branding()).colour.slice(1)}),"business-central");
  },
  "GET /api/business-central/compare":async c=>{
    const {read,admin,select} = await context(c);
    const a = select("environment"), b = select("target");
    if (a.name===b.name) throw new HttpError(400,"Choose two different environments.");
    const [left,right] = await Promise.all([a,b].map(e=>bcEnvironmentReport(read,e,{admin})));
    const errors = [...left!.errors.map(e=>a.name+" · "+e),...right!.errors.map(e=>b.name+" · "+e),...(admin?[]:[NO_ADMIN_NOTE])];
    return {errors,rows:compareBc(left!,right!).map(d=>({...d,impact:errors.length?"Check coverage":
      d.name==="Type" || d.name==="Update window"?"Configuration":d.kind==="Permission sets"?"Access review":"Deployment review"}))};
  },
  "GET /api/business-central/users":async c=>{
    const {read,hub,admin,select} = await context(c);
    const r = await bcEnvironmentReport(read,select("environment"),{admin});
    const warnings = [...r.errors];
    type Account = {userPrincipalName:string;accountEnabled?:boolean;signInActivity?:{lastSuccessfulSignInDateTime?:string}};
    const graph = graphReader(hub.use(GRAPH));
    const list = (full:boolean)=>graph.all<Account>("users?$top=500&$select=userPrincipalName,accountEnabled"+(full?",signInActivity":""),20000);
    const accounts = await list(true).catch(()=>{
      warnings.push("Entra sign-ins unavailable.");
      return list(false).catch(()=>{warnings.push("Entra accounts unavailable.");return [];});
    });
    if (accounts.length>=20000) warnings.push("Entra lookup limited to 20,000 accounts.");
    const byLogin = new Map(accounts.filter(x=>x.userPrincipalName).map(x=>[x.userPrincipalName.toLowerCase(),x]));
    return {warnings,companies:r.companies,users:r.users.map(u=>{
      const account = byLogin.get(u.userName.toLowerCase());
      return {...u,entraEnabled:account?.accountEnabled,last:account?.signInActivity?.lastSuccessfulSignInDateTime};
    })};
  },
  "GET /api/business-central/usage":async c=>{
    const {hub,store,select} = await context(c);
    const src = {kind:"bc" as const,id:select("environment").name};
    const appId = await getSourceAppInsights(store,src);
    const ai = hub.use(APP_INSIGHTS);
    const pages = appId ? await sourceLoads(store,src,appId,{token:resource=>ai.tokens.token(resource),fetchImpl:ai.fetch}) : [];
    if (c.query.get("format")==="xlsx") return book(usageWorkbook([{env:src.id,signIns:[],pages}]),"bc-usage");
    return {connected:!!appId,canManage:can(c.ctx,c.access,"client.manage"),pages};
  },
  "PUT /api/business-central/insights":async c=>{
    const {store,select} = await context(c);
    const id = select("environment").name;
    const appId = (c.body as {appId?:unknown})?.appId;
    if (typeof appId!=="string" || appId && !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(appId)) throw new HttpError(400,"Enter a valid Application ID.");
    await setSourceAppInsights(store,{kind:"bc",id},appId);
    await writeAudit(c.store,c.ctx,{what:"bc.insights",clientId:c.ctx.clientId,environment:id,result:"ok",detail:{connected:!!appId}});
    return {connected:!!appId};
  }
};
