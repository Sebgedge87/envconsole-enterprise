import type { ModuleManifest } from "../../platform/kernel/manifest.js";
import { HttpError, type RouteCall } from "../../platform/http/server.js";
import { DATAVERSE } from "../../connectors/dataverse/index.js";
import { legacyClient } from "../../platform/legacy/bridge.js";
import type { Environment } from "../../platform/directory/directory.js";
import { buildXlsx, type XSheet } from "../../platform/documents/xlsx.js";

/** Register the same permission on a read page and each of its routes. */
export function readPage(id: string, name: string, paths: string[], useCases = [id]): ModuleManifest {
  const permission = id + ".read";
  return { id, name, version:"1.0.0", dependsOn:[], useCases,
    permissions:[{id:permission, name:"Read " + name, description:"View " + name + " for assigned clients."}],
    features:[{id, name, plan:"essentials", useCases}],
    pages:[{route:"#/" + id, title:name, group:"Dataverse & Power Platform", permission, feature:id}],
    routes:paths.map(path => ({method:"GET", path:"/api/" + id + "/" + path, permission, feature:id})),
    jobs:[], reports:[], mcpTools:[] };
}

/** Use stable environment IDs and keep a failed environment separate from an empty result. */
export async function across<T>(c: RouteCall, load: (dv: ReturnType<typeof legacyClient>, env: Environment) => Promise<T>) {
  if (!c.ctx.clientId) throw new HttpError(400,"Choose a client.");
  const envs = (await c.directory.environments(c.ctx.clientId)).filter(e => e.kind === "dataverse");
  const hub = await c.systems();
  const results: {id:string; name:string; production:boolean; data?:T; error?:string}[] = [];
  for (const env of envs) {
    const { id, name, production } = env;
    try {
      const data = await load(legacyClient(env,{hub,connector:DATAVERSE}),env);
      results.push({id,name,production,data});
    } catch {
      results.push({id,name,production,error:"Could not read this environment. Check access and retry."});
    }
  }
  return results;
}

/** Make an organisation-branded workbook from the same review data. */
export async function excel(c: RouteCall, name: string, sheets: XSheet[]) {
  return {file:buildXlsx(sheets,{title:name, brand:(await c.directory.branding()).colour}),
    name:name + ".xlsx", type:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"};
}
