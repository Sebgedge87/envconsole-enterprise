/** Adapt the original synthetic Microsoft services for an isolated Enterprise demo. */
import { collectDigest, DEFAULT_DIGEST_SOURCES, saveDigest } from "../../legacy/src/core/digest.js";
import { saveReleasePlans } from "../../legacy/src/core/releaseplans.js";
import { readMessageCenter, saveMessageCenter } from "../../legacy/src/core/messagecenter.js";
import { graphReader } from "../../legacy/src/core/graphread.js";
import { demoEnvironment, demoFetch } from "../../legacy/src/demo/demofetch.js";
import type { FetchLike } from "../connect/contract.js";
import type { OrgStore } from "../storage/store.js";
import type { TenantContext } from "../tenancy/context.js";
import { legacyStore } from "./bridge.js";

export const demoKinds=["dev","uat","prod"] as const;

/** The regular connector checks the address before this in-memory transport maps it to a fixture. */
export function demoTransport():FetchLike {
  const {fn,calls}=demoFetch();
  for(const kind of demoKinds) demoEnvironment("example-"+kind+".example.invalid","Example Manufacturing",kind);
  return async (url,options)=>{
    if(options.method==="POST" && url.startsWith("https://management.azure.com/providers/Microsoft.ResourceGraph/resources?")) return resourceGraphDemo(fn,(options as {body?:string}).body);
    if(options.method==="POST" && /^https:\/\/management\.azure\.com\/subscriptions\/[0-9a-f-]+\/providers\/Microsoft\.CostManagement\/query\?/.test(url)) return costDemo();
    if(options.method!=="GET") return new Response("Read-only demo",{status:405});
    const u=new URL(url);
    if(u.hostname==="example.sharepoint.com" && u.pathname.endsWith("/_api/web/RoleAssignments"))return Response.json({value:[{Member:{Title:"Example Owners"},RoleDefinitionBindings:[{Name:"Full Control"}]}]});
    if(u.hostname==="graph.microsoft.com" && u.pathname==="/v1.0/admin/serviceAnnouncement/healthOverviews")return Response.json({value:[
      {id:"d365",service:"Dynamics 365 Apps",status:"serviceOperational"},{id:"pa",service:"Power Apps",status:"serviceOperational"},
      {id:"flow",service:"Microsoft Power Automate",status:"serviceDegradation"},{id:"pp",service:"Power Platform",status:"serviceOperational"},
      {id:"bc",service:"Dynamics 365 Business Central",status:"serviceOperational"},{id:"entra",service:"Microsoft Entra",status:"serviceOperational"},
      {id:"exo",service:"Exchange Online",status:"serviceDegradation"},{id:"teams",service:"Microsoft Teams",status:"serviceOperational"}]});
    if(u.hostname==="graph.microsoft.com" && u.pathname==="/v1.0/admin/serviceAnnouncement/issues"){
      const h=(n:number)=>new Date(Date.now()-n*3600000).toISOString();
      const issue=(id:string,classification:string,service:string,title:string,impact:string,status:string,started:number,updated:number,resolved=false)=>({id,classification,service,title,impactDescription:impact,status,isResolved:resolved,startDateTime:h(started),lastModifiedDateTime:h(updated),...(resolved?{endDateTime:h(updated)}:{})});
      return Response.json({value:[
        issue("DEMO-01","incident","Microsoft Power Automate","Delayed cloud flows","Some flows may start late.","investigating",1,0),
        issue("DEMO-02","incident","Exchange Online","Delayed email delivery","Some messages arrive late.","serviceDegradation",5,2),
        issue("DEMO-03","advisory","Dynamics 365 Apps","Timeline doesn't load notes for some users","Users may see a blank timeline on accounts; refreshing the form is a workaround.","serviceDegradation",50,6),
        issue("DEMO-04","advisory","Power Apps","Model-driven app editor is slow to open","Opening the app designer can take up to two minutes.","investigating",30,20),
        issue("DEMO-05","advisory","Dynamics 365 Business Central","Bank statement import fails for some formats","Importing CAMT files may fail; use the previous format meanwhile.","restoringService",120,10),
        issue("DEMO-06","incident","Power Apps","Sign-in errors in canvas apps","Some users couldn't open canvas apps.","serviceRestored",72,48,true)
      ]});
    }
    if(u.hostname==="api.msrc.microsoft.com" && u.pathname==="/cvrf/v3.0/updates")return Response.json({value:[{ID:"2026-Dec",Alias:"2026-Dec",DocumentTitle:"December 2026 Security Updates (Demo)",Severity:"Critical",InitialReleaseDate:"2026-12-08T08:00:00Z",CurrentReleaseDate:"2026-12-08T08:00:00Z"}]});
    if(u.hostname==="api.msrc.microsoft.com" && u.pathname.startsWith("/cvrf/v3.0/cvrf/"))return Response.json({
      DocumentTitle:{Value:"December 2026 Security Updates (Demo)"},
      ProductTree:{FullProductName:[
        {ProductID:"P1",Value:"Microsoft Dynamics 365 Dataverse"},
        {ProductID:"P2",Value:"Microsoft SharePoint Server Subscription Edition"},
        {ProductID:"P3",Value:"Microsoft Azure App Service"}
      ]},
      Vulnerability:[
        {CVE:"CVE-2026-0001",Title:{Value:"Demo Dataverse elevation of privilege advisory"},ProductStatuses:[{Type:3,ProductID:["P1"]}],Threats:[{Type:3,Description:{Value:"Critical"},ProductID:["P1"]},{Type:0,Description:{Value:"Elevation of Privilege"},ProductID:["P1"]},{Type:1,Description:{Value:"Publicly Disclosed:Yes;Exploited:Yes"},ProductID:["P1"]}],CVSSScoreSets:[{BaseScore:8.8,ProductID:["P1"]}]},
        {CVE:"CVE-2026-0002",Title:{Value:"Demo SharePoint spoofing advisory"},ProductStatuses:[{Type:3,ProductID:["P2"]}],Threats:[{Type:3,Description:{Value:"Important"},ProductID:["P2"]},{Type:0,Description:{Value:"Spoofing"},ProductID:["P2"]}],CVSSScoreSets:[{BaseScore:7.1,ProductID:["P2"]}]},
        {CVE:"CVE-2026-0003",Title:{Value:"Demo Azure App Service information disclosure"},ProductStatuses:[{Type:3,ProductID:["P3"]}],Threats:[{Type:3,Description:{Value:"Moderate"},ProductID:["P3"]},{Type:0,Description:{Value:"Information Disclosure"},ProductID:["P3"]}],CVSSScoreSets:[{BaseScore:5.3,ProductID:["P3"]}]}
      ]
    });
    if(u.hostname==="api.powerplatform.com" && u.pathname==="/licensing/tenantCapacity")return Response.json({tenantCapacities:[
      {capacityType:"Database",capacityUnits:"MB",totalCapacity:102400,consumption:{actual:68768}},
      {capacityType:"File",capacityUnits:"MB",totalCapacity:266240,consumption:{actual:246864}},
      {capacityType:"Log",capacityUnits:"MB",totalCapacity:2048,consumption:{actual:2909}},
      {capacityType:"PowerAutomatePerProcess",capacityUnits:"Unit",totalCapacity:5,consumption:{actual:4}}
    ]});
    // Backups for Backups & copies: a few system backups and one manual one.
    if(u.hostname==="api.bap.microsoft.com" && /\/environments\/[^/]+\/backups$/.test(u.pathname)){
      const at=(d:number,h=2)=>new Date(Date.UTC(new Date().getUTCFullYear(),new Date().getUTCMonth(),new Date().getUTCDate()-d,h)).toISOString();
      return Response.json({value:[0,1,2,3,4,5,6].map(d=>({backupPointDateTime:at(d),backupExpiryDateTime:at(d-28)})).concat([{backupPointDateTime:at(9,16),backupExpiryDateTime:at(9-28,16),label:"Before the November release",notes:"Taken before importing Sales 2.4",createdBy:{displayName:"Sam Example"}} as never])});
    }
    if(u.hostname==="api.bap.microsoft.com" && /\/environments\/[^/]+\/recommendations$/.test(u.pathname))return Response.json({value:[{id:"demo-rec-1",properties:{title:"Enable Solution Checker enforcement in Managed Environments",category:"Governance",severity:"Medium",status:"Active",description:"Set Solution Checker mode to Block for production deployments."}}]});
    if(u.hostname==="api.bap.microsoft.com" && /\/environments\/[^/]+\/storage\/tables$/.test(u.pathname))return Response.json({value:[
      {tableName:"AsyncOperationBase",databaseSizeInMb:412.5,fileSizeInMb:0,logSizeInMb:18.2,measuredOn:new Date().toISOString()},
      {tableName:"AnnotationBase",databaseSizeInMb:35.0,fileSizeInMb:620.4,logSizeInMb:0,measuredOn:new Date().toISOString()},
      {tableName:"AccountBase",databaseSizeInMb:148.0,fileSizeInMb:12.5,logSizeInMb:4.1,measuredOn:new Date().toISOString()},
      {tableName:"AuditBase",databaseSizeInMb:0,fileSizeInMb:0,logSizeInMb:2140.0,measuredOn:new Date().toISOString()},
      {tableName:"PluginTraceLogBase",databaseSizeInMb:96.3,fileSizeInMb:0,logSizeInMb:0,measuredOn:new Date().toISOString()},
      {tableName:"ActivityMimeAttachmentBase",databaseSizeInMb:3.2,fileSizeInMb:1480.0,logSizeInMb:0,measuredOn:new Date().toISOString()}
    ]});
    if(u.pathname.includes("/synapselinkprofiles"))return Response.json({value:[
      {synapselinkprofileid:"00000000-0000-4000-8000-000000001001",name:"Finance Lakehouse (Demo)",uniquename:"fin_lake_demo",profilestate:1,profiletype:0,destinationsyncstate:2,profileupdatedtime:new Date(Date.now()-1800000).toISOString(),statecode:0}
    ]});
    if(u.pathname.includes("/synapselinkprofileentitystates"))return Response.json({value:[
      {synapselinkprofileentitystateid:"00000000-0000-4000-8000-000000002001",entityname:"account",_profile_value:"00000000-0000-4000-8000-000000001001",syncstate:4,metadatastate:8,lastsynceddatatime:new Date(Date.now()-900000).toISOString(),crmrecordcount:4200,lakerecordcount:4200,statecode:0},
      {synapselinkprofileentitystateid:"00000000-0000-4000-8000-000000002002",entityname:"incident",_profile_value:"00000000-0000-4000-8000-000000001001",syncstate:4,metadatastate:8,lastsynceddatatime:new Date(Date.now()-36*3600000).toISOString(),crmrecordcount:980,lakerecordcount:980,statecode:0}
    ]});
    if(u.pathname.includes("/synapselinkexternaltablestates"))return Response.json({value:[]});
    if(u.pathname.endsWith("/audits") && u.searchParams.get("$filter")?.includes("operation eq 4")){
      let daysAgo;
      if (u.hostname.includes("-uat.")) daysAgo = 220;
      else if (u.hostname.includes("-dev.")) daysAgo = 5;
      else daysAgo = 0;
      return Response.json({value:[{createdon:new Date(Date.now()-daysAgo*86400000).toISOString()}]});
    }
    // Custom classic (SSRS) reports for the health check's XSLT finding; none in DEV.
    if(u.pathname.endsWith("/reports") && u.searchParams.get("$filter")?.includes("reporttypecode eq 1"))return Response.json({value:u.hostname.includes("-dev.")?[]:[{reportid:id(5001)},{reportid:id(5002)},{reportid:id(5003)}]});
    const rd=recordsDemo(u);
    if(rd)return Response.json(rd);
    const sc=secureScoreDemo(u);
    if(sc)return Response.json(sc);
    const dl=docLocationsDemo(u);
    if(dl)return dl;
    const ts=tenantSecurityDemo(u);
    if(ts)return Response.json(ts);
    const cr=codeReviewDemo(u);
    if(cr)return Response.json(cr);
    const dm=modelDemo(u);
    if(dm)return Response.json(dm);
    const dc=datacheckDemo(u);
    if(dc)return Response.json(dc);
    // Free up storage: counts of old records (audit logs over the aggregate limit, as in a busy production).
    if(u.pathname.includes("RetrieveTotalRecordCount") && decodeURIComponent(u.search).includes("'audit'"))
      return Response.json({EntityRecordCountCollection:{Keys:["asyncoperation","audit","activitymimeattachment","plugintracelog"],Values:[245000,96000,5400,18200]}});
    const old=/\/(audits|asyncoperations|activitymimeattachments|plugintracelogs)$/.exec(u.pathname);
    if(old && u.searchParams.get("fetchXml")?.includes('aggregate="true"')){
      if(old[1]==="audits" && u.hostname.startsWith("example-prod."))return Response.json({error:{message:"AggregateQueryRecordLimit exceeded. Cannot perform this operation."}},{status:400});
      return Response.json({value:[{n:({audits:38200,asyncoperations:61250,activitymimeattachments:2310,plugintracelogs:12900} as Record<string,number>)[old[1]!]}]});
    }
    if(u.pathname.endsWith("/organizations")&&decodeURIComponent(u.search).includes("orgdborgsettings"))
      return Response.json({value:[{orgdborgsettings:u.hostname.includes("-uat.")?"<OrgSettings></OrgSettings>":"<OrgSettings><EnableIpBasedFirewallRule>true</EnableIpBasedFirewallRule><EnableIpBasedFirewallRuleInAuditMode>true</EnableIpBasedFirewallRuleInAuditMode><AllowedIpRangeForFirewall>198.51.100.0/24,203.0.113.0/24</AllowedIpRangeForFirewall></OrgSettings>"}]});
    const ai=aiDemo(u);
    if(ai)return Response.json(ai);
    const cols=colSecurityDemo(u);
    if(cols)return Response.json(cols);
    const scripts=clientScriptDemo(u);
    if(scripts)return Response.json(scripts);
    const pipes=pipelinesDemo(u);
    if(pipes)return Response.json(pipes,{status:(pipes as {error?:unknown}).error?404:200});
    const mail=mailboxDemo(u);
    if(mail)return Response.json(mail);
    const dup=duplicatesDemo(u);
    if(dup)return Response.json(dup);
    const forget=forgetDemo(u);
    if(forget)return Response.json(forget);
    const roles=rolesDemo(u);
    if(roles)return Response.json(roles);
    const match=/^example-(dev|uat|prod)\.crm11\.dynamics\.com$/.exec(u.hostname);
    if(match) u.hostname="example-"+match[1]+".example.invalid";
    try {
      const response=await fn(u,options);
      if (u.hostname==="graph.microsoft.com" && u.pathname==="/v1.0/subscribedSkus") {
        const {value}=await response.json() as {value:{consumedUnits:number}[]};
        return Response.json({value:value.map((sku,index)=>({...sku,skuId:"00000000-0000-4000-8000-"+String(index+1).padStart(12,"0")}))});
      }
      if (u.hostname==="graph.microsoft.com" && u.pathname==="/v1.0/users" && u.searchParams.get("$filter")?.includes("assignedLicenses/any")) {
        const index=Number(u.searchParams.get("$filter")?.match(/(\d{12})/)?.[1]);
        const count=[38,22,9][index-1]??0;
        return Response.json({value:Array.from({length:count},(_,i)=>({userPrincipalName:"user"+(i+1)+"@example.com",displayName:"Example user "+(i+1),accountEnabled:true}))});
      }
      // The admin API lists the demo environments at the addresses the console knows them by.
      if (u.hostname==="api.bap.microsoft.com" && /\/scopes\/admin\/environments$/.test(u.pathname) && response.ok){
        const body=JSON.parse((await response.text()).replace(/example-(dev|uat|prod)\.example\.invalid/g,"example-$1.crm11.dynamics.com")) as {value?:{properties?:{linkedEnvironmentMetadata?:{instanceUrl?:string;backgroundOperationsState?:string};states?:{runtime?:{id?:string}}}}[]};
        // UAT is in administration mode with background operations stopped, for Administration mode.
        for(const e of body.value??[]){
          const meta=e.properties?.linkedEnvironmentMetadata;
          if(!meta?.instanceUrl)continue;
          const uat=meta.instanceUrl.includes("example-uat.");
          meta.backgroundOperationsState=uat?"Disabled":"Enabled";
          if(uat && e.properties)e.properties.states={runtime:{id:"AdminMode"}};
          // Managed Environments settings: production is managed with open sharing and the firewall in audit mode.
          const gov=(e.properties as {governanceConfiguration?:{protectionLevel?:string;settings?:unknown}}|undefined)?.governanceConfiguration;
          if(gov?.protectionLevel==="Standard")gov.settings={extendedSettings:uat?{limitSharingMode:"excludeSharingToSecurityGroups",maxLimitUserSharing:"20",solutionCheckerMode:"warn",excludeEnvironmentFromAnalysis:"true"}:{limitSharingMode:"noLimit",maxLimitUserSharing:"-1",solutionCheckerMode:"block",excludeEnvironmentFromAnalysis:"false"}};
        }
        return Response.json(body);
      }
      return response;
    }
    finally { calls.length=0; }
  };
}

