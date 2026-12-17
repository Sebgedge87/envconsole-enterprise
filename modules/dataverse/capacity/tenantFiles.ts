/**
 * Tenant capacity downloads:
 * - Word (.docx) with embedded PNG storage & allowance charts
 * - Excel (.xlsx) with a native stacked bar chart on the Environments sheet
 * - Fully offline Power BI Desktop project (.pbip ZIP) with GB/MB measures, Allowances & Recommendations
 * - Self-contained offline interactive HTML BI report (.html)
 */
import { trimChar } from "../../../platform/kernel/text.js";
import { buildDocx, type Block } from "../../../legacy/src/core/docx.js";
import { svgToPng } from "../../../legacy/src/core/reportcharts.js";
import { staticProject } from "../../../platform/documents/powerbi.js";
import { buildXlsx, type XSheet } from "../../../platform/documents/xlsx.js";
import { HttpError } from "../../../platform/http/server.js";
import { allowanceSvg, capacityHtml, envStorageSvg } from "./tenantCharts.js";
import type { Snapshot } from "./tenant.js";

const display=(v:number|null)=>v===null?"—":v.toLocaleString("en-GB",{maximumFractionDigits:3});
const toGb=(v:number|null)=>v===null?null:Math.round((v/1024)*1000)/1000;
/** Remaining as a share of the allowance (negative when over), to one decimal place. */
const pctLeft=(m:{remaining:number|null;total:number|null})=>m.remaining===null||!m.total?null:Math.round((m.remaining/m.total)*1000)/10;
const pctText=(m:{remaining:number|null;total:number|null})=>{const p=pctLeft(m);if (p===null) return "—";
if (p<0) return `${Math.abs(p)}% over`;
return `${p}% remaining`;};
const note="Environment storage comes from Power Platform. Counts are Dataverse daily readings. Table sizes are supplied measurements in MB. Blank values are unknown. Counts do not measure storage.";

