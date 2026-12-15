import { appsAndFeatures } from "../../../legacy/src/core/appsfeatures.js";
import { legacyEnv } from "../../../platform/legacy/bridge.js";
import type { RouteCall, RouteHandler } from "../../../platform/http/server.js";
import { across, excel, readPage } from "../readPage.js";

export const APPS_MANIFEST = readPage("appsfeatures", "Apps & features", ["list","workbook"]);

function read(c: RouteCall) {
  return across(c, (dv, env) => appsAndFeatures(dv,legacyEnv(env)));
}

export const APPS_HANDLERS: Record<string,RouteHandler> = {
  "GET /api/appsfeatures/list": read,
  "GET /api/appsfeatures/workbook": async c => {
    const reports = await read(c);
    return excel(c,"Apps and features",[
      {name:"Products",freezeRow:2,rows:[["Environment","Product","Version","Solution","Installed"],
        ...reports.flatMap(e => e.data?.products.map(p => [e.name,p.name,p.version,p.solution,p.installedOn]) ?? [])]},
      {name:"Model-driven apps",freezeRow:2,rows:[["Environment","App","Unique name","Managed","Published"],
        ...reports.flatMap(e => e.data?.apps.map(a => [e.name,a.name,a.uniqueName,a.managed?"Yes":"No",a.publishedOn]) ?? [])]},
      {name:"Features",freezeRow:2,rows:[["Environment","Group","Feature","Key","Value","Description"],
        ...reports.flatMap(e => e.data?.features.map(f => [e.name,f.group,f.label,f.key,typeof f.value === "boolean" ? f.value?"On":"Off" : f.value,f.description]) ?? [])]},
      {name:"Read status",rows:[["Environment","Status"],...reports.map(e => [e.name,e.error || e.data?.errors.join(" · ") || "Read"])]}
    ]);
  }
};
