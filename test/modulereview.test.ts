/** Fixes from the review of the modules that change client systems. */
import assert from "node:assert/strict";
import { it } from "node:test";
import { ADMINMODE_HANDLERS, ADMINMODE_JOBS, ADMINMODE_MANIFEST, ADMINMODE_RUNNER } from "../modules/dataverse/adminmode/index.js";
import { looksDone } from "../modules/dataverse/forget/index.js";
import { HANDOVER_RUNNER, HANDOVER_UNDO, handoverCollection } from "../modules/dataverse/handover/index.js";
import { LIFECYCLE_HANDLERS, LIFECYCLE_MANIFEST, LIFECYCLE_RUNNER } from "../modules/dataverse/lifecycle/index.js";
import { MAX_ROLES, UNDO_KIND, applyKind } from "../modules/dataverse/roles/index.js";
import { ROLE_ASSIGN_UNDO, SECURITY_RUNNER, assignCollection } from "../modules/dataverse/security/index.js";
import { SETTINGS_UNDO, USERSETTINGS_RUNNER, settingsCollection } from "../modules/dataverse/usersettings/index.js";
import { valueProblem } from "../modules/dataverse/variables/index.js";
import { isExternal, sameGuest } from "../modules/sharepoint/changes.js";
import type { ChangeRunner } from "../platform/changes/runners.js";
import { MemoryBackend, OrgStore } from "../platform/storage/store.js";
import type { TenantContext } from "../platform/tenancy/context.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

const DEV = "11111111-0000-4000-8000-000000000001", PROD = "11111111-0000-4000-8000-000000000002";
const pp = (devSku: string, devMode: string) => ({ value: [
  { name: DEV, properties: { environmentSku: devSku, linkedEnvironmentMetadata: { instanceUrl: "https://acme-dev.crm11.dynamics.com/" }, states: { runtime: { id: devMode } } } },
  { name: PROD, properties: { environmentSku: "Production", linkedEnvironmentMetadata: { instanceUrl: "https://acme.crm11.dynamics.com/" }, states: { runtime: { id: "AdminMode" } } } }
] });

it("keeps how long production has been in administration mode when another environment changes", async () => {
  const ms = fakeMicrosoft([["GET", /scopes\/admin\/environments\?api-version/, 200, pp("Sandbox", "Enabled")], ["PATCH", /environments\/[0-9a-f-]+\?api-version/, 202, {}]]);
  const s = await moduleServer([{ manifest: ADMINMODE_MANIFEST, handlers: ADMINMODE_HANDLERS, jobs: ADMINMODE_JOBS, runners: { "adminmode.": ADMINMODE_RUNNER } }], ms);
  try {
    const since = (await s.call("/api/adminmode/status", "vic")).json.environments.find((e: { id: string }) => e.id === "prod").since;
    await new Promise((r) => setTimeout(r, 5));
    const dev = await s.call("/api/adminmode/status", "con", { method: "POST", body: { environment: "dev", on: true, reason: "Deploying" } });
    assert.equal(dev.json.status, "applied", JSON.stringify(dev.json));
    const again = (await s.call("/api/adminmode/status", "vic")).json.environments.find((e: { id: string }) => e.id === "prod").since;
    assert.equal(again, since);
  } finally { s.close(); }
});

it("refuses a copy into an environment Power Platform calls Production", async () => {
  const ms = fakeMicrosoft([["GET", /scopes\/admin\/environments\?api-version/, 200, pp("Production", "Enabled")]]);
  const s = await moduleServer([{ manifest: LIFECYCLE_MANIFEST, handlers: LIFECYCLE_HANDLERS, runners: { "lifecycle.": LIFECYCLE_RUNNER } }], ms);
  try {
    const r = await s.call("/api/lifecycle/copy", "con", { method: "POST", body: { environment: "dev", source: "prod", reason: "Refresh" } });
    assert.equal(r.status, 400);
    assert.match(JSON.stringify(r.json), /Production environment in Power Platform/);
  } finally { s.close(); }
});

it("checks small rules: dates count as anonymised, values fit their type, role limits, guests match exactly", () => {
  assert.equal(looksDone("1900-01-01T00:00:00Z"), true);
  assert.equal(looksDone("2001-04-02T00:00:00Z"), false);
  assert.equal(valueProblem("Number", "three"), "needs a number");
  assert.equal(valueProblem("Number", "3"), undefined);
  assert.equal(valueProblem("Yes/No", "maybe"), "needs yes or no");
  assert.equal(valueProblem("JSON", "{bad"), "needs valid JSON");
  assert.equal(valueProblem("Text", "anything"), undefined);
  assert.equal(applyKind("high").maxItems, MAX_ROLES);
  assert.equal(UNDO_KIND.maxItems, MAX_ROLES);
  assert.equal(sameGuest({ name: "Sam", email: "sam@partner.example.com" }, { name: "Samantha Example", email: "samantha@example.com" }), false);
  assert.equal(sameGuest({ name: "Sam" }, { name: "Samantha Example" }), false);
  assert.equal(sameGuest({ name: "Guest", email: "g@partner.example.com" }, { login: "i:0#.f|membership|g@partner.example.com" }), true);
  assert.equal(isExternal("i:0#.f|membership|g_partner.example.com#ext#@example.onmicrosoft.com"), true);
  assert.equal(isExternal("i:0#.f|membership|sam@example.com"), false);
});

it("runs an approved undo only once, even if two were approved", async () => {
  const env = { id: "dev", clientId: "acme", name: "DEV", kind: "dataverse", address: "https://acme-dev.crm11.dynamics.com", production: false } as const;
  const ctx: TenantContext = { orgId: "org-a", clientId: "acme", principal: { id: "alex", kind: "staff" } };
  const store = new OrgStore(new MemoryBackend(), ctx);
  const call = { ctx, store, environment: env, systems: async () => ({}) as never, reason: "x" } as unknown as Parameters<ChangeRunner>[0];
  const done = { undoneAt: "2026-12-24T10:00:00Z" };
  await store.putRecord(assignCollection(env), "c1", done);
  await store.putRecord(settingsCollection(env), "c2", done);
  await store.putRecord(handoverCollection(env), "c3", done);
  await assert.rejects(SECURITY_RUNNER(call, ROLE_ASSIGN_UNDO.id, [{ change: "c1" }]), /already undone/);
  await assert.rejects(USERSETTINGS_RUNNER(call, SETTINGS_UNDO.id, [{ change: "c2" }]), /already undone/);
  await assert.rejects(HANDOVER_RUNNER(call, HANDOVER_UNDO.id, [{ handover: "c3" }]), /already undone/);
});
