import { buildMatrix, listSolutions, publisherCounts } from "../../../legacy/src/core/solutions.js";
import type { RouteCall, RouteHandler } from "../../../platform/http/server.js";
import { across, excel, readPage } from "../readPage.js";

export const SOLUTIONS_MANIFEST = readPage("solutions", "Solutions", ["list","workbook"]);

async function read(c: RouteCall) {
  const envs = await across(c, async dv => {
    const solutions = await listSolutions(dv);
    const dates = await dv.getAll<{solutionid:string;modifiedon?:string}>("solutions?$select=solutionid,modifiedon&$filter=isvisible eq true")
      .catch(() => []);
    const modified = new Map(dates.map(d => [d.solutionid,d.modifiedon]));
    return solutions.map(s => ({...s, modified:modified.get(s.id)}));
  });
  const loaded = envs.filter(e => e.data);
  const matrix = buildMatrix(loaded.map(e => e.id),Object.fromEntries(loaded.map(e => [e.id,e.data!])));
  const dates = new Map(loaded.map(e => [e.id,new Map(e.data!.map(s => [s.uniqueName,s]))]));
  const rows = matrix.map(row => ({...row,
    differs:row.differs || new Set(loaded.map(e=>dates.get(e.id)?.get(row.uniqueName)?.isManaged)).size>1,
    versions:Object.fromEntries(loaded.map(e => {
    const s = dates.get(e.id)?.get(row.uniqueName);
    return [e.id,s ? {version:s.version,isManaged:s.isManaged,installedOn:s.installedOn,modified:s.modified} : null];
  }))}));
  return {envs:envs.map(({id,name,production,error}) => ({id,name,production,error})), rows, publishers:publisherCounts(matrix)};
}

export const SOLUTIONS_HANDLERS: Record<string,RouteHandler> = {
  "GET /api/solutions/list": read,
  "GET /api/solutions/workbook": async c => {
    const {envs,rows} = await read(c);
    return excel(c,"Solutions",[{name:"Solutions",freezeRow:2,rows:[
      ["Solution","Unique name","Publisher","Microsoft","Different",...envs.flatMap(e => ["Version","Managed","Installed","Modified"].map(h => e.name + " · " + h))],
      ...rows.map(r => [r.friendlyName,r.uniqueName,r.publisher.friendlyName,r.isMicrosoft?"Yes":"No",r.differs?"Yes":"No",
        ...envs.flatMap(e => {
          const cell = r.versions[e.id];
          return [e.error ?? cell?.version ?? "Not installed",cell ? cell.isManaged?"Yes":"No" : "",cell?.installedOn,cell?.modified];
        })])]}]);
  }
};
