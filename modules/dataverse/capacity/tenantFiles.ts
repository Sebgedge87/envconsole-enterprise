import { releaseReportDocx } from "../../../legacy/src/core/releasereport.js";
import { staticProject } from "../../../platform/documents/powerbi.js";
import { buildXlsx, type XSheet } from "../../../platform/documents/xlsx.js";
import { HttpError } from "../../../platform/http/server.js";
import type { Snapshot } from "./tenant.js";

const display=(v:number|null)=>v===null?"—":v.toLocaleString("en-GB",{maximumFractionDigits:3});
const note="Environment storage comes from Power Platform. Counts are Dataverse daily readings. Table sizes are supplied measurements in MB. Blank values are unknown. Counts do not measure storage.";
function project(d:Snapshot){
  const Environments=d.environments.map(e=>({EnvironmentId:e.id,Environment:e.name,Kind:e.kind,DatabaseMB:e.database,FileMB:e.file,LogMB:e.log,
    TotalMB:e.total,ReportedRecords:e.records,LastSignIn:e.lastSignIn?e.lastSignIn.slice(0,10):"",InactiveDays:e.inactiveDays??null,Coverage:e.coverage,Updated:e.updated,Tenant:d.tenant,Collected:d.at}));
  const Tables=d.tables.map(t=>({EnvironmentId:t.id,LogicalName:t.table,DisplayName:t.name,Records:t.records,
    DatabaseMB:t.database,FileMB:t.file,LogMB:t.log,MeasuredOn:t.measured}));
  const Recommendations=(d.recommendations??[]).map(r=>({Priority:r.priority,Area:r.category,Environment:r.environment,PotentialMB:r.reclaimableMb,Finding:r.title,Detail:r.detail,Action:r.action}));
  const measures={"Reported MB":"SUM(Environments[TotalMB])","Database MB":"SUM(Environments[DatabaseMB])",
    "File MB":"SUM(Environments[FileMB])","Log MB":"SUM(Environments[LogMB])","Record count":"SUM(Environments[ReportedRecords])"};
  const pages=["Storage",...(Tables.length?["Tables"]:[]),...(Recommendations.length?["Recommendations"]:[])];
  const data={Environments,...(Tables.length?{Tables}:{}),...(Recommendations.length?{Recommendations}:{})};
  return staticProject({title:"Capacity",overview:"Tenant storage",pages,
    data,measureTable:"Environments",measures,
    numeric:["DatabaseMB","FileMB","LogMB","Records","TotalMB","ReportedRecords","InactiveDays","PotentialMB"],
    relationships:Tables.length?[{name:"TablesByEnvironment",fromTable:"Tables",fromColumn:"EnvironmentId",toTable:"Environments",toColumn:"EnvironmentId"}]:[],
    readme:[d.client,d.at,"Extract this folder and open Capacity.pbip in Power BI Desktop. All data is embedded inside the project — it works fully offline with no live connection.",note,...d.warnings].join("\n"),
    draw(page,first,visual){
      if(page==="Recommendations"){
        visual("slicer",16,16,310,115,{Values:["Recommendations.Priority"]});
        visual("slicer",340,16,310,115,{Values:["Recommendations.Area"]});
        visual("tableEx",16,145,1248,550,{Values:["Recommendations.Priority","Recommendations.Area","Recommendations.Environment","Recommendations.PotentialMB","Recommendations.Finding","Recommendations.Detail","Recommendations.Action"]});
        return;
      }
      visual("slicer",16,16,310,115,{Values:["Environments.Environment"]});
      if(first){
        ["Database MB","File MB","Log MB","Record count"].forEach((m,i)=>visual("card",340+232*i,16,222,115,{Values:["Environments."+m]}));
        visual("stackedBarChart",16,145,1248,260,{Category:["Environments.Environment"],Y:["Environments.Database MB","Environments.File MB","Environments.Log MB"]});
        visual("tableEx",16,420,1248,280,{Values:["Environment","Kind","TotalMB","ReportedRecords","LastSignIn","Coverage","Updated"].map(k=>"Environments."+k)});
      }else{
        visual("slicer",350,16,500,115,{Values:["Tables.LogicalName"]});
        visual("tableEx",16,145,1248,550,{Values:["Environments.Environment","Tables.EnvironmentId","Tables.LogicalName","Tables.DisplayName","Tables.Records","Tables.DatabaseMB","Tables.FileMB","Tables.LogMB","Tables.MeasuredOn"]});
      }
    }});
}