/** Give the demo client historical figures and an edition without collecting external feeds. */
export async function seedDemo(store:OrgStore,ctx:TenantContext) {
  const kept=legacyStore(store,ctx);
  const now=new Date();
  for(let i=0;i<6;i++){
    const month=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth()-6+i,1)).toISOString().slice(0,7);
    await kept.putRecord("licences|all",month,{month,holders:125-i*2,reclaim:12-i,light:4,check:1,at:month+"-01"});
    await store.putRecord("client/example/usage-perf/prod",month,{month,avgMs:2650-i*175,p95Ms:4020-i*200,views:1800+i*125,users:95+i});
  }
  // Quotas & limits: two weeks of shares so the trend shows (today's comes from the warm-up check).
  for(let i=14;i>=1;i--){
    const date=new Date(now.getTime()-i*86400000).toISOString().slice(0,10);
    await store.putRecord("client/example/quotas/history",date,{date,pct:{"capacity:database":Math.round(620+(14-i)*4)/10,"capacity:file":Math.round(880+(14-i)*4)/10,"capacity:log":Math.round(1200+(14-i)*15)/10,"capacity:powerautomateperprocess":i>7?60:80,"licence:DYN365_ENTERPRISE_SALES":80+(i%3)}});
  }
  await kept.putState("improvements:settings",JSON.stringify({licenceCost:40,currency:"GBP",hourlyRate:65}));
  await store.putRecord("client/example/vulnerabilities/disclosures","demo-disc-1",{
    id:"demo-disc-1",cve:"CVE-2026-0001",reference:"DEMO-SEC-14",title:"Review Dataverse security update window",
    platform:"dataverse",severity:"Critical",status:"investigating",authorisedBy:"Sam Example",owner:"Alex Example",
    dueDate:new Date(now.getTime()+14*86400000).toISOString().slice(0,10),notes:"Fictional demo disclosure record.",
    updatedAt:now.toISOString(),updatedBy:"demo-setup"
  });
  // Seed 3 saved Tenant capacity snapshots across the last 14 days so 30-day history, allowances,
  // inactive non-prod detection and all report exports (Word/Excel/Power BI/HTML BI) work out of the box.
  for(const offsetDays of [14,7,0]){
    const snapDate=new Date(now.getTime()-offsetDays*86400000);
    const day=snapDate.toISOString().slice(0,10);
    const growth=(14-offsetDays)*120;
    const prodDb=42100+growth, prodFile=158400+growth*2, prodLog=1820+Math.round(growth/4);
    const uatDb=18400, uatFile=64200, uatLog=690;
    const devDb=8268, devFile=24264, devLog=399;
    const totDb=prodDb+uatDb+devDb, totFile=prodFile+uatFile+devFile, totLog=prodLog+uatLog+devLog;
    const totAll=totDb+totFile+totLog;
    const uatSignIn=new Date(snapDate.getTime()-220*86400000).toISOString();
    const devSignIn=new Date(snapDate.getTime()-5*86400000).toISOString();
    const prodSignIn=new Date(snapDate.getTime()-3600000).toISOString();
    const allowance={
      database:{used:totDb,total:102400,remaining:102400-totDb},
      file:{used:totFile,total:266240,remaining:266240-totFile},
      log:{used:totLog,total:2048,remaining:2048-totLog},
      total:{used:totAll,total:370688,remaining:370688-totAll}
    };
    const environments=[
      {id:"prod",name:"Example Manufacturing · Production",kind:"Production",database:prodDb,file:prodFile,log:prodLog,total:prodDb+prodFile+prodLog,records:482150,coverage:"Storage and measured tables",updated:day,lastSignIn:prodSignIn,signInSource:"signin",inactiveDays:0},
      {id:"uat",name:"Example Manufacturing · UAT",kind:"Sandbox",database:uatDb,file:uatFile,log:uatLog,total:uatDb+uatFile+uatLog,records:215400,coverage:"Storage and measured tables",updated:day,lastSignIn:uatSignIn,signInSource:"signin",inactiveDays:220},
      {id:"dev",name:"Example Manufacturing · Dev",kind:"Sandbox",database:devDb,file:devFile,log:devLog,total:devDb+devFile+devLog,records:64320,coverage:"Storage and measured tables",updated:day,lastSignIn:devSignIn,signInSource:"signin",inactiveDays:5}
    ];
    const tables=[
      {id:"prod",environment:"Example Manufacturing · Production",table:"asyncoperation",name:"System Jobs",database:412.5,file:0,log:18.2,records:184200,measured:day},
      {id:"prod",environment:"Example Manufacturing · Production",table:"annotation",name:"Notes & Attachments",database:35,file:620.4,log:0,records:92400,measured:day},
      {id:"prod",environment:"Example Manufacturing · Production",table:"account",name:"Account",database:148,file:12.5,log:4.1,records:42800,measured:day},
      {id:"uat",environment:"Example Manufacturing · UAT",table:"asyncoperation",name:"System Jobs",database:280,file:0,log:14.5,records:121000,measured:day},
      {id:"uat",environment:"Example Manufacturing · UAT",table:"annotation",name:"Notes & Attachments",database:22,file:410,log:0,records:54000,measured:day},
      {id:"dev",environment:"Example Manufacturing · Dev",table:"account",name:"Account",database:64,file:4.2,log:1.8,records:18200,measured:day}
    ];
    const recommendations=[
      {id:"overage-log",priority:"high",category:"Capacity overage",environment:"Tenant-wide",reclaimableMb:totLog-2048,title:"Log storage is over tenant allowance",detail:`Log storage is ${totLog.toLocaleString("en-GB")} MB against a 2,048 MB allowance (over by ${(totLog-2048).toLocaleString("en-GB")} MB).`,action:"Delete old audit log partitions in Power Platform Admin Center, reduce auditing on noisy tables/columns, or add log capacity add-ons."},
      {id:"inactive-uat",priority:"high",category:"Unused environment",environment:"Example Manufacturing · UAT",reclaimableMb:uatDb+uatFile+uatLog,title:"Non-production environment unused for over 6 months",detail:"Example Manufacturing · UAT (Sandbox) last recorded a sign-in 220 days ago and uses 83,290 MB.",action:"Confirm with the environment owner whether Example Manufacturing · UAT can be backed up and deleted, or reset to a minimal copy."},
      {id:"async-prod",priority:"medium",category:"System jobs",environment:"Example Manufacturing · Production",reclaimableMb:412.5,title:"Large System Jobs (asyncoperation) table",detail:"asyncoperation holds 184,200 rows and 412.5 MB in Production.",action:"Configure a recurring Bulk Record Deletion job for succeeded system jobs older than 30 days and turn on 'Automatically delete completed workflow jobs'."}
    ];
    await store.putRecord("client/example/capacity-tenant",day,{
      at:snapDate.toISOString(),
      client:"Example Manufacturing (Demo)",
      tenant:"00000000-0000-4000-8000-000000000001",
      warnings:[],
      totals:{database:totDb,file:totFile,log:totLog,total:totAll,records:761870},
      allowance,
      environments,
      tables,
      recommendations
    });
  }
  const {fn}=demoFetch();
  await saveDigest(kept,await collectDigest(DEFAULT_DIGEST_SOURCES,{fetchImpl:fn}));
  const graph=graphReader({token:async()=>"fictional"},fn);
  await saveMessageCenter(kept,{checkedAt:now.toISOString(),messages:await readMessageCenter(graph)});
  // AI at Work roadmap items (it replaced release plans in late 2026), made up for the demo.
  const inMonths=(n:number)=>{const d=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth()+n,1));return d.toLocaleDateString("en-US",{month:"long",year:"numeric",timeZone:"UTC"});};
  await saveReleasePlans(kept,[
    {id:"example-controls",product:"Power Apps",feature:"Modern form controls for accounts",enabledFor:"Users, automatically",wave:"Rolling out",ga:new Date(now.getTime()+21*86400000).toISOString().slice(0,10)},
    {id:"aiatwork-900201",product:"Dynamics 365 Sales",feature:"Copilot summaries on opportunity forms",enabledFor:"Users, automatically",wave:"Rolling out",ga:inMonths(1)},
    {id:"aiatwork-900202",product:"Dynamics 365 Customer Service",feature:"Case views get inline editing in the grid",enabledFor:"",wave:"In development",preview:inMonths(2),ga:inMonths(4)},
    {id:"aiatwork-900203",product:"Power Automate",feature:"Cloud flows run history keeps 60 days",enabledFor:"Admins, automatically",wave:"In development",ga:inMonths(3)},
    {id:"aiatwork-900204",product:"Microsoft Dataverse",feature:"Plug-in steps show their average duration in the maker portal",enabledFor:"",wave:"In development",ga:inMonths(6)},
    {id:"aiatwork-900205",product:"Dynamics 365 Sales",feature:"Lead scoring uses the new model for every lead",enabledFor:"Users, automatically",wave:"In development",ga:inMonths(8)}
  ],"AI at Work roadmap (fictional demo)");
}

