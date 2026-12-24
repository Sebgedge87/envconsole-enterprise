import { comparison } from "../../platform/storage/comparison.js";
import { queues,versions } from "./activity.js";
import { clientReport } from "../../platform/legacy/clientReport.js";
import { BUSINESS_CENTRAL } from "../../connectors/business-central/index.js";
import { APP_INSIGHTS } from "../../connectors/app-insights/index.js";
import { GRAPH, graphReader } from "../../connectors/graph/index.js";
import { bcReader } from "../../legacy/src/core/bcread.js";
import type { Finding } from "../../legacy/src/core/health.js";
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
    ...["queues","snapshots","environments","report","compare","users","usage","workbook","client"].map(path=>({method:"GET" as const,path:"/api/business-central/"+path,...access})),
    {method:"POST",path:"/api/business-central/snapshots",permission:"bc.run",feature:access.feature,changesClientSystem:false},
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

/** Permission sets that give wide access without being SUPER, with why each matters. */
export const WIDE_SETS:Record<string,string> = {
  "D365 FULL ACCESS":"full read and write to every table",
  "D365 BUS FULL ACCESS":"full read and write to business data",
  "D365 BUS PREMIUM":"full read and write to business data, including manufacturing and service",
  "SECURITY":"manage users and permission sets, so can give themselves anything",
  "D365 SECURITY":"manage users and permission sets, so can give themselves anything",
  "SUPER (DATA)":"full read and write to all data",
  "D365 EXTENSION MGT":"install and remove extensions",
  "D365 RAPIDSTART":"import data in bulk through configuration packages"
};

/** Enabled users with wide permission sets other than SUPER, as one finding. Pure. */
export function wideAccessFinding(users:{userName:string;displayName:string;enabled:boolean;permissions:{roleId:string;company:string}[]}[],production:boolean):Finding {
  const hits = users.filter(u=>u.enabled).map(u=>({u,sets:u.permissions.filter(p=>WIDE_SETS[p.roleId.toUpperCase()])})).filter(x=>x.sets.length);
  const security = hits.filter(x=>x.sets.some(p=>/SECURITY/.test(p.roleId.toUpperCase())));
  let rag:Finding["rag"] = "green";
  if (hits.length>10 || security.length>3) rag = production ? "red" : "amber";
  else if (hits.length>3 || security.length>1) rag = "amber";
  return {id:"bc-wide-access",area:"security",title:"Wide permission sets",rag,
    summary:hits.length ? `${hits.length} enabled ${hits.length===1?"user has":"users have"} permission sets with wide access (not counting SUPER); ${security.length} can manage security.` : "No enabled user has a wide permission set other than SUPER.",
    criteria:"Red (production): more than 10 users, or more than 3 who can manage security. Amber: more than 3 users, or more than 1 who can manage security. Sets: "+Object.keys(WIDE_SETS).join(", ")+".",
    evidence:hits.map(({u,sets})=>({label:u.displayName,detail:u.userName,person:true,group:[...new Set(sets.map(p=>`${p.roleId.toUpperCase()} (${p.company || "all companies"}): ${WIDE_SETS[p.roleId.toUpperCase()]}`))].join("; ")})),
    recommendation:"Give people permission sets for their job, keep the security sets for one or two administrators, and remove extension management and RapidStart once a project ends.",effort:"M"};
}

