import { it } from "node:test";
import assert from "node:assert/strict";
import { CORE_MODULES } from "../apps/modules.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

it("resolves SharePoint sites from the client, combines usage and sharing reads and protects item lookups",async t=>{
  const url = "https://example.sharepoint.com/sites/team";
  const ms = fakeMicrosoft([
    ["GET",/sites\?search/,200,{value:[{id:"team",displayName:"Example",webUrl:url}]}],
    ["GET",/getSharePointSiteUsageDetail/,200,"Site URL,Owner Display Name,Last Activity Date,Storage Used (Byte)\n"+url+",Sam,2020-01-01,2048"],
    ["GET",/admin\/sharepoint\/settings/,200,{sharingCapability:"externalUserAndGuestSharing"}],
    ["GET",/site\/usage/,200,{Storage:2048,StoragePercentageUsed:0.25}],
    ["GET",/AssociatedOwnerGroup/,200,{value:[{Title:"Sam",Email:"sam@example.com"}]}],
    ["GET",/items\/folder1\/children/,200,{value:[{id:"child",name:"Nested",folder:{childCount:1},size:123}]}],
    ["GET",/drives\?/,200,{value:[{id:"docs",name:"Documents",driveType:"documentLibrary"}]}],
    ["GET",/.*/,200,{value:[]}]
  ]);
  const s = await moduleServer(CORE_MODULES,ms);
  t.after(s.close);
  const path = "/api/sharepoint/report?site=team";
  assert.equal((await s.call(path,"vic")).status,403);
  assert.equal(ms.sent.length,0);
  await s.call("/api/admin/entitlement","alex",{method:"PUT",body:{addOns:["sharepoint"],modulesOff:[]}});
  assert.equal((await s.call(path+"other","vic")).status,404);
  assert.equal((await s.call("/api/sharepoint/access?site=team&list=invalid&item=1","vic")).status,400);
  const folders="/api/sharepoint/folders?site=team&drive=docs&item=folder1";
  assert.equal((await s.call(folders.replace("docs","foreign"),"vic")).status,404);
  assert.equal((await s.call(folders.replace("folder1",".."),"vic")).status,400);
  assert.equal((await s.call(folders,"vic")).json.folders[0].name,"Nested");
  assert.equal((await s.call(path.replace("report","client"),"vic")).bytes.subarray(0,2).toString(),"PK");
  const sites = await s.call("/api/sharepoint/sites","vic");
  assert.equal(sites.json[0].owner,"Sam");
  assert.equal(sites.json[0].inactive,true);
  const result = await s.call(path,"vic");
  assert.equal(result.status,200,JSON.stringify(result.json));
  assert.equal(result.json.libraries[0].name,"Documents");
  assert.equal(result.json.sharing,"Anyone");
  assert.equal(result.json.tenantChecks[0].rag,"amber");
  assert.equal(result.json.owners[0].name,"Sam");
  assert.equal((await s.call(path.replace("report","workbook"),"vic")).bytes.subarray(0,2).toString(),"PK");
  assert.ok(ms.sent.every(r=>r.method==="GET" && ["graph.microsoft.com","example.sharepoint.com"].includes(new URL(r.url).hostname)));
});
