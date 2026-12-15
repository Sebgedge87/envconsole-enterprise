import { compareEnvironments, SECTIONS, type CompareSection } from "../../../legacy/src/core/envcompare.js";
import { diffLines } from "../../../legacy/src/core/diff.js";
import { assertGuid } from "../../../platform/connect/contract.js";
import { compareSolution, componentContent } from "../../../legacy/src/core/compare.js";
import { deploymentReadiness } from "../../../legacy/src/core/deploymentreadiness.js";
import { dataModelDrift } from "../../../legacy/src/core/drift.js";
import { legacyClient } from "../../../platform/legacy/bridge.js";
import { DATAVERSE } from "../../../connectors/dataverse/index.js";
import { HttpError, type RouteCall, type RouteHandler } from "../../../platform/http/server.js";
import { excel, readPage } from "../readPage.js";

export const COMPARE_MANIFEST = readPage("envcompare","Environment compare",["sections","review","workbook","definition"],
  ["envcompare","compare","drift","readiness"]);

interface Row {definition?:string;group:string;name:string;result:string;source?:string;target?:string;impact:string}
interface Part {id:string;name:string;summary:string;note?:string;error?:string;rows:Row[]}

function section(s:CompareSection):Part {
  return {id:s.id,name:s.name,note:s.note,error:s.error,
    summary:s.error?"Unavailable":[s.differences.length+" differences",s.same===undefined?"":s.same+" same",
      s.counts?"Source "+s.counts.a+" · Target "+s.counts.b:""].filter(Boolean).join(" · "),
    rows:s.differences.map(d=>({
      name:d.name,group:d.group,source:d.a,target:d.b,
      result:{onlyA:"Source only",onlyB:"Target only",different:"Different"}[d.kind],
      impact:s.id==="model" && d.kind==="different" && d.a?.startsWith("name:") ? "Display name" :
        s.id==="connections" && d.b==="Not connected" ? "Blocker" : "Review"
    }))};
}

async function pair(c:RouteCall) {
  const [source,target] = await Promise.all(["a","b"].map(k=>c.environment(c.query.get(k))));
  if (!source || !target || source.id===target.id || source.kind!=="dataverse" || target.kind!=="dataverse")
    throw new HttpError(400,"Choose two different Dataverse environments.");
  const hub = await c.systems();
  return {source,target,a:legacyClient(source,{hub,connector:DATAVERSE}),b:legacyClient(target,{hub,connector:DATAVERSE})};
}

async function review(c:RouteCall) {
  const {source,target,a,b} = await pair(c);
  const mode = c.query.get("mode") ?? "overview";
  const only = c.query.get("sections")?.split(",");
  if (only?.some(id=>!SECTIONS.some(s=>s.id===id))) throw new HttpError(400,"Unknown comparison section.");
  const solution = c.query.get("solution")?.trim() ?? "";
  const prefix = c.query.get("prefix")?.trim() || undefined;
  if ((mode==="solution" && !solution) || (solution && !/^[a-z0-9_]{1,256}$/i.test(solution)))
    throw new HttpError(400,"Enter the unique name of a solution.");
  if (prefix && !/^[a-z0-9_]{1,64}$/i.test(prefix)) throw new HttpError(400,"Check the publisher prefix.");
  let parts:Part[];
  if (mode==="overview") {
    const result = await compareEnvironments(a,b,{only});
    parts = result.sections.map(section);
  } else if (mode==="solution") {
    const r = await compareSolution(a,b,solution);
    const version = (side:typeof r.a)=>side.installed ? side.version+" · "+(side.isManaged?"Managed":"Unmanaged") : "Not installed";
    const labels = {onlyA:"Source only",onlyB:"Target only",same:"Same",layer:"Unmanaged layer",different:"Different",present:"Both present"};
    parts = [{id:mode,name:solution,summary:source.name+" "+version(r.a)+" → "+target.name+" "+version(r.b),
      note:[r.note,r.contentLimited?"Content comparison limit reached.":"", "Both present means the content was not compared."].filter(Boolean).join(" "),
      rows:r.rows.map(x=>({name:x.name,
        definition:x.diffable && x.idA && x.idB ? new URLSearchParams({type:String(x.type),left:x.idA,right:x.idB}).toString() : undefined,group:[x.typeName,x.parent].filter(Boolean).join(" · "),result:labels[x.status],
        source:x.inA?x.layerA?"Unmanaged layer":"Present":"Missing",target:x.inB?x.layerB?"Unmanaged layer":"Present":"Missing",
        impact:x.status==="same"?"None":"Review"}))}];
  } else if (mode==="release") {
    const r = await deploymentReadiness(b,[],solution?{source:a,solution}:undefined);
    parts = [{id:mode,name:{ready:"Ready",warnings:"Review warnings",blocked:"Not ready"}[r.status],
      summary:r.counts.blocked+" blockers · "+r.counts.warnings+" warnings · "+r.counts.info+" notes",
      note:(solution?"Compared with "+solution+". ":"Target prerequisites only. ")+"Confirm dependencies in Microsoft’s import checks before deploying.",
      rows:r.findings.map(f=>({name:f.name,group:f.category,result:f.detail,impact:{blocked:"Blocker",warning:"Warning",info:"Information"}[f.severity]}))}];
  } else if (mode==="model") {
    const r = await compareEnvironments(a,b,{only:["model"],readers:{
      model:(left,right)=>dataModelDrift(left,right,prefix,{everything:c.query.get("everything")==="1"})
    }});
    parts = r.sections.map(section);
  } else throw new HttpError(400,"Choose a comparison view.");
  return {source:source.name,target:target.name,at:new Date().toISOString(),parts};
}

export const COMPARE_HANDLERS:Record<string,RouteHandler> = {
  "GET /api/envcompare/definition":async c=>{
    const {a,b} = await pair(c);
    const solution = c.query.get("solution")?.trim() ?? "";
    if (!/^[a-z0-9_]{1,256}$/i.test(solution)) throw new HttpError(400,"Choose a solution.");
    const type = Number(c.query.get("type"));
    const left = assertGuid(c.query.get("left") ?? "");
    const right = assertGuid(c.query.get("right") ?? "");
    const r = await compareSolution(a,b,solution,{contentLimit:0});
    if (!r.rows.some(x=>x.type===type && x.diffable && x.idA===left && x.idB===right))
      throw new HttpError(409,"The component match changed. Compare the solution again.");
    // Keep a failed read distinct from a valid empty definition.
    const [before,after] = await Promise.all([componentContent(a,type,left),componentContent(b,type,right)]);
    if (before===null || after===null) throw new HttpError(400,"No comparable definitions.");
    return diffLines(before,after);
  },
  "GET /api/envcompare/sections":async ()=>SECTIONS,
  "GET /api/envcompare/review":review,
  "GET /api/envcompare/workbook":async c=>{
    const r = await review(c);
    return excel(c,"Environment compare",[
      {name:"Summary",rows:[["Source",r.source],["Target",r.target],["Compared",r.at],["Section","Summary","Notes"],
        ...r.parts.map(p=>[p.name,p.summary,p.error ?? p.note])]},
      {name:"Details",freezeRow:2,rows:[["Section","Group","Item","Result",r.source,r.target,"Impact"],
        ...r.parts.flatMap(p=>p.rows.map(x=>[p.name,x.group,x.name,x.result,x.source,x.target,x.impact]))]}
    ]);
  }
};
