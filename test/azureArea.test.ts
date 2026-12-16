import { it } from "node:test";
import assert from "node:assert/strict";
import { CORE_MODULES } from "../apps/modules.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

it("restricts Azure health and vault metadata to one client subscription, including next links",async t=>{
  const address = "12345678-1234-1234-1234-123456789012";
  const prefix = "/subscriptions/"+address+"/";
  const id = prefix+"resourceGroups/example/providers/Microsoft.KeyVault/vaults/";
  const ms = fakeMicrosoft([
    ["GET",/Microsoft.KeyVault\/vaults\?/,200,{value:[
      {id:id+"team",name:"team"},{id:id+"other",name:"other",properties:{vaultUri:"https://unrelated.vault.azure.net"}}
    ]}],
    ["GET",/team.vault.azure.net\/secrets\?/,200,{value:[{id:"https://team.vault.azure.net/secrets/renew",attributes:{exp:1000},value:"private-value"}]}],
    ["GET",/team.vault.azure.net\/certificates\?/,200,{value:[],nextLink:"https://team.vault.azure.net/secrets/renew"}],
    ["GET",/Microsoft.Storage\/storageAccounts/,200,{value:[],nextLink:"https://management.azure.com/subscriptions/other/providers/example"}],
    ["GET",/.*/,200,{value:[]}]
  ]);
  const s = await moduleServer(CORE_MODULES,ms);
  t.after(s.close);
  await s.call("/api/admin/environments","alex",{method:"POST",body:{kind:"azure",id:"cloud",name:"Cloud",address,production:false}});
  assert.equal((await s.call("/api/azure/health?env=dev","vic")).status,400);
  assert.equal(ms.sent.length,0);
  const result = await s.call("/api/azure/expiry?env=cloud","vic");
  assert.equal(result.status,200,JSON.stringify(result.json));
  assert.equal(result.json.items[0].name,"renew");
  assert.deepEqual(result.json.errors.map((e:string)=>e.split(":")[0]),["team","other"]);
  assert.ok(!JSON.stringify(result.json).includes("private-value"));
  assert.equal((await s.call("/api/azure/client?env=cloud","vic")).bytes.subarray(0,2).toString(),"PK");
  const health = await s.call("/api/azure/health?env=cloud","vic");
  assert.equal(health.json.subscriptions[0].id,address);
  assert.ok(health.json.errors.length);
  assert.ok(ms.sent.every(r=>r.method==="GET" && (r.url.startsWith("https://management.azure.com"+prefix) ||
    /^https:\/\/team\.vault\.azure\.net\/(secrets|certificates)\?/.test(r.url))));
});
