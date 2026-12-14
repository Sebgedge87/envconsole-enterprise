import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { decideApproval, listApprovals, useApproval, changeFingerprint, requestApproval } from "../platform/changes/approvals.js";
import { ChangeRefused, effectiveRisk, ITEM_LIMITS, runChange, type ChangeKind, type ChangeTarget } from "../platform/changes/changes.js";
import { EnvironmentBusyError, withEnvironmentLock } from "../platform/changes/lock.js";
import { verifyAudit, type AuditEntry } from "../platform/audit/audit.js";
import { BUILT_IN_ROLES, type AccessModel } from "../platform/identity/permissions.js";
import { RunLimiter, RunLimitError } from "../platform/jobs/runlimit.js";
import { periodOf, Scheduler } from "../platform/jobs/scheduler.js";
import { ModuleRegistry } from "../platform/kernel/registry.js";
import type { ModuleManifest } from "../platform/kernel/manifest.js";
import { MemoryBackend, OrgStore } from "../platform/storage/store.js";
import type { TenantContext } from "../platform/tenancy/context.js";

const c = (id: string, clientId = "acme"): TenantContext => ({ orgId: "org-a", clientId, principal: { id, kind: "staff" } });
const access: AccessModel = { roles: [...BUILT_IN_ROLES, { id: "changer", name: "Changer", permissions: ["components.change", "roles.change", "client.read"] }], assignments: [{ principal: "sam", roleId: "changer" }, { principal: "alex", roleId: "org-admin" }, { principal: "vic", roleId: "viewer" }] };
const dev: ChangeTarget = { id: "env-dev", name: "DEV", production: false };
const prod: ChangeTarget = { id: "env-prod", name: "PROD", production: true };
const lowKind: ChangeKind<string> = { id: "component.on", name: "Turn on", risk: "low", permission: "components.change", describe: (s) => s };
const mediumKind: ChangeKind<string> = { id: "component.off", name: "Turn off", risk: "medium", permission: "components.change", describe: (s) => s };
const highKind: ChangeKind<string> = { id: "role.high-risk", name: "Grant high-risk privilege", risk: "high", permission: "roles.change", alwaysReason: true, describe: (s) => s };

const setup = () => {
  const store = new OrgStore(new MemoryBackend(), c("sam"));
  const applied: string[] = [];
  const writer = async (item: string) => {
    if (item === "bad") throw new Error("Dataverse said no");
    applied.push(item);
    return { before: "off", after: "on" };
  };
  return { store, applied, writer, deps: { store, access, featureOn: true } };
};

