import { test } from "node:test";
import assert from "node:assert/strict";
import { appCredentials, collectExpiring, expiryAlerts, firingAlerts, keyVaultItems, loadExpiring, reminderStep, trialItems, type ExpiringReport } from "../src/core/expiring.js";
import { runMonitoringCycle } from "../src/core/monitoring.js";
import { requiredRole } from "../src/core/consoleroles.js";
import type { TenantEnvironment } from "../src/core/governance.js";
import type { Store } from "../src/core/store.js";
import { DEV, PROD } from "./helpers.js";

/** Tests for expiring items: app credentials, Key Vault, trials, Azure alerts, reminders and the daily check. */

const NOW = new Date("2026-12-10T12:00:00Z");
const inDays = (n: number) => new Date(NOW.getTime() + n * 86_400_000 + 3600_000).toISOString();

function memoryStore(): Store {
  const state = new Map<string, string>();
  return { getState: async (k: string) => state.get(k), putState: async (k: string, v: string) => { state.set(k, v); }, listRecords: async () => [], getRecord: async () => undefined } as unknown as Store;
}

test("app registration secrets and certificates, across pages, with the environments that use them", async () => {
  const paths: string[] = [];
  const graph = (async (path: string) => {
    paths.push(path);
    if (!path.includes("skiptoken")) return {
      value: [{ id: "1", appId: "AAAA-1", displayName: "Example integration", passwordCredentials: [{ keyId: "k1", displayName: "Prod secret", endDateTime: inDays(7) }], keyCredentials: [] }],
      "@odata.nextLink": "https://graph.microsoft.com/v1.0/applications?$skiptoken=x"
    };
    return { value: [{ id: "2", appId: "bbbb-2", displayName: "Old app", passwordCredentials: [{ keyId: "k2", endDateTime: inDays(-3) }], keyCredentials: [{ keyId: "c1", displayName: "Cert", endDateTime: inDays(200) }] }] };
  }) as never;
  const items = await appCredentials(graph, NOW, new Map([["aaaa-1", ["Production"]]]));
  assert.equal(paths[1], "/v1.0/applications?$skiptoken=x", "next page read without the host");
  assert.deepEqual(items.map((i) => [i.kind, i.owner, i.days, i.status]), [["App secret", "Example integration", 7, "soon"], ["App secret", "Old app", -3, "expired"], ["App certificate", "Old app", 200, "later"]]);
  assert.deepEqual(items[0]!.usedBy, ["Production"]);
  assert.match(items[0]!.fix.url, /^https:\/\/portal\.azure\.com\/.*Credentials\/appId\/AAAA-1$/);
});

test("Key Vault dates and Azure alerts firing are read with GET only", async () => {
  const methods = new Set<string>();
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    methods.add(init?.method ?? "GET");
    const body = (value: unknown) => new Response(JSON.stringify({ value }), { status: 200 });
    if (url.includes("/subscriptions?")) return body([{ subscriptionId: "sub1" }]);
    if (url.includes("Microsoft.KeyVault/vaults")) return body([{ id: "/subscriptions/sub1/resourceGroups/rg/providers/Microsoft.KeyVault/vaults/kv-example", name: "kv-example", properties: { vaultUri: "https://kv-example.vault.azure.net/" } }]);
    if (url.includes("/secrets?")) return body([{ id: "https://kv-example.vault.azure.net/secrets/api-key", attributes: { enabled: true, exp: Math.floor(Date.parse(inDays(20)) / 1000) } }, { id: "https://kv-example.vault.azure.net/secrets/off", attributes: { enabled: false } }]);
    if (url.includes("/certificates?")) return body([{ id: "https://kv-example.vault.azure.net/certificates/site", attributes: { enabled: true } }]);
    if (url.includes("AlertsManagement")) return body([{ id: "/subscriptions/sub1/providers/Microsoft.AlertsManagement/alerts/a1", name: "High CPU", properties: { essentials: { severity: "Sev2", alertState: "New", targetResource: "/subscriptions/sub1/resourceGroups/rg/providers/Microsoft.Web/sites/example", targetResourceName: "example", startDateTime: inDays(-1) } } }]);
    return new Response("{}", { status: 404 });
  }) as never;
  const deps = { fetchImpl, token: async () => "t" };
  const kv = await keyVaultItems(deps, NOW);
  assert.deepEqual(kv.items.map((i) => [i.kind, i.name, i.status, i.days]), [["Key Vault secret", "api-key", "soon", 20], ["Key Vault certificate", "site", "never", undefined]]);
  const alerts = await firingAlerts(deps);
  assert.equal(alerts.items[0]!.status, "firing");
  assert.match(alerts.items[0]!.fix.url, /resource\/subscriptions\/sub1\/.*sites\/example$/);
  assert.deepEqual([...methods], ["GET"]);
});

