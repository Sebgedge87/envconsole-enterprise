import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { AzureTableBackend } from "../platform/storage/azuretable.js";
import { fakeTableService } from "./faketable.js";
import { verifyAudit, writeAudit } from "../platform/audit/audit.js";
import { effectivePlan, isOn, newOrgPlan, placesUsed, type ClientEntitlement, type OrgPlan } from "../platform/entitlements/entitlements.js";
import { BUILT_IN_ROLES, can, grants, visibleClients, type AccessModel } from "../platform/identity/permissions.js";
import { EventBus } from "../platform/kernel/events.js";
import { manifestProblems, type ModuleManifest } from "../platform/kernel/manifest.js";
import { ManifestError, ModuleRegistry } from "../platform/kernel/registry.js";
import { FileBackend } from "../platform/storage/filebackend.js";
import { MemoryBackend, OrgStore, type Backend } from "../platform/storage/store.js";
import { checkContext, TenancyError, type TenantContext } from "../platform/tenancy/context.js";

const ctx = (orgId: string, id = "sam", kind: "staff" | "contact" | "system" = "staff", clientId?: string): TenantContext => ({ orgId, ...(clientId ? { clientId } : {}), principal: { id, kind } });

const sample = (): ModuleManifest => ({
  id: "health-governance",
  version: "0.1.0",
  name: "Health & governance",
  dependsOn: [],
  permissions: [
    { id: "health.read", name: "Read health", description: "See health checks" },
    { id: "health.run", name: "Run health", description: "Run a health check" }
  ],
  features: [
    { id: "health-check", name: "Health check", plan: "essentials", useCases: ["health"] },
    { id: "power-pages", name: "Power Pages checks", plan: "professional", useCases: [] },
    { id: "bc-health", name: "Business Central health", plan: "essentials", addOn: "business-central", useCases: ["bchealth"] }
  ],
  routes: [
    { method: "GET", path: "/api/health-governance/runs", permission: "health.read", feature: "health-check" },
    { method: "POST", path: "/api/health-governance/run", permission: "health.run", feature: "health-check", changesClientSystem: false },
    { method: "GET", path: "/api/health-governance/powerpages", permission: "health.read", feature: "power-pages" },
    { method: "GET", path: "/api/health-governance/bc", permission: "health.read", feature: "bc-health" }
  ],
  pages: [
    { route: "health", title: "Health check", permission: "health.read", feature: "health-check" },
    { route: "powerpages", title: "Power Pages", permission: "health.read", feature: "power-pages" }
  ],
  jobs: [{ id: "monthly-run", schedule: "monthly", permission: "health.run", feature: "health-check" }],
  reports: [{ id: "health", name: "Health report", audience: "client", formats: ["docx"], feature: "health-check", description: "The health check.", page: "health", route: "/api/health-governance/runs" }],
  mcpTools: [{ name: "health_summary", permission: "health.read", feature: "health-check" }],
  useCases: ["health", "bchealth"]
});

const essentials: OrgPlan = { plan: "essentials" };
const client = (addOns: ClientEntitlement["addOns"] = []): ClientEntitlement => ({ clientId: "acme", addOns });
const access: AccessModel = {
  roles: BUILT_IN_ROLES,
  assignments: [
    { principal: "admin", roleId: "org-admin" },
    { principal: "viewer", roleId: "viewer" },
    { principal: "am", roleId: "account-manager", clientId: "acme" },
    { principal: "am", roleId: "account-manager", clientId: "beta" },
    { principal: "contact", roleId: "client-viewer", clientId: "acme" },
    { principal: "contact2", roleId: "org-admin" }
  ]
};

describe("tenancy", () => {
  it("refuses missing or malformed contexts", () => {
    assert.throws(() => checkContext(ctx("")), TenancyError);
    assert.throws(() => checkContext(ctx("../etc")), TenancyError);
    assert.throws(() => checkContext({ orgId: "a", principal: { id: "", kind: "staff" } }), TenancyError);
    assert.equal(checkContext(ctx("org-a")).orgId, "org-a");
  });
});