describe("guarded change route", () => {
  it("applies a low-risk change and audits each item with before and after", async () => {
    const { deps, applied, writer, store } = setup();
    const r = await runChange(deps, c("sam"), lowKind, { target: dev, items: ["flow1", "bad", "flow2"] }, writer);
    assert.equal(r.status, "applied");
    assert.deepEqual(applied, ["flow1", "flow2"]);
    const entries = (await store.listRecords<AuditEntry>("audit/" + new Date().toISOString().slice(0, 7).replace("-", ""))).map((x) => x.data);
    assert.equal(entries.length, 3);
    assert.deepEqual(entries.map((e) => e.result), ["ok", "failed", "ok"]);
    assert.deepEqual(entries[0]?.detail, { item: "flow1", before: "off", after: "on" });
  });

  it("refuses before sending anything, and audits the refusal", async () => {
    const { deps, applied, writer, store } = setup();
    await assert.rejects(runChange({ ...deps, featureOn: false }, c("sam"), lowKind, { target: dev, items: ["a"] }, writer), ChangeRefused);
    await assert.rejects(runChange(deps, c("vic"), lowKind, { target: dev, items: ["a"] }, writer), /components.change/);
    await assert.rejects(runChange(deps, c("sam"), lowKind, { target: dev, items: [] }, writer), /nothing to change/);
    await assert.rejects(runChange(deps, c("sam"), mediumKind, { target: dev, items: Array.from({ length: ITEM_LIMITS.medium + 1 }, (_, i) => `x${i}`) }, writer), /at most 25/);
    await assert.rejects(runChange(deps, c("sam"), highKind, { target: dev, items: ["a"] }, writer), /reason/);
    await assert.rejects(runChange(deps, c("sam"), lowKind, { target: { ...dev, reasonRequired: true }, items: ["a"] }, writer), /reason/);
    assert.deepEqual(applied, []);
    const month = new Date().toISOString().slice(0, 7).replace("-", "");
    assert.equal((await store.listRecords<AuditEntry>(`audit/${month}`)).every((e) => e.data.result === "refused"), true);
    assert.equal((await verifyAudit(store, [month])).ok, true);
  });

  it("asks for approval at medium in production, then applies once with it", async () => {
    const { deps, applied, writer, store } = setup();
    const first = await runChange(deps, c("sam"), mediumKind, { target: prod, items: ["plugin1"], reason: "noisy" }, writer);
    assert.equal(first.status, "approval-needed");
    assert.deepEqual(applied, []);
    const id = first.status === "approval-needed" ? first.approval.id : "";
    await assert.rejects(decideApproval(store, c("sam"), id, true), /Someone else/);
    await decideApproval(store, c("alex"), id, true, "fine");
    await assert.rejects(runChange(deps, c("sam"), mediumKind, { target: prod, items: ["plugin2"], reason: "noisy", approvalId: id }, writer), /isn't the change/);
    const second = await runChange(deps, c("sam"), mediumKind, { target: prod, items: ["plugin1"], reason: "noisy", approvalId: id }, writer);
    assert.equal(second.status, "applied");
    await assert.rejects(runChange(deps, c("sam"), mediumKind, { target: prod, items: ["plugin1"], reason: "noisy", approvalId: id }, writer), /already been used/);
    assert.deepEqual(applied, ["plugin1"]);
    assert.equal((await listApprovals(store, "acme"))[0]?.status, "used");
  });

  it("doesn't ask for approval at medium outside production", async () => {
    const { deps, writer } = setup();
    assert.equal((await runChange(deps, c("sam"), mediumKind, { target: dev, items: ["p"] }, writer)).status, "applied");
  });

  it("lets only one of two simultaneous users of an approval through", async () => {
    const { store } = setup();
    const a = await requestApproval(store, c("sam"), { environmentId: "env-prod", kind: "k", items: [1], summary: "s" });
    await decideApproval(store, c("alex"), a.id, true);
    const fp = changeFingerprint("k", "env-prod", [1]);
    const outcomes = await Promise.allSettled([useApproval(store, c("sam"), a.id, fp), useApproval(store, c("sam"), a.id, fp)]);
    assert.equal(outcomes.filter((o) => o.status === "fulfilled").length, 1);
  });

  it("lets an organisation make a kind stricter, never looser", () => {
    assert.equal(effectiveRisk(lowKind, { "component.on": "high" }), "high");
    assert.equal(effectiveRisk(highKind, { "role.high-risk": "low" }), "high");
  });

  it("holds one change per environment at a time", async () => {
    const { store } = setup();
    let release: () => void = () => undefined;
    const first = withEnvironmentLock(store, "env-prod", "first", () => new Promise<void>((r) => (release = r)));
    await new Promise((r) => setTimeout(r, 5));
    await assert.rejects(withEnvironmentLock(store, "env-prod", "second", async () => undefined), EnvironmentBusyError);
    release();
    await first;
    await withEnvironmentLock(store, "env-prod", "third", async () => undefined);
  });
});

describe("run limits", () => {
  it("limits viewers, people and the organisation per hour", () => {
    const l = new RunLimiter({ viewer: 2, person: 3, organisation: 4 });
    const t = Date.parse("2026-12-14T10:00:00Z");
    l.take("o", "v", true, t);
    l.take("o", "v", true, t);
    assert.throws(() => l.take("o", "v", true, t), RunLimitError);
    l.take("o", "p", false, t);
    l.take("o", "p", false, t);
    assert.throws(() => l.take("o", "q", false, t), /organisation/);
    l.take("o", "v", true, t + 3_600_001);
  });
});

describe("scheduler", () => {
  const manifest: ModuleManifest = {
    id: "monitoring",
    version: "0.1.0",
    name: "Monitoring",
    dependsOn: [],
    permissions: [{ id: "monitoring.run", name: "Run", description: "Run" }],
    features: [
      { id: "alerts", name: "Alerts", plan: "essentials", useCases: [] },
      { id: "deep", name: "Deep", plan: "professional", useCases: [] }
    ],
    routes: [],
    pages: [],
    jobs: [
      { id: "daily-check", schedule: "daily", permission: "monitoring.run", feature: "alerts" },
      { id: "pro-check", schedule: "daily", permission: "monitoring.run", feature: "deep" }
    ],
    reports: [],
    mcpTools: [],
    useCases: []
  };

  it("runs each due job once per period, only where its feature is on", async () => {
    const reg = new ModuleRegistry([manifest]);
    const s = new Scheduler(reg);
    const ran: string[] = [];
    s.handle("monitoring", "daily-check", async (ctx) => void ran.push(`daily:${ctx.clientId}`));
    s.handle("monitoring", "pro-check", async (ctx) => void ran.push(`pro:${ctx.clientId}`));
    assert.throws(() => s.handle("monitoring", "nope", async () => undefined));
    const store = new OrgStore(new MemoryBackend(), c("x"));
    const orgs = [{ store, clients: [{ clientId: "acme", org: { plan: "essentials" as const }, client: { clientId: "acme", addOns: [] } }] }];
    const now = new Date("2026-12-14T10:00:00Z");
    assert.equal((await s.runDue(orgs, now)).length, 1);
    assert.equal((await s.runDue(orgs, now)).length, 0);
    await s.runDue(orgs, new Date("2026-12-15T10:00:00Z"));
    assert.deepEqual(ran, ["daily:acme", "daily:acme"]);
    assert.equal(periodOf("monthly", now), "2026-12");
  });

  it("records a failed run and doesn't retry it in the same period", async () => {
    const reg = new ModuleRegistry([manifest]);
    const s = new Scheduler(reg);
    s.handle("monitoring", "daily-check", async () => {
      throw new Error("no access");
    });
    const store = new OrgStore(new MemoryBackend(), c("x"));
    const orgs = [{ store, clients: [{ clientId: "acme", org: { plan: "essentials" as const }, client: { clientId: "acme", addOns: [] } }] }];
    const runs = await s.runDue(orgs, new Date("2026-12-14T10:00:00Z"));
    assert.equal(runs[0]?.status, "failed");
    assert.deepEqual(await store.getRecord("jobs/monitoring/daily-check/acme", "2026-12-14"), { at: "2026-12-14T10:00:00.000Z", error: "no access" });
  });
});
