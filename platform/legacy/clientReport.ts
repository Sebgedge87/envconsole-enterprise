/** Client-facing health summaries exclude raw evidence, personal details and service errors. */
import { releaseReportDocx } from "../../legacy/src/core/releasereport.js";
import type { RouteCall } from "../http/server.js";

/** Use the original Word builder for a scoped client summary. */
export async function clientReport(c:RouteCall,platform:string,scope:string,
  findings:{rag:string;title:string;recommendation?:string;effort?:string;error?:string}[],
  incomplete:boolean,score?:number|null) {
  const client=await c.directory.client(c.ctx.clientId!);
  const covered=findings.filter(f=>!f.error);
  const attention=covered.filter(f=>["red","amber"].includes(f.rag)).sort((a,b)=>Number(b.rag==="red")-Number(a.rag==="red"));
  const partial=incomplete || covered.length!==findings.length;
  const file=releaseReportDocx({title:platform+" health review",subtitle:scope,preparedFor:client!.name,
    preparedBy:(await c.directory.branding()).productName,date:new Date().toISOString().slice(0,10),
    sections:[{heading:"Summary",text:[
      partial?"Some checks could not run. Treat this review as incomplete.":"Review based on the available checks.",
      ...(score!=null && !partial?["Health score "+score+" / 100"]:[]),
      attention.filter(f=>f.rag==="red").length+" high-priority findings and "+attention.filter(f=>f.rag==="amber").length+" for review.",
      ...(platform==="SharePoint"?["Sharing checks use a sample of items."]:[])
    ]},...(attention.length?[{heading:"Recommended actions",text:[],table:{header:["Priority","Check","Next step","Effort"],
      rows:attention.map(f=>[f.rag==="red"?"High":"Review",f.title,f.recommendation??"Review with the service owner.",f.effort??"To assess"])}}]:[])]});
  return {file,name:platform.toLowerCase().replace(/ /g,"-")+"-review.docx",type:"application/vnd.openxmlformats-officedocument.wordprocessingml.document"};
}