function project(d:Snapshot){
  const Environments=d.environments.map(e=>({
    EnvironmentId:e.id,Environment:e.name,Kind:e.kind,
    DatabaseMB:e.database,FileMB:e.file,LogMB:e.log,TotalMB:e.total,
    DatabaseGB:toGb(e.database),FileGB:toGb(e.file),LogGB:toGb(e.log),TotalGB:toGb(e.total),
    ReportedRecords:e.records,LastSignIn:e.lastSignIn?e.lastSignIn.slice(0,10):"",InactiveDays:e.inactiveDays??null,
    Coverage:e.coverage,Updated:e.updated,Tenant:d.tenant,Collected:d.at
  }));
  const Tables=d.tables.map(t=>({
    EnvironmentId:t.id,LogicalName:t.table,DisplayName:t.name,Records:t.records,
    DatabaseMB:t.database,FileMB:t.file,LogMB:t.log,MeasuredOn:t.measured
  }));
  const Allowances=d.allowance?([
    ["Database",d.allowance.database],
    ["File",d.allowance.file],
    ["Log",d.allowance.log]
  ] as const).map(([Meter,m])=>{
    const StatusValue = () => {
      if (m.remaining===null) return "Unknown";
      if (m.remaining<0) return "Over allowance";
      return "Within allowance";
    };
    return ({
    Meter,UsedMB:m.used,AllowanceMB:m.total,RemainingMB:m.remaining,
    UsedGB:toGb(m.used),AllowanceGB:toGb(m.total),RemainingGB:toGb(m.remaining),PercentRemaining:pctLeft(m),
    Status:StatusValue()
  });
  }):[];
  const Recommendations=(d.recommendations??[]).map(r=>({
    Priority:r.priority,Area:r.category,Environment:r.environment,
    PotentialMB:r.reclaimableMb,PotentialGB:toGb(r.reclaimableMb),
    Finding:r.title,Detail:r.detail,Action:r.action
  }));
  const measures={
    "Reported MB":"SUM(Environments[TotalMB])",
    "Database MB":"SUM(Environments[DatabaseMB])",
    "File MB":"SUM(Environments[FileMB])",
    "Log MB":"SUM(Environments[LogMB])",
    "Total GB":"SUM(Environments[TotalGB])",
    "Database GB":"SUM(Environments[DatabaseGB])",
    "File GB":"SUM(Environments[FileGB])",
    "Log GB":"SUM(Environments[LogGB])",
    "Record count":"SUM(Environments[ReportedRecords])"
  };
  const pages=["Storage",...(Tables.length?["Tables"]:[]),...(Recommendations.length?["Recommendations"]:[])];
  const data={Environments,...(Tables.length?{Tables}:{}),...(Allowances.length?{Allowances}:{}),...(Recommendations.length?{Recommendations}:{})};
  return staticProject({
    title:"Capacity",overview:"Tenant storage",pages,
    data,measureTable:"Environments",measures,
    numeric:["DatabaseMB","FileMB","LogMB","Records","TotalMB","DatabaseGB","FileGB","LogGB","TotalGB","ReportedRecords","InactiveDays","PotentialMB","PotentialGB","UsedMB","AllowanceMB","RemainingMB","UsedGB","AllowanceGB","RemainingGB","PercentRemaining"],
    // A relationship needs each environment id once; skip it rather than fail the load if one repeats.
    relationships:Tables.length&&new Set(Environments.map(e=>e.EnvironmentId)).size===Environments.length?[{name:"TablesByEnvironment",fromTable:"Tables",fromColumn:"EnvironmentId",toTable:"Environments",toColumn:"EnvironmentId"}]:[],
    readme:[d.client,d.at,"Extract this folder and open Capacity.pbip in Power BI Desktop. All data is embedded inside the project — it works fully offline with no live connection.",note,...d.warnings].join("\n"),
    draw(page,first,visual){
      if(page==="Recommendations"){
        visual("slicer",16,16,310,115,{Values:["Recommendations.Priority"]});
        visual("slicer",340,16,310,115,{Values:["Recommendations.Area"]});
        visual("tableEx",16,145,1248,550,{Values:["Recommendations.Priority","Recommendations.Area","Recommendations.Environment","Recommendations.PotentialGB","Recommendations.Finding","Recommendations.Detail","Recommendations.Action"]});
        return;
      }
      visual("slicer",16,16,310,115,{Values:["Environments.Environment"]});
      if(first){
        ["Total GB","Database GB","File GB","Log GB"].forEach((m,i)=>visual("card",340+232*i,16,222,115,{Values:["Environments."+m]}));
        if(Allowances.length){
          visual("barChart",16,145,740,265,{Category:["Environments.Environment"],Y:["Environments.Database GB","Environments.File GB","Environments.Log GB"]});
          visual("clusteredBarChart",772,145,492,140,{Category:["Allowances.Meter"],Y:["Allowances.UsedGB","Allowances.AllowanceGB"]});
          visual("tableEx",772,290,492,120,{Values:["Allowances.Meter","Allowances.UsedGB","Allowances.RemainingGB","Allowances.AllowanceGB","Allowances.PercentRemaining"]});
        }else{
          visual("barChart",16,145,1248,265,{Category:["Environments.Environment"],Y:["Environments.Database GB","Environments.File GB","Environments.Log GB"]});
        }
        visual("tableEx",16,424,1248,276,{Values:["Environment","Kind","TotalGB","DatabaseGB","FileGB","LogGB","ReportedRecords","LastSignIn","Coverage"].map(k=>"Environments."+k)});
      }else{
        visual("slicer",350,16,500,115,{Values:["Tables.LogicalName"]});
        visual("tableEx",16,145,1248,550,{Values:["Environments.Environment","Tables.LogicalName","Tables.DisplayName","Tables.Records","Tables.DatabaseMB","Tables.FileMB","Tables.LogMB","Tables.MeasuredOn"]});
      }
    }
  });
}

