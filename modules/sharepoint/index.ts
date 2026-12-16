import { clientReport } from "../../platform/legacy/clientReport.js";
import { createHash } from "node:crypto";
import { GRAPH } from "../../connectors/graph/index.js";
import { SHAREPOINT } from "../../connectors/sharepoint/index.js";
import { spReader } from "../../legacy/src/core/spread.js";
import { spFolderChildren, spSites, spSiteReport, spTenant, spFindings, spTenantFindings, spScore, spOwners, spGuests, spItemAccess,
  sharingName, humanBytes } from "../../legacy/src/core/sharepoint.js";
import { capacityGrowth, type CapacityReading } from "../../legacy/src/core/capacity.js";
import { buildXlsx } from "../../platform/documents/xlsx.js";
import type { ModuleManifest } from "../../platform/kernel/manifest.js";
import { HttpError, type RouteCall, type RouteHandler } from "../../platform/http/server.js";

const access = { permission: "sharepoint.read", feature: "sites" };
const useCases = ["sp","spaccess","sphealth"];
/** SharePoint reports are scoped to sites visible to this client's Graph connection. */
export const SP_MANIFEST: ModuleManifest = {
  id: "sharepoint", version: "1.0.0", name: "SharePoint", dependsOn: [],
  permissions: [{ id: access.permission, name: "Read SharePoint sites", description: "Read sites, storage, sharing and health." }],
  features: [{ id: access.feature, name: "Sites", plan: "essentials", addOn: "sharepoint", useCases }],
  pages: [{ route: "#/sharepoint", title: "Sites", group: "SharePoint", ...access }],
  routes: ["sites","report","folders","client","access","workbook"].map(op=>({method:"GET",path:"/api/sharepoint/"+op,...access})),
  jobs: [], reports: [{id:"sharepoint.client",name:"SharePoint client health summary",description:"Select the scope on the review page and download a Word summary.",page:"#/sharepoint",formats:["docx"],audience:"client",feature:access.feature},{id:"sharepoint.review",name:"SharePoint site review",description:"Choose a site to export library usage, sharing links, access and health.",page:"#/sharepoint",formats:["xlsx"],audience:"internal",feature:access.feature}], mcpTools: [], useCases
};

async function reader(c:RouteCall) {
  if (!c.ctx.clientId) throw new HttpError(400,"Choose a client.");
  const hub = await c.systems();
  const sp = hub.use(SHAREPOINT);
  return spReader(hub.tokens(GRAPH),sp.tokens,sp.fetch);
}

async function selected(c:RouteCall) {
  const read = await reader(c);
  const id = c.query.get("site");
  const site = (await spSites(read)).find(s=>id && s.id===id);
  if (!site) throw new HttpError(404,"Choose a site listed for this client.");
  return {read,site};
}

async function review(c:RouteCall) {
  const {read,site} = await selected(c);
  const tenant = await spTenant(read);
  const usage = tenant.usage.find(x=>x.url && x.url.toLowerCase()===site.url.toLowerCase());
  const r = await spSiteReport(read,site,usage);
  const checks = spFindings(r);
  const errors = [...tenant.errors,...r.errors];
  const key = createHash("sha256").update(site.id).digest("hex");
  const collection = "client/"+c.ctx.clientId+"/sp-storage/"+key;
  const now = new Date();
  const date = now.toISOString().slice(0,10);
  let perMonthMb:number|undefined,daysLeft:number|undefined;
  if (r.storage) {
    const {used,limit} = r.storage;
    const reading:CapacityReading = {date,fileMb:used/1048576,databaseMb:0,logMb:0};
    await c.store.putRecord(collection,date,reading);
    const history = (await c.store.listRecords<CapacityReading>(collection,10000)).map(x=>x.data);
    perMonthMb = capacityGrowth(history)?.perMonthMb.file;
    if (limit && perMonthMb && perMonthMb>0) daysLeft=Math.max(0,Math.ceil((limit-used)/1048576*30/perMonthMb));
  }
  const score=r.errors.length || checks.some(f=>f.error)?null:spScore(checks);
  const scores="client/"+c.ctx.clientId+"/sp-scores/"+key;
  if(score?.value!=null) await c.store.putRecord(scores,date,{at:date,v:score.value});
  const history=(await c.store.listRecords<{at:string;v:number}>(scores,10000)).map(x=>x.data).slice(-90);
  return {site,errors,checks,score,history,tenantChecks:spTenantFindings(tenant),
    sharing:sharingName(tenant.settings?.sharing ?? ""),settings:r.settings,owners:spOwners(r),guests:spGuests(r),
    groups:r.groups,links:r.links,checked:r.sharingChecked,more:r.sharingMore,libraries:r.libraries,perMonthMb,daysLeft,
    storage:r.storage?humanBytes(r.storage.used):undefined,limit:r.storage?.limit?humanBytes(r.storage.limit):undefined,
    lastActivity:usage?.lastActivity,reportOwner:usage?.owner};
}

