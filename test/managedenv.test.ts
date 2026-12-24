/** Managed Environments: settings from the admin list and the IP firewall, rated against good practice. */
import assert from "node:assert/strict";
import { it } from "node:test";
import { MANAGEDENV_HANDLERS, MANAGEDENV_MANIFEST, checksFor, firewallOf } from "../modules/dataverse/managedenv/index.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

const list = { value: [
  { name: "11111111-0000-4000-8000-000000000001", properties: { environmentSku: "Sandbox", linkedEnvironmentMetadata: { instanceUrl: "https://acme-dev.crm11.dynamics.com/" }, governanceConfiguration: { protectionLevel: "Basic" } } },
  { name: "11111111-0000-4000-8000-000000000002", properties: { environmentSku: "Production", linkedEnvironmentMetadata: { instanceUrl: "https://acme.crm11.dynamics.com/" }, governanceConfiguration: { protectionLevel: "Standard", settings: { extendedSettings: { limitSharingMode: "noLimit", maxLimitUserSharing: "-1", solutionCheckerMode: "block", excludeEnvironmentFromAnalysis: "false" } } } } }
] };
const xml = "<OrgSettings><EnableIpBasedFirewallRule>true</EnableIpBasedFirewallRule><EnableIpBasedFirewallRuleInAuditMode>true</EnableIpBasedFirewallRuleInAuditMode><AllowedIpRangeForFirewall>10.0.0.0/8,192.0.2.0/24</AllowedIpRangeForFirewall></OrgSettings>";

it("rates each environment's settings, reading only", async () => {
  const ms = fakeMicrosoft([
    ["GET", /scopes\/admin\/environments\?api-version/, 200, list],
    ["GET", /acme\.crm11.*organizations\?\$select=orgdborgsettings/, 200, { value: [{ orgdborgsettings: xml }] }]
  ]);
  const s = await moduleServer([{ manifest: MANAGEDENV_MANIFEST, handlers: MANAGEDENV_HANDLERS }], ms);
  try {
    const r = await s.call("/api/managedenv/settings", "vic");
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const by = Object.fromEntries(r.json.environments.map((e: { id: string }) => [e.id, e]));
    assert.equal(by.dev.managed, false);
    assert.deepEqual(by.dev.checks.map((c: { level: string }) => c.level), ["grey"], "a sandbox that isn't managed is information only");
    const prod = Object.fromEntries(by.prod.checks.map((c: { setting: string; value: string; level: string }) => [c.setting, [c.value, c.level]]));
    assert.deepEqual(prod["Sharing limits"], ["No limit", "amber"]);
    assert.deepEqual(prod["Solution checker"], ["Block", "good"]);
    assert.deepEqual(prod["Usage insights"], ["On", "good"]);
    assert.deepEqual(prod["IP firewall"], ["Audit only (2 ranges)", "amber"]);
    assert.ok(!ms.sent.some((m) => m.url.includes("acme-dev") && m.url.includes("organizations")), "the firewall is only read for managed environments");
    const x = await s.call("/api/managedenv/settings?format=xlsx", "vic");
    assert.equal(x.bytes.subarray(0, 2).toString(), "PK");
    assert.ok(ms.sent.every((m) => m.method === "GET"));
  } finally { s.close(); }
});

it("reads the firewall settings and flags unmanaged production", () => {
  assert.deepEqual(firewallOf(xml), { on: true, audit: true, ranges: "10.0.0.0/8,192.0.2.0/24" });
  assert.equal(firewallOf(""), null);
  assert.deepEqual(checksFor({}, false, true, undefined).map((c) => c.level), ["amber"]);
  assert.equal(checksFor({ solutionCheckerMode: "warn" }, true, true, null).find((c) => c.setting === "Solution checker")!.level, "grey");
});
