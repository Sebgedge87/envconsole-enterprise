/** Fixes from the platform review: the change route, approvals, the lock, writers, readers and the token cache. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DATAVERSE } from "../connectors/dataverse/index.js";
import { RECORDS_HANDLERS, RECORDS_MANIFEST } from "../modules/dataverse/records/index.js";
import { MERGE_RUNNER } from "../modules/dataverse/records/merge.js";
import { runBatch, runChange, type ChangeKind, type ChangeTarget } from "../platform/changes/changes.js";
import { withEnvironmentLock } from "../platform/changes/lock.js";
import { createWriter } from "../platform/changes/writer.js";
import { createReader } from "../platform/connect/contract.js";
import { TokenCache, type TokenProvider } from "../platform/connect/tokens.js";
import { Directory } from "../platform/directory/directory.js";
import { BUILT_IN_ROLES, type AccessModel } from "../platform/identity/permissions.js";
import { MemoryBackend, OrgStore } from "../platform/storage/store.js";
import { systemContext, type TenantContext } from "../platform/tenancy/context.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

const ctx = (clientId = "acme"): TenantContext => ({ orgId: "org-a", clientId, principal: { id: "sam", kind: "staff" } });
const access: AccessModel = { roles: BUILT_IN_ROLES, assignments: [{ principal: "sam", roleId: "org-admin" }] };
const prod: ChangeTarget = { id: "prod", name: "PROD", production: true };
const dev: ChangeTarget = { id: "dev", name: "DEV", production: false };
const tokens = { token: async () => "t" };
const BASE = "https://example.crm11.dynamics.com/api/data/v9.2/";

describe("change route", () => {
  it("asks for two approvers on a batch when the kind needs two", async () => {
    const store = new OrgStore(new MemoryBackend(), ctx());
    const kind: ChangeKind<string> = { id: "env.restore", name: "Restore", risk: "high", permission: "components.change", describe: (s) => s, approvers: (t) => (t.production ? 2 : 1) };
    const r = await runBatch({ store, access, featureOn: true }, ctx(), kind, { targets: [{ target: dev, items: ["a"] }, { target: prod, items: ["b"] }], reason: "x" });
    assert.equal(r.approval.approvalsNeeded, 2);
  });

  it("reports a written item once, and carries on, when its audit entry can't be saved", async () => {
    const store = new OrgStore(new MemoryBackend(), ctx());
    let writes = 0;
    const orig = store.putRecord.bind(store);
    store.putRecord = (async (...a: Parameters<typeof orig>) => {
      if (String(a[0]).startsWith("audit/") && ++writes === 1) throw new Error("store throttled");
      return orig(...a);
    }) as typeof store.putRecord;
    const kind: ChangeKind<string> = { id: "component.on", name: "Turn on", risk: "low", permission: "components.change", describe: (s) => s };
    const sent: string[] = [];
    const r = await runChange({ store, access, featureOn: true }, ctx(), kind, { target: dev, items: ["a", "b"] }, async (i) => { sent.push(i); return {}; });
    assert.equal(r.status, "applied");
    if (r.status !== "applied") return;
    assert.deepEqual(sent, ["a", "b"]);
    assert.deepEqual(r.results.map((x) => [x.item, x.ok]), [["a", true], ["b", true]]);
    assert.match(r.results[0]!.error ?? "", /audit entry/);
  });

  it("locks an environment per client, so the same id in another client isn't blocked", async () => {
    const store = new OrgStore(new MemoryBackend(), ctx());
    const kind: ChangeKind<string> = { id: "component.on", name: "Turn on", risk: "low", permission: "components.change", describe: (s) => s };
    let release!: () => void;
    const other = withEnvironmentLock(store, "other/dev", "other client's change", () => new Promise<void>((r) => (release = r)));
    const r = await runChange({ store, access, featureOn: true }, ctx(), kind, { target: dev, items: ["a"] }, async () => ({}));
    assert.equal(r.status, "applied");
    release();
    await other;
  });
});

describe("writers and readers", () => {
  it("refuses encoded dot segments, and accepts a successful reply that isn't JSON", async () => {
    const seen: string[] = [];
    const fetch = (async (url: string) => { seen.push(url); return new Response("Accepted", { status: 202 }); }) as unknown as typeof globalThis.fetch;
    const store = new OrgStore(new MemoryBackend(), ctx());
    const kind: ChangeKind<string> = { id: "component.on", name: "Turn on", risk: "low", permission: "components.change", describe: (s) => s };
    const said: unknown[] = [];
    const r = await runChange({ store, access, featureOn: true }, ctx(), kind, { target: dev, items: ["%2e%2e/%2e%2e/%2e%2e/XRMServices", ".%2e/x", "Merge"] }, async (path, _s, ticket) => {
      said.push(await createWriter(ticket, DATAVERSE, { base: BASE, tokens, fetch }).send("POST", path, {}));
      return {};
    });
    assert.equal(r.status, "applied");
    if (r.status !== "applied") return;
    assert.deepEqual(r.results.map((x) => x.ok), [false, false, true]);
    assert.deepEqual(seen, [BASE + "Merge"]);
    assert.deepEqual(said, ["Accepted"]);
    const reader = createReader(DATAVERSE, { base: BASE, tokens, fetch });
    await assert.rejects(reader.get("%2E%2E/%2e%2e/XRMServices"), /unsafe path/);
  });
});

describe("token cache", () => {
  it("doesn't reuse a token after the client's tenant changes", async () => {
    let n = 0;
    const provider: TokenProvider = { id: "app:x", acquire: async (tenant) => ({ token: `${tenant}|${++n}`, expiresAt: Date.now() + 3_600_000 }) };
    const cache = new TokenCache();
    const before = await cache.source(ctx(), { id: "acme", tenantId: "t-wrong" }, provider).token("https://graph.microsoft.com");
    const after = await cache.source(ctx(), { id: "acme", tenantId: "t-right" }, provider).token("https://graph.microsoft.com");
    assert.match(before, /^t-wrong/);
    assert.match(after, /^t-right/);
  });
});

describe("carrying out an approved change", () => {
  const K = "aaaaaaaa-0000-4000-8000-000000000001", M = "aaaaaaaa-0000-4000-8000-000000000002";
  const row = (id: string) => ({ accountid: id, name: id, statecode: 0 });
  const answers = (): [string, RegExp, number, unknown][] => [
    ["GET", new RegExp(`accounts\\(${K}\\)`), 200, row(K)],
    ["GET", new RegExp(`accounts\\(${M}\\)`), 200, row(M)],
    ["GET", /EntityDefinitions/, 200, { value: [] }],
    ["POST", /\/Merge$/, 204, null]
  ];
  const module = { manifest: RECORDS_MANIFEST, handlers: RECORDS_HANDLERS, runners: { "records.": MERGE_RUNNER } };

  it("doesn't carry out a change once the module is off for the client, and never leaves it stuck", async () => {
    const ms = fakeMicrosoft(answers());
    const s = await moduleServer([module], ms);
    try {
      const asked = await s.call("/api/records/merge", "con", { method: "POST", body: { environment: "dev", table: "account", kept: K, merged: M, reason: "Duplicate" } });
      assert.equal(asked.json.status, "approval-needed", JSON.stringify(asked.json));
      const sys = systemContext("org-a", undefined, "test");
      const dir = new Directory(new OrgStore(s.backend, sys), sys);
      await dir.setEntitlement({ ...(await dir.entitlement("acme")), modulesOff: ["records"] });
      const ok = await s.call("/api/admin/approvals/decide", "alex", { method: "POST", body: { id: asked.json.approval.id, approve: true } });
      assert.equal(ok.json.status, "failed", JSON.stringify(ok.json));
      assert.match(JSON.stringify(ok.json.parts), /isn't available/);
      assert.ok(ms.sent.every((m) => m.method === "GET"), "nothing sent");
    } finally { s.close(); }
  });
});
