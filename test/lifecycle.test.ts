/** Environment lifecycle: backups read with GET; backup, restore and copy only through the change route. */
import assert from "node:assert/strict";
import { it } from "node:test";
import { LIFECYCLE_HANDLERS, LIFECYCLE_MANIFEST, LIFECYCLE_RUNNER, toBackups } from "../modules/dataverse/lifecycle/index.js";
import { decideApproval, requestApproval } from "../platform/changes/approvals.js";
import { MemoryBackend, OrgStore } from "../platform/storage/store.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

const DEV = "11111111-0000-4000-8000-000000000001", PROD = "11111111-0000-4000-8000-000000000002";
const ENVS = { value: [
  { name: DEV, properties: { displayName: "DEV", environmentSku: "Sandbox", linkedEnvironmentMetadata: { instanceUrl: "https://acme-dev.crm11.dynamics.com/" } } },
  { name: PROD, properties: { displayName: "PROD", environmentSku: "Production", linkedEnvironmentMetadata: { instanceUrl: "https://acme.crm11.dynamics.com/" } } }
] };
const module = { manifest: LIFECYCLE_MANIFEST, handlers: LIFECYCLE_HANDLERS, runners: { "lifecycle.": LIFECYCLE_RUNNER } };

it("lists backups with GET, and backs up a sandbox through the change route", async () => {
  const ms = fakeMicrosoft([
    ["GET", /scopes\/admin\/environments\?api-version/, 200, ENVS],
    ["GET", new RegExp(`environments/${DEV}/backups\\?`), 200, { value: [{ backupPointDateTime: "2026-12-20T10:00:00Z", label: "Before release", createdBy: { displayName: "Sam Example" } }, { backupPointDateTime: "2026-12-23T02:00:00Z" }] }],
    ["POST", new RegExp(`environments/${DEV}/backups\\?`), 200, { backupPointDateTime: "2026-12-24T09:00:00Z" }]
  ]);
  const s = await moduleServer([module], ms);
  try {
    const list = await s.call("/api/lifecycle/backups?environment=dev", "vic");
    assert.equal(list.status, 200, JSON.stringify(list.json));
    assert.deepEqual(list.json.backups.map((b: { label: string; manual: boolean }) => [b.label, b.manual]), [["System backup", false], ["Before release", true]]);
    assert.ok(ms.sent.every((m) => m.method === "GET"));
    assert.equal((await s.call("/api/lifecycle/backup", "vic", { method: "POST", body: { environment: "dev", label: "x" } })).status, 403, "viewers can't back up");
    const r = await s.call("/api/lifecycle/backup", "con", { method: "POST", body: { environment: "dev", label: "Before the December release" } });
    assert.equal(r.json.status, "applied", JSON.stringify(r.json));
    const post = ms.sent.find((m) => m.method === "POST")!;
    assert.match(post.url, new RegExp(`environments/${DEV}/backups`));
    assert.deepEqual(post.body, { label: "Before the December release" });
  } finally { s.close(); }
});

it("restoring over production waits for two approvers other than the person who asked; copies never go into production", async () => {
  const ms = fakeMicrosoft([["GET", /scopes\/admin\/environments\?api-version/, 200, ENVS]]);
  const s = await moduleServer([module], ms, { selfApprove: true });
  try {
    const r = await s.call("/api/lifecycle/restore", "alex", { method: "POST", body: { environment: "prod", source: "prod", restorePoint: "2026-12-20T10:00:00Z", reason: "Undo a bad import" } });
    assert.equal(r.json.status, "approval-needed", JSON.stringify(r.json));
    assert.equal(r.json.approval.approvalsNeeded, 2);
    const own = await s.call("/api/admin/approvals/decide", "alex", { method: "POST", body: { id: r.json.approval.id, approve: true } });
    assert.equal(own.status, 400, "even on a local install, the person who asked isn't an approver");
    assert.ok(!ms.sent.some((m) => m.method !== "GET"), "nothing is sent before approval");
    assert.equal((await s.call("/api/lifecycle/restore", "con", { method: "POST", body: { environment: "prod", restorePoint: "2026-12-20T10:00:00Z" } })).status, 400, "a reason is required");

    const copy = await s.call("/api/lifecycle/copy", "con", { method: "POST", body: { environment: "prod", source: "dev", reason: "x" } });
    assert.equal(copy.status, 400);
    const sandbox = await s.call("/api/lifecycle/copy", "con", { method: "POST", body: { environment: "dev", source: "prod", copyType: "FullCopy", reason: "Refresh test data" } });
    assert.equal(sandbox.json.status, "approval-needed", "copies always wait for approval");
    assert.equal(sandbox.json.approval.approvalsNeeded, undefined);
  } finally { s.close(); }
});

it("two approvals: the first leaves it pending, the same person can't give the second, a different person completes it", async () => {
  const store = new OrgStore(new MemoryBackend(), { orgId: "o", clientId: "c", principal: { id: "asker", kind: "staff" } });
  const ctx = (id: string) => ({ orgId: "o", clientId: "c", principal: { id, kind: "staff" as const } });
  const a = await requestApproval(store, ctx("asker"), { environmentId: "prod", kind: "lifecycle.restore", items: [{}], summary: "Restore", approvalsNeeded: 2 });
  await assert.rejects(decideApproval(store, ctx("asker"), a.id, true, undefined, { selfApprove: true }), /2 other people/);
  const one = await decideApproval(store, ctx("first"), a.id, true);
  assert.equal(one.status, "pending");
  await assert.rejects(decideApproval(store, ctx("first"), a.id, true), /already approved/);
  const two = await decideApproval(store, ctx("second"), a.id, true);
  assert.equal(two.status, "approved");
  assert.deepEqual(two.approvals?.map((x) => x.by), ["first", "second"]);
  assert.deepEqual(toBackups([{ backupPointDateTime: "" }]), [], "backups without a time are left out");
});
