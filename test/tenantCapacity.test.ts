import assert from "node:assert/strict";
import { it } from "node:test";
import { CAPACITY_MANIFEST, CAPACITY_HANDLERS } from "../modules/dataverse/capacity/index.js";
import { readXlsx } from "../platform/documents/xlsx.js";
import { zipFiles } from "../platform/documents/zip.js";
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
    assert.match(JSON.stringify(bim),/123.5/);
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
