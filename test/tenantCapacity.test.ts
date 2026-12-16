import assert from "node:assert/strict";
import { it } from "node:test";
import { CAPACITY_MANIFEST, CAPACITY_HANDLERS } from "../modules/dataverse/capacity/index.js";
import { readXlsx } from "../platform/documents/xlsx.js";
import { zipFiles } from "../platform/documents/zip.js";
import { embeddedData } from "../platform/documents/powerbi.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

it("reports the whole tenant, including unknown counts and sizes, and exports one consistent snapshot",async()=>{
  const resources=["acme","acme-dev","new","untrusted"].map((name,i)=>({name,properties:{displayName:name,
    linkedEnvironmentMetadata:{instanceUrl:i===3?"https://invalid.example":"https://"+name+".crm11.dynamics.com/"},
    capacity:[{capacityType:"Database",actualConsumption:i,capacityUnit:"GB"},{capacityType:"File",actualConsumption:25},{capacityType:"Log",actualConsumption:0}]}}));
  const ms=fakeMicrosoft([
    ["GET",/admin\/environments\?/,200,{value:resources}],
    ["GET",/RetrieveCurrentOrganization/,200,{Detail:{EnvironmentId:"new"}}],
    ["GET",/EntityDefinitions/,200,{value:[{LogicalName:"contact"},{LogicalName:"account"},{LogicalName:"hidden",IsPrivate:true},{LogicalName:"missing"}]}],
    ["GET",/RetrieveTotalRecordCount/,200,{EntityRecordCountCollection:{Keys:["contact","account"],Values:[5000,0]}}]
  ]);
  const s=await moduleServer([{manifest:CAPACITY_MANIFEST,handlers:CAPACITY_HANDLERS}],ms);
  try{
    const path="/api/capacity/tenant";
    const report=(await s.call(path,"vic")).json;
    assert.equal(report.environments.length,4);
    assert.equal(report.totals.database,6144);
    assert.equal(report.totals.total,6244);
    assert.equal(report.totals.records,15000);
    assert.equal(report.tables.length,9);
    assert.equal(report.tables.find((r:{table:string})=>r.table==="account").records,0);
    assert.equal(report.tables.find((r:{table:string})=>r.table==="missing").records,null);
    assert.equal(report.tables[0].database,null);
    const reads=ms.sent.length;
    assert.ok(ms.sent.every(r=>r.method==="GET"&&!r.url.includes("invalid.example")));
    const snap=path+"?snapshot="+report.snapshot;
    assert.equal((await s.call(snap,"alex")).status,404);
    const csv="EnvironmentId,Table,DatabaseMB,FileMB,LogMB,MeasuredOn\nacme,contact,123.5,0,,2026-01-01";
    const upload=(text:string)=>s.call(snap,"vic",{method:"POST",body:{csv:text}});
    assert.equal((await upload(csv.replace("acme","other"))).status,400);
    assert.equal((await upload(csv.replace("123.5","-1"))).status,400);
    const enriched=(await upload(csv)).json;
    const source=path+"?snapshot="+enriched.snapshot+"&format=";
    const workbook=readXlsx((await s.call(source+"xlsx","vic")).bytes);
    assert.deepEqual(workbook.map(s=>s.name),["Tenant","Environments","Tables","Coverage"]);
    assert.match(JSON.stringify(workbook[2]),/123.5/);
    const word=zipFiles((await s.call(source+"docx","vic")).bytes,n=>n==="word/document.xml");
    assert.match(word[0]!.data.toString(),/123.5/);
    const files=zipFiles((await s.call(source+"powerbi","vic")).bytes,()=>true);
    assert.ok(files.some(f=>f.name==="Capacity.pbip"));
    const bim=JSON.parse(files.find(f=>f.name.endsWith("model.bim"))!.data.toString());
    assert.equal(bim.model.relationships.length,1);
    assert.equal(bim.model.tables.length,2);
    assert.match(embeddedData(JSON.stringify(bim)),/123.5/);
    assert.equal(ms.sent.length,reads);
  }finally{s.close();}
});