async function report(c:RouteCall) {
  const {read,admin,select,store} = await context(c);
  const env = select("environment");
  const [r,storage,history] = await Promise.all([bcEnvironmentReport(read,env,{admin}),
    admin ? bcStorage(read) : undefined,bcMonthlyAudits(store,env.name)]);
  const findings = [...bcFindings(r,storage),...(r.users.length ? [wideAccessFinding(r.users,env.type.toLowerCase()==="production")] : [])];
  const previous = history.find(h=>h.id<new Date().toISOString().slice(0,7));
  const open = new Set(previous?.open.map(f=>f.id));
  const checks = findings.map(f=>{
    const progressValue = () => {
      if (!previous || f.error) return "";
      if (f.rag==="green" && open.has(f.id)) return "Fixed";
      if (f.rag==="red" || f.rag==="amber") {
        if (open.has(f.id)) return "Still open";
        return "New";
      }
      return "";
    };
    return ({...f,progress:progressValue()});
  });
  return {env,admin,canCapture:can(c.ctx,c.access,"bc.run"),history:history.map(({id,score,red,amber})=>({id,score,red,amber})),apps:r.apps,updates:r.appUpdates,window:r.window,update:r.update,extensions:r.extensions,
    companies:r.companies,usedKb:storage?.usedKb[env.name],capacityKb:storage?.capacityKb,
    errors:[...r.errors,...(storage?.errors ?? []),...(admin?[]:[NO_ADMIN_NOTE])],
    checks,score:bcScore(findings.filter(f=>!f.error)),previous:previous?.id};
}