function buildCapacityWord(d:Snapshot):Buffer {
  const e=d.environments, t=d.totals;
  const blocks:Block[]=[
    {kind:"h",level:1,text:`Tenant capacity report — ${d.client}`},
    {kind:"p",runs:[`Collected ${d.at.slice(0,16).replace("T"," ")} UTC · ${e.length} environments${d.tenant?(" · Tenant " + d.tenant):""}`]},
    {kind:"p",runs:[`${display(t.total)} MB reported across database (${display(t.database)} MB), file (${display(t.file)} MB) and log (${display(t.log)} MB). ${display(t.records)} records counted.`]},
    {kind:"p",runs:[{text:note,italic:true}]},
    ...d.warnings.map((w):Block=>({kind:"p",runs:[{text:w,bold:true,color:"C50F1F"}]}))
  ];

  // Embed PNG charts rendered from SVG.
  const chart1=svgToPng(envStorageSvg(d));
  if(chart1){
    blocks.push({kind:"h",level:2,text:"Storage by environment"});
    blocks.push({kind:"image",name:"env-storage.png",data:chart1.data,widthPx:chart1.widthPx,heightPx:chart1.heightPx,displayWidthCm:16});
  }
  const chart2=svgToPng(allowanceSvg(d));
  if(chart2){
    blocks.push({kind:"h",level:2,text:d.allowance?"Tenant storage vs allowance":"Tenant storage breakdown"});
    blocks.push({kind:"image",name:"allowance.png",data:chart2.data,widthPx:chart2.widthPx,heightPx:chart2.heightPx,displayWidthCm:16});
  }

  if(d.allowance){
    const a=d.allowance;
    blocks.push({
      kind:"table",
      caption:"Tenant storage vs allowance",
      header:["Meter","Used GB","Total GB","Remaining / Over GB","% remaining / over","Status"],
      rows:([["Database",a.database],["File",a.file],["Log",a.log],["Total",a.total]] as const).map(([lbl,m])=>{
        const valueFor = () => {
          if (m.remaining===null) return "Unknown";
          if (m.remaining<0) return {text:"Over allowance",bold:true,color:"C50F1F"};
          return {text:"Within allowance",color:"107C10"};
        };
        const valueFor2 = () => {
          if (m.remaining===null) return "—";
          if (m.remaining<0) return `Over by ${display(toGb(Math.abs(m.remaining)))}`;
          return display(toGb(m.remaining));
        };
        return [
        [lbl],[display(toGb(m.used))],[display(toGb(m.total))],
        [valueFor2()],
        [pctText(m)],
        [valueFor()]
      ];
      })
    });
  }

  blocks.push({kind:"h",level:2,text:`Environments (${e.length})`});
  blocks.push({
    kind:"table",
    header:["Environment","Type","Database MB","File MB","Log MB","Known MB","Records","Last sign-in"],
    rows:e.map(r=>[[r.name],[r.kind||"—"],[display(r.database)],[display(r.file)],[display(r.log)],[display(r.total)],[display(r.records)],[r.lastSignIn?r.lastSignIn.slice(0,10):"—"]])
  });

  if(d.recommendations?.length){
    blocks.push({kind:"h",level:2,text:"Suggested storage reductions"});
    blocks.push({
      kind:"table",
      header:["Priority","Area","Environment","Potential MB","Finding","Recommended action"],
      rows:d.recommendations.map(r=>[[r.priority],[r.category],[r.environment],[display(r.reclaimableMb)],[`${r.title} — ${r.detail}`],[r.action]])
    });
  }

  for(const r of e){
    const rows=d.tables.filter(x=>x.id===r.id);
    const size=(x:typeof rows[number])=>x.measured?(x.database??0)+(x.file??0)+(x.log??0):-1;
    rows.sort((a,b)=>size(b)-size(a)||(b.records??-1)-(a.records??-1));
    blocks.push({kind:"h",level:3,text:r.name});
    blocks.push({kind:"p",runs:[`${r.id} · ${r.coverage}${r.updated?(" · Storage updated " + r.updated):""}`]});
    if(rows.length){
      blocks.push({
        kind:"table",
        header:["Logical name","Records","DB MB","File MB","Log MB","Measured"],
        rows:rows.slice(0,25).map(x=>[[x.table],[display(x.records)],[display(x.database)],[display(x.file)],[display(x.log)],[x.measured||"—"]])
      });
    }
  }

  return buildDocx(blocks,{title:`Tenant capacity — ${d.client}`,author:"Admin Console",footer:`${d.client} · Tenant capacity report`});
}