it("reports live capacity progress only to the requester and clears it on completion",async t=>{
  const ms=fakeMicrosoft([
    ["GET",/admin\/environments\?/,200,{value:["acme","acme-dev"].map(name=>({name,properties:{
      linkedEnvironmentMetadata:{instanceUrl:"https://"+name+".crm11.dynamics.com/"},capacity:[{capacityType:"Database",actualConsumption:1}]}}))}],
    ["GET",/EntityDefinitions/,200,{value:[]}]
  ]);
  const original=ms.fetch;
  let resume!:()=>void;
  const gate=new Promise<void>(resolve=>{resume=resolve;});
  ms.fetch=(async(url:string,init:RequestInit)=>{
    if(String(url).includes("EntityDefinitions"))await gate;
    return original(url,init);
  }) as typeof ms.fetch;
  const s=await moduleServer([{manifest:CAPACITY_MANIFEST,handlers:CAPACITY_HANDLERS}],ms);
  t.after(s.close);
  const url="/api/capacity/tenant?request=demo";
  const status=async(user:string)=>(await s.call(url+"&progress=1",user)).json.progress;
  const report=s.call(url,"vic");
  try{
    let value;
    for(let i=0;i<100&&!value?.total;i++){
      await new Promise(resolve=>setTimeout(resolve,10));
      value=await status("vic");
    }
    assert.deepEqual(value,{detail:"acme",done:0,total:2});
    assert.equal(await status("con"),null);
    assert.equal((await s.call(url,"vic")).status,409);
  }finally{resume();await report;}
  assert.equal(await status("vic"),null);
});

it("captures automatic table-level storage when exposed and accepts direct PPAC table CSVs", async () => {
  const ms = fakeMicrosoft([
    ["GET", /admin\/environments\?/, 200, {
      value: [{
        name: "acme",
        properties: {
          displayName: "PROD",
          linkedEnvironmentMetadata: { instanceUrl: "https://acme.crm11.dynamics.com/" },
          capacity: [{ capacityType: "Database", actualConsumption: 512, capacityUnit: "MB" }]
        }
      }]
    }],
    ["GET", /admin\/environments\/acme\/storage\/tables\?/, 200, {
      value: [
        { tableName: "ContactBase", databaseSizeInMb: 42.5, fileSizeInMb: 1.25, logSizeInMb: 0, measuredOn: "2026-12-16T00:00:00Z" }
      ]
    }],
    ["GET", /EntityDefinitions/, 200, { value: [{ LogicalName: "contact" }, { LogicalName: "account" }] }],
    ["GET", /RetrieveTotalRecordCount/, 200, { EntityRecordCountCollection: { Keys: ["contact", "account"], Values: [100, 50] } }]
  ]);
  const s = await moduleServer([{ manifest: CAPACITY_MANIFEST, handlers: CAPACITY_HANDLERS }], ms);
  try {
    const report = (await s.call("/api/capacity/tenant", "vic")).json;
    const contact = report.tables.find((t: { table: string }) => t.table === "contact");
    assert.equal(contact.database, 42.5);
    assert.equal(contact.file, 1.25);
    assert.equal(contact.measured, "2026-12-16");

    // Direct PPAC CSV import updates account from AccountBase without reformatting.
    const ppacCsv = "Table Name,Database Size (MB),File Size (MB),Log Size (MB)\nAccountBase,88.2,0,1.5";
    const enriched = (await s.call(`/api/capacity/tenant?snapshot=${report.snapshot}`, "vic", {
      method: "POST",
      body: { csv: ppacCsv, environment: "acme" }
    })).json;
    const account = enriched.tables.find((t: { table: string }) => t.table === "account");
    assert.equal(account.database, 88.2);
    assert.equal(account.log, 1.5);
    assert.ok(ms.sent.every((r) => r.method === "GET"));
  } finally {
    s.close();
  }
});