test("trials end on their date, and a source that fails is listed", async () => {
  const t = trialItems([{ id: "e1", name: "Try it", type: "Trial", expiresAt: inDays(5) } as TenantEnvironment, { id: "e2", name: "Prod", type: "Production" } as TenantEnvironment], NOW);
  assert.deepEqual(t.map((i) => [i.name, i.days, i.status]), [["Try it", 5, "soon"]]);
  const r = await collectExpiring({ graph: (async () => { throw new Error("Forbidden: Application.Read.All needed"); }) as never }, NOW);
  assert.deepEqual(r.errors, [{ source: "App registrations (Microsoft Graph)", error: "Forbidden: Application.Read.All needed" }]);
});

test("reminders at 60, 30, 14, 7 and 1 days and once past, each its own alert", () => {
  assert.deepEqual([90, 60, 45, 30, 20, 14, 8, 7, 2, 1, 0, -1].map(reminderStep), [undefined, 60, 60, 30, 30, 14, 14, 7, 7, 1, 1, 0]);
  const report: ExpiringReport = { checkedAt: NOW.toISOString(), errors: [], items: [
    { key: "app:a:k1", kind: "App secret", name: "Prod secret", owner: "Example integration", date: inDays(7), days: 7, status: "soon", usedBy: [PROD.label ?? PROD.name], fix: { label: "Certificates & secrets", url: "https://portal.azure.com/x" } },
    { key: "kv:v:s", kind: "Key Vault secret", name: "api-key", owner: "kv-example", date: inDays(45), days: 45, status: "later", usedBy: [], fix: { label: "Key Vault secrets", url: "https://portal.azure.com/y" } },
    { key: "kv:v:n", kind: "Key Vault secret", name: "forever", owner: "kv-example", status: "never", usedBy: [], fix: { label: "Key Vault secrets", url: "https://portal.azure.com/y" } }
  ] };
  const prod = expiryAlerts(report, PROD, false, NOW);
  assert.deepEqual(prod.map((a) => [a.id, a.severity]), [[`${PROD.name}|expiry|app:a:k1|7`, "critical"]]);
  assert.match(prod[0]!.title, /expires in 7 days/);
  assert.match(prod[0]!.detail!, /Fix: Certificates & secrets, https:\/\/portal\.azure\.com\/x/);
  // Items no environment claims go to the first environment only.
  assert.deepEqual(expiryAlerts(report, DEV, true, NOW).map((a) => [a.id, a.severity]), [[`${DEV.name}|expiry|kv:v:s|60`, "warning"]]);
  assert.deepEqual(expiryAlerts(report, DEV, false, NOW), []);
  // A week later the secret is at the next step: a new alert id.
  assert.equal(expiryAlerts(report, PROD, false, new Date(NOW.getTime() + 6 * 86_400_000))[0]!.id, `${PROD.name}|expiry|app:a:k1|1`);
});

test("the scheduled run checks once a day and keeps it; checking from the page is open to viewers", async () => {
  const store = memoryStore();
  let calls = 0;
  const collect = async () => { calls++; return { checkedAt: NOW.toISOString(), items: [], errors: [] }; };
  await runMonitoringCycle({ readOnly: true } as never, store, [], { expiring: { collect }, now: NOW });
  await runMonitoringCycle({ readOnly: true } as never, store, [], { expiring: { collect }, now: new Date(NOW.getTime() + 3600_000) });
  assert.equal(calls, 1);
  assert.ok(await loadExpiring(store));
  assert.equal(requiredRole("POST", "/api/expiring/run"), "viewer");
});