export function capacityFile(d:Snapshot,format:string){
  const base="tenant-capacity-"+d.at.slice(0,10);
  const e=d.environments,t=d.totals;
  if(format==="template"){
    const rows=d.tables.map(r=>[r.id,r.table,"","","",""].join(","));
    return {name:base+"-sizes.csv",type:"text/csv",file:Buffer.from(["EnvironmentId,Table,DatabaseMB,FileMB,LogMB,MeasuredOn",...rows].join("\r\n"))};
  }
  if(format==="powerbi")return {name:base+"-powerbi.zip",type:"application/zip",file:project(d)};
  const headers=["Environment","Database MB","File MB","Log MB","Known MB","Records"];
  if(format==="xlsx"){
    const sheet=(name:string,header:string[],rows:XSheet["rows"]):XSheet=>({name,freezeRow:2,
      widths:header.map(h=>/ID|Coverage|Note|Table|Updated/.test(h)?42:22),rows:[header.map(v=>({v,s:"head" as const})),...rows]});
    const file=buildXlsx([
      sheet("Tenant",headers,[[d.client,t.database,t.file,t.log,t.total,t.records]]),
      sheet("Environments",[...headers,"Environment ID","Type","Last sign-in","Updated","Coverage"],e.map(r=>[r.name,r.database,r.file,r.log,r.total,r.records,r.id,r.kind,r.lastSignIn?r.lastSignIn.slice(0,10):"",r.updated,r.coverage])),
      sheet("Tables",["Environment","Environment ID","Table","Logical name","Records","Database MB","File MB","Log MB","Measured on"],
        d.tables.map(r=>[r.environment,r.id,r.name,r.table,r.records,r.database,r.file,r.log,r.measured])),
      sheet("Coverage",["Notes"],[[d.tenant],[d.at],[note],...d.warnings.map(w=>[w])])
    ],{title:"Tenant capacity · "+d.client});
    return {file,name:base+".xlsx",type:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"};
  }
  if(format==="docx"){
    const file=releaseReportDocx({title:"Tenant capacity",subtitle:d.tenant,preparedFor:d.client,preparedBy:"Env Console",date:d.at.slice(0,10),
      sections:[{heading:"Storage across "+e.length+" environments",text:[
        display(t.total)+" MB reported across database, files and logs. "+display(t.records)+" records counted.",
        note,...d.warnings],table:{header:headers,rows:e.map(r=>[r.name,...[r.database,r.file,r.log,r.total,r.records].map(display)])}},
        ...(d.recommendations?.length?[{heading:"Suggested storage reductions",text:["Read-only suggestions based on measured storage, table counts and environment sign-in recency (non-production environments with no sign-in for over 6 months are flagged for review)."],
          table:{header:["Priority","Category","Environment","Potential MB","Finding","Recommended action"],
            rows:d.recommendations.map(r=>[r.priority,r.category,r.environment,display(r.reclaimableMb),r.title+" — "+r.detail,r.action])}}]:[]),
        ...e.map(r=>{
          const rows=d.tables.filter(x=>x.id===r.id);
          const size=(x:typeof rows[number])=>x.measured?(x.database??0)+(x.file??0)+(x.log??0):-1;
          rows.sort((a,b)=>size(b)-size(a)||(b.records??-1)-(a.records??-1));
          return {heading:r.name,text:[r.id+" · "+r.coverage,...(r.updated?["Storage updated "+r.updated]:[]),
            ...(rows.length?["Largest 25 tables by supplied size, then by count. Excel and Power BI contain all "+rows.length+" tables."]:[])],
            ...(rows.length?{table:{header:["Logical name","Records","DB MB","File MB","Log MB","Measured"],
              rows:rows.slice(0,25).map(x=>[x.table,...[x.records,x.database,x.file,x.log].map(display),x.measured||"—"])}}:{})};
        })]});
    return {file,name:base+".docx",type:"application/vnd.openxmlformats-officedocument.wordprocessingml.document"};
  }
  throw new HttpError(400,"Choose Word, Excel or Power BI.");
}