const FORGET_TABLES:Record<string,[string,string,string]>={contact:["Contact","contacts","contactid"],incident:["Case","incidents","incidentid"],annotation:["Note","annotations","annotationid"]};
/** Demo tables with auditing on: notes are left off so the page shows both. */
const FORGET_AUDITED=new Set(["contact","incident"]);
const FORGET_COLUMNS:Record<string,[string,string,number?][]>={
  contact:[["firstname","String",50],["lastname","String",50],["emailaddress1","String",100],["telephone1","String",50],["mobilephone","String",50],["address1_line1","String",250],["address1_city","String",80],["address1_postalcode","String",20],["birthdate","DateTime"],["description","Memo"],["jobtitle","String",100],["creditlimit","Money"]],
  incident:[["title","String",200],["description","Memo"],["productserialnumber","String",100]],
  annotation:[["subject","String",500],["notetext","Memo"]]
};
const id=(n:number)=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
/** Fictional rows for the right-to-be-forgotten page: one person, two cases, notes. */
/** Demo tables for Data model › From apps: [logical, display, custom, MetadataId number, apps by unique name]. */
const MODEL_TABLES:[string,string,boolean,number,string[]][]=[
  ["account","Account",false,7001,["ex_OrderApp","msdynce_saleshub","msdynce_CustomerServiceHub"]],
  ["contact","Contact",false,7002,["ex_OrderApp","msdynce_saleshub","msdynce_CustomerServiceHub"]],
  ["opportunity","Opportunity",false,7003,["msdynce_saleshub"]],
  ["incident","Case",false,7004,["msdynce_CustomerServiceHub"]],
  ["ex_order","Order",true,7005,["ex_OrderApp"]],
  ["ex_orderline","Order line",true,7006,["ex_OrderApp"]],
  ["ex_product","Product",true,7007,["ex_OrderApp"]]
];
/** Demo lookups: [child table, lookup column, parent table, relationship, delete rule]. */
const MODEL_LOOKUPS:[string,string,string,string,string][]=[
  ["contact","parentcustomerid","account","contact_customer_accounts","Cascade"],
  ["opportunity","customerid","account","opportunity_customer_accounts","Restrict"],
  ["incident","customerid","account","incident_customer_accounts","Cascade"],
  ["incident","primarycontactid","contact","contact_as_primary_contact","RemoveLink"],
  ["ex_order","ex_accountid","account","ex_account_order","Restrict"],
  ["ex_order","ex_contactid","contact","ex_contact_order","RemoveLink"],
  ["ex_orderline","ex_orderid","ex_order","ex_order_orderline","Cascade"],
  ["ex_orderline","ex_productid","ex_product","ex_product_orderline","Restrict"]
];
const MODEL_APP_IDS:Record<string,number>={ex_OrderApp:7101,msdynce_saleshub:7102,msdynce_CustomerServiceHub:7103};

/** Answers Data model › From apps reads in the demo: apps, the tables they use, columns, lookups, choices, keys and solutions. */
function modelDemo(u:URL):unknown {
  if(!/\.crm11\.dynamics\.com$/.test(u.hostname))return undefined;
  const p=decodeURIComponent(u.pathname), q=decodeURIComponent(u.search);
  const lab=(l:string)=>({UserLocalizedLabel:{Label:l}});
  if(p.endsWith("/appmodules"))return {value:[["ex_OrderApp","Order management",false],["msdynce_saleshub","Sales Hub",true],["msdynce_CustomerServiceHub","Customer Service Hub",true]].map(([un,name,m])=>({appmoduleid:id(MODEL_APP_IDS[un as string]!),appmoduleidunique:id(MODEL_APP_IDS[un as string]!+100),name,uniquename:un,ismanaged:m}))};
  if(p.endsWith("/appmodulecomponents"))return {value:MODEL_TABLES.flatMap(([,, ,n,apps])=>apps.map(a=>({objectid:id(n),_appmoduleidunique_value:id(MODEL_APP_IDS[a]!+100)})))};
  if(p.endsWith("/EntityDefinitions") && q.startsWith("?$select=MetadataId"))return {value:MODEL_TABLES.map(([t,d,c,n])=>({MetadataId:id(n),LogicalName:t,SchemaName:c?t.replace(/^ex_(\w)/,(_,x:string)=>"ex_"+x.toUpperCase()):t[0]!.toUpperCase()+t.slice(1),
    LogicalCollectionName:t+"s",DisplayName:lab(d),DisplayCollectionName:lab(d+"s"),Description:lab(`${d} records`),IsCustomEntity:c,IsManaged:!c,OwnershipType:"UserOwned",IsAuditEnabled:{Value:true},
    IsActivity:false,HasNotes:true,HasActivities:!c,ObjectTypeCode:c?10000+n-7000:n-7000,PrimaryIdAttribute:t+"id",PrimaryNameAttribute:c||t==="account"?"name":t==="contact"?"fullname":"title",ModifiedOn:new Date(Date.now()-(n-7000)*86400000*3).toISOString(),IsIntersect:false,IsPrivate:false}))};
  if(p.endsWith("/solutioncomponents") && q.includes("componenttype eq 1"))return {value:MODEL_TABLES.filter(([,,c])=>c).map(([,,,n])=>({objectid:id(n),solutionid:{uniquename:"ExampleOrders",friendlyname:"Example orders",version:"2.3.1.0"}}))};
  const m=/EntityDefinitions\(LogicalName='(\w+)'\)(\/.*)?$/.exec(p);
  const t=m?MODEL_TABLES.find(x=>x[0]===m[1]):undefined;
  if(!m||!t)return undefined;
  const [logical,,custom]=t;
  if(!m[2] && q.includes("Keys(")){
    const a=(n:string,type:string,c=custom,extra:Record<string,unknown>={})=>({LogicalName:n,SchemaName:n,DisplayName:lab(n.replace(/^ex_/,"").replace(/id$/,"")),AttributeType:type,AttributeTypeName:{Value:type+"Type"},RequiredLevel:{Value:"None"},IsCustomAttribute:c,IsSecured:false,SourceType:0,AttributeOf:null,...extra});
    const lookups=MODEL_LOOKUPS.filter(l=>l[0]===logical);
    const attrs=[a(logical+"id","Uniqueidentifier",false,{RequiredLevel:{Value:"SystemRequired"}}),a(custom||logical==="account"?"name":logical==="contact"?"fullname":"title","String",false,{RequiredLevel:{Value:"ApplicationRequired"}}),
      a("statecode","State",false),a("statuscode","Status",false),a("ownerid","Owner",false),a("createdon","DateTime",false),a("modifiedon","DateTime",false),
      ...lookups.map(l=>a(l[1],"Lookup",l[1].startsWith("ex_"))),
      ...(logical==="ex_order"?[a("ex_stage","Picklist"),a("ex_total","Money",true,{SourceType:2}),a("ex_ordernumber","String",true,{RequiredLevel:{Value:"ApplicationRequired"}})]:[]),
      ...(logical==="ex_product"?[a("ex_sku","String"),a("ex_price","Money")]:[]),
      ...(logical==="ex_orderline"?[a("ex_quantity","Integer"),a("ex_linetotal","Money",true,{SourceType:1})]:[]),
      ...(custom?[]:[a("ex_region","Picklist",true)])];
    return {Attributes:attrs,
      ManyToOneRelationships:lookups.map(l=>({SchemaName:l[3],ReferencedEntity:l[2],ReferencingEntity:l[0],ReferencingAttribute:l[1],IsCustomRelationship:l[3].startsWith("ex_"),IsManaged:!l[3].startsWith("ex_"),CascadeConfiguration:{Delete:l[4],Assign:"NoCascade",Share:"NoCascade",Reparent:"NoCascade"}})),
      ManyToManyRelationships:logical==="ex_product"?[{SchemaName:"ex_product_account",Entity1LogicalName:"ex_product",Entity2LogicalName:"account",IntersectEntityName:"ex_product_account",IsCustomRelationship:true,IsManaged:false}]:[],
      Keys:logical==="ex_order"?[{LogicalName:"ex_ordernumberkey",DisplayName:lab("Order number"),KeyAttributes:["ex_ordernumber"]}]:logical==="ex_product"?[{LogicalName:"ex_skukey",DisplayName:lab("SKU"),KeyAttributes:["ex_sku"]}]:[]};
  }
  if(m[2]?.endsWith("PicklistAttributeMetadata") && !m[2].includes("MultiSelect"))return {value:logical==="ex_order"?[{LogicalName:"ex_stage",OptionSet:{Options:[[1,"Draft"],[2,"Confirmed"],[3,"Shipped"],[4,"Invoiced"]].map(([v,l])=>({Value:v,Label:lab(l as string)}))}}]:custom?[]:[{LogicalName:"ex_region",OptionSet:{Options:[[100000000,"North"],[100000001,"South"],[100000002,"Midlands"]].map(([v,l])=>({Value:v,Label:lab(l as string)}))}}]};
  if(m[2]?.endsWith("StringAttributeMetadata"))return {value:[{LogicalName:custom||logical==="account"?"name":logical==="contact"?"fullname":"title",MaxLength:160},...(logical==="ex_order"?[{LogicalName:"ex_ordernumber",MaxLength:20}]:[]),...(logical==="ex_product"?[{LogicalName:"ex_sku",MaxLength:40}]:[])]};
  if(m[2]?.includes("/Attributes/Microsoft.Dynamics.CRM."))return {value:[]};
  return undefined;
}