it("keeps tenant capacity collection running in the background when the user navigates away", async (t) => {
  const ms = fakeMicrosoft([
    ["GET", /admin\/environments\?/, 200, {
      value: [{
        name: "acme",
        properties: {
          displayName: "PROD",
          linkedEnvironmentMetadata: { instanceUrl: "https://acme.crm11.dynamics.com/" },
          capacity: [{ capacityType: "Database", actualConsumption: 256, capacityUnit: "MB" }]
        }
      }]
    }],
    ["GET", /EntityDefinitions/, 200, { value: [{ LogicalName: "account" }] }],
    ["GET", /RetrieveTotalRecordCount/, 200, { EntityRecordCountCollection: { Keys: ["account"], Values: [10] } }]
  ]);
  const original = ms.fetch;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  ms.fetch = (async (url: string, init: RequestInit) => {
    if (String(url).includes("EntityDefinitions")) await gate;
    return original(url, init);
  }) as typeof ms.fetch;

  const s = await moduleServer([{ manifest: CAPACITY_MANIFEST, handlers: CAPACITY_HANDLERS }], ms);
  t.after(s.close);

  // Start background job; returns immediately with running status.
  const started = await s.call("/api/capacity/tenant?job=start", "vic", { method: "POST", body: { refresh: false } });
  assert.equal(started.status, 200);
  assert.equal(started.json.status, "running");

  // Re-entering the page while still running attaches to the same job instead of restarting.
  const reattach = await s.call("/api/capacity/tenant?job=start", "vic", { method: "POST", body: { refresh: false } });
  assert.equal(reattach.json.status, "running");
  assert.equal(reattach.json.startedAt, started.json.startedAt);

  // Another user does not see vic's job.
  assert.equal((await s.call("/api/capacity/tenant?job=status", "con")).json.status, "idle");

  // Complete collection while the user is away; returning receives the completed report immediately.
  release();
  let polled = (await s.call("/api/capacity/tenant?job=status", "vic")).json;
  for (let i = 0; i < 40 && polled.status === "running"; i++) {
    await new Promise((r) => setTimeout(r, 15));
    polled = (await s.call("/api/capacity/tenant?job=status", "vic")).json;
  }
  assert.equal(polled.status, "done");
  assert.equal(polled.report.totals.database, 256);

  // Returning to the page (job=start without refresh) returns the finished report without re-fetching.
  const readsBefore = ms.sent.length;
  const returned = await s.call("/api/capacity/tenant?job=start", "vic", { method: "POST", body: { refresh: false } });
  assert.equal(returned.json.status, "done");
  assert.equal(returned.json.report.snapshot, polled.report.snapshot);
  assert.equal(ms.sent.length, readsBefore);
});

it("flags non-production environments unused for over 6 months and suggests storage reductions", async (t) => {
  const oldSignIn = new Date(Date.now() - 220 * 86_400_000).toISOString();
  const recentSignIn = new Date(Date.now() - 2 * 86_400_000).toISOString();
  const ms = fakeMicrosoft([
    ["GET", /admin\/environments\?/, 200, {
      value: [
        {
          name: "env-uat-old",
          properties: {
            displayName: "UAT Legacy",
            environmentSku: "Sandbox",
            linkedEnvironmentMetadata: { instanceUrl: "https://acme-dev.crm11.dynamics.com/" },
            capacity: [{ capacityType: "Database", actualConsumption: 2048, capacityUnit: "MB" }, { capacityType: "Log", actualConsumption: 1536, capacityUnit: "MB" }]
          }
        },
        {
          name: "env-prod",
          properties: {
            displayName: "PROD",
            environmentSku: "Production",
            linkedEnvironmentMetadata: { instanceUrl: "https://acme.crm11.dynamics.com/" },
            capacity: [{ capacityType: "Database", actualConsumption: 1500, capacityUnit: "MB" }]
          }
        }
      ]
    }],
    ["GET", /acme-dev\.crm11\.dynamics\.com.*\/audits\?.*operation eq 4/, 200, { value: [{ createdon: oldSignIn }] }],
    ["GET", /acme\.crm11\.dynamics\.com.*\/audits\?.*operation eq 4/, 200, { value: [{ createdon: recentSignIn }] }],
    ["GET", /EntityDefinitions/, 200, { value: [{ LogicalName: "asyncoperation" }, { LogicalName: "annotation" }] }],
    ["GET", /RetrieveTotalRecordCount/, 200, { EntityRecordCountCollection: { Keys: ["asyncoperation", "annotation"], Values: [250000, 80000] } }]
  ]);
  const s = await moduleServer([{ manifest: CAPACITY_MANIFEST, handlers: CAPACITY_HANDLERS }], ms);
  t.after(s.close);

  const report = (await s.call("/api/capacity/tenant", "vic")).json;
  const uat = report.environments.find((e: { id: string }) => e.id === "env-uat-old");
  const prod = report.environments.find((e: { id: string }) => e.id === "env-prod");
  assert.equal(uat.lastSignIn, oldSignIn);
  assert.ok(uat.inactiveDays >= 219);
  assert.equal(prod.lastSignIn, recentSignIn);

  const recs: { id: string; category: string; priority: string; reclaimableMb: number | null }[] = report.recommendations;
  assert.ok(recs.some((r) => r.id === "unused-env:env-uat-old" && r.priority === "high" && r.reclaimableMb === 3584));
  assert.ok(!recs.some((r) => r.id === "unused-env:env-prod"));
  assert.ok(recs.some((r) => r.id === "log-storage:env-uat-old"));
  assert.ok(recs.some((r) => r.id === "nonprod-share"));
  assert.ok(recs.some((r) => r.category === "System jobs & logs"));
  assert.ok(recs.some((r) => r.category === "Attachments & files"));

  // Offline Power BI project includes Recommendations table/page and embeds all data with no live connections.
  const pbiFiles = zipFiles((await s.call(`/api/capacity/tenant?snapshot=${report.snapshot}&format=powerbi`, "vic")).bytes, () => true);
  const bimText = pbiFiles.find((f) => f.name.endsWith("model.bim"))!.data.toString();
  const bim = JSON.parse(bimText);
  assert.ok(bim.model.tables.some((x: { name: string }) => x.name === "Recommendations"));
  assert.ok(!bimText.includes("Web.Contents"));
  assert.ok(pbiFiles.some((f) => f.name.includes("pages/Recommendations/page.json")));
  assert.ok(ms.sent.every((r) => r.method === "GET"));
});