for (const [name, make] of [
  ["memory", async () => ({ backend: new MemoryBackend() as Backend, done: async () => undefined })],
  [
    "file",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "ece-"));
      return { backend: new FileBackend(dir) as Backend, done: () => rm(dir, { recursive: true, force: true }) };
    }
  ],
  [
    "azure table, stand-in",
    async () => {
      const b = new AzureTableBackend({ endpoint: "https://example.table.core.windows.net", table: "Pcx", auth: { kind: "token", token: async () => "t" }, fetch: fakeTableService(2).fetch });
      await b.ensureTable();
      return { backend: b as Backend, done: async () => undefined };
    }
  ],
  // Set PCX_TEST_TABLE_ENDPOINT (e.g. http://127.0.0.1:10002/devstoreaccount1) to run against Azurite too.
  ...(process.env.PCX_TEST_TABLE_ENDPOINT
    ? [
        [
          "azure table, Azurite",
          async () => {
            const b = new AzureTableBackend({
              endpoint: process.env.PCX_TEST_TABLE_ENDPOINT as string,
              table: `T${Date.now()}${Math.floor(Math.random() * 1000)}`,
              auth: { kind: "sharedKey", account: "devstoreaccount1", key: "Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/K1SZFPTOtr/KBHBeksoGMGw==" }
            });
            await b.ensureTable();
            return { backend: b as Backend, done: async () => undefined };
          }
        ] as const
      ]
    : [])
] as const) {
  describe(`store (${name})`, () => {
    it("keeps organisations apart", async () => {
      const { backend, done } = await make();
      const a = new OrgStore(backend, ctx("org-a"));
      const b = new OrgStore(backend, ctx("org-b"));
      await a.putRecord("client/acme/health", "run1", { score: 80 });
      assert.deepEqual(await a.getRecord("client/acme/health", "run1"), { score: 80 });
      assert.equal(await b.getRecord("client/acme/health", "run1"), undefined);
      assert.deepEqual(await b.listRecords("client/acme/health"), []);
      assert.equal((await a.listRecords("client/acme/health")).length, 1);
      await done();
    });

    it("refuses keys that could escape the partition", async () => {
      const { backend, done } = await make();
      const a = new OrgStore(backend, ctx("org-a"));
      await assert.rejects(a.putRecord("../org-b", "x", 1), TenancyError);
      await assert.rejects(a.putRecord("ok", "../x", 1), TenancyError);
      await assert.rejects(a.getState("a//b"), TenancyError);
      await done();
    });

    it("lists only direct records, and creates only once", async () => {
      const { backend, done } = await make();
      const a = new OrgStore(backend, ctx("org-a"));
      await a.putRecord("c", "1", 1);
      await a.putRecord("c/sub", "2", 2);
      assert.deepEqual((await a.listRecords("c")).map((r) => r.id), ["1"]);
      assert.equal(await a.createRecord("c", "3", 3), true);
      assert.equal(await a.createRecord("c", "3", 4), false);
      await a.deleteRecord("c", "3");
      assert.equal(await a.getRecord("c", "3"), undefined);
      await done();
    });

    it("mutateState doesn't lose concurrent updates", async () => {
      const { backend, done } = await make();
      const a = new OrgStore(backend, ctx("org-a"));
      await Promise.all(Array.from({ length: 25 }, () => a.mutateState("counter", (p) => String(Number(p ?? 0) + 1), 200)));
      assert.equal(await a.getState("counter"), "25");
      await done();
    });
  });
}