/** Build a downloadable tenant capacity file in Word, Excel, Power BI, HTML BI or CSV template format. */
export function capacityFile(d:Snapshot,format:string){
  const clientSlug=trimChar((d.client||"client").replace(/[^A-Za-z0-9]+/g,"-"),"-")||"client";
  const base=`${clientSlug}-${d.at.slice(0,10)}-tenant-capacity`;
  const e=d.environments,t=d.totals;
  if(format==="template"){
    const rows=d.tables.map(r=>[r.id,r.table,"","","",""].join(","));
    return {name:base+"-sizes.csv",type:"text/csv",file:Buffer.from(["EnvironmentId,Table,DatabaseMB,FileMB,LogMB,MeasuredOn",...rows].join("\r\n"))};
  }
  if(format==="powerbi")return {name:base+"-powerbi.zip",type:"application/zip",file:project(d)};
  if(format==="html")return {name:base+".html",type:"text/html; charset=utf-8",file:Buffer.from(capacityHtml(d),"utf8")};
  const headers=["Environment","Database MB","File MB","Log MB","Known MB","Records"];
  if(format==="xlsx"){
    const sheet=(name:string,header:string[],rows:XSheet["rows"],chart?:XSheet["chart"]):XSheet=>({name,freezeRow:2,
      widths:header.map(h=>/ID|Coverage|Note|Table|Updated/.test(h)?42:22),rows:[header.map(v=>({v,s:"head" as const})),...rows],...(chart?{chart}:{})});
    const lastEnvRow=Math.min(e.length+1,21);
    const envChart:XSheet["chart"]|undefined=e.length?{
      title:"Storage by environment (MB)",
      grouping:"stacked",
      direction:"bar",
      categories:`Environments!$A$2:$A$${lastEnvRow}`,
      series:[
        {name:"Database MB",values:`Environments!$B$2:$B$${lastEnvRow}`,color:"0F6CBD"},
        {name:"File MB",values:`Environments!$C$2:$C$${lastEnvRow}`,color:"2B88D8"},
        {name:"Log MB",values:`Environments!$D$2:$D$${lastEnvRow}`,color:"E8862B"}
      ],
      fromCol:11,fromRow:1,toCol:20,toRow:Math.max(18,lastEnvRow+4)
    }:undefined;
    const tenantRows:XSheet["rows"]=[[d.client,t.database,t.file,t.log,t.total,t.records]];
    if(d.allowance){
      tenantRows.push(["Tenant allowance",d.allowance.database.total,d.allowance.file.total,d.allowance.log.total,d.allowance.total.total,null]);
      tenantRows.push(["Remaining / Over (-)",d.allowance.database.remaining,d.allowance.file.remaining,d.allowance.log.remaining,d.allowance.total.remaining,null]);
      tenantRows.push(["% remaining / over (-)",pctLeft(d.allowance.database),pctLeft(d.allowance.file),pctLeft(d.allowance.log),pctLeft(d.allowance.total),null]);
    }
    const file=buildXlsx([
      sheet("Tenant",headers,tenantRows),
      sheet("Environments",[...headers,"Environment ID","Type","Last sign-in","Updated","Coverage"],e.map(r=>[r.name,r.database,r.file,r.log,r.total,r.records,r.id,r.kind,r.lastSignIn?r.lastSignIn.slice(0,10):"",r.updated,r.coverage]),envChart),
      sheet("Tables",["Environment","Environment ID","Table","Logical name","Records","Database MB","File MB","Log MB","Measured on"],
        d.tables.map(r=>[r.environment,r.id,r.name,r.table,r.records,r.database,r.file,r.log,r.measured])),
      sheet("Coverage",["Notes"],[[d.tenant],[d.at],[note],...d.warnings.map(w=>[w]),...(d.recommendations??[]).map(r=>[`[${r.priority.toUpperCase()}] ${r.environment}: ${r.title} — ${r.action}`])])
    ],{title:"Tenant capacity · "+d.client});
    return {file,name:base+".xlsx",type:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"};
  }
  if(format==="docx"){
    return {file:buildCapacityWord(d),name:base+".docx",type:"application/vnd.openxmlformats-officedocument.wordprocessingml.document"};
  }
  throw new HttpError(400,"Choose Word, Excel, Power BI or HTML.");
}
