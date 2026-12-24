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

it("reads Azure resource inventory, matches Dataverse links, records score history and exports Excel", async (t) => {
  const address = "12345678-1234-1234-1234-123456789012";
  const prefix = "/subscriptions/" + address + "/";
  const ms = fakeMicrosoft([
    ["GET", new RegExp(`${prefix}resources\\?`), 200, { value: [
      { id: `${prefix}resourceGroups/rg-int/providers/Microsoft.Web/sites/ex-func`, name: "ex-func", type: "Microsoft.Web/sites", location: "uksouth", kind: "functionapp", sku: { name: "Y1" } }
    ] }],
    ["GET", /serviceendpoints/, 200, { value: [{ url: "https://ex-func.azurewebsites.net/api/hook" }] }],
    ["GET", /environmentvariablevalues/, 200, { value: [] }],
    ["GET", /.*/, 200, { value: [] }]
  ]);
  const s = await moduleServer(CORE_MODULES, ms);
  t.after(s.close);
  await s.call("/api/admin/environments", "alex", { method: "POST", body: { kind: "azure", id: "cloud", name: "Cloud", address, production: false } });

  const inv = await s.call("/api/azure/inventory?env=cloud", "vic");
  assert.equal(inv.status, 200);
  assert.equal(inv.json.count, 1);
  assert.equal(inv.json.resources[0].resourceGroup, "rg-int");
  assert.equal(inv.json.resources[0].name, "ex-func");
  assert.equal(inv.json.resources[0].sku, "Y1");

  // Non-Dataverse environment rejected for dataverse link matching.
  assert.equal((await s.call("/api/azure/health?env=cloud&dataverse=cloud", "vic")).status, 400);

  // Health with Dataverse link matching records a complete score and history point.
  const health = await s.call("/api/azure/health?env=cloud&dataverse=dev", "vic");
  assert.equal(health.status, 200);
  assert.equal(health.json.score.value, 100);
  assert.equal(health.json.history.length, 1);
  assert.ok(health.json.dataverseHosts.includes("ex-func.azurewebsites.net"));

  // Detailed Excel workbook export works read-only.
  const book = await s.call("/api/azure/workbook?env=cloud", "vic");
  assert.equal(book.status, 200);
  assert.equal(book.bytes.subarray(0, 2).toString("utf8"), "PK");
  assert.ok(ms.sent.every((r) => r.method === "GET" || r.url.startsWith("https://management.azure.com/providers/Microsoft.ResourceGraph/resources?")), "reads only: GET, or a Resource Graph query");
});

it("queries scoped Application Insights telemetry and surfaces Azure alerts in the shared Alerts centre", async (t) => {
  const address = "12345678-1234-1234-1234-123456789012";
  const prefix = "/subscriptions/" + address + "/";
  const appId = "aaaaaaaa-1111-2222-3333-444444444444";
  const kvId = prefix + "resourceGroups/rg-sec/providers/Microsoft.KeyVault/vaults/kv-main";
  const ms = fakeMicrosoft([
    ["GET", /Microsoft\.Insights\/components/, 200, { value: [{ id: `${prefix}resourceGroups/rg-obs/providers/Microsoft.Insights/components/ai-main`, name: "ai-main", properties: { AppId: appId } }] }],
    ["GET", new RegExp(`api\\.applicationinsights\\.io/v1/apps/${appId}/query\\?query=exceptions`), 200, { tables: [{ rows: [[12]] }] }],
    ["GET", new RegExp(`api\\.applicationinsights\\.io/v1/apps/${appId}/query\\?query=requests`), 200, { tables: [{ rows: [[250, 5, 420.4]] }] }],
    ["GET", /Microsoft\.KeyVault\/vaults\?/, 200, { value: [{ id: kvId, name: "kv-main" }] }],
    ["GET", /kv-main\.vault\.azure\.net\/secrets\?/, 200, { value: [{ id: "https://kv-main.vault.azure.net/secrets/api-key", attributes: { exp: 1000 } }] }],
    ["GET", /kv-main\.vault\.azure\.net\/certificates\?/, 200, { value: [] }],
    ["GET", /.*/, 200, { value: [] }]
  ]);
  const s = await moduleServer(CORE_MODULES, ms);
  t.after(s.close);
  await s.call("/api/admin/environments", "alex", { method: "POST", body: { kind: "azure", id: "cloud", name: "Cloud", address, production: false } });

  const ins = await s.call("/api/azure/insights?env=cloud", "vic");
  assert.equal(ins.status, 200);
  assert.equal(ins.json.components.length, 1);
  assert.equal(ins.json.components[0].exceptions24h, 12);
  assert.equal(ins.json.components[0].requests24h, 250);
  assert.equal(ins.json.components[0].failedRequests24h, 5);
  assert.equal(ins.json.components[0].p95Ms, 420);

  // Key Vault expiry publishes an alert to the shared Alerts centre without cross-module imports.
  const exp = await s.call("/api/azure/expiry?env=cloud", "vic");
  assert.equal(exp.status, 200);
  const alerts = await s.call("/api/alerts/list", "vic");
  assert.equal(alerts.status, 200);
  assert.ok(alerts.json.check.alerts.some((a: { id: string; severity: string }) => a.id.startsWith("azure-kv:cloud:") && a.severity === "critical"));
  assert.ok(ms.sent.every((r) => r.method === "GET"));
});