it("persists tenant capacity snapshots per client for 30 days and prunes older snapshots", async (t) => {
  const ms = fakeMicrosoft([]);
  const s = await moduleServer([{ manifest: CAPACITY_MANIFEST, handlers: CAPACITY_HANDLERS }], ms);
  t.after(s.close);

  const recentDay = new Date(Date.now() - 5 * 86_400_000).toISOString().slice(0, 10);
  const oldDay = new Date(Date.now() - 45 * 86_400_000).toISOString().slice(0, 10);
  const makeSnap = (day: string, db: number) => ({
    at: `${day}T10:00:00.000Z`,
    client: "Example Manufacturing",
    tenant: "11111111-1111-1111-1111-111111111111",
    warnings: [],
    environments: [{ id: "acme", name: "PROD", kind: "Production", database: db, file: 10, log: 5, total: db + 15, records: 100, coverage: "Read", updated: day, lastSignIn: null, signInSource: "unavailable", inactiveDays: null }],
    tables: [],
    totals: { database: db, file: 10, log: 5, total: db + 15, records: 100 },
    recommendations: []
  });

  await s.store.putRecord("client/acme/capacity-tenant", recentDay, makeSnap(recentDay, 500));
  await s.store.putRecord("client/acme/capacity-tenant", oldDay, makeSnap(oldDay, 400));

  // Starting without refresh restores the latest saved snapshot immediately without calling Microsoft.
  const restored = await s.call("/api/capacity/tenant?job=start", "vic", { method: "POST", body: { refresh: false } });
  assert.equal(restored.status, 200);
  assert.equal(restored.json.status, "done");
  assert.equal(restored.json.report.totals.database, 500);
  assert.equal(restored.json.report.history.length, 1);
  assert.equal(restored.json.report.history[0].date, recentDay);
  assert.equal(ms.sent.length, 0);

  // Snapshot older than 30 days was pruned automatically.
  assert.equal(await s.store.getRecord("client/acme/capacity-tenant", oldDay), undefined);
  assert.equal((await s.call(`/api/capacity/tenant?saved=${oldDay}`, "vic")).status, 404);

  // Saved snapshot within 30 days can be loaded directly by date.
  const loaded = await s.call(`/api/capacity/tenant?saved=${recentDay}`, "vic");
  assert.equal(loaded.status, 200);
  assert.equal(loaded.json.totals.database, 500);
});