describe("permissions", () => {
  it("matches patterns", () => {
    assert.ok(grants("*", "health.run"));
    assert.ok(grants("health.*", "health.run"));
    assert.ok(grants("*.read", "health.read"));
    assert.ok(!grants("*.read", "health.run"));
    assert.ok(!grants("health.*", "healthx.run"));
    assert.ok(!grants("*.read", "org.audit.read"), "a viewer can't read the audit log");
  });

  it("applies organisation and client scope", () => {
    assert.ok(can(ctx("o", "admin"), access, "org.manage"));
    assert.ok(can(ctx("o", "viewer", "staff", "acme"), access, "health.read"));
    assert.ok(!can(ctx("o", "viewer", "staff", "acme"), access, "health.run"));
    assert.ok(can(ctx("o", "am", "staff", "acme"), access, "health.read"));
    assert.ok(!can(ctx("o", "am", "staff", "gamma"), access, "health.read"));
  });

  it("never gives client contacts organisation-wide permissions", () => {
    assert.ok(can(ctx("o", "contact", "contact", "acme"), access, "reports.client.read"));
    assert.ok(!can(ctx("o", "contact", "contact", "beta"), access, "reports.client.read"));
    assert.ok(!can(ctx("o", "contact2", "contact", "acme"), access, "org.manage"));
  });

  it("shows an account manager only their clients", () => {
    const all = ["acme", "beta", "gamma"];
    assert.deepEqual(visibleClients(ctx("o", "am"), access, all), ["acme", "beta"]);
    assert.deepEqual(visibleClients(ctx("o", "viewer"), access, all), all);
    assert.deepEqual(visibleClients(ctx("o", "contact", "contact"), access, all), ["acme"]);
  });
});

describe("entitlements", () => {
  it("gives Professional during the trial, then the plan", () => {
    const now = new Date("2026-12-14T00:00:00Z");
    const org = newOrgPlan("essentials", now);
    assert.equal(effectivePlan(org, now), "professional");
    assert.equal(effectivePlan(org, new Date("2027-01-14T00:00:00Z")), "essentials");
  });

  it("decides features by plan, add-on and module switch", () => {
    assert.ok(isOn({ plan: "essentials" }, "m", essentials, client()));
    assert.ok(!isOn({ plan: "professional" }, "m", essentials, client()));
    assert.ok(!isOn({ plan: "essentials", addOn: "business-central" }, "m", essentials, client()));
    assert.ok(isOn({ plan: "essentials", addOn: "business-central" }, "m", essentials, client(["business-central"])));
    assert.ok(!isOn({ plan: "professional", addOn: "business-central" }, "m", essentials, client(["business-central"])));
    assert.ok(!isOn({ plan: "essentials" }, "m", essentials, { ...client(), modulesOff: ["m"] }));
  });

  it("counts places only for non-test clients with production", () => {
    const clients: ClientEntitlement[] = [
      { clientId: "a", addOns: [] },
      { clientId: "b", addOns: [] },
      { clientId: "test", addOns: [], isTest: true }
    ];
    const envs = [
      { clientId: "a", production: true },
      { clientId: "b", production: false },
      { clientId: "test", production: true }
    ];
    assert.deepEqual(placesUsed(clients, envs), ["a"]);
  });
});