/** Answers Duplicate records reads in the demo: active accounts and contacts, a few of them repeated. */
/** Accounts, contacts and what links to them, for Linked records. */
function recordsDemo(u:URL):unknown {
  const p=decodeURIComponent(u.pathname), q=decodeURIComponent(u.search);
  const id=(n:number)=>"00000000-0000-4000-8000-00000000e"+String(n).padStart(3,"0");
  const FV="@OData.Community.Display.V1.FormattedValue", LN="@Microsoft.Dynamics.CRM.lookuplogicalname";
  const ago=(d:number)=>new Date(Date.now()-d*86400000).toISOString();
  const look=(k:string,table:string,i:string,name:string)=>({[`_${k}_value`]:i,[`_${k}_value${LN}`]:table,[`_${k}_value${FV}`]:name});
  const accounts=[
    {accountid:id(1),name:"Northwind Traders",emailaddress1:"info@northwind.example.com",accountnumber:"ACC-1001",address1_city:"Leeds",statecode:0,[`statecode${FV}`]:"Active",modifiedon:ago(3),...look("primarycontactid","contact",id(11),"Sam Example"),...look("ownerid","systemuser",id(90),"Alex Example")},
    {accountid:id(2),name:"Northwind Traders (Leeds)",emailaddress1:"leeds@northwind.example.com",accountnumber:"ACC-1044",address1_city:"Leeds",statecode:0,[`statecode${FV}`]:"Active",modifiedon:ago(40),...look("parentaccountid","account",id(1),"Northwind Traders")}
  ];
  const contacts=[
    {contactid:id(11),fullname:"Sam Example",emailaddress1:"sam@northwind.example.com",address1_city:"Leeds",statecode:0,[`statecode${FV}`]:"Active",modifiedon:ago(5),...look("parentcustomerid","account",id(1),"Northwind Traders")},
    {contactid:id(12),fullname:"Jo Example",emailaddress1:"jo@northwind.example.com",address1_city:"York",statecode:0,[`statecode${FV}`]:"Active",modifiedon:ago(12),...look("parentcustomerid","account",id(1),"Northwind Traders")}
  ];
  const meta=(l:string,set:string,pid:string,pname:string,label:string,act=false)=>({LogicalName:l,EntitySetName:set,PrimaryIdAttribute:pid,PrimaryNameAttribute:pname,DisplayName:{UserLocalizedLabel:{Label:label}},IsActivity:act});
  if(p.endsWith("/EntityDefinitions")&&q.includes("EntitySetName,PrimaryIdAttribute"))return {value:[
    meta("account","accounts","accountid","name","Account"),meta("contact","contacts","contactid","fullname","Contact"),meta("opportunity","opportunities","opportunityid","name","Opportunity"),
    meta("incident","incidents","incidentid","title","Case"),meta("activitypointer","activitypointers","activityid","subject","Activity",true),meta("email","emails","activityid","subject","Email",true),meta("list","lists","listid","listname","Marketing list")
  ]};
  const table=/EntityDefinitions\(LogicalName='(account|contact)'\)/.exec(p)?.[1];
  if(table&&p.endsWith("LookupAttributeMetadata"))return {value:[{LogicalName:"primarycontactid",DisplayName:{UserLocalizedLabel:{Label:"Primary contact"}}},{LogicalName:"parentaccountid",DisplayName:{UserLocalizedLabel:{Label:"Parent account"}}},{LogicalName:"parentcustomerid",DisplayName:{UserLocalizedLabel:{Label:"Company name"}}}]};
  if(table&&p.endsWith("/OneToManyRelationships"))return {value:table==="account"?[
    {SchemaName:"contact_customer_accounts",ReferencingEntity:"contact",ReferencingAttribute:"parentcustomerid"},
    {SchemaName:"account_parent_account",ReferencingEntity:"account",ReferencingAttribute:"parentaccountid"},
    {SchemaName:"opportunity_customer_accounts",ReferencingEntity:"opportunity",ReferencingAttribute:"customerid"},
    {SchemaName:"incident_customer_accounts",ReferencingEntity:"incident",ReferencingAttribute:"customerid"},
    {SchemaName:"Account_ActivityPointers",ReferencingEntity:"activitypointer",ReferencingAttribute:"regardingobjectid"}
  ]:[
    {SchemaName:"incident_customer_contacts",ReferencingEntity:"incident",ReferencingAttribute:"customerid"},
    {SchemaName:"Contact_ActivityPointers",ReferencingEntity:"activitypointer",ReferencingAttribute:"regardingobjectid"}
  ]};
  if(table&&p.endsWith("/ManyToManyRelationships"))return {value:[{SchemaName:`list${table}_association`,Entity1LogicalName:table,Entity2LogicalName:"list",Entity1NavigationPropertyName:`list${table}_association`,Entity2NavigationPropertyName:`list${table}_association`}]};
  const counted=(rows:unknown[])=>({value:rows,"@odata.count":rows.length});
  const one=/\/(accounts|contacts)\(([0-9a-f-]{36})\)(\/\w+)?$/.exec(p);
  if(one){
    const rec=(one[1]==="accounts"?accounts:contacts).find(r=>Object.values(r).includes(one[2]!));
    if(!rec)return undefined;
    if(one[3])return counted([{listid:id(70),listname:"Spring trade show 2026",statecode:0,modifiedon:ago(60)},{listid:id(71),listname:"Newsletter",statecode:0,modifiedon:ago(9)}]);
    return rec;
  }
  if(/\/(accounts|contacts)$/.test(p)&&q.includes("contains(")){
    const term=(/contains\(\w+,'([^']*)'\)/.exec(q)?.[1]??"").toLowerCase();
    const list=p.endsWith("/accounts")?accounts:contacts;
    return {value:list.filter(r=>Object.values(r).some(v=>typeof v==="string"&&v.toLowerCase().includes(term)))};
  }
  const by=(k:string)=>new RegExp(`_${k}_value eq ([0-9a-f-]{36})`).exec(q)?.[1];
  if(p.endsWith("/contacts")&&by("parentcustomerid"))return counted(contacts.filter(c=>(c as Record<string,unknown>)._parentcustomerid_value===by("parentcustomerid")));
  if(p.endsWith("/accounts")&&by("parentaccountid"))return counted(accounts.filter(a=>(a as Record<string,unknown>)._parentaccountid_value===by("parentaccountid")));
  if(p.endsWith("/opportunities")&&by("customerid")===id(2))return counted([{opportunityid:id(32),name:"Leeds site service plan",statecode:0,[`statecode${FV}`]:"Open",modifiedon:ago(20)}]);
  if(p.endsWith("/opportunities")&&by("customerid")===id(1))return counted([{opportunityid:id(30),name:"Conveyor upgrade 2027",statecode:0,[`statecode${FV}`]:"Open",modifiedon:ago(2)},{opportunityid:id(31),name:"Spare parts contract",statecode:1,[`statecode${FV}`]:"Won",modifiedon:ago(90)}]);
  if(p.endsWith("/incidents")&&by("customerid"))return counted(by("customerid")===id(1)||by("customerid")===id(11)?[{incidentid:id(40),title:"Pump failure on line 2",statecode:0,[`statecode${FV}`]:"Active",modifiedon:ago(1)}]:[]);
  if(p.endsWith("/activitypointers")&&by("regardingobjectid"))return counted(by("regardingobjectid")===id(1)?[
    {activityid:id(50),subject:"Quarterly review",activitytypecode:"appointment",[`activitytypecode${FV}`]:"Appointment",statecode:1,[`statecode${FV}`]:"Completed",modifiedon:ago(14)},
    {activityid:id(51),subject:"Quote for conveyor upgrade",activitytypecode:"email",[`activitytypecode${FV}`]:"Email",statecode:1,[`statecode${FV}`]:"Completed",modifiedon:ago(3)}
  ]:[]);
  if(p.endsWith("/activityparties")&&by("partyid"))return counted(by("partyid")===id(11)?[{participationtypemask:2,activityid_activitypointer:{activityid:id(51),subject:"Quote for conveyor upgrade",activitytypecode:"email",statecode:1,modifiedon:ago(3)}}]:[]);
  return undefined;
}