it("reads tenant capacity allowance (used, total, remaining / over by) and raises overage recommendations", async (t) => {
  const ms = fakeMicrosoft([
    ["GET", /admin\/environments\?/, 200, {
      value: [{
        name: "acme",
        properties: {
          displayName: "PROD",
          environmentSku: "Production",
          linkedEnvironmentMetadata: { instanceUrl: "https://acme.crm11.dynamics.com/" },
          capacity: [
            { capacityType: "Database", actualConsumption: 51200, capacityUnit: "MB" },
            { capacityType: "File", actualConsumption: 102400, capacityUnit: "MB" },
            { capacityType: "Log", actualConsumption: 2909, capacityUnit: "MB" }
          ]
        }
      }]
    }],
    ["GET", /api\.powerplatform\.com\/licensing\/tenantCapacity\?/, 200, {
      tenantCapacities: [
        { capacityType: "Database", capacityUnits: "MB", totalCapacity: 102400, consumption: { actual: 51200 } },
        { capacityType: "File", capacityUnits: "MB", totalCapacity: 204800, consumption: { actual: 102400 } },
        { capacityType: "Log", capacityUnits: "MB", totalCapacity: 2048, consumption: { actual: 2909 } }
      ]
    }],
    ["GET", /EntityDefinitions/, 200, { value: [] }]
  ]);
  const s = await moduleServer([{ manifest: CAPACITY_MANIFEST, handlers: CAPACITY_HANDLERS }], ms);
  t.after(s.close);

  const report = (await s.call("/api/capacity/tenant", "vic")).json;
  assert.equal(report.allowance.database.total, 102400);
  assert.equal(report.allowance.database.remaining, 51200);
  assert.equal(report.allowance.log.total, 2048);
  assert.equal(report.allowance.log.used, 2909);
  assert.equal(report.allowance.log.remaining, -861);
  assert.ok(report.recommendations.some((r: { id: string; priority: string; reclaimableMb: number }) =>
    r.id === "overage:log" && r.priority === "high" && r.reclaimableMb === 861
  ));

  const snap = `/api/capacity/tenant?snapshot=${report.snapshot}&format=`;
  // Word report embeds PNG chart images.
  const docxEntries = zipFiles((await s.call(snap + "docx", "vic")).bytes, () => true);
  assert.ok(docxEntries.some((f) => f.name.startsWith("word/media/") && f.name.endsWith(".png")));

  // Excel workbook embeds a native OOXML bar chart on the Environments sheet.
  const xlsxEntries = zipFiles((await s.call(snap + "xlsx", "vic")).bytes, () => true);
  assert.ok(xlsxEntries.some((f) => f.name === "xl/charts/chart1.xml"));
  assert.ok(xlsxEntries.some((f) => f.name === "xl/drawings/drawing1.xml"));

  // Power BI project embeds Allowances table, GB measures and Recommendations offline.
  const pbiEntries = zipFiles((await s.call(snap + "powerbi", "vic")).bytes, () => true);
  const pbiBim = pbiEntries.find((f) => f.name.endsWith("model.bim"))!.data.toString();
  assert.match(pbiBim, /Allowances/);
  assert.match(pbiBim, /Database GB/);
  assert.ok(!pbiBim.includes("Web.Contents"));

  // HTML BI report is self-contained offline HTML with valid JS, pre-rendered SVGs, and interactive controls.
  const htmlRes = await s.call(snap + "html", "vic");
  assert.equal(htmlRes.status, 200);
  const htmlDisp = htmlRes.headers.get("content-disposition") ?? "";
  assert.match(htmlDisp, /filename="Example-Manufacturing-\d{4}-\d{2}-\d{2}-tenant-capacity\.html"/);
  assert.doesNotMatch(htmlDisp, /T\d{2}|\d{2}:\d{2}|_\d{6}/);
  const htmlText = htmlRes.bytes ? htmlRes.bytes.toString("utf8") : String(htmlRes.json ?? "");
  assert.match(htmlText, /<!doctype html>/i);
  assert.match(htmlText, /Tenant capacity report/);
  assert.match(htmlText, /data-unit="GB"/);
  assert.match(htmlText, /<svg /);
  const scriptMatch = /<script>([\s\S]*?)<\/script>/.exec(htmlText);
  assert.ok(scriptMatch?.[1], "expected inline script in HTML BI report");
  assert.doesNotThrow(() => new Function(scriptMatch[1]), "inline script in HTML BI report must parse without syntax errors");
  assert.ok(ms.sent.every((r) => r.method === "GET"));
});





