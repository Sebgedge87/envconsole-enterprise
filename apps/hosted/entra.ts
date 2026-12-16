/** Validate the Entra ID token supplied by Azure App Service Authentication. */
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import type { Principal } from "../../platform/tenancy/context.js";

const guid=/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** One partner tenant and one web application per site. Guest access requires an explicit app role. */
export function entraIdentity(tenant:string,app:string,keys?:JWTVerifyGetKey) {
  if (!guid.test(tenant) || !guid.test(app)) throw new Error("Configure Entra tenant and application GUIDs.");
  const authority="https://login.microsoftonline.com/"+tenant;
  const jwks=keys??createRemoteJWKSet(new URL(authority+"/discovery/v2.0/keys"));
  return async(token:string):Promise<Principal|undefined>=>{
    try {
      const {payload:p}=await jwtVerify(token,jwks,{
        issuer:authority+"/v2.0",audience:app,algorithms:["RS256"],maxTokenAge:"12h",
        requiredClaims:["iat","exp","tid","oid","sub","roles"]
      });
      if(p.tid!==tenant || p.aud!==app || typeof p.oid!=="string" || !guid.test(p.oid) || !Array.isArray(p.roles)) return;
      const staff=p.roles.includes("Console.Staff"), contact=p.roles.includes("Console.Contact");
      if (staff===contact) return;
      const groups=Array.isArray(p.groups)?p.groups.filter((x):x is string=>typeof x==="string" && guid.test(x)).map(x=>"group-"+x.toLowerCase()):[];
      return {id:p.oid.toLowerCase(),kind:staff?"staff":"contact",groups,
        ...(typeof p.name==="string"?{name:p.name}:{}),
        ...(typeof p.preferred_username==="string"?{account:p.preferred_username}:{})};
    } catch { return undefined; }
  };
}