/** Monthly cost by resource group and type for Cost and secure score: four months, gently rising integration cost. */
function costDemo():Response {
  const now=new Date(), rows:unknown[][]=[];
  const groups:[string,string,number][]=[["rg-integration","microsoft.logic/workflows",182],["rg-integration","microsoft.web/sites",96],["rg-integration","microsoft.servicebus/namespaces",61],["rg-portal","microsoft.web/sites",240],["rg-portal","microsoft.sql/servers",310],["rg-data","microsoft.storage/storageaccounts",44],["rg-data","microsoft.datafactory/factories",128]];
  for(let m=3;m>=0;m--){
    const month=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth()-m,1)).toISOString().slice(0,10)+"T00:00:00";
    const share=m===0?now.getUTCDate()/30:1;
    for(const [rg,type,base] of groups)rows.push([Math.round(base*(1+(3-m)*(rg==="rg-integration"?0.12:0.02))*share*100)/100,month,rg,type,"GBP"]);
  }
  return Response.json({properties:{columns:[{name:"Cost"},{name:"BillingMonth"},{name:"ResourceGroupName"},{name:"ResourceType"},{name:"Currency"}],rows}});
}

/** Defender for Cloud secure score and controls for Cost and secure score. */
function secureScoreDemo(u:URL):unknown {
  if(u.hostname!=="management.azure.com")return undefined;
  const sc=(name:string,displayName:string,current:number,max:number,unhealthy=0,healthy=0)=>({name,properties:{displayName,score:{current,max,percentage:current/max},unhealthyResourceCount:unhealthy,healthyResourceCount:healthy}});
  if(u.pathname.endsWith("/providers/Microsoft.Security/secureScores"))return {value:[sc("ascScore","ASC score",31.5,52)]};
  if(u.pathname.endsWith("/providers/Microsoft.Security/secureScoreControls"))return {value:[
    sc("c1","Enable MFA",6,10,2,8),sc("c2","Secure management ports",2,8,3,1),sc("c3","Encrypt data in transit",3.5,4,1,9),
    sc("c4","Restrict unauthorized network access",1,4,4,2),sc("c5","Apply system updates",6,6,0,12),sc("c6","Enable endpoint protection",0,2,2,0)
  ]};
  return undefined;
}

/** SharePoint sites, document locations and folder checks for Document locations. */
function docLocationsDemo(u:URL):Response|undefined {
  const p=u.pathname, id=(n:number)=>"00000000-0000-4000-8000-00000000d"+String(n).padStart(3,"0");
  const loc=(n:number,rel:string,parent:string,record?:{id:string;name:string;table:string})=>({sharepointdocumentlocationid:id(n),name:rel,relativeurl:rel,_parentsiteorlocation_value:parent,statecode:0,
    _regardingobjectid_value:record?.id??null,"_regardingobjectid_value@Microsoft.Dynamics.CRM.lookuplogicalname":record?.table,"_regardingobjectid_value@OData.Community.Display.V1.FormattedValue":record?.name});
  if(p.endsWith("/sharepointsites"))return Response.json({value:[
    {sharepointsiteid:id(1),name:"Example Manufacturing documents",absoluteurl:"https://example.sharepoint.com/sites/crm-documents",statecode:0},
    {sharepointsiteid:id(2),name:"Old CRM site",absoluteurl:"https://example.sharepoint.com/sites/crm-old",statecode:1}
  ]});
  if(p.endsWith("/sharepointdocumentlocations"))return Response.json({value:[
    loc(10,"account",id(1)),loc(11,"incident",id(1)),
    loc(20,"Northwind Traders_A1B2",id(10),{id:id(101),name:"Northwind Traders",table:"account"}),
    loc(21,"Contoso Pharmaceuticals_C3D4",id(10),{id:id(102),name:"Contoso Pharmaceuticals",table:"account"}),
    loc(22,"Fabrikam_E5F6",id(10),{id:id(103),name:"Fabrikam",table:"account"}),
    loc(23,"Fabrikam (old)",id(10),{id:id(103),name:"Fabrikam",table:"account"}),
    loc(24,"CAS-01023 Pump failure",id(11),{id:id(104),name:"CAS-01023 Pump failure",table:"incident"}),
    loc(25,"CAS-00877 Late delivery",id(11),{id:id(105),name:"CAS-00877 Late delivery",table:"incident"}),
    loc(26,"Adventure Works",id(99),{id:id(106),name:"Adventure Works",table:"account"})
  ]});
  if(u.hostname==="graph.microsoft.com"&&p.startsWith("/v1.0/shares/u!")){
    const b=p.split("/")[3]!.slice(2).replace(/-/g,"+").replace(/_/g,"/");
    const url=decodeURI(Buffer.from(b,"base64").toString("utf8"));
    if(/Contoso|CAS-00877|\(old\)/.test(url))return Response.json({error:{code:"itemNotFound",message:"The resource could not be found."}},{status:404});
    return Response.json({id:"demo-item"});
  }
  return undefined;
}

/** Directory roles, Conditional Access, MFA registration, flow owners and tenant isolation for Tenant security. */
function tenantSecurityDemo(u:URL):unknown {
  const p=u.pathname, g=(n:number)=>"00000000-0000-4000-8000-00000000b"+String(n).padStart(3,"0");
  const GA="62e90394-69f5-4237-9190-012177145e10", PPA="11648597-926c-4cf3-9c36-bcebb0ba8dcc";
  if(u.hostname==="graph.microsoft.com"){
    if(p.endsWith("/directoryRoles"))return {value:[
      {roleTemplateId:GA,displayName:"Global Administrator",members:[{id:g(1),displayName:"Sam Example",userPrincipalName:"sam@example.com",accountEnabled:true},{id:g(2),displayName:"Break Glass",userPrincipalName:"breakglass@example.com",accountEnabled:true}]},
      {roleTemplateId:PPA,displayName:"Power Platform Administrator",members:[{id:g(3),displayName:"Alex Example",userPrincipalName:"alex@example.com",accountEnabled:true}]}
    ]};
    if(p.endsWith("/conditionalAccess/policies"))return {value:[
      {displayName:"Require MFA for admins",state:"enabled",conditions:{users:{includeRoles:[GA,PPA],excludeUsers:[g(2)]},applications:{includeApplications:["All"]}},grantControls:{builtInControls:["mfa"]}},
      {displayName:"Require MFA for everyone (report only)",state:"enabledForReportingButNotEnforced",conditions:{users:{includeUsers:["All"]},applications:{includeApplications:["All"]}},grantControls:{builtInControls:["mfa"]}}
    ]};
    if(p.endsWith("/userRegistrationDetails"))return {value:[{id:g(1),isMfaRegistered:true,methodsRegistered:["microsoftAuthenticatorPush"]},{id:g(2),isMfaRegistered:false,methodsRegistered:[]},{id:g(3),isMfaRegistered:false,methodsRegistered:[]},{id:g(4),isMfaRegistered:false,methodsRegistered:[]}]};
  }
  if(p.endsWith("/workflows")&&u.search.includes("_ownerid_value")&&!u.search.includes("clientdata"))return {value:Array.from({length:u.hostname.includes("-dev.")?2:6},()=>({_ownerid_value:g(50)}))};
  if(p.endsWith("/connectionreferences")&&u.search.includes("_ownerid_value"))return {value:[{_ownerid_value:g(50)}]};
  if(p.endsWith("/systemusers")&&decodeURIComponent(u.search).includes(g(50)))return {value:[{systemuserid:g(50),fullname:"Integration Service",domainname:"svc-integration@example.com",azureactivedirectoryobjectid:g(4)}]};
  if(p.endsWith("/tenantIsolationPolicy"))return {properties:{isDisabled:true,allowedTenants:[]}};
  return undefined;
}

/** Cloud flow definitions, a custom connector and function apps for Code review. */
function codeReviewDemo(u:URL):unknown {
  const q=decodeURIComponent(u.search);
  if(u.pathname.endsWith("/workflows")&&q.includes("clientdata")&&q.includes("category eq 5")){
    const def=(definition:unknown,refs:unknown)=>JSON.stringify({properties:{connectionReferences:refs,definition}});
    const dv={shared_commondataserviceforapps:{api:{name:"shared_commondataserviceforapps"},connection:{connectionReferenceLogicalName:"ex_dataverse"}}};
    return {value:[
      {workflowid:"00000000-0000-4000-8000-00000000c001",name:"Order approval",clientdata:def({triggers:{When_an_order_changes:{type:"OpenApiConnectionWebhook",inputs:{host:{operationId:"SubscribeWebhookTrigger"},parameters:{"subscriptionRequest/message":3,"subscriptionRequest/entityname":"ex_order"}}}},actions:{
        Get_lines:{type:"OpenApiConnection",inputs:{parameters:{entityName:"ex_orderlines"}}},
        For_each_line:{type:"Foreach",actions:{Post_to_ERP:{type:"Http",inputs:{uri:"https://erp.example.com/api/orders",headers:{"x-api-key":"demo-key-123456"}}}}},
        Tell_finance:{type:"OpenApiConnection",inputs:{parameters:{emailMessage:{To:"finance@example.com"}}}}}},{...dv,shared_office365:{api:{name:"shared_office365"},connection:{connectionName:"shared-office365-1"}}})},
      {workflowid:"00000000-0000-4000-8000-00000000c002",name:"Case escalation",clientdata:def({triggers:{Recurrence:{type:"Recurrence"}},actions:{
        Try:{type:"Scope",actions:{List_cases:{type:"OpenApiConnection",inputs:{parameters:{entityName:"incidents"}}},Wait_for_owner:{type:"Until",actions:{}}}},
        Catch:{type:"Scope",runAfter:{Try:["Failed","TimedOut"]},actions:{}}}},dv)}
    ]};
  }
  if(u.pathname.endsWith("/connectors")&&q.includes("connectionparameters"))return {value:[
    {connectorid:"00000000-0000-4000-8000-00000000c101",displayname:"Example ERP",connectionparameters:JSON.stringify({api_key:{type:"securestring"}})},
    {connectorid:"00000000-0000-4000-8000-00000000c102",displayname:"Example rates feed",connectionparameters:"{}"},
    {connectorid:"00000000-0000-4000-8000-00000000c103",displayname:"Example Graph helper",connectionparameters:JSON.stringify({token:{type:"oauthSetting"}})}
  ]};
  if(u.hostname==="management.azure.com"&&/\/providers\/Microsoft\.Web\/sites$/.test(u.pathname)){
    const sub=/subscriptions\/([^/]+)/.exec(u.pathname)?.[1]??"";
    return {value:[
      {id:`/subscriptions/${sub}/resourceGroups/rg-integration/providers/Microsoft.Web/sites/fn-example-orders`,name:"fn-example-orders",kind:"functionapp,linux"},
      {id:`/subscriptions/${sub}/resourceGroups/rg-integration/providers/Microsoft.Web/sites/fn-example-sync`,name:"fn-example-sync",kind:"functionapp"}
    ]};
  }
  if(u.hostname==="management.azure.com"&&u.pathname.endsWith("/config/web")){
    const orders=u.pathname.includes("fn-example-orders");
    return {properties:orders?{linuxFxVersion:"DOTNET-ISOLATED|8.0",ftpsState:"FtpsOnly",minTlsVersion:"1.2"}:{linuxFxVersion:"",netFrameworkVersion:"v4.0",ftpsState:"AllAllowed",minTlsVersion:"1.2"}};
  }
  return undefined;
}

