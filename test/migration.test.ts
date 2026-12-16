import { migrateCommand } from "../apps/cli/migrate.js";
import { legacyStore } from "../platform/legacy/bridge.js";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { verifyAudit } from "../platform/audit/audit.js";
import { Directory } from "../platform/directory/directory.js";
import { checkBundle, importLegacy, slug, type LegacyBundle } from "../platform/migration/legacy.js";
import { MemoryBackend, OrgStore } from "../platform/storage/store.js";
import { systemContext } from "../platform/tenancy/context.js";

const bundle: LegacyBundle = {
  format: "pcx-export",
  version: 1,
  exportedAt: "2026-12-01T09:00:00Z",
  config: {
    tenantId: "contoso.example.com",
    environments: [
      { name: "DEV", label: "Example Dev", url: "https://ex-dev.crm11.dynamics.example.com", managed: false },
      { name: "PROD", label: "Example Production", url: "https://ex-prod.crm11.dynamics.example.com", managed: true },
      { name: "SANDBOX", url: "https://ex-sbx.crm11.dynamics.example.com", managed: false }
    ],
    projects: [
      { name: "Example Manufacturing", environments: ["https://ex-dev.crm11.dynamics.example.com", "https://ex-prod.crm11.dynamics.example.com"], bcEnvironments: ["Production"], spSites: ["https://example.sharepoint.com/sites/Projects"] },
      { name: "Second Project", environments: ["https://ex-prod.crm11.dynamics.example.com"] }
    ]
  },
  records: [
    { collection: "switchoff|ex-prod.crm11.dynamics.example.com", id: "2026-11-01", data: { flows: 3 } },
    { collection: "monthly|ex-dev.crm11.dynamics.example.com", id: "2026-11", data: { score: 71 } },
    { collection: "releaseplans|all", id: "latest", data: { n: 1 } },
    { collection: "notes", id: "-bad-id", data: {} }
  ]
};

const setup = () => {
  const ctx = systemContext("org-a", undefined, "migrate");
  const store = new OrgStore(new MemoryBackend(), ctx);
  return { ctx, store, dir: new Directory(store, ctx) };
};

describe("importing a current install", () => {
  it("makes a client per project, places environments once, and copies records under them", async () => {
    const { ctx, store, dir } = setup();
    const r = await importLegacy(store, ctx, bundle);
    assert.deepEqual((await dir.clients()).map((c) => c.name), ["Example Manufacturing", "Not in a project", "Second Project"]);
    const envs = await dir.environments("example-manufacturing");
    assert.deepEqual(envs.map((e) => [e.name, e.kind, e.production]).sort(), [["Example Dev", "dataverse", false], ["Example Production", "dataverse", true], ["Production", "business-central", true], ["Projects", "sharepoint", true]].sort());
    assert.equal(envs.find((e) => e.name === "Example Production")?.reasonRequired, true);
    assert.deepEqual((await dir.environments("not-in-a-project")).map((e) => e.name), ["SANDBOX"]);
    assert.ok(r.notes.some((n) => /more than one project/.test(n)));
    assert.ok(r.notes.some((n) => /-bad-id/.test(n)));
    const prodId = envs.find((e) => e.name === "Example Production")?.id as string;
    assert.deepEqual(await store.getRecord(`legacy/switchoff/${prodId}`, "2026-11-01"), { flows: 3 });
    assert.deepEqual(await store.getRecord("legacy/releaseplans/all", "latest"), { n: 1 });
    assert.equal(r.records.copied, 3);
    const month = new Date().toISOString().slice(0, 7).replace("-", "");
    assert.equal((await verifyAudit(store, [month])).ok, true);
  });

  it("adds nothing when run twice, and writes nothing on a dry run", async () => {
    const { ctx, store, dir } = setup();
    const dry = await importLegacy(store, ctx, bundle, { dryRun: true });
    assert.equal(dry.clients.length, 3);
    assert.equal((await dir.clients()).length, 0);
    await importLegacy(store, ctx, bundle);
    const again = await importLegacy(store, ctx, bundle);
    assert.ok(again.clients.every((c) => !c.created));
    assert.ok(again.environments.every((e) => !e.created));
    assert.deepEqual(again.records, { copied: 0, alreadyThere: 3 });
  });

  it("refuses something that isn't a bundle", () => {
    assert.throws(() => checkBundle({ format: "other" }), /isn't an Env Console export/);
    assert.throws(() => checkBundle({ ...bundle, version: 2 }), /version 2/);
    assert.equal(slug("Example Manufacturing Ltd."), "example-manufacturing-ltd");
  });
});

it("keeps migrated histories usable inside their own client and previews repeat imports",async()=>{
  const {store,ctx}=setup();
  const host="ex-dev.crm11.dynamics.example.com";
  const data={month:"2026-10",avgMs:500};
  const records=["perf|"+host,"process|"+host,"changes|"+host+"|2026-10"].map(collection=>({collection,id:"2026-10",data}));
  const b={...bundle,records:[...records,records[0]!]};
  const preview=await importLegacy(store,ctx,b,{dryRun:true});
  assert.deepEqual(preview.records,{copied:3,alreadyThere:1});
  const result=await importLegacy(store,ctx,b);
  assert.deepEqual(result.records,preview.records);
  const env=result.environments.find(e=>e.name==="Example Dev")!;
  assert.deepEqual(await store.getRecord("client/"+env.clientId+"/usage-perf/"+env.id,"2026-10"),data);
  for(const r of records.slice(1)){
    assert.deepEqual(await legacyStore(store,{...ctx,clientId:env.clientId}).getRecord(r.collection,r.id),data);
    assert.equal(await legacyStore(store,{...ctx,clientId:"second-project"}).getRecord(r.collection,r.id),undefined);
  }
  assert.deepEqual((await importLegacy(store,ctx,b,{dryRun:true})).records,{copied:0,alreadyThere:4});
});

it("rejects ambiguous clients up front and disambiguates long environment IDs",async()=>{
  const {store,ctx,dir}=setup();
  const config={...bundle.config,projects:[{name:"Team A",environments:[]},{name:"Team-A",environments:[]}]};
  await assert.rejects(importLegacy(store,ctx,{...bundle,config}),/would merge/);
  assert.equal((await dir.clients()).length,0);
  const projects=[{name:"x".repeat(70),environments:bundle.config.environments.map(x=>x.url)}];
  const result=await importLegacy(store,ctx,{...bundle,config:{...bundle.config,projects}});
  assert.equal(new Set(result.environments.map(e=>e.id)).size,3);
  await assert.rejects(importLegacy(store,ctx,{...bundle,config:{...bundle.config,projects,tenantId:"other"}}),/Tenant mismatch/);
});

it("does not fall back to a local import for incomplete or mistyped Azure options",async()=>{
  await assert.rejects(migrateCommand(["file.json","--account","abc"]),/Azure migration/);
  await assert.rejects(migrateCommand(["file.json","--account","bad.host","--org","a","--table","Example"]),/Azure migration/);
  await assert.rejects(migrateCommand(["file.json","--dryrun"]),/Unknown/);
});
