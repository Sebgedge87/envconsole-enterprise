import { it } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPair, SignJWT } from "jose";
import { entraIdentity } from "../apps/hosted/entra.js";
import { BUILT_IN_ROLES, can, visibleClients } from "../platform/identity/permissions.js";

it("accepts only signed partner tokens for this app and confines contact group grants to the assigned client",async()=>{
  const tenant="11111111-1111-4111-8111-111111111111", app="22222222-2222-4222-8222-222222222222";
  const oid="33333333-3333-4333-8333-333333333333",group="44444444-4444-4444-8444-444444444444";
  const keys=await generateKeyPair("RS256");
  const verify=entraIdentity(tenant,app,async()=>keys.publicKey);
  const now=Math.floor(Date.now()/1000);
  const sign=(extra:Record<string,unknown>)=>new SignJWT({iat:now,exp:now+3600,tid:tenant,oid,sub:"person",aud:app,
    iss:"https://login.microsoftonline.com/"+tenant+"/v2.0",roles:["Console.Staff"],groups:[group],...extra})
    .setProtectedHeader({alg:"RS256"}).sign(keys.privateKey);
  for (const patch of [{tid:app},{aud:tenant},{iss:"https://example.com"},{exp:now-1},{iat:now-43201},{roles:[]},
    {roles:["Console.Staff","Console.Contact"]},{oid:"invalid"}])
    assert.equal(await verify(await sign(patch)),undefined);
  const token=await sign({});
  assert.equal(await verify(token.slice(0,-12)+"bogus"),undefined);
  const staff=await verify(token);
  assert.equal(staff?.id,oid);
  const contact=await verify(await sign({roles:["Console.Contact"]}));
  assert.equal(contact?.kind,"contact");
  const model={roles:BUILT_IN_ROLES,assignments:[
    {principal:"group-"+group,roleId:"org-admin"},
    {principal:oid,roleId:"consultant",clientId:"other"},
    {principal:"group-"+group,roleId:"client-viewer",clientId:"example"}]};
  const ctx={principal:contact!,orgId:"test"};
  assert.ok(can({...ctx,principal:staff!},model,"org.manage"));
  assert.ok(!can(ctx,model,"org.manage"));
  assert.ok(!can(ctx,model,"health.read","other"));
  assert.ok(can(ctx,model,"reports.client.read","example"));
  assert.deepEqual(visibleClients(ctx,model,["example","other"]),["example"]);
});
