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

it("attributes SharePoint item creators and removes sharing links and guests only after approval", async (t) => {
  const url = "https://example.sharepoint.com/sites/team";
  const listId = "11111111-1111-1111-1111-111111111111";
  const groupId = "22222222-2222-2222-2222-222222222222";
  const ms = fakeMicrosoft([
    ["GET", /sites\?search/, 200, { value: [{ id: "team", displayName: "Team", webUrl: url }] }],
    ["GET", /RoleAssignments/, 200, { value: [{ Member: { Title: "Sam Example", Email: "sam@example.com", LoginName: "i:0#.f|membership|sam@example.com" }, RoleDefinitionBindings: [{ Name: "Edit" }] }] }],
    ["GET", /\$expand=Author,Editor/, 200, { Id: 7, Created: "2026-10-01T09:00:00Z", Modified: "2026-12-01T14:00:00Z", Author: { Title: "Sam Example", EMail: "sam@example.com" }, Editor: { Title: "Alex Example", EMail: "alex@example.com" } }],
    ["GET", /drives\/docs\/root:\/Budget\.xlsx:\/permissions/, 200, { value: [{ id: "perm-1", roles: ["read"], link: { scope: "anonymous", type: "view" } }] }],
    ["DELETE", /drives\/docs\/root:\/Budget\.xlsx:\/permissions\/perm-1/, 204, undefined],
    ["GET", /sites\/example\.sharepoint\.com:\/sites\/team$/, 200, { id: "team" }],
    ["GET", /sites\/team\/drives\?/, 200, { value: [{ id: "docs", driveType: "documentLibrary" }] }],
    ["GET", /web\/siteusers$/, 200, { value: [
      { Id: 42, Title: "Guest Person", Email: "guest@partner.example.com", LoginName: "i:0#.f|membership|guest_partner.example.com#ext#@example.onmicrosoft.com" },
      { Id: 43, Title: "Guest Person Internal", Email: "guest@example.com", LoginName: "i:0#.f|membership|guest@example.com" }
    ] }],
    ["POST", /web\/siteusers\/removebyid\(42\)/, 200, undefined],
    ["GET", /_api\/site\?\$select=GroupId/, 200, { GroupId: groupId }],
    ["GET", new RegExp(`groups/${groupId}/members`), 200, { value: [{ id: "g-user", displayName: "Guest Person", mail: "guest@partner.example.com", userPrincipalName: "guest_partner.example.com#EXT#@example.onmicrosoft.com" }, { id: "owner", displayName: "Guest Person Internal", mail: "guest@example.com", userPrincipalName: "guest@example.com" }] }],
    ["DELETE", new RegExp(`groups/${groupId}/members/g-user/\\$ref`), 204, undefined],
    ["GET", /.*/, 200, { value: [] }]
  ]);
  const s = await moduleServer(CORE_MODULES, ms);
  t.after(s.close);
  await s.call("/api/admin/entitlement", "alex", { method: "PUT", body: { addOns: ["sharepoint"], modulesOff: [] } });

  // Item access includes creator and last-editor attribution.
  const acc = await s.call(`/api/sharepoint/access?site=team&list=${listId}&item=7`, "vic");
  assert.equal(acc.status, 200);
  assert.equal(acc.json.access[0].person.name, "Sam Example");
  assert.equal(acc.json.createdBy.name, "Sam Example");
  assert.equal(acc.json.modifiedBy.name, "Alex Example");

  // Changes refused until the site is registered as a SharePoint environment on the client.
  assert.equal((await s.call("/api/sharepoint/links/remove?site=team", "con", { method: "POST", body: { items: [{ driveId: "docs", path: "Budget.xlsx", scope: "Anyone", roles: "read" }], reason: "Remove anonymous link" } })).status, 400);

  // Register the site as a SharePoint environment.
  assert.equal((await s.call("/api/admin/environments", "alex", { method: "POST", body: { id: "sp-team", name: "Team site", kind: "sharepoint", address: url, production: true } })).status, 200);

  // Viewer cannot remove links or guests; missing reason refused.
  assert.equal((await s.call("/api/sharepoint/links/remove?site=team", "vic", { method: "POST", body: { items: [{ driveId: "docs", path: "Budget.xlsx", scope: "Anyone", roles: "read" }], reason: "Remove" } })).status, 403);
  assert.equal((await s.call("/api/sharepoint/links/remove?site=team", "con", { method: "POST", body: { items: [{ driveId: "docs", path: "Budget.xlsx", scope: "Anyone", roles: "read" }] } })).status, 400);

  // Link removal waits for approval, then deletes the Graph permission once.
  const linkReq = await s.call("/api/sharepoint/links/remove?site=team", "con", { method: "POST", body: { items: [{ driveId: "docs", path: "Budget.xlsx", scope: "Anyone", roles: "read" }], reason: "Close anonymous link" } });
  assert.equal(linkReq.status, 200);
  assert.equal(linkReq.json.status, "approval-needed");
  assert.equal(ms.sent.filter((r) => r.method !== "GET").length, 0);

  const linkDone = await s.call("/api/admin/approvals/decide", "alex", { method: "POST", body: { id: linkReq.json.approval.id, approve: true } });
  assert.equal(linkDone.status, 200);
  assert.equal(linkDone.json.status, "applied");
  assert.equal(linkDone.json.parts[0].results[0].ok, true);
  assert.equal(ms.sent.filter((r) => r.method === "DELETE" && r.url.includes("perm-1")).length, 1);

  // A library from another site is refused when carried out.
  const foreign = await s.call("/api/sharepoint/links/remove?site=team", "con", { method: "POST", body: { items: [{ driveId: "hr-drive", path: "Budget.xlsx", scope: "Anyone", roles: "read" }], reason: "Close link" } });
  const foreignDone = await s.call("/api/admin/approvals/decide", "alex", { method: "POST", body: { id: foreign.json.approval.id, approve: true } });
  assert.equal(foreignDone.json.status, "failed");
  assert.match(JSON.stringify(foreignDone.json.parts), /isn't on this site/);

  // Guest removal waits for approval, then removes from site users and M365 group once.
  const guestReq = await s.call("/api/sharepoint/guests/remove?site=team", "con", { method: "POST", body: { items: [{ name: "Guest Person", email: "guest@partner.example.com", where: "Members" }], reason: "Project ended" } });
  assert.equal(guestReq.status, 200);
  assert.equal(guestReq.json.status, "approval-needed");

  const guestDone = await s.call("/api/admin/approvals/decide", "alex", { method: "POST", body: { id: guestReq.json.approval.id, approve: true } });
  assert.equal(guestDone.status, 200);
  assert.equal(guestDone.json.status, "applied");
  assert.equal(guestDone.json.parts[0].results[0].ok, true);
  assert.equal(ms.sent.filter((r) => r.method === "POST" && r.url.includes("removebyid(42)")).length, 1);
  assert.equal(ms.sent.filter((r) => r.method === "DELETE" && r.url.includes("g-user/$ref")).length, 1);
  // Never an internal account, even with a similar name.
  assert.equal(ms.sent.filter((r) => r.url.includes("removebyid(43)") || r.url.includes("members/owner")).length, 0);
});