const book = (file:Buffer,name:string)=>({file,name:name+".xlsx",type:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"});

/** One deployment blocker or warning found when comparing a source and target BC environment. */
export interface BcDeploymentBlocker {
  severity: "blocker" | "warning";
  area: string;
  item: string;
  evidence: string;
  action: string;
}

const BC_APP_ID = "996def3d-b36c-4153-8607-a6fd3c01b89f";

function compareVersion(a?: string, b?: string): number {
  const pa = (a ?? "").split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = (b ?? "").split(".").map((n) => Number.parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** Identifies deployment blockers and warnings when promoting from source to target in Business Central. */
export function bcDeploymentBlockers(
  source: Awaited<ReturnType<typeof bcEnvironmentReport>>,
  target: Awaited<ReturnType<typeof bcEnvironmentReport>>
): BcDeploymentBlocker[] {
  const out: BcDeploymentBlocker[] = [];
  if (target.env.status && target.env.status.toLowerCase() !== "active") {
    out.push({
      severity: "blocker",
      area: "Environment state",
      item: target.env.name,
      evidence: `Target environment status is "${target.env.status}" (not Active).`,
      action: "Wait until the target environment is Active before deploying."
    });
  }
  if (source.env.version && target.env.version && compareVersion(source.env.version, target.env.version) > 0) {
    out.push({
      severity: "blocker",
      area: "Application version",
      item: `${source.env.name} → ${target.env.name}`,
      evidence: `Source is on ${source.env.version} while target is on ${target.env.version}.`,
      action: "Upgrade the target environment before deploying apps compiled against the newer runtime."
    });
  }
  for (const ext of source.extensions) {
    if (ext.publishedAs?.toLowerCase() === "dev") {
      out.push({
        severity: "warning",
        area: "Extension scope",
        item: ext.name,
        evidence: `Published as Dev (${ext.version}) in ${source.env.name}.`,
        action: "Package and publish as a Per-Tenant Extension (PTE) rather than a Dev-scoped extension."
      });
    }
  }
  for (const ext of target.extensions) {
    if (ext.installed === false) {
      out.push({
        severity: "blocker",
        area: "Uninstalled extension",
        item: ext.name,
        evidence: `Published (${ext.version}) in ${target.env.name} but not installed.`,
        action: "Install or remove the stale extension in the target environment before deploying."
      });
    }
  }
  const targetApps = new Map(target.apps.map((a) => [a.name.toLowerCase(), a]));
  for (const app of source.apps) {
    const t = targetApps.get(app.name.toLowerCase());
    if (!t) {
      out.push({
        severity: "warning",
        area: "Missing app",
        item: app.name,
        evidence: `Installed in ${source.env.name} (${app.version}) but not present in ${target.env.name}.`,
        action: "Install the dependency in the target environment if extensions rely on it."
      });
    } else if (compareVersion(app.version, t.version) > 0) {
      out.push({
        severity: "warning",
        area: "App version skew",
        item: app.name,
        evidence: `${source.env.name} has ${app.version}; ${target.env.name} has ${t.version}.`,
        action: "Update the app in the target environment so dependency versions match."
      });
    }
  }
  return out;
}

/** Live review reads only from the selected client's authorised environment list. */
export const BC_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/business-central/environments":async c=>(await context(c)).envs,
  "GET /api/business-central/report":report,
  "GET /api/business-central/queues":async c=>{
    const {read,select}=await context(c);
    return queues(read,select("environment"));
  },
  "GET /api/business-central/snapshots":async c=>comparison(c,"bc",(await context(c)).select("environment").name),
  "POST /api/business-central/snapshots":async c=>{
    const {read,select}=await context(c);
    const env=select("environment");
    return comparison(c,"bc",env.name,()=>versions(read,env));
  },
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
    ],{title:"Business Central · "+r.env.name,brand:(await c.directory.branding()).textColour!.slice(1)}),"business-central");
  },

  "GET /api/business-central/compare":async c=>{
    const {read,admin,select} = await context(c);
    const a = select("environment"), b = select("target");
    if (a.name===b.name) throw new HttpError(400,"Choose two different environments.");
    const [left,right] = await Promise.all([a,b].map(e=>bcEnvironmentReport(read,e,{admin})));
    const errors = [...left!.errors.map(e=>a.name+" · "+e),...right!.errors.map(e=>b.name+" · "+e),...(admin?[]:[NO_ADMIN_NOTE])];
    const blockers = bcDeploymentBlockers(left!, right!);
    const blockerNames = new Set(blockers.filter((x) => x.severity === "blocker").map((x) => x.item.toLowerCase()));
    return {errors,blockers,rows:compareBc(left!,right!).map(d=>{
      const impactValue = () => {
        if (errors.length) return "Check coverage";
        if (d.name==="Type" || d.name==="Update window") return "Configuration";
        if (d.kind==="Permission sets") return "Access review";
        return "Deployment review";
      };
      return ({...d,
      blocker: d.name === "Version" && blockers.some((x) => x.area === "Application version") || blockerNames.has(d.name.toLowerCase()),
      impact:impactValue()});
    })};
  },
  "GET /api/business-central/users":async c=>{
    const {read,hub,admin,select} = await context(c);
    const r = await bcEnvironmentReport(read,select("environment"),{admin});
    const warnings = [...r.errors];
    type Account = {userPrincipalName:string;accountEnabled?:boolean;signInActivity?:{lastSuccessfulSignInDateTime?:string}};
    const graph = graphReader(hub.use(GRAPH));
    const list = (full:boolean)=>graph.all<Account>("users?$top=500&$select=userPrincipalName,accountEnabled"+(full?",signInActivity":""),20000);
    const [accounts, bcSignIns] = await Promise.all([
      list(true).catch(()=>{
        warnings.push("Entra sign-ins unavailable.");
        return list(false).catch(()=>{warnings.push("Entra accounts unavailable.");return [];});
      }),
      graph.all<{userPrincipalName?:string;createdDateTime?:string}>(
        `auditLogs/signIns?$filter=appId eq '${BC_APP_ID}' and status/errorCode eq 0&$select=userPrincipalName,createdDateTime&$orderby=createdDateTime desc&$top=500`,
        5000
      ).catch(()=>{
        warnings.push("Per-user Business Central sign-in logs unavailable (needs AuditLog.Read.All).");
        return [];
      })
    ]);
    if (accounts.length>=20000) warnings.push("Entra lookup limited to 20,000 accounts.");
    const byLogin = new Map(accounts.filter(x=>x.userPrincipalName).map(x=>[x.userPrincipalName.toLowerCase(),x]));
    const lastBc = new Map<string,string>();
    for (const s of bcSignIns) {
      const upn = s.userPrincipalName?.toLowerCase();
      if (upn && s.createdDateTime && (!lastBc.has(upn) || s.createdDateTime > lastBc.get(upn)!)) lastBc.set(upn, s.createdDateTime);
    }
    return {warnings,companies:r.companies,users:r.users.map(u=>{
      const key = u.userName.toLowerCase();
      const account = byLogin.get(key);
      return {...u,entraEnabled:account?.accountEnabled,last:account?.signInActivity?.lastSuccessfulSignInDateTime,lastBcSignIn:lastBc.get(key)};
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
