import { it } from "node:test";
import assert from "node:assert/strict";
import { startDemo } from "../apps/local/demo.js";

it("runs fictional workspaces without sign-in, external collection or client changes",async t=>{
  const {server,url}=await startDemo(0);
  t.after(()=>server.close());
  const call=(path:string,method="GET",client="example")=>fetch(url+"/api/"+path,{headers:{"x-client":client},method});
  const read=async(path:string)=>{
    const r=await call(path);
    assert.equal(r.status,200,path);
    return await r.json() as any;
  };
  assert.equal((await read("me")).branding.productName,"Admin Console · Demo");
  assert.equal((await call("me","GET","other")).status,403);
  for(const path of ["supportview/updates/collect","supportview/updates/messages","admin/environments"])
    assert.equal((await call(path,"POST")).status,403);
  assert.equal((await read("sharepoint/sites")).length,3);
  assert.ok((await read("business-central/environments")).length);
  const site=encodeURIComponent((await read("sharepoint/sites"))[0].id);
  assert.ok((await read("business-central/queues?environment=Production")).jobs.length);
  for(const path of ["business-central/snapshots?environment=Production","sharepoint/snapshots?site="+site]){
    for(let i=0;i<2;i++){
      const response=await call(path,"POST");
      assert.equal(response.status,200,path+" "+await response.text());
    }
    const {list}=await read(path);
    assert.equal(list.length,2);
    assert.deepEqual((await read(path+"&from="+list[1].id+"&to="+list[0].id)).changes,[]);
  }
  assert.ok((await read("azure/health?env=azure")).findings.length);
  assert.ok((await read("runs/report?environment=prod")).flows.runs.length);
  assert.ok((await read("licences/summary")).licences.length);
  assert.ok((await read("supportview/updates/digest")).messages.length);
  assert.ok((await read("supportview/updates/wave?env=prod")).impacts.length);
  const answer=await fetch(url+"/api/health/checklist?environment=prod",{method:"PUT",headers:{"x-client":"example","content-type":"application/json"},body:JSON.stringify({item:"dlp",status:"done"})});
  assert.equal(answer.status,200);
  assert.equal((await read("health/checklist?environment=prod")).items.find((i:{id:string})=>i.id==="dlp").status,"done");
  const report=await read("health/value?from=2000-01&to=2099-01");
  assert.equal(report.value.licences.freed,10);
  assert.equal(report.value.performance.length,1);
  assert.equal((await read("health/synapse?environment=prod")).summary.profiles,1);
  assert.equal((await read("vulnerabilities/advisories")).summary.matched,2);
  assert.equal((await read("vulnerabilities/disclosures")).disclosures.length,1);
  const capStart=await fetch(url+"/api/capacity/tenant?job=start",{method:"POST",headers:{"x-client":"example","content-type":"application/json"},body:"{}"});
  assert.equal(capStart.status,200);
  const cap=await capStart.json() as any;
  assert.equal(cap.status,"done");
  assert.equal(cap.report.history.length,3);
  assert.ok(cap.report.allowance.log.remaining<0);
  assert.ok(cap.report.recommendations.some((r:{category:string})=>r.category==="Unused environment"));
  const capHtml=await call("capacity/tenant?format=html");
  assert.equal(capHtml.status,200);
  assert.match(capHtml.headers.get("content-disposition")??"",/filename="Example-Manufacturing-Demo-\d{4}-\d{2}-\d{2}-tenant-capacity\.html"/);
});