/** Copilot Studio agents, conversations and AI Builder use for Copilot Studio & AI. */
function aiDemo(u:URL):unknown {
  const set=u.pathname.split("/").pop()??"", f="@OData.Community.Display.V1.FormattedValue";
  const g=(n:number)=>"00000000-0000-4000-8000-00000000a"+String(n).padStart(3,"0");
  const ago=(d:number)=>new Date(Date.now()-d*86400000).toISOString();
  const prod=!u.hostname.includes("-dev.")&&!u.hostname.includes("-uat.");
  const bot=(n:number,name:string,auth:number,authName:string,owner:string,pub:number|null)=>({botid:g(n),name,authenticationmode:auth,["authenticationmode"+f]:authName,["_ownerid_value"+f]:owner,["statuscode"+f]:"Provisioned",...(pub===null?{}:{publishedon:ago(pub)}),modifiedon:ago(2)});
  if(set==="bots")return {value:prod?[bot(1,"IT help desk",2,"Authenticate with Microsoft","Sam Example",20),bot(2,"Order status",2,"Authenticate with Microsoft","Alex Example",45),bot(3,"Website FAQ",1,"No authentication","Riley Example",90)]:[bot(4,"IT help desk (test)",2,"Authenticate with Microsoft","Sam Example",3),bot(5,"Supplier onboarding",2,"Authenticate with Microsoft","Alex Example",null)]};
  if(set==="conversationtranscripts")return {value:prod?[{b:g(1),n:1240,last:ago(0.1)},{b:g(2),n:310,last:ago(1)}]:[{b:g(4),n:28,last:ago(2)}]};
  if(set==="msdyn_aimodels")return {value:[{msdyn_aimodelid:g(21),msdyn_name:"Supplier invoice reader",["_msdyn_templateid_value"+f]:"Invoice processing",["statecode"+f]:"Active",["_ownerid_value"+f]:"Sam Example",modifiedon:ago(30)},{msdyn_aimodelid:g(22),msdyn_name:"Case category",["_msdyn_templateid_value"+f]:"Category classification",["statecode"+f]:"Active",["_ownerid_value"+f]:"Alex Example",modifiedon:ago(60)}]};
  if(set==="msdyn_aievents")return {value:prod?[{m:g(21),c:18450,n:615},{m:g(22),c:2210,n:4420}]:[{m:g(21),c:310,n:12}]};
  return undefined;
}

/** Field security profiles, secured columns and sharing for Column security & sharing. */
function colSecurityDemo(u:URL):unknown {
  const set=u.pathname.split("/").pop()??"", q=decodeURIComponent(u.search);
  const big=u.hostname.startsWith("example.")||u.hostname.startsWith("example-prod.");
  const g=(n:number)=>"00000000-0000-4000-8000-00000000f"+String(n).padStart(3,"0");
  const person=(fullname:string,isdisabled=false)=>({fullname,isdisabled});
  if(set==="fieldsecurityprofiles"&&q.includes("systemuserprofiles_association"))return {value:[
    {fieldsecurityprofileid:g(1),name:"System Administrator",description:"Full access to all secured columns",systemuserprofiles_association:[],teamprofiles_association:[]},
    {fieldsecurityprofileid:g(2),name:"Finance",description:"Credit limits and payment terms",systemuserprofiles_association:[person("Sam Example"),person("Alex Example"),person("Jo Leaver",true)],teamprofiles_association:[{name:"Finance team"}]},
    {fieldsecurityprofileid:g(3),name:"HR",description:"Personal details on contacts",systemuserprofiles_association:[person("Riley Example")],teamprofiles_association:[]}
  ]};
  if(set==="fieldpermissions")return {value:[
    ...["ex_creditlimit","ex_paymentterms","ex_bankaccount"].flatMap((c)=>[{entityname:"account",attributelogicalname:c,canread:4,cancreate:4,canupdate:4,_fieldsecurityprofileid_value:g(1)},{entityname:"account",attributelogicalname:c,canread:4,cancreate:0,canupdate:c==="ex_bankaccount"?0:4,_fieldsecurityprofileid_value:g(2)}]),
    {entityname:"contact",attributelogicalname:"ex_dateofbirth",canread:4,cancreate:4,canupdate:4,_fieldsecurityprofileid_value:g(3)},
    {entityname:"contact",attributelogicalname:"ex_dateofbirth",canread:4,cancreate:4,canupdate:4,_fieldsecurityprofileid_value:g(1)}
  ]};
  if(set==="EntityDefinitions"&&q.includes("IsSecured"))return {value:[{LogicalName:"account",Attributes:[{LogicalName:"ex_creditlimit"},{LogicalName:"ex_paymentterms"},{LogicalName:"ex_bankaccount"}]},{LogicalName:"contact",Attributes:[{LogicalName:"ex_dateofbirth"},{LogicalName:"ex_nationalinsurance"}]},{LogicalName:"ex_order",Attributes:[]}]};
  if(set==="principalobjectaccessset"&&q.includes("principaltypecode"))return {value:[
    {t:"account",p:"systemuser",n:big?184_200:12_400},{t:"account",p:"team",n:big?22_900:1_100},{t:"ex_order",p:"systemuser",n:big?61_300:3_900},
    {t:"contact",p:"systemuser",n:big?9_800:640},{t:"incident",p:"team",n:big?4_200:210},{t:"opportunity",p:"systemuser",n:big?2_750:95}
  ]};
  if(u.pathname.includes("RetrieveTotalRecordCount")&&q.includes("principalobjectattributeaccess"))return {EntityRecordCountCollection:{Keys:["principalobjectaccess","principalobjectattributeaccess"],Values:[big?285_150:18_345,big?37:4]}};
  return undefined;
}

/** Custom scripts and forms for Deprecated client script (only the reads that page makes). */
function clientScriptDemo(u:URL):unknown {
  const q=decodeURIComponent(u.search);
  const g=(n:number)=>"00000000-0000-4000-8000-00000000e"+String(n).padStart(3,"0");
  const files:[string,string][]=[
    ["ex_/scripts/account.form.js","function onLoad(executionContext) {\n  var name = Xrm.Page.getAttribute('name').getValue();\n  var url = Xrm.Page.context.getServerUrl();\n  Xrm.Utility.alertDialog('Account ' + name);\n}"],
    ["ex_/scripts/order.form.js","function onSave(ctx) {\n  var form = ctx.getFormContext();\n  var roles = Xrm.Page.context.getUserRoles();\n  var req = new XMLHttpRequest();\n  req.open('GET', Xrm.Page.context.getClientUrl() + '/XRMServices/2011/OrganizationData.svc/ex_orderSet', false);\n}"],
    ["ex_/scripts/contact.ribbon.js","function openParent() {\n  Xrm.Utility.openEntityForm('account', parent.Xrm.Page.data.entity.getId());\n}"],
    ["ex_/scripts/common.js","// Xrm.Page was replaced in 2023\nfunction getCtx(ctx) { return ctx.getFormContext(); }"]
  ];
  if(u.pathname.endsWith("/webresourceset")&&q.includes("webresourcetype eq 3"))return {value:files.map(([name],i)=>({webresourceid:g(i+1),name}))};
  const one=/webresourceset\((00000000-0000-4000-8000-00000000e\d{3})\)/.exec(u.pathname);
  if(one){const i=Number(one[1]!.slice(-3))-1;return files[i]?{content:Buffer.from(files[i]![1]).toString("base64")}:undefined;}
  if(u.pathname.endsWith("/systemforms")&&q.includes("formxml")&&q.includes("objecttypecode"))return {value:[
    {name:"Account",objecttypecode:"account",formxml:'<form><formLibraries><Library name="ex_/scripts/account.form.js"/><Library name="ex_/scripts/common.js"/></formLibraries></form>'},
    {name:"Order",objecttypecode:"ex_order",formxml:'<form><formLibraries><Library name="ex_/scripts/order.form.js"/></formLibraries></form>'},
    {name:"Order quick create",objecttypecode:"ex_order",formxml:'<form><formLibraries><Library name="ex_/scripts/order.form.js"/></formLibraries></form>'}
  ]};
  return undefined;
}

/** Pipelines, stages and runs for Deployment pipelines; DEV is the pipelines host. */
function pipelinesDemo(u:URL):unknown {
  const set=u.pathname.split("/").pop();
  if(!["deploymentpipelines","deploymentstages","deploymentstageruns"].includes(set??""))return undefined;
  if(!u.hostname.startsWith("example-dev."))return {error:{code:"0x80060888",message:"Resource not found for the segment 'deploymentpipelines'."}};
  const f="@OData.Community.Display.V1.FormattedValue", g=(n:number)=>"00000000-0000-4000-8000-00000000d"+String(n).padStart(3,"0");
  const ago=(d:number,h=0)=>new Date(Date.now()-(d*24+h)*3600000).toISOString();
  if(set==="deploymentpipelines")return {value:[{deploymentpipelineid:g(1),name:"Sales and service",description:"Core customer apps"},{deploymentpipelineid:g(2),name:"Manufacturing",description:"Shop floor and orders"}]};
  if(set==="deploymentstages")return {value:[
    {deploymentstageid:g(11),name:"Test",_deploymentpipelineid_value:g(1),["_targetdeploymentenvironmentid_value"+f]:"UAT"},
    {deploymentstageid:g(12),name:"Production",_deploymentpipelineid_value:g(1),_previousdeploymentstageid_value:g(11),["_targetdeploymentenvironmentid_value"+f]:"PROD"},
    {deploymentstageid:g(21),name:"Production",_deploymentpipelineid_value:g(2),["_targetdeploymentenvironmentid_value"+f]:"PROD"}
  ]};
  const run=(n:number,stage:number,name:string,v:string,status:string,d:number,o:Record<string,unknown>={})=>({deploymentstagerunid:g(100+n),artifactname:name,artifactversion:v,["statuscode"+f]:status,_deploymentstageid_value:g(stage),["_createdby_value"+f]:"Sam Example",starttime:ago(d),...(/succeeded$|Failed/.test(status)&&!/Validation/.test(status)?{endtime:ago(d,-1)}:{}),...o});
  return {value:[
    run(1,12,"SalesCore","1.4.0.0","Validation succeeded",0.1),
    run(2,11,"SalesCore","1.4.0.0","Succeeded",1),
    run(3,21,"ShopFloor","2.1.3.0","Failed",3,{errormessage:"Missing dependency: the Orders table needs the column ex_priority."}),
    run(4,12,"SalesCore","1.3.2.0","Succeeded",12),
    run(5,11,"SalesCore","1.3.2.0","Succeeded",13),
    run(6,21,"ShopFloor","2.1.2.0","Succeeded",20)
  ]};
}