describe("kernel", () => {
  it("accepts a sound manifest", () => {
    assert.deepEqual(manifestProblems(sample()), []);
    assert.doesNotThrow(() => new ModuleRegistry([sample()]));
  });

  it("refuses routes without a permission or feature, and unknown dependencies", () => {
    const m = sample();
    m.routes.push({ method: "GET", path: "/api/health-governance/x", permission: "", feature: "health-check" });
    m.routes.push({ method: "GET", path: "/api/other/y", permission: "health.read", feature: "nope" });
    m.routes.push({ method: "POST", path: "/api/health-governance/z", permission: "health.run", feature: "health-check" });
    m.dependsOn.push("missing");
    const err = (() => {
      try {
        new ModuleRegistry([m]);
      } catch (e) {
        return e as ManifestError;
      }
      return undefined;
    })();
    assert.ok(err instanceof ManifestError);
    const text = err.problems.join("\n");
    assert.match(text, /x has no permission/);
    assert.match(text, /must live under/);
    assert.match(text, /names no feature/);
    assert.match(text, /changes a client system/);
    assert.match(text, /depends on "missing"/);
  });

  it("hides and refuses features that are off, everywhere", () => {
    const reg = new ModuleRegistry([sample()]);
    const e = { org: essentials, client: client() };
    const v = ctx("o", "viewer", "staff", "acme");
    assert.equal(reg.authorise(v, access, e, "GET", "/api/health-governance/runs").status, 200);
    assert.equal(reg.authorise(v, access, e, "GET", "/api/health-governance/powerpages").status, 403);
    assert.equal(reg.authorise(v, access, e, "GET", "/api/health-governance/bc").status, 403);
    assert.equal(reg.authorise(v, access, e, "POST", "/api/health-governance/run").status, 403);
    assert.equal(reg.authorise(v, access, e, "GET", "/api/nothing").status, 404);
    assert.deepEqual(reg.menu(v, access, e).map((p) => p.route), ["health"]);
    assert.deepEqual(reg.menu(v, access, { ...e, client: { ...client(), modulesOff: ["health-governance"] } }), []);
    assert.deepEqual(reg.tools(v, access, { ...e, client: { ...client(), modulesOff: ["health-governance"] } }), []);
    assert.deepEqual(reg.jobs({ ...e, client: { ...client(), modulesOff: ["health-governance"] } }), []);
    const pro = { org: { plan: "professional" as const }, client: client() };
    assert.deepEqual(reg.menu(v, access, pro).map((p) => p.route), ["health", "powerpages"]);
  });

  it("delivers events and isolates failing handlers", async () => {
    const errors: string[] = [];
    const bus = new EventBus((name) => errors.push(name));
    const got: string[] = [];
    bus.on("client.created", (e) => void got.push(`${e.orgId}:${e.data.clientId}`));
    bus.on("client.created", () => {
      throw new Error("boom");
    });
    await bus.publish("org-a", "client.created", { clientId: "acme" });
    assert.deepEqual(got, ["org-a:acme"]);
    assert.deepEqual(errors, ["client.created"]);
  });
});

describe("audit", () => {
  it("chains entries and detects changes, removals and cut ends", async () => {
    const backend = new MemoryBackend();
    const store = new OrgStore(backend, ctx("org-a"));
    const c = ctx("org-a", "sam");
    const now = new Date("2026-12-14T10:00:00Z");
    for (let i = 0; i < 5; i++) await writeAudit(store, c, { what: `step ${i}`, result: "ok" }, now);
    assert.deepEqual(await verifyAudit(store, ["202612"]), { ok: true, entries: 5 });

    const e3 = await store.getRecord<Record<string, unknown>>("audit/202612", "000000000003");
    await store.putRecord("audit/202612", "000000000003", { ...e3, reason: "edited" });
    assert.equal((await verifyAudit(store, ["202612"])).brokenAt?.seq, 3);
    await store.putRecord("audit/202612", "000000000003", e3);

    await store.deleteRecord("audit/202612", "000000000002");
    assert.equal((await verifyAudit(store, ["202612"])).brokenAt?.reason, "An entry is missing.");
  });

  it("detects entries removed from the end", async () => {
    const store = new OrgStore(new MemoryBackend(), ctx("org-a"));
    const now = new Date("2026-12-14T10:00:00Z");
    for (let i = 0; i < 3; i++) await writeAudit(store, ctx("org-a"), { what: "x", result: "ok" }, now);
    await store.deleteRecord("audit/202612", "000000000003");
    assert.equal((await verifyAudit(store, ["202612"])).ok, false);
  });

  it("keeps the chain under concurrent writers", async () => {
    const store = new OrgStore(new MemoryBackend(), ctx("org-a"));
    const now = new Date("2026-12-14T10:00:00Z");
    await Promise.all(Array.from({ length: 20 }, (_, i) => writeAudit(store, ctx("org-a"), { what: `w${i}`, result: "ok" }, now)));
    assert.deepEqual(await verifyAudit(store, ["202612"]), { ok: true, entries: 20 });
  });
});
