/** One partner's hosted Enterprise site, behind mandatory Azure App Service Authentication. */
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { CORE_MODULES, runnersOf, tilesOf } from "../modules.js";
import { ADMIN_HANDLERS, ADMIN_MANIFEST } from "../../platform/admin/admin.js";
import { ModuleRegistry } from "../../platform/kernel/registry.js";
import { createApiServer } from "../../platform/http/server.js";
import { AzureTableBackend } from "../../platform/storage/azuretable.js";
import { OrgStore } from "../../platform/storage/store.js";
import { Directory } from "../../platform/directory/directory.js";
import { systemContext } from "../../platform/tenancy/context.js";
import { azureToken } from "../../platform/legacy/bridge.js";
import { TokenCache } from "../../platform/connect/tokens.js";
import { ConnectorHub } from "../../platform/connect/hub.js";
import { getConnection, keyVaultSecrets, providerFor } from "../../platform/connect/connections.js";
import { writeAudit } from "../../platform/audit/audit.js";
import { entraIdentity } from "./entra.js";

function setting(name:string) {
  const s=process.env[name]?.trim();
  if(!s) throw new Error("Missing hosted setting "+name);
  return s;
}

/** Build the hosted server with the organisation fixed by deployment, outside request data. */
export async function hostedServer() {
  if(!process.env.IDENTITY_ENDPOINT || !process.env.IDENTITY_HEADER || !process.env.WEBSITE_SITE_NAME)
    throw new Error("Hosted mode requires Azure App Service and a managed identity.");
  const orgId=setting("PCX_ORG"), host=setting("PCX_HOSTNAME").toLowerCase();
  const account=setting("PCX_STORAGE_ACCOUNT");
  if(!/^[a-z0-9]{3,24}$/.test(account)) throw new Error("Invalid storage account.");
  const verify=entraIdentity(setting("PCX_TENANT_ID"),setting("PCX_WEB_APP_ID"));
  const secrets=keyVaultSecrets({vaultUrl:setting("PCX_KEYVAULT_URL"),token:()=>azureToken("https://vault.azure.net")});
  const partner={clientId:setting("PCX_PARTNER_APP_ID"),credentialKind:"secret" as const,credentialName:setting("PCX_PARTNER_SECRET_NAME")};
  const backend=new AzureTableBackend({endpoint:"https://"+account+".table.core.windows.net",table:setting("PCX_TABLE"),
    auth:{kind:"token",token:()=>azureToken("https://storage.azure.com/")}});
  const setup=systemContext(orgId,undefined,"hosted-setup");
  const store=new OrgStore(backend,setup);
  const dir=new Directory(store,setup);
  if (!(await dir.accessModel()).assignments.length) {
    const admin=setting("PCX_INITIAL_ADMIN").toLowerCase();
    if(!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(admin)) throw new Error("Initial admin must be an Entra object ID.");
    if(await store.createRecord("bootstrap","admin",{admin})) await dir.assign({principal:admin,roleId:"org-admin"});
  }
  const cache=new TokenCache();
  const modules=[{manifest:ADMIN_MANIFEST,handlers:ADMIN_HANDLERS},...CORE_MODULES];
  return createApiServer({
    hosted:true,backend,registry:new ModuleRegistry(modules.map(m=>m.manifest)),
    staticDir:resolve(fileURLToPath(import.meta.url),"../../../web"),
    handlers:Object.assign({},...modules.map(m=>m.handlers)),runners:runnersOf(CORE_MODULES),tiles:tilesOf(CORE_MODULES),
    authenticate:async req=>{
      if (req.headers.host?.toLowerCase()!==host || req.headers["x-ms-client-principal-idp"]!=="aad") return;
      const token=req.headers["x-ms-token-aad-id-token"];
      if(typeof token!=="string") return;
      const principal=await verify(token);
      if(!principal || req.headers["x-ms-client-principal-id"]!==principal.id) return;
      if(req.url?.split("?")[0]==="/api/me") {
        const key=createHash("sha256").update(token).digest("hex");
        if(await store.createRecord("hosted-signins",key,{at:new Date().toISOString()}))
          await writeAudit(store,{orgId,principal},{what:"hosted.signed-in",result:"ok"});
      }
      return {orgId,principal};
    },
    connect:async(ctx,clientStore,entitlement)=>{
      const c=await getConnection(clientStore,entitlement.clientId);
      if(!c || c.route==="user") throw new Error("Configure an application connection for hosted access.");
      return new ConnectorHub(ctx,entitlement,c,cache,providerFor(c,secrets,partner));
    }
  });
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  (await hostedServer()).listen(Number(process.env.PORT??8080));
}
