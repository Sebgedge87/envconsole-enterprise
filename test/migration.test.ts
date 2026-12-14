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
