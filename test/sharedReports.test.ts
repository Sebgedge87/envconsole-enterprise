import assert from "node:assert/strict";
import { it } from "node:test";
import { CORE_MODULES } from "../apps/modules.js";
import { writeAudit } from "../platform/audit/audit.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

it("filters connection events before exporting and retains whole-chain verification",async t=>{
  const s=await moduleServer(CORE_MODULES,fakeMicrosoft([]));
  t.after(s.close);
  for(const what of ["connection.signed-in","connection.saved","connection.signed-out"])
    await writeAudit(s.store,s.ctx,{what,result:"ok"});
  const month=new Date().toISOString().slice(0,7).replace("-","");
  const q="?month="+month+"&scope=signins";
  const path="/api/admin/audit";
  assert.equal((await s.call(path+q,"vic")).status,403);
  assert.deepEqual((await s.call(path+q)).json.map((x:{what:string})=>x.what),["connection.signed-out","connection.signed-in"]);
  const csv=(await s.call(path+"/export"+q)).bytes.toString();
  assert.match(csv,/connection.signed-in/);
  assert.doesNotMatch(csv,/connection.saved/);
  assert.equal((await s.call(path+"/verify"+q)).json.ok,true);
});

it("includes workspace workbooks only for enabled modules",async t=>{
  const s=await moduleServer(CORE_MODULES,fakeMicrosoft([]));
  t.after(s.close);
  const reports=async()=>(await s.call("/api/overview/reports","vic")).json.reports.map((r:{id:string})=>r.id);
  const first=await reports();
  assert.ok(first.includes("licences.activity") && first.includes("governance.workbook"));
  assert.ok(!first.includes("sharepoint.review") && !first.includes("business-central.review"));
  await s.call("/api/admin/entitlement","alex",{method:"PUT",body:{addOns:["sharepoint","business-central"],modulesOff:["governance"]}});
  const second=await reports();
  assert.ok(second.includes("sharepoint.review") && second.includes("business-central.review"));
  assert.ok(!second.includes("governance.workbook"));
});

it("records deduplicated console access history and exports it under scope=access", async (t) => {
  const s = await moduleServer(CORE_MODULES, fakeMicrosoft([]));
  t.after(s.close);
  assert.equal((await s.call("/api/alerts/list", "vic")).status, 200);
  // Second call to the same area within the dedup window does not add a duplicate entry.
  assert.equal((await s.call("/api/alerts/list", "vic")).status, 200);
  const month = new Date().toISOString().slice(0, 7).replace("-", "");
  const q = `?month=${month}&scope=access`;
  const rows = (await s.call("/api/admin/audit" + q, "alex")).json as { what: string; who: string; clientId?: string; detail?: { area?: string } }[];
  const vicAccess = rows.filter((r) => r.what === "console.access" && r.who === "vic" && r.detail?.area === "/api/alerts");
  assert.equal(vicAccess.length, 1);
  assert.equal(vicAccess[0]!.clientId, "acme");
  const csv = (await s.call("/api/admin/audit/export" + q, "alex")).bytes.toString("utf8");
  assert.match(csv, /console\.access/);
  assert.equal((await s.call("/api/admin/audit/verify?month=" + month, "alex")).json.ok, true);
});

