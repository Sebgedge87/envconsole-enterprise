import { appCredentials, appUserIds } from "../../../legacy/src/core/expiring.js";
import { legacyClient } from "../../../platform/legacy/bridge.js";
import { GRAPH, graphReader } from "../../../connectors/graph/index.js";
import { DATAVERSE } from "../../../connectors/dataverse/index.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";
import { HttpError, type RouteHandler } from "../../../platform/http/server.js";

const feature = "registrations";
const permission = "registrations.read";
const name = "App registrations and guests";

/** Tenant directory review, separate from Dataverse trials and broken connections. */
export const REGISTRATIONS_MANIFEST:ModuleManifest = {
  id:feature,name,version:"1.0.0",dependsOn:[],useCases:["expiring"],
  permissions:[{id:permission,name:"Read "+name,description:"See expiry dates, mapped environments and guest accounts."}],
  features:[{id:feature,name,plan:"essentials",useCases:["expiring"]}],
  pages:[{route:"#/registrations",title:name,group:"Tenant",permission,feature}],
  routes:["expiry","guests"].map(path=>({method:"GET",permission,feature,path:"/api/registrations/"+path})),
  jobs:[],reports:[],mcpTools:[]
};

type Guest = {id:string;displayName?:string;userPrincipalName?:string;accountEnabled?:boolean;createdDateTime?:string;externalUserState?:string;
  signInActivity?:{lastSuccessfulSignInDateTime?:string}};

/** Resolve expiry metadata and guest status independently so missing audit rights do not hide guests. */
export const REGISTRATIONS_HANDLERS:Record<string,RouteHandler> = {
  "GET /api/registrations/expiry":async c=>{
    if (!c.ctx.clientId) throw new HttpError(400,"Choose a client.");
    const hub = await c.systems();
    const graph = graphReader(hub.use(GRAPH));
    const used = new Map<string,string[]>();
    const unavailable:string[] = [];
    for (const env of await c.directory.environments(c.ctx.clientId)) {
      if (env.kind!=="dataverse") continue;
      try {
        const ids = await appUserIds(legacyClient(env,{hub,connector:DATAVERSE}));
        for (const id of new Set(ids)) used.set(id,[...(used.get(id) ?? []),env.name]);
      } catch { unavailable.push(env.name); }
    }
    const items = await appCredentials(path=>{
      if (!path.startsWith("/v1.0/applications?")) throw new HttpError(502,"Unexpected application page.");
      return graph.get(path.slice("/v1.0/".length));
    },new Date(),used);
    return {unavailable,items:[...items].sort((a,b)=>(a.days ?? Infinity)-(b.days ?? Infinity))};
  },
  "GET /api/registrations/guests":async c=>{
    const reader = graphReader((await c.systems()).use(GRAPH));
    const list = (audit:boolean)=>reader.all<Guest>("users?$filter=userType eq 'Guest'&$top=500&$select=id,displayName,userPrincipalName,accountEnabled,createdDateTime,externalUserState"+(audit?",signInActivity":""),20000);
    let audit = true;
    const users = await list(true).catch(()=>{audit=false;return list(false);});
    const cutoff = Date.now()-90*86400000;
    return {audit,capped:users.length>=20000,guests:users.map(g=>{
      const last = audit ? g.signInActivity?.lastSuccessfulSignInDateTime : undefined;
      const usageValue = () => {
        if (!last) return "Unknown";
        if (Date.parse(last)<cutoff) return "Over 90 days";
        return "Within 90 days";
      };
      return {id:g.id,name:g.displayName,login:g.userPrincipalName,enabled:g.accountEnabled,invitation:g.externalUserState,
        created:g.createdDateTime,last,usage:usageValue()};
    })};
  }
};
