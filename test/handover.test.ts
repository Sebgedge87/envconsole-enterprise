/**
 * Connection handover: the plan reads with GET only; handing over goes through the change route
 * (reason, approval in production, audit), keeps what each step was before, and can be undone.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { HANDOVER_HANDLERS, HANDOVER_MANIFEST, HANDOVER_RUNNER, buildPlan, itemsFor, swapConnections, toConnection } from "../modules/dataverse/handover/index.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

const SAM = "aaaaaaaa-0000-0000-0000-000000000001";
const SVC = "aaaaaaaa-0000-0000-0000-000000000002";
const REF = "bbbbbbbb-0000-0000-0000-000000000001";
const SOL_FLOW = "cccccccc-0000-0000-0000-000000000001";
const LOOSE_FLOW = "cccccccc-0000-0000-0000-000000000002";
const O365 = "/providers/Microsoft.PowerApps/apis/shared_office365";
const SQL = "/providers/Microsoft.PowerApps/apis/shared_sql";
const conn = (name: string, api: string, by: string, created = "2026-01-01T00:00:00Z") => ({ name, properties: { apiId: api, displayName: name, createdBy: { userPrincipalName: by }, createdTime: created, statuses: [{ status: "Connected" }] } });
const looseDef = JSON.stringify({ properties: { connectionReferences: { shared_office365: { connectionName: "sam-o365", api: { name: "shared_office365" } }, shared_sql: { connectionName: "sam-sql" } } } });
const solDef = JSON.stringify({ properties: { connectionReferences: { shared_office365: { connection: { connectionReferenceLogicalName: "ex_Office365" } } } } });

describe("connection handover", () => {
  const ms = fakeMicrosoft([
    ["GET", /systemusers\?.*sam/, 200, { value: [{ systemuserid: SAM, fullname: "Sam Example", domainname: "sam@example.com" }] }],
    ["GET", /systemusers\?.*flows/, 200, { value: [{ systemuserid: SVC, fullname: "Flow Service", domainname: "flows@example.com" }] }],
    ["GET", /RetrieveCurrentOrganization/, 200, { Detail: { EnvironmentId: "env-1" } }],
    ["GET", /api\.powerapps\.com\/.*\/environments\/env-1\/connections\?/, 200, { value: [conn("sam-o365", O365, "sam@example.com"), conn("sam-sql", SQL, "sam@example.com"), conn("svc-o365", O365, "flows@example.com")] }],
    ["GET", /connectionreferences\(/, 200, { connectionid: "sam-o365" }],
    ["GET", /connectionreferences\?/, 200, { value: [{ connectionreferenceid: REF, connectionreferencelogicalname: "ex_Office365", connectionreferencedisplayname: "Office 365", connectorid: O365, connectionid: "sam-o365" }] }],
    ["GET", new RegExp(`workflows\\(${LOOSE_FLOW}\\)`), 200, { name: "Loose flow", statecode: 1, clientdata: looseDef, _ownerid_value: SAM }],
    ["GET", new RegExp(`workflows\\(${SOL_FLOW}\\)`), 200, { name: "Solution flow", statecode: 1, clientdata: solDef, _ownerid_value: SAM }],
    ["GET", /workflows\?/, 200, { value: [{ workflowid: SOL_FLOW, name: "Solution flow", statecode: 1, clientdata: solDef, _ownerid_value: SAM }, { workflowid: LOOSE_FLOW, name: "Loose flow", statecode: 1, clientdata: looseDef, _ownerid_value: SAM }] }],
    ["PATCH", /./, 204, undefined]
  ] as any);
  let s: Awaited<ReturnType<typeof moduleServer>>;
  const body = { environment: "dev", from: "sam@example.com", to: "flows@example.com" };
  before(async () => {
    s = await moduleServer([{ manifest: HANDOVER_MANIFEST, handlers: HANDOVER_HANDLERS, runners: { "handover.": HANDOVER_RUNNER } }], ms);
  });
  after(() => s.close());
  const writes = () => ms.sent.filter((x) => x.method !== "GET");

  it("swaps only the named connections in a definition", () => {
    const out = JSON.parse(swapConnections(looseDef, new Map([["sam-o365", "svc-o365"]])));
    assert.equal(out.properties.connectionReferences.shared_office365.connectionName, "svc-o365");
    assert.equal(out.properties.connectionReferences.shared_sql.connectionName, "sam-sql");
  });

  it("plans with GET only: references, flows outside solutions and skipped connectors", async () => {
    const r = await s.call("/api/handover/plan", "vic", { method: "POST", body });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual(r.json.connectors.map((c: { connectorName: string; to?: { name: string } }) => `${c.connectorName}:${c.to?.name ?? "-"}`), ["shared_office365:svc-o365", "shared_sql:-"]);
    assert.deepEqual(r.json.missing, ["shared_sql"]);
    assert.equal(r.json.references[0].to, "svc-o365");
    assert.deepEqual(r.json.references[0].flows.map((f: { name: string }) => f.name), ["Solution flow"]);
    assert.equal(r.json.flows[0].name, "Loose flow");
    assert.equal(JSON.stringify(r.json).includes("aadId"), false);
    assert.equal(writes().length, 0);
  });

  it("needs a reason, and a viewer can't hand over", async () => {
    assert.equal((await s.call("/api/handover/apply", "con", { method: "POST", body })).status, 400);
    assert.equal((await s.call("/api/handover/apply", "vic", { method: "POST", body: { ...body, reason: "Sam is leaving" } })).status, 403);
    assert.equal(writes().length, 0);
  });

  it("needs approval in production", async () => {
    const r = await s.call("/api/handover/apply", "con", { method: "POST", body: { ...body, environment: "prod", reason: "Sam is leaving" } });
    assert.equal(r.json.status, "approval-needed", JSON.stringify(r.json));
    assert.equal(writes().length, 0);
  });

  it("hands over in dev through the change route, then undoes it", async () => {
    const r = await s.call("/api/handover/apply", "con", { method: "POST", body: { ...body, reason: "Sam is leaving" } });
    assert.equal(r.json.status, "applied", JSON.stringify(r.json));
    assert.ok(r.json.results.every((x: { ok: boolean }) => x.ok), JSON.stringify(r.json.results));
    assert.deepEqual(r.json.skipped, ["shared_sql"]);
    const w = writes();
    assert.deepEqual(w[0], { method: "PATCH", url: `https://acme-dev.crm11.dynamics.com/api/data/v9.2/connectionreferences(${REF})`, body: { connectionid: "svc-o365" } });
    const loose = w.filter((x) => x.url.includes(LOOSE_FLOW)).map((x) => x.body as Record<string, unknown>);
    assert.deepEqual(loose[0], { statecode: 0, statuscode: 1 });
    const def = JSON.parse(String(loose[1]!.clientdata));
    assert.equal(def.properties.connectionReferences.shared_office365.connectionName, "svc-o365");
    assert.equal(def.properties.connectionReferences.shared_sql.connectionName, "sam-sql");
    assert.deepEqual(loose[2], { statecode: 1, statuscode: 2 });
    // The solution flow is turned off and on again to pick up the new connection.
    assert.deepEqual(w.filter((x) => x.url.includes(SOL_FLOW)).map((x) => (x.body as { statecode: number }).statecode), [0, 1]);

    const list = await s.call("/api/handover/list?environment=dev", "vic");
    assert.equal(list.json.handovers.length, 1);
    const h = list.json.handovers[0];
    assert.deepEqual([h.references, h.flows, h.failed, h.actor !== undefined], [1, 2, 0, true]);
    const audit = await s.call(`/api/admin/audit?month=${new Date().toISOString().slice(0, 7).replace("-", "")}`, "alex");
    assert.equal(audit.json.filter((e: { what: string; result: string; detail?: { item?: string } }) => e.what === "change.handover.apply" && e.result === "ok" && e.detail?.item).length, 3);

    const record = await s.call(`/api/handover/record?environment=dev&id=${h.id}`, "vic");
    assert.equal(record.status, 200);
    assert.equal(record.bytes.subarray(0, 2).toString(), "PK");

    const before = writes().length;
    assert.equal((await s.call("/api/handover/undo", "con", { method: "POST", body: { environment: "dev", id: h.id } })).status, 400);
    const u = await s.call("/api/handover/undo", "con", { method: "POST", body: { environment: "dev", id: h.id, reason: "Wrong account" } });
    assert.equal(u.json.status, "applied", JSON.stringify(u.json));
    const back = writes().slice(before);
    assert.deepEqual(back[0]!.body, { connectionid: "sam-o365" });
    const looseBack = back.filter((x) => x.url.includes(LOOSE_FLOW)).map((x) => x.body as Record<string, unknown>);
    assert.equal(looseBack[1]!.clientdata, looseDef);
    assert.ok((await s.call("/api/handover/list?environment=dev", "vic")).json.handovers[0].undoneAt);
    assert.equal((await s.call("/api/handover/undo", "con", { method: "POST", body: { environment: "dev", id: h.id, reason: "Again" } })).status, 400);
  });

  it("plans owner changes and picks the newest working connection", () => {
    const env = { id: "dev", clientId: "acme", name: "DEV", kind: "dataverse", address: "https://x.example.com", production: false } as const;
    const from = { id: SAM, name: "Sam", login: "sam@example.com" };
    const to = { id: SVC, name: "Svc", login: "flows@example.com" };
    const conns = [conn("sam-o365", O365, "sam@example.com"), conn("svc-old", O365, "flows@example.com", "2025-01-01T00:00:00Z"), conn("svc-new", O365, "flows@example.com", "2026-06-01T00:00:00Z")].map(toConnection);
    const plan = buildPlan(env as any, from, to, conns, [], [], {});
    assert.equal(plan.connectors[0]!.to?.name, "svc-new");
    assert.equal(buildPlan(env as any, from, to, conns, [], [], { [O365]: "svc-old" }).connectors[0]!.to?.name, "svc-old");
    const items = itemsFor({ ...plan, referenceFlows: [{ id: SOL_FLOW, name: "Solution flow", on: false }], owned: [{ id: SOL_FLOW, name: "Solution flow", on: false }] }, "h1", { restart: true, owner: true });
    // Someone else's flow that uses a moved reference keeps its owner.
    assert.deepEqual(itemsFor({ ...plan, referenceFlows: [{ id: SOL_FLOW, name: "Alex's flow", on: false }], owned: [] }, "h1", { restart: true, owner: true }), []);
    assert.deepEqual(items, [{ type: "flow", handover: "h1", from: "sam@example.com", to: "flows@example.com", id: SOL_FLOW, name: "Solution flow", swaps: [], restart: false, ownerId: SVC }]);
  });
});

describe("connection handover to a service principal", () => {
  const APP_ID = "dddddddd-0000-0000-0000-0000000000a1";
  const APP_USER = "aaaaaaaa-0000-0000-0000-0000000000a1";
  const OWNED = "cccccccc-0000-0000-0000-0000000000a1";
  const ownedDef = JSON.stringify({ properties: { connectionReferences: { shared_sql: { connectionName: "someone-else-sql" } } } });
  const appUser = { systemuserid: APP_USER, fullname: "Flow App", domainname: "flowapp@example.invalid", applicationid: APP_ID, azureactivedirectoryobjectid: "eeeeeeee-0000-0000-0000-0000000000a1" };
  const ms = fakeMicrosoft([
    ["GET", /systemusers\?.*domainname eq 'sam/, 200, { value: [{ systemuserid: SAM, fullname: "Sam Example", domainname: "sam@example.com" }] }],
    ["GET", new RegExp(`systemusers\\?.*applicationid eq ${APP_ID}`), 200, { value: [appUser] }],
    ["GET", /systemusers\?.*fullname eq 'Flow%20App'|systemusers\?.*fullname eq 'Flow App'/, 200, { value: [appUser] }],
    ["GET", /systemusers\?.*fullname eq 'Twin/, 200, { value: [appUser, { ...appUser, systemuserid: SVC }] }],
    ["GET", /systemusers\?/, 200, { value: [] }],
    ["GET", /RetrieveCurrentOrganization/, 200, { Detail: { EnvironmentId: "env-1" } }],
    ["GET", /api\.powerapps\.com\/.*\/environments\/env-1\/connections\?/, 200, { value: [conn("sam-sql", SQL, "sam@example.com")] }],
    ["GET", /connectionreferences\?/, 200, { value: [] }],
    ["GET", new RegExp(`workflows\\(${OWNED}\\)`), 200, { name: "Owned flow", statecode: 1, clientdata: ownedDef, _ownerid_value: SAM }],
    ["GET", /workflows\?/, 200, { value: [{ workflowid: OWNED, name: "Owned flow", statecode: 1, clientdata: ownedDef, _ownerid_value: SAM }] }],
    ["PATCH", /./, 204, undefined]
  ] as any);
  let s: Awaited<ReturnType<typeof moduleServer>>;
  before(async () => { s = await moduleServer([{ manifest: HANDOVER_MANIFEST, handlers: HANDOVER_HANDLERS, runners: { "handover.": HANDOVER_RUNNER } }], ms); });
  after(() => s.close());

  it("finds an application user by app id or by name, and refuses an ambiguous name", async () => {
    for (const to of [APP_ID, APP_ID.toUpperCase(), "Flow App"]) {
      const r = await s.call("/api/handover/plan", "vic", { method: "POST", body: { environment: "dev", from: "sam@example.com", to } });
      assert.equal(r.status, 200, JSON.stringify(r.json));
      assert.deepEqual(r.json.to, { id: APP_USER, name: "Flow App", login: APP_ID, app: true });
      assert.deepEqual(r.json.missing, ["shared_sql"]);
      assert.deepEqual(r.json.owned.map((f: { name: string }) => f.name), ["Owned flow"]);
    }
    assert.ok(ms.sent.some((x) => x.url.includes(`applicationid eq ${APP_ID}`)));
    const twin = await s.call("/api/handover/plan", "vic", { method: "POST", body: { environment: "dev", from: "sam@example.com", to: "Twin" } });
    assert.equal(twin.status, 400);
    assert.match(twin.json.error, /app \(client\) id/);
  });

  it("makes the app the owner of every flow the person owns, with no connection changes", async () => {
    const none = await s.call("/api/handover/apply", "con", { method: "POST", body: { environment: "dev", from: "sam@example.com", to: APP_ID, reason: "Sam is leaving" } });
    assert.equal(none.json.status, "nothing-to-change", JSON.stringify(none.json));
    const r = await s.call("/api/handover/apply", "con", { method: "POST", body: { environment: "dev", from: "sam@example.com", to: APP_ID, owner: true, reason: "Sam is leaving" } });
    assert.equal(r.json.status, "applied", JSON.stringify(r.json));
    const w = ms.sent.filter((x) => x.method === "PATCH");
    assert.deepEqual(w.map((x) => x.body), [{ "ownerid@odata.bind": `/systemusers(${APP_USER})` }]);
    assert.ok(w[0]!.url.endsWith(`workflows(${OWNED})`));
  });
});
