/**
 * Expiring & broken: trial environments ending and connections that have stopped working, with
 * owners, what stops and where to fix it; reminders given once per step; checking needs permission,
 * is audited and sends nothing but GETs.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { dueReminders, EXPIRING_HANDLERS, EXPIRING_JOBS, EXPIRING_MANIFEST, trials, whatStops, type ExpiringReport } from "../modules/dataverse/expiring/index.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

const PP_DEV = "aaaaaaaa-1111-0000-0000-000000000001";
const PP_PROD = "aaaaaaaa-1111-0000-0000-000000000002";
const PP_TRIAL = "aaaaaaaa-1111-0000-0000-000000000003";
const inDays = (n: number) => new Date(Date.now() + n * 86_400_000 + 3_600_000).toISOString();
const env = (id: string, name: string, sku: string, url?: string, extra: Record<string, unknown> = {}) => ({ name: id, properties: { displayName: name, environmentSku: sku, azureRegion: "uksouth", createdBy: { userPrincipalName: "sam@example.com" }, ...(url ? { linkedEnvironmentMetadata: { instanceUrl: url + "/" } } : {}), ...extra } });
const conn = (name: string, display: string, ok: boolean) => ({ name, properties: { apiId: "/providers/Microsoft.PowerApps/apis/shared_office365", displayName: display, createdBy: { userPrincipalName: "Sam@Example.com" }, statuses: [{ status: ok ? "Connected" : "Error" }] } });
const flow = (name: string, on: boolean, refs: Record<string, unknown>) => ({ workflowid: name, name, statecode: on ? 1 : 0, clientdata: JSON.stringify({ properties: { connectionReferences: refs } }) });

describe("expiring & broken", () => {
  const ms = fakeMicrosoft([
    ["GET", /api\.bap\.microsoft\.com\/.*environments\?/, 200, { value: [
      env(PP_DEV, "Example Dev", "Sandbox", "https://acme-dev.crm11.dynamics.com"),
      env(PP_PROD, "Example Prod", "Production", "https://acme.crm11.dynamics.com"),
      env(PP_TRIAL, "Example Trial", "Trial", "https://acme-trial.crm11.dynamics.com", { expirationTime: inDays(12) })
    ] }],
    ["GET", new RegExp(`api\\.powerapps\\.com/.*environments/${PP_DEV}/connections`), 200, { value: [conn("c-ok", "Outlook (works)", true), conn("c-bad", "Outlook (Sam)", false)] }],
    ["GET", new RegExp(`api\\.powerapps\\.com/.*environments/${PP_PROD}/connections`), 403, { error: { code: "Forbidden" } }],
    ["GET", /acme-dev.*workflows\?/, 200, { value: [
      flow("Send invoices", true, { shared_office365: { connection: { connectionReferenceLogicalName: "ex_outlook" } } }),
      flow("Old reminder", false, { shared_office365: { connectionName: "c-bad" } }),
      flow("Unrelated", true, { shared_sharepoint: { connectionName: "c-other" } })
    ] }],
    ["GET", /acme-dev.*connectionreferences\?/, 200, { value: [{ connectionreferencelogicalname: "ex_outlook", connectionreferencedisplayname: "Example Outlook", connectionid: "c-bad" }] }],
    ["GET", /./, 200, { value: [] }]
  ] as any);
  let s: Awaited<ReturnType<typeof moduleServer>>;
  before(async () => {
    s = await moduleServer([{ manifest: EXPIRING_MANIFEST, handlers: EXPIRING_HANDLERS, jobs: EXPIRING_JOBS }], ms);
  });
  after(() => s.close());
  const nonGet = () => ms.sent.filter((x: { method: string }) => x.method !== "GET");

  it("works out trials and what stops when a connection breaks", () => {
    const now = new Date("2026-12-15T09:00:00Z");
    const t = trials([{ id: "t1", name: "Trial one", type: "Trial", url: "https://acme-dev.crm11.dynamics.com", expiresAt: "2026-12-20T00:00:00Z" }, { id: "p1", name: "Prod", type: "Production" }],
      [{ id: "dev", clientId: "acme", name: "DEV", kind: "dataverse", address: "https://acme-dev.crm11.dynamics.com", production: false }], now);
    assert.equal(t.length, 1);
    assert.equal(t[0]!.status, "soon");
    assert.equal(t[0]!.days, 4);
    assert.equal(t[0]!.environment, "DEV");
    assert.match(t[0]!.stops[0]!, /Everything in DEV/);
    const stops = whatStops({ name: "c1", connector: "", connectorName: "shared_x", displayName: "X", connected: false },
      [{ name: "B flow", on: false, connections: ["c1"], references: [] }, { name: "A flow", on: true, connections: [], references: ["ex_r"] }, { name: "C", on: true, connections: ["c2"], references: [] }],
      [{ logicalName: "ex_r", displayName: "Ref R", connectionId: "c1" }]);
    assert.deepEqual(stops, ["Flow: A flow", "Flow: B flow (off)", "Connection reference: Ref R"]);
  });

  it("gives each reminder once, at 60, 30, 14, 7 and 1 days and once past", () => {
    const now = new Date("2026-12-15T09:00:00Z");
    const r: ExpiringReport = { checkedAt: now.toISOString(), errors: [], items: [
      { key: "trial:a", kind: "Trial environment", name: "A", environment: "DEV", date: "2026-12-21T12:00:00Z", days: 6, status: "soon", stops: [], fix: { label: "x", url: "https://example.com" } },
      { key: "trial:b", kind: "Trial environment", name: "B", environment: "DEV", date: "2027-06-01T00:00:00Z", days: 168, status: "later", stops: [], fix: { label: "x", url: "https://example.com" } },
      { key: "conn:c", kind: "Connection", name: "C", environment: "DEV", status: "broken", stops: ["Flow: F"], fix: { label: "x", url: "https://example.com" } }
    ] };
    const first = dueReminders(r, new Set(), now);
    assert.deepEqual(first.map((x) => x.id), ["trial:a|7", "conn:c|broken"]);
    assert.equal(first[0]!.severity, "critical");
    assert.match(first[0]!.title, /ends in 6 days/);
    assert.match(first[1]!.detail, /Stops: Flow: F/);
    assert.equal(first[1]!.fix.url, "https://example.com");
    assert.equal(first[0]!.title, "Trial environment A (DEV) ends in 6 days");
    assert.deepEqual(dueReminders(r, new Set(first.map((x) => x.id)), now), []);
  });

  it("checks with GET only, keeps the result with an audit entry, and needs permission", async () => {
    assert.equal((await s.call("/api/expiring/report", "vic")).json.report, null);
    assert.equal((await s.call("/api/expiring/report", "vic")).json.canCheck, false);
    assert.equal((await s.call("/api/expiring/workbook", "vic")).status, 404);
    assert.equal((await s.call("/api/expiring/check", "vic", { method: "POST", body: {} })).status, 403);
    const r = await s.call("/api/expiring/check", "con", { method: "POST", body: {} });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const items = r.json.report.items;
    assert.deepEqual(items.map((i: { kind: string; name: string }) => `${i.kind}: ${i.name}`), ["Connection: Outlook (Sam)", "Trial environment: Example Trial"]);
    const broken = items[0];
    assert.equal(broken.environment, "DEV");
    assert.equal(broken.owner, "sam@example.com");
    assert.deepEqual(broken.stops, ["Flow: Send invoices", "Flow: Old reminder (off)", "Connection reference: Example Outlook"]);
    assert.match(broken.fix.url, new RegExp(`make\\.powerapps\\.com/environments/${PP_DEV}/connections`));
    assert.equal(items[1].days, 12);
    assert.match(r.json.report.errors[0].source, /Connections in PROD/);
    assert.deepEqual(r.json.reminders.map((x: { id: string }) => x.id).sort(), [`conn:${PP_DEV}:c-bad|broken`, `trial:${PP_TRIAL}|14`]);
    // A second check gives no new reminders.
    const again = await s.call("/api/expiring/check", "con", { method: "POST", body: {} });
    assert.equal(again.json.reminders.length, 2);
    const kept = await s.call("/api/expiring/report", "con");
    assert.equal(kept.json.report.items.length, 2);
    assert.equal(kept.json.canCheck, true);
    const audit = await s.call(`/api/admin/audit?month=${new Date().toISOString().slice(0, 7).replace("-", "")}`, "alex");
    assert.equal(audit.json.filter((e: { what: string }) => e.what === "expiring.check").length, 2);
    const x = await s.call("/api/expiring/workbook", "vic");
    assert.equal(x.bytes.subarray(0, 2).toString(), "PK");
    assert.equal(nonGet().length, 0);
  });
});
