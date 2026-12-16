import { clientReport } from "../../platform/legacy/clientReport.js";
import { AZURE } from "../../connectors/azure/index.js";
import { ARM, azureReport, type AzureDeps } from "../../legacy/src/core/azure.js";
import { keyVaultItems } from "../../legacy/src/core/expiring.js";
import type { ModuleManifest } from "../../platform/kernel/manifest.js";
import { HttpError, type RouteCall, type RouteHandler } from "../../platform/http/server.js";

const access = {permission:"azure.read",feature:"review"};
const useCases = ["azure","expiring"];
export const AZURE_MANIFEST:ModuleManifest = {
  id:"azure", name:"Azure", version:"1.0.0", dependsOn:[],
  permissions:[{id:access.permission,name:"Read Azure health",description:"Read subscription health and Key Vault expiry metadata."}],
  features:[{id:access.feature,name:"Subscription review",plan:"essentials",useCases}],
  pages:[{route:"#/azure",title:"Health and expiry",group:"Azure",...access}],
  routes:["health","expiry","client"].map(op=>({method:"GET",path:"/api/azure/"+op,...access})),
  jobs:[],reports: [{id:"azure.client",name:"Azure client health summary",description:"Select the scope on the review page and download a Word summary.",page:"#/azure",formats:["docx"],audience:"client",feature:access.feature},],mcpTools:[],useCases
};

// Both original readers enumerate subscriptions. Supply only the client's directory
// entry and constrain every subsequent request, including pagination.
async function scoped(c:RouteCall):Promise<AzureDeps & {subscription:string}> {
  const env = await c.environment(c.query.get("env"));
  const subscription = env.address.toLowerCase();
  if (env.kind!=="azure" || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(subscription))
    throw new HttpError(400,"Choose an Azure subscription with a valid subscription ID.");
  const reader = (await c.systems()).use(AZURE);
  const prefix = "/subscriptions/"+subscription+"/";
  const vaults = new Set<string>();
  return {
    subscription,
    token:r=>reader.tokens.token(r),
    async fetchImpl(url,init) {
      const u = new URL(url);
      const path = u.pathname.toLowerCase();
      if (init.method!=="GET" || u.username || u.password) throw new Error("Only Azure reads are allowed.");
      if (u.origin===ARM && path==="/subscriptions")
        return Response.json({value:[{subscriptionId:subscription,displayName:env.name}]});
      const arm = u.origin===ARM && path.startsWith(prefix) && !/%2f|%5c|%25/i.test(path);
      const metadata = vaults.has(u.origin) && /^\/(secrets|certificates)$/.test(path);
      if (!arm && !metadata) throw new Error("This read is outside the configured subscription or metadata scope.");
      reader.onRead?.("azure");
      const options = {...init,redirect:"error" as const};
      const response = await (reader.fetch ?? fetch)(url,options);
      if (!response.ok) return new Response("",{status:response.status});
      if (arm && path===prefix+"providers/microsoft.keyvault/vaults") {
        const body = await response.clone().json() as {value?:{name:string;id:string}[]};
        for (const v of body.value??[]) {
          if (/^[a-z0-9-]{3,24}$/i.test(v.name) && v.id?.toLowerCase().startsWith(prefix) &&
              v.id.toLowerCase().endsWith("/providers/microsoft.keyvault/vaults/"+v.name.toLowerCase()))
            vaults.add("https://"+v.name.toLowerCase()+".vault.azure.net");
        }
      }
      return response;
    }
  };
}

export const AZURE_HANDLERS:Record<string,RouteHandler> = {
  "GET /api/azure/client":async c=>{
    const r=await azureReport(await scoped(c));
    return clientReport(c,"Azure",r.subscriptions[0]?.name??"Subscription",r.findings,!!r.errors.length);
  },
  "GET /api/azure/health":async c=>azureReport(await scoped(c)),
  "GET /api/azure/expiry":async c=>keyVaultItems(await scoped(c),new Date())
};