/** Mailboxes, synchronisation errors and server profiles for Mailbox health. */
function mailboxDemo(u:URL):unknown {
  const set=u.pathname.split("/").pop();
  const ago=(h:number)=>new Date(Date.now()-h*3600000).toISOString();
  const fmt="@OData.Community.Display.V1.FormattedValue", kind="@Microsoft.Dynamics.CRM.lookuplogicalname";
  if(set==="mailboxes" && u.searchParams.get("$select")?.includes("actstatus")){
    const box=(id:number,name:string,email:string,o:Record<string,unknown>={})=>({mailboxid:"00000000-0000-4000-8000-0000000c"+String(id).padStart(4,"0"),name,emailaddress:email,statecode:0,emailrouteraccessapproval:1,incomingemailstatus:1,outgoingemailstatus:1,actstatus:1,incomingemaildeliverymethod:2,outgoingemaildeliverymethod:2,["_emailserverprofile_value"+fmt]:"Microsoft Exchange Online",lastsuccessfulsynccompletedon:ago(0.2),["_regardingobjectid_value"+kind]:"systemuser",...o});
    return {value:[
      box(1,"Sam Example","sam@example.com"),box(2,"Alex Example","alex@example.com"),box(3,"Jo Example","jo@example.com",{actstatus:0}),
      box(4,"Customer service","service@example.com",{["_regardingobjectid_value"+kind]:"queue",incomingemailstatus:2,lastsuccessfulsynccompletedon:ago(30)}),
      box(5,"Sales enquiries","sales@example.com",{["_regardingobjectid_value"+kind]:"queue",emailrouteraccessapproval:2,incomingemailstatus:0,outgoingemailstatus:0,lastsuccessfulsynccompletedon:undefined}),
      box(6,"Chris Example","chris@example.com",{lastsuccessfulsynccompletedon:ago(52)}),
      box(7,"Former starter","former@example.com",{statecode:1,incomingemaildeliverymethod:0,outgoingemaildeliverymethod:0,incomingemailstatus:0,outgoingemailstatus:0,actstatus:0})
    ]};
  }
  if(set==="tracelogs")return {value:[
    {createdon:ago(1),level:3,text:"Email can't be received for the mailbox Customer service. The email server rejected the credentials.",["_regardingobjectid_value"+fmt]:"Customer service",["_regardingobjectid_value"+kind]:"mailbox"},
    {createdon:ago(26),level:2,text:"The mailbox Chris Example is waiting: the user's Exchange mailbox is over its quota.",["_regardingobjectid_value"+fmt]:"Chris Example",["_regardingobjectid_value"+kind]:"mailbox"},
    {createdon:ago(50),level:3,text:"Email can't be received for the mailbox Customer service. The email server rejected the credentials.",["_regardingobjectid_value"+fmt]:"Customer service",["_regardingobjectid_value"+kind]:"mailbox"}
  ]};
  if(set==="emailserverprofiles")return {value:[
    {emailserverprofileid:"00000000-0000-4000-8000-0000000e0001",name:"Microsoft Exchange Online",servertype:4,statecode:0,incomingserverlocation:"https://outlook.office365.com/EWS/Exchange.asmx",outgoingserverlocation:"https://outlook.office365.com/EWS/Exchange.asmx"},
    {emailserverprofileid:"00000000-0000-4000-8000-0000000e0002",name:"Old POP3 profile",servertype:1,statecode:1,incomingserverlocation:"pop.example.com",outgoingserverlocation:"smtp.example.com"}
  ]};
  return undefined;
}

function duplicatesDemo(u:URL):unknown {
  if(!/\.crm11\.dynamics\.com$/.test(u.hostname))return undefined;
  const p=decodeURIComponent(u.pathname), q=decodeURIComponent(u.search);
  if(!q.includes("statecode eq 0") || !q.includes("modifiedon desc"))return undefined;
  const at=(d:number)=>new Date(Date.now()-d*86400000).toISOString();
  const gid=(n:number)=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
  if(p.endsWith("/accounts"))return {value:[
    ["Example Manufacturing Ltd","info@example.com","01632 960001"],["Example Manufacturing","info@example.com","+44 1632 960001"],
    ["Example Logistics Limited","orders@example.net","01632 960100"],["Example Logistics","logistics@example.net","01632 960100"],
    ["Example Retail","hello@example.org","01632 960200"],["Example Retail plc","","01632 960299"],
    ["Northwind Example","contact@example.co.uk","01632 960300"],["Contoso Example","sales@example.com","01632 960400"]
  ].map(([name,email,phone],i)=>({accountid:gid(9100+i),name,emailaddress1:email||null,telephone1:phone,modifiedon:at(i*3)}))};
  if(p.endsWith("/contacts"))return {value:[
    ["Sam Example","sam@example.com","07700 900001",""],["Sam Example","sam.example@example.com","07700 900001",""],
    ["Alex Example","alex@example.com","","07700 900010"],["Alex Example","alex@example.com","07700 900099",""],
    ["Jo Example","jo@example.org","07700 900020",""],["Chris Example","chris@example.net","07700 900030",""]
  ].map(([fullname,email,phone,mobile],i)=>({contactid:gid(9200+i),fullname,emailaddress1:email,telephone1:phone||null,mobilephone:mobile||null,modifiedon:at(i*2)}))};
  return undefined;
}

function forgetDemo(u:URL):unknown {
  if(!/\.crm11\.dynamics\.com$/.test(u.hostname))return undefined;
  const p=decodeURIComponent(u.pathname), q=decodeURIComponent(u.search);
  if(p.endsWith("/EntityDefinitions") && q.includes("IsValidForAdvancedFind"))return {value:Object.entries(FORGET_TABLES).map(([t,[d,set]])=>({LogicalName:t,EntitySetName:set,DisplayName:{UserLocalizedLabel:{Label:d}},IsActivity:false,IsAuditEnabled:{Value:FORGET_AUDITED.has(t)}}))};
  let m=/EntityDefinitions\(LogicalName='(\w+)'\)(\/.*)?$/.exec(p);
  if(m && FORGET_TABLES[m[1]!]){
    const t=m[1]!, cols=FORGET_COLUMNS[t]!;
    if(!m[2]){const [d,set,pk]=FORGET_TABLES[t]!;return {LogicalName:t,EntitySetName:set,PrimaryIdAttribute:pk,DisplayName:{UserLocalizedLabel:{Label:d}},IsAuditEnabled:{Value:FORGET_AUDITED.has(t)}};}
    if(m[2].endsWith("StringAttributeMetadata"))return {value:cols.filter(c=>c[1]==="String").map(([n,,max])=>({LogicalName:n,MaxLength:max,...(n.startsWith("email")?{FormatName:{Value:"Email"}}:{})}))};
    if(m[2]==="/Attributes")return {value:cols.map(([n,type])=>({LogicalName:n,AttributeType:type,IsValidForUpdate:true,DisplayName:{UserLocalizedLabel:{Label:n}}}))};
    const valueValue = () => {
      if (t==="contact") return [{SchemaName:"contact_as_customer_incidents",ReferencingEntity:"incident",ReferencingAttribute:"customerid"},{SchemaName:"Contact_Annotation",ReferencingEntity:"annotation",ReferencingAttribute:"objectid"}];
      if (t==="incident") return [{SchemaName:"Incident_Annotation",ReferencingEntity:"annotation",ReferencingAttribute:"objectid"}];
      return [];
    };
    if(m[2]==="/OneToManyRelationships")return {value:valueValue()};
  }
  if(p.endsWith("/contacts"))return {value:[{contactid:id(1),firstname:"Sam",lastname:"Example",emailaddress1:"sam@example.com",telephone1:"01632 960001",address1_city:"Exampleton",description:"Prefers email."}].concat(q.includes("$orderby")||q.includes("fetchXml")?[{contactid:id(2),firstname:"Alex",lastname:"Sample",emailaddress1:"alex@example.com",telephone1:"01632 960002",address1_city:"Sampleford",description:""}]:[])};
  if(p.endsWith("/incidents"))return {value:[{incidentid:id(11),title:"Order 1001 arrived damaged",description:"Sam rang about a damaged parcel."},{incidentid:id(12),title:"Change of address",description:"New address given by phone."}]};
  if(p.endsWith("/annotations"))return {value:q.includes(id(11))?[{annotationid:id(21),subject:"Call notes",notetext:"Spoke to Sam on 01632 960001."}]:[]};
  return undefined;
}

