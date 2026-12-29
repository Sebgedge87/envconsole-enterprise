/** Tenant security: admins and flow owners against MFA registration and Conditional Access. */
import assert from "node:assert/strict";
import { it } from "node:test";
import { ADMINSECURITY_HANDLERS, ADMINSECURITY_MANIFEST, caCoverage, rate, type CaPolicy } from "../modules/tenant/adminsecurity/index.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

const GA = "62e90394-69f5-4237-9190-012177145e10";
const SAM = "aaaaaaaa-0000-4000-8000-000000000001", SVC = "aaaaaaaa-0000-4000-8000-000000000002";
const policies: CaPolicy[] = [
  { displayName: "Admins need MFA", state: "enabled", conditions: { users: { includeRoles: [GA] }, applications: { includeApplications: ["All"] } }, grantControls: { builtInControls: ["mfa"] } },
  { displayName: "Report only", state: "enabledForReportingButNotEnforced", conditions: { users: { includeUsers: ["All"] }, applications: { includeApplications: ["All"] } }, grantControls: { builtInControls: ["mfa"] } }
];

it("works out Conditional Access coverage and the rating", () => {
  assert.deepEqual(caCoverage({ id: SAM, roles: [GA], groups: [] }, policies), { policies: ["Admins need MFA"], allApps: true });
  assert.deepEqual(caCoverage({ id: SVC, roles: [], groups: [] }, policies), { policies: [], allApps: false }, "report-only policies don't count");
  assert.deepEqual(caCoverage({ id: SAM, roles: [GA], groups: [] }, [{ ...policies[0]!, conditions: { ...policies[0]!.conditions, users: { includeRoles: [GA], excludeUsers: [SAM] } } }]).policies, []);
  assert.equal(rate({ mfaRegistered: false, ca: [], caAllApps: false, enabled: true }).level, "red");
  assert.equal(rate({ mfaRegistered: true, ca: [], caAllApps: false, enabled: true }).level, "amber");
  assert.equal(rate({ mfaRegistered: true, ca: ["x"], caAllApps: true, enabled: true }).level, "good");
  assert.equal(rate({ mfaRegistered: null, ca: [], caAllApps: false, enabled: true }).level, "amber", "unknown isn't shown as no MFA");
});

it("checks admins and flow owners, reading only", async () => {
  const ms = fakeMicrosoft([
    // 25 Global Administrators: more than the 20 that $expand=members would give.
    ["GET", /directoryRoles\/cccccccc-0000-4000-8000-000000000001\/members/, 200, { value: [{ id: SAM, displayName: "Sam Example", userPrincipalName: "sam@example.com", accountEnabled: true }, ...Array.from({ length: 24 }, (_, i) => ({ id: `bbbbbbbb-0000-4000-8000-${String(i).padStart(12, "0")}`, displayName: `Admin ${i}`, userPrincipalName: `admin${i}@example.com`, accountEnabled: true }))] }],
    ["GET", /v1\.0\/directoryRoles\?/, 200, { value: [{ id: "cccccccc-0000-4000-8000-000000000001", roleTemplateId: GA }] }],
    ["GET", /conditionalAccess\/policies/, 200, { value: policies }],
    ["GET", /userRegistrationDetails/, 200, { value: [{ id: SAM, isMfaRegistered: true, methodsRegistered: ["microsoftAuthenticatorPush"] }, { id: SVC, isMfaRegistered: false }] }],
    ["GET", /v1\.0\/organization/, 200, { value: [{ id: "tttttttt-0000-4000-8000-000000000001" }] }],
    ["GET", /acme-dev.*workflows\?/, 200, { value: [{ _ownerid_value: "u1" }, { _ownerid_value: "u1" }] }],
    ["GET", /acme-dev.*systemusers\?/, 200, { value: [{ systemuserid: "u1", fullname: "Flow Service", domainname: "svc-flows@example.com", azureactivedirectoryobjectid: SVC }] }],
    ["GET", /tenantIsolationPolicy/, 200, { properties: { isDisabled: false, allowedTenants: [{}] } }]
  ]);
  const s = await moduleServer([{ manifest: ADMINSECURITY_MANIFEST, handlers: ADMINSECURITY_HANDLERS }], ms);
  try {
    const r = await s.call("/api/adminsecurity/report", "vic");
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const by = Object.fromEntries(r.json.accounts.map((a: { upn: string }) => [a.upn, a]));
    assert.equal(by["sam@example.com"].level, "good");
    assert.ok(by["admin23@example.com"], "every member of the role is read, not only the first 20");
    assert.equal(by["svc-flows@example.com"].level, "red");
    assert.equal(by["svc-flows@example.com"].flows, 2);
    assert.equal(by["svc-flows@example.com"].looksLikeService, true);
    assert.deepEqual([r.json.isolation.on, r.json.isolation.allowed], [true, 1]);
    const x = await s.call("/api/adminsecurity/report?format=xlsx", "vic");
    assert.equal(x.bytes.subarray(0, 2).toString(), "PK");
    assert.ok(ms.sent.every((m) => m.method === "GET"));
  } finally { s.close(); }
});