/** Site and item reads resolve the address from Graph, never a supplied URL. */
export const SP_HANDLERS:Record<string,RouteHandler> = {
  "GET /api/sharepoint/sites":async c=>{
    const read = await reader(c);
    const [sites,tenant] = await Promise.all([spSites(read),spTenant(read)]);
    const byUrl = new Map(tenant.usage.filter(x=>x.url).map(x=>[x.url.toLowerCase(),x]));
    const cutoff = new Date();
    cutoff.setUTCMonth(cutoff.getUTCMonth()-6);
    return sites.map(site=>{
      const u = byUrl.get(site.url.toLowerCase());
      return {...site,owner:u?.owner,lastActivity:u?.lastActivity,used:u?humanBytes(u.used):undefined,
        inactive:u?.lastActivity ? Date.parse(u.lastActivity)<cutoff.getTime() : undefined};
    });
  },
  "GET /api/sharepoint/report":review,
  "GET /api/sharepoint/client":async c=>{
    const r=await review(c);
    return clientReport(c,"SharePoint",r.site.name,r.checks,!!r.errors.length,r.score?.value);
  },
  "GET /api/sharepoint/folders":async c=>{
    const {read,site}=await selected(c);
    const drive=c.query.get("drive")??"",item=c.query.get("item")??"";
    if (![drive,item].every(id=>/^[a-zA-Z0-9_!.-]{1,200}$/.test(id) && id!=="." && id!==".."))
      throw new HttpError(400,"Invalid library or folder.");
    const drives=await read.graphAll<{id:string;driveType:string}>(`/v1.0/sites/${site.id}/drives?$select=id,driveType`,5);
    if(!drives.some(d=>d.id===drive && d.driveType==="documentLibrary")) throw new HttpError(404,"Library unavailable on this site.");
    return spFolderChildren(read,drive,item);
  },
  "GET /api/sharepoint/access":async c=>{
    const {read,site} = await selected(c);
    const list = c.query.get("list") ?? "";
    const id = Number(c.query.get("item"));
    if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(list) || !Number.isSafeInteger(id) || id<1)
      throw new HttpError(400,"Choose a library item.");
    return spItemAccess(read,site.url,list,id);
  },
  "GET /api/sharepoint/workbook":async c=>{
    const r = await review(c);
    return {file:buildXlsx([
      {name:"Site",rows:[["Site",r.site.name],["Address",r.site.url],["Storage",r.storage],["Limit",r.limit],
        ["Monthly growth MB",r.perMonthMb],["Estimated days left",r.daysLeft],["Tenant sharing",r.sharing],
        ["Items checked",r.checked],["More items",r.more?"Yes":"No"],...r.errors.map(e=>["Unavailable",e])]},
      {name:"Health",rows:[["Rating","Check","Evidence","Action","Effort"],...[...r.checks,...r.tenantChecks].map(f=>[f.rag,f.title,f.summary,f.recommendation,f.effort])]},
      {name:"Libraries",rows:[["Library","Size","Folder","Folder size"],...r.libraries.flatMap(l=>[[l.name,l.size],...l.folders.map(f=>[l.name,l.size,f.name,f.size])])]},
      {name:"Access",rows:[["Role","Name","Guest"],...r.groups.flatMap(g=>g.people.map(p=>[g.role,p.name,p.guest?"Yes":"No"]))]},
      {name:"Links",rows:[["Library","Path","Scope","Roles","Expires"],...r.links.map(x=>[x.library,x.path,x.scope,x.roles,x.expires])]}
    ],{title:"SharePoint · "+r.site.name,brand:(await c.directory.branding()).colour.slice(1)}),
      type:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",name:"sharepoint.xlsx"};
  }
};