const ROLE_TABLES:[string,string,boolean][]=[["account","Account",false],["contact","Contact",false],["lead","Lead",false],["opportunity","Opportunity",false],["incident","Case",false],["ex_order","Order",true]];
const ROLE_ACTIONS=["Create","Read","Write","Delete","Append","AppendTo","Assign","Share"];
const ROLE_MISC=["prvExportToExcel","prvBulkDelete","prvGoMobile","prvReadAuditSummary"];
const privId=(t:number,a:number)=>"00000000-0000-4000-9000-"+String(t*10+a).padStart(12,"0");
/** Fictional roles, each as a string of levels per table: one character per action, 0 none to 4 organisation. */
const DEMO_ROLES:{id:number;name:string;managed:boolean;tables:Record<string,string>;misc:Record<string,number>}[]=[
  {id:1,name:"System Administrator",managed:true,tables:Object.fromEntries(ROLE_TABLES.map(([t])=>[t,"44444444"])),misc:{prvExportToExcel:4,prvBulkDelete:4,prvGoMobile:4,prvReadAuditSummary:4}},
  {id:2,name:"Salesperson",managed:true,tables:{account:"14111111",contact:"14111111",lead:"11111111",opportunity:"11111111"},misc:{prvExportToExcel:4,prvGoMobile:4}},
  {id:3,name:"Field sales",managed:false,tables:{account:"24220211",contact:"24221211",opportunity:"22210211",ex_order:"02000000"},misc:{prvGoMobile:4}},
  {id:4,name:"Service desk",managed:false,tables:{account:"04000400",contact:"34330433",incident:"34334444"},misc:{prvExportToExcel:4}},
  {id:5,name:"ERP integration",managed:false,tables:{account:"44404400",contact:"44404400",ex_order:"44444444"},misc:{prvBulkDelete:4}}
];
const DEPTHS=["","Basic","Local","Deep","Global"];
/** Fictional security roles and privileges for the role access report and role builder. */
function rolesDemo(u:URL):unknown {
  if(!/\.crm11\.dynamics\.com$/.test(u.hostname))return undefined;
  const p=decodeURIComponent(u.pathname), q=decodeURIComponent(u.search);
  if(p.endsWith("/EntityDefinitions") && q.includes("Privileges"))return {value:ROLE_TABLES.map(([t,d,c],ti)=>({LogicalName:t,DisplayName:{UserLocalizedLabel:{Label:d}},IsCustomEntity:c,IsIntersect:false,IsPrivate:false,Privileges:ROLE_ACTIONS.map((a,ai)=>({PrivilegeId:privId(ti,ai),Name:`prv${a}${t}`,PrivilegeType:a,CanBeBasic:true,CanBeLocal:true,CanBeDeep:true,CanBeGlobal:true}))}))};
  if(p.endsWith("/privileges") && q.includes("canbebasic"))return {value:ROLE_MISC.map((n,i)=>({privilegeid:privId(90,i),name:n,canbebasic:false,canbelocal:false,canbedeep:false,canbeglobal:true}))};
  if(p.endsWith("/businessunits") && q.includes("_parentbusinessunitid_value eq null"))return {value:[{businessunitid:id(900)}]};
  if(p.endsWith("/roles") && q==="?$select=roleid&$filter=_parentroleid_value eq null and _roletemplateid_value ne null")return {value:DEMO_ROLES.filter((r)=>r.managed).map((r)=>({roleid:id(700+r.id)}))};
  if(p.endsWith("/roles") && q==="?$select=roleid,name,ismanaged&$filter=_parentroleid_value eq null")return {value:DEMO_ROLES.map((r)=>({roleid:id(700+r.id),name:r.name,ismanaged:r.managed}))};
  const m=/RetrieveRolePrivilegesRole\(RoleId=([0-9a-f-]+)\)/.exec(p);
  const role=m && DEMO_ROLES.find((r)=>id(700+r.id)===m[1]);
  if(role){
    const out:{PrivilegeId:string;Depth:string}[]=[];
    ROLE_TABLES.forEach(([t],ti)=>[...(role.tables[t]??"")].forEach((ch,ai)=>{ if(ch!=="0") out.push({PrivilegeId:privId(ti,ai),Depth:DEPTHS[Number(ch)]!}); }));
    ROLE_MISC.forEach((n,i)=>{ const d=role.misc[n]; if(d) out.push({PrivilegeId:privId(90,i),Depth:DEPTHS[d]!}); });
    return {RolePrivileges:out};
  }
  return undefined;
}

const DC_FETCH='<fetch><entity name="ex_membership"><filter><condition attribute="statecode" operator="eq" value="0"/><condition attribute="ex_enddate" operator="next-x-days" value="60"/></filter></entity></fetch>';
const DC_FLOW=JSON.stringify({properties:{definition:{triggers:{Recurrence:{type:"Recurrence"}},actions:{List_memberships_ending_soon:{type:"OpenApiConnection",inputs:{host:{operationId:"ListRecords"},parameters:{entityName:"ex_memberships",fetchXml:DC_FETCH}}},For_each:{type:"Foreach",actions:{Update_membership:{type:"OpenApiConnection",inputs:{host:{operationId:"UpdateRecord"},parameters:{entityName:"ex_memberships"}}}}}}}}});
const DC_FIRST=["Sam","Alex","Jo","Pat","Robin","Charlie","Morgan","Avery","Rowan","Jamie"];
const DC_LAST=["Example","Madeup","Calder","Brookfield","Placeholder"];
const dcDay=(d:number)=>new Date(Date.now()+d*86400000).toISOString().slice(0,10);
/** Forty fictional memberships for the data checks page, with planted problems. */
function dcRows(){
  return Array.from({length:40},(_,i)=>{
    const first=DC_FIRST[i%10]!, last=DC_LAST[Math.floor(i/10)%5]!;
    let email;
    if (i===3) email = null;
    else if (i===7) email = "not-an-email";
    else if (i===12||i===13) email = "shared@example.com";
    else email = `${first}.${last}${i}@example.com`.toLowerCase();
    return {ex_membershipid:id(5000+i),ex_name:`${first} ${last}`,emailaddress1:email,ex_enddate:i===5||i===21?dcDay(-12):dcDay(3+i),ex_amount:i===9?4:40+(i%5)*10,_ex_contactid_value:i===17?null:id(6000+(i%20)),statecode:0,
      "ex_amount@OData.Community.Display.V1.FormattedValue":`£${i===9?4:40+(i%5)*10}.00`};
  });
}
/** Fictional processes, tables and records for the data checks page. */
function datacheckDemo(u:URL):unknown {
  if(!/\.crm11\.dynamics\.com$/.test(u.hostname))return undefined;
  const p=decodeURIComponent(u.pathname), q=decodeURIComponent(u.search);
  if(p.endsWith("/workflows") && q.includes("clientdata,primaryentity"))return {value:[{workflowid:id(4900),name:"Membership renewal",statecode:1,clientdata:DC_FLOW},{workflowid:id(4901),name:"New member welcome",statecode:1,clientdata:JSON.stringify({properties:{definition:{triggers:{When_a_row_is_added:{type:"OpenApiConnectionWebhook",inputs:{host:{operationId:"SubscribeWebhookTrigger"},parameters:{"subscriptionRequest/message":1,"subscriptionRequest/entityname":"ex_membership","subscriptionRequest/filterexpression":"ex_type eq 1"}}}},actions:{}}}})}]};
  if(p.endsWith("/workflows") && q.includes("category eq 0"))return {value:[{workflowid:id(4902),name:"Renewal reminder letter",statecode:1,primaryentity:"ex_membership",ondemand:true}]};
  if(p.endsWith("/sdkmessageprocessingsteps"))return {value:[{sdkmessageprocessingstepid:id(4903),name:"Membership: work out renewal fee",statecode:0,filteringattributes:"ex_enddate,ex_amount",sdkmessageid:{name:"Update"},sdkmessagefilterid:{primaryobjecttypecode:"ex_membership"}}]};
  if(p.endsWith("/customapis"))return {value:[{customapiid:id(4904),uniquename:"ex_RenewMembership",displayname:"Renew membership",boundentitylogicalname:"ex_membership",statecode:0}]};
  if(p.endsWith("/EntityDefinitions") && q==="?$select=LogicalName,EntitySetName")return {value:[{LogicalName:"ex_membership",EntitySetName:"ex_memberships"},{LogicalName:"contact",EntitySetName:"contacts"},{LogicalName:"ex_renewal",EntitySetName:"ex_renewals"}]};
  const lab=(l:string)=>({UserLocalizedLabel:{Label:l}});
  if(p.endsWith("EntityDefinitions(LogicalName='ex_membership')"))return {LogicalName:"ex_membership",EntitySetName:"ex_memberships",PrimaryIdAttribute:"ex_membershipid",PrimaryNameAttribute:"ex_name",DisplayName:lab("Membership"),ManyToOneRelationships:[{ReferencingAttribute:"ex_contactid",ReferencedEntity:"contact"},{ReferencingAttribute:"ownerid",ReferencedEntity:"systemuser"}],OneToManyRelationships:[{ReferencingEntity:"ex_renewal",ReferencingAttribute:"ex_membershipid"}]};
  if(p.endsWith("EntityDefinitions(LogicalName='ex_renewal')"))return {LogicalName:"ex_renewal",EntitySetName:"ex_renewals",PrimaryIdAttribute:"ex_renewalid",DisplayName:lab("Renewal")};
  const at=/EntityDefinitions\(LogicalName='(ex_membership|ex_renewal|contact)'\)\/Attributes$/.exec(p);
  if(at && q.startsWith("?$select=LogicalName,AttributeType") && !q.includes("IsValidForUpdate")){
    const cols:Record<string,[string,string,string][]>={
      ex_membership:[["ex_membershipid","Uniqueidentifier","Membership"],["ex_name","String","Name"],["emailaddress1","String","Email"],["ex_enddate","DateTime","End date"],["ex_amount","Money","Amount"],["ex_contactid","Lookup","Contact"],["statecode","State","Status"]],
      ex_renewal:[["ex_renewalid","Uniqueidentifier","Renewal"],["ex_membershipid","Lookup","Membership"],["statecode","State","Status"]],
      contact:[["contactid","Uniqueidentifier","Contact"],["fullname","String","Full name"],["emailaddress1","String","Email"],["statecode","State","Status"]]};
    return {value:cols[at[1]!]!.map(([LogicalName,AttributeType,l])=>({LogicalName,AttributeType,DisplayName:lab(l),AttributeOf:null}))};
  }
  if(p.endsWith("/ex_memberships"))return {value:dcRows()};
  if(p.endsWith("/contacts") && q.includes("PropertyName='contactid'"))return {value:Array.from({length:20},(_,i)=>({contactid:id(6000+i),statecode:i===4?1:0,fullname:`${DC_FIRST[i%10]} ${DC_LAST[i%5]}`,emailaddress1:`${DC_FIRST[i%10]}@example.com`.toLowerCase()}))};
  if(p.endsWith("/ex_renewals"))return {value:[{_ex_membershipid_value:id(5011)},{_ex_membershipid_value:id(5030)}]};
  return undefined;
}

/** Answers a Resource Graph inventory query from the demo's per-subscription resources (reads only). */
async function resourceGraphDemo(fn:FetchLike,body?:string):Promise<Response>{
  const subs=(JSON.parse(body??"{}") as {subscriptions?:string[]}).subscriptions??[];
  const data:Record<string,unknown>[]=[];
  for(const sub of subs){
    const r=await fn(`https://management.azure.com/subscriptions/${sub}/resources?api-version=2021-04-01`,{method:"GET",headers:{}});
    if(!r.ok)continue;
    for(const x of ((await r.json()) as {value?:{id?:string;name?:string;type?:string;location?:string;kind?:string;sku?:{name?:string}}[]}).value??[])
      data.push({id:x.id,name:x.name,type:x.type,location:x.location,kind:x.kind,sku:x.sku?.name,subscriptionId:sub,resourceGroup:/\/resourceGroups\/([^/]+)/i.exec(x.id??"")?.[1]??""});
  }
  return Response.json({totalRecords:data.length,count:data.length,data});
}
