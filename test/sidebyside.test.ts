/**
 * Carry-over step 2: every environment side by side, batches that always wait for approval, and
 * changes carried out once approved. The stand-in Microsoft keeps each flow's state per environment,
 * so turning off and back on can be followed end to end.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { COMPONENTS_HANDLERS, COMPONENTS_MANIFEST, COMPONENTS_RUNNER, recentFailures } from "../modules/dataverse/components/index.js";
import { VARIABLES_HANDLERS, VARIABLES_MANIFEST, VARIABLES_RUNNER, flowEntries, usedBy } from "../modules/dataverse/variables/index.js";
import type { FetchLike, Reader } from "../platform/connect/contract.js";
import { Directory } from "../platform/directory/directory.js";
import { OrgStore } from "../platform/storage/store.js";
import { systemContext } from "../platform/tenancy/context.js";
import { moduleServer, type Sent } from "./modulekit.js";

const F1 = "bbbbbbbb-0000-0000-0000-000000000001";
const F2 = "bbbbbbbb-0000-0000-0000-000000000002";
const F3 = "bbbbbbbb-0000-0000-0000-000000000003";
const OURS = "cccccccc-0000-0000-0000-000000000001";
const DEF = "11111111-aaaa-0000-0000-000000000001";
const VAL = "11111111-bbbb-0000-0000-000000000001";

/** A stand-in Microsoft with state: flows per environment host, turned on and off by PATCH. */
function statefulMicrosoft() {
  const sent: Sent[] = [];
  const hosts = ["acme-dev", "acme", "acme-uat"];
  const state = new Map<string, boolean>();
  for (const h of hosts) for (const id of [F1, F2, F3]) state.set(`${h}:${id}`, id !== F3);
  const flows = (h: string) => [
    { workflowid: F1, name: "Notify the account owner", statecode: state.get(`${h}:${F1}`) ? 1 : 0, primaryentity: "account", solutionid: OURS, owninguser: { fullname: "Sam Example", isdisabled: true }, modifiedby: { fullname: "Alex Example" }, modifiedon: "2026-12-01T10:00:00Z", clientdata: JSON.stringify({ properties: { connectionReferences: { shared_office365: { connection: { connectionReferenceLogicalName: "ex_SharedOffice365" } } }, definition: { actions: { a: { inputs: "@parameters('ex_ApiUrl (ex_ApiUrl)')" } } } } }) },
    { workflowid: F2, name: "Daily summary", statecode: state.get(`${h}:${F2}`) ? 1 : 0, primaryentity: "none", solutionid: OURS, owningteam: { name: "Sales team" }, clientdata: "{}" },
    { workflowid: F3, name: "Old import", statecode: state.get(`${h}:${F3}`) ? 1 : 0, primaryentity: "none", solutionid: OURS, clientdata: "{}" }
  ];
  const json = (status: number, body?: unknown) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const f = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    const method = (init?.method ?? "GET").toUpperCase();
    sent.push({ method, url: u, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
    const host = /https:\/\/([a-z-]+)\.crm11/.exec(u)?.[1] ?? "";
    if (host === "acme-uat") return json(500, { error: { message: "The environment is being updated." } });
    if (method === "PATCH" && /workflows\(/.test(u)) {
      const id = /workflows\(([0-9a-f-]+)\)/.exec(u)![1]!;
      if (id === F2 && host === "acme" && failNext.on) return json(500, { error: { message: "Its connection is broken." } });
      state.set(`${host}:${id}`, JSON.parse(String(init!.body)).statecode === 1);
      return json(204);
    }
    if (method === "GET" && /solutions\?/.test(u)) return json(200, { value: [{ solutionid: OURS, friendlyname: "Example Sales", uniquename: "ExampleSales", publisherid: { uniquename: "example", customizationprefix: "ex" } }] });
    if (method === "GET" && /workflows\?.*category eq 5/.test(u)) return json(200, { value: flows(host) });
    if (method === "GET" && /workflows\?/.test(u)) return json(200, { value: [] });
    if (method === "GET" && /sdkmessageprocessingsteps\?/.test(u)) return json(200, { value: [] });
    if (method === "GET" && /flowruns\?/.test(u)) return host === "acme" ? json(403, { error: { message: "No access to flow runs." } }) : json(200, { value: [{ _workflow_value: F1, starttime: new Date().toISOString() }, { _workflow_value: F1, starttime: new Date(Date.now() - 172800000).toISOString() }] });
    if (method === "GET" && /environmentvariabledefinitions\?/.test(u)) return json(200, { value: [{ environmentvariabledefinitionid: DEF, schemaname: "ex_ApiUrl", type: 100000000, defaultvalue: "https://api.example.com", environmentvariabledefinition_environmentvariablevalue: host === "acme-dev" ? [{ environmentvariablevalueid: VAL, value: "https://dev.example.com" }] : [] }] });
    if (method === "GET" && /connectionreferences\?/.test(u)) return json(200, { value: [{ connectionreferenceid: "r1", connectionreferencelogicalname: "ex_SharedOffice365", connectorid: "/providers/Microsoft.PowerApps/apis/shared_office365", connectionid: host === "acme-dev" ? "c1" : null, owninguser: { fullname: "Sam Example", isdisabled: false } }] });
    if (/environmentvariablevalues/.test(u)) return json(204);
    return json(404, { error: { message: "not here" } });
  }) as FetchLike & typeof fetch;
  const failNext = { on: false };
  return { fetch: f, sent, state, failNext };
}

const writes = (sent: Sent[]) => sent.filter((x) => x.method !== "GET");

describe("flows and plug-ins, every environment side by side", () => {
  const ms = statefulMicrosoft();
  let s: Awaited<ReturnType<typeof moduleServer>>;
  before(async () => {
    s = await moduleServer([{ manifest: COMPONENTS_MANIFEST, handlers: COMPONENTS_HANDLERS, runners: { "components.": COMPONENTS_RUNNER } }], ms);
    const sys = systemContext("org-a", undefined, "test");
    await new Directory(new OrgStore(s.backend, sys), sys).addEnvironment({ id: "uat", clientId: "acme", name: "UAT", kind: "dataverse", address: "https://acme-uat.crm11.dynamics.com", production: false });
  });
  after(() => s.close());

  it("reads every environment; one that fails shows its error and the others still show", async () => {
    const r = await s.call("/api/components/all?kind=flow", "vic");
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual(r.json.environments.map((e: { name: string }) => e.name), ["DEV", "PROD", "UAT"]);
    assert.equal(r.json.results.dev.length, 3);
    assert.equal(r.json.results.prod.length, 3);
    assert.match(r.json.errors.uat, /isn't answering/);
    assert.equal(r.json.results.uat, undefined);
  });

  it("shows the owner and whether their account is off, who changed it last, and failures in 7 days", async () => {
    const r = await s.call("/api/components/all?kind=flow", "vic");
    const f1 = r.json.results.dev.find((i: { id: string }) => i.id === F1);
    assert.deepEqual([f1.owner, f1.ownerDisabled, f1.modifiedBy, f1.failures7d], ["Sam Example", true, "Alex Example", 2]);
    assert.equal(r.json.results.dev.find((i: { id: string }) => i.id === F2).owner, "Sales team (team)");
    // PROD's run history can't be read: no counts, and a note says why.
    assert.equal(r.json.results.prod[0].failures7d, undefined);
    assert.match(r.json.notes.prod, /No access to flow runs/);
  });

  it("keeps today's failed runs separate from seven days and unknown readings", async () => {
    await s.call("/api/components/all?kind=flow", "vic");
    const before = ms.sent.length;
    const r = await s.call("/api/me?overview=1", "vic");
    assert.equal(ms.sent.length, before);
    const envs = r.json[0].environments;
    const dev = envs.find((e: { id: string }) => e.id === "dev");
    const prod = envs.find((e: { id: string }) => e.id === "prod");
    assert.equal(dev.failures, 2);
    assert.equal(dev.newFailures, 1);
    assert.equal(prod.failures, null);
    assert.equal(prod.newFailures, undefined);
    assert.doesNotMatch(JSON.stringify(r.json), /Sam Example|No access to flow runs/);
  });

  it("only reads: nothing but GET is sent", () => {
    assert.deepEqual([...new Set(ms.sent.map((x) => x.method))], ["GET"]);
  });

  it("a change in two environments always waits for approval, even with no production in it", async () => {
    const r = await s.call("/api/components/state", "con", { method: "POST", body: { kind: "flow", on: true, changes: [{ environment: "dev", items: [{ id: F3, name: "Old import" }] }, { environment: "uat", items: [{ id: F3, name: "Old import" }] }], reason: "Needed again" } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.status, "approval-needed");
    assert.equal(r.json.approval.batch, true);
    assert.deepEqual(r.json.approval.parts.map((p: { environmentName: string }) => p.environmentName), ["DEV", "UAT"]);
    assert.equal(writes(ms.sent).length, 0);
    // The person who asked can withdraw it; nobody else can.
    assert.equal((await s.call("/api/admin/approvals/waiting", "vic")).json.waiting, 1);
    assert.equal((await s.call("/api/admin/approvals/cancel", "vic", { method: "POST", body: { id: r.json.approval.id } })).status, 400);
    const c = await s.call("/api/admin/approvals/cancel", "con", { method: "POST", body: { id: r.json.approval.id } });
    assert.equal(c.json.status, "cancelled");
    assert.equal((await s.call("/api/admin/approvals/waiting", "vic")).json.waiting, 0);
    assert.equal((await s.call("/api/admin/approvals/decide", "alex", { method: "POST", body: { id: r.json.approval.id, approve: true } })).status, 400);
    assert.equal(writes(ms.sent).length, 0);
  });

  it("once approved, carries out each environment once and records how it went", async () => {
    const asked = await s.call("/api/components/state", "con", { method: "POST", body: { kind: "flow", on: true, changes: [{ environment: "dev", items: [{ id: F3, name: "Old import" }] }, { environment: "prod", items: [{ id: F3, name: "Old import" }] }], reason: "Needed again" } });
    assert.equal(writes(ms.sent).length, 0);
    const ok = await s.call("/api/admin/approvals/decide", "alex", { method: "POST", body: { id: asked.json.approval.id, approve: true, note: "Fine, after the release" } });
    assert.equal(ok.status, 200, JSON.stringify(ok.json));
    assert.equal(ok.json.status, "applied", JSON.stringify(ok.json));
    assert.equal(ok.json.note, "Fine, after the release");
    assert.deepEqual(ok.json.parts.map((p: { status: string }) => p.status), ["applied", "applied"]);
    assert.deepEqual(writes(ms.sent).map((w) => w.url.replace(/^https:\/\/([a-z-]+)\..*workflows\((.*)\)$/, "$1 $2")), [`acme-dev ${F3}`, `acme ${F3}`]);
    assert.equal(ms.state.get(`acme:${F3}`), true);
    // A second approval changes nothing.
    assert.equal((await s.call("/api/admin/approvals/decide", "alex", { method: "POST", body: { id: asked.json.approval.id, approve: true } })).status, 400);
    assert.equal(writes(ms.sent).length, 2);
    // The audit names who asked and who approved.
    const audit = await s.call(`/api/admin/audit?month=${new Date().toISOString().slice(0, 7).replace("-", "")}`, "alex");
    const entry = audit.json.find((e: { what: string; detail?: { approvedBy?: string } }) => e.what === "change.components.flow.on" && e.detail?.approvedBy);
    assert.deepEqual([entry.who, entry.detail.approvedBy], ["con", "alex"]);
  });

  it("turns a whole environment off only once approved, remembers what it turned off, and turns back on exactly those", async () => {
    const before = writes(ms.sent).length;
    // Old import (F3) is on in DEV now; turn it off by hand first, so it's off on purpose.
    ms.state.set(`acme-dev:${F3}`, false);
    const plan = await s.call("/api/components/bulk/plan?environment=dev&mode=off", "vic");
    assert.deepEqual(plan.json.items.map((i: { id: string }) => i.id).sort(), [F1, F2]);
    assert.equal((await s.call("/api/components/bulk", "con", { method: "POST", body: { environment: "dev", mode: "off" } })).status, 400, "needs a reason");
    const asked = await s.call("/api/components/bulk", "con", { method: "POST", body: { environment: "dev", mode: "off", reason: "Data migration tonight" } });
    assert.equal(asked.json.status, "approval-needed");
    assert.equal(writes(ms.sent).length, before);
    // While it waits, someone turns F2 off by hand: the switch-off must not claim it.
    ms.state.set(`acme-dev:${F2}`, false);
    const ok = await s.call("/api/admin/approvals/decide", "alex", { method: "POST", body: { id: asked.json.approval.id, approve: true } });
    assert.equal(ok.json.status, "applied", JSON.stringify(ok.json));
    assert.equal(writes(ms.sent).length, before + 1, "only F1 still needed turning off");
    assert.deepEqual([ms.state.get(`acme-dev:${F1}`), ms.state.get(`acme-dev:${F2}`), ms.state.get(`acme-dev:${F3}`)], [false, false, false]);
    const off = await s.call("/api/components/switched-off", "vic");
    assert.deepEqual(off.json.dev.items.map((i: { id: string }) => i.id).sort(), [F1]);
    assert.equal(off.json.dev.reason, "Data migration tonight");

    const restore = await s.call("/api/components/bulk/plan?environment=dev&mode=restore", "vic");
    assert.deepEqual(restore.json.items.map((i: { id: string }) => i.id).sort(), [F1]);
    const asked2 = await s.call("/api/components/bulk", "con", { method: "POST", body: { environment: "dev", mode: "restore", reason: "Migration done" } });
    const ok2 = await s.call("/api/admin/approvals/decide", "alex", { method: "POST", body: { id: asked2.json.approval.id, approve: true } });
    assert.equal(ok2.json.status, "applied", JSON.stringify(ok2.json));
    // Back on: only the one it turned off. F2 and Old import stay off, as people left them.
    assert.deepEqual([ms.state.get(`acme-dev:${F1}`), ms.state.get(`acme-dev:${F2}`), ms.state.get(`acme-dev:${F3}`)], [true, false, false]);
    ms.state.set(`acme-dev:${F2}`, true);
    assert.equal((await s.call("/api/components/switched-off", "vic")).json.dev, null);
  });

  it("records Failed, with the item's error, when Microsoft refuses part of an approved change", async () => {
    ms.failNext.on = true;
    const asked = await s.call("/api/components/state", "con", { method: "POST", body: { environment: "prod", kind: "flow", on: false, items: [{ id: F2, name: "Daily summary" }], reason: "Sends twice" } });
    assert.equal(asked.json.status, "approval-needed");
    const ok = await s.call("/api/admin/approvals/decide", "alex", { method: "POST", body: { id: asked.json.approval.id, approve: true } });
    ms.failNext.on = false;
    assert.equal(ok.json.status, "failed");
    assert.match(ok.json.parts[0].results[0].error, /connection is broken/);
  });
});

describe("connections and variables, every environment side by side", () => {
  const ms = statefulMicrosoft();
  let s: Awaited<ReturnType<typeof moduleServer>>;
  before(async () => {
    s = await moduleServer([{ manifest: VARIABLES_MANIFEST, handlers: VARIABLES_HANDLERS, runners: { "variables.": VARIABLES_RUNNER } }], ms);
  });
  after(() => s.close());

  it("shows each reference's owner, and which flows use each reference and variable", async () => {
    const r = await s.call("/api/variables/all", "vic");
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.canEdit, false);
    assert.equal((await s.call("/api/variables/all", "con")).json.canEdit, true);
    assert.equal(r.json.connections.dev[0].owner, "Sam Example");
    assert.equal(r.json.connections.dev[0].connected, true);
    assert.equal(r.json.connections.prod[0].connected, false);
    assert.deepEqual(r.json.usedBy.dev.refs.ex_sharedoffice365, ["Notify the account owner"]);
    assert.deepEqual(r.json.usedBy.dev.vars.ex_ApiUrl, ["Notify the account owner"]);
    assert.deepEqual([...new Set(ms.sent.map((x) => x.method))], ["GET"]);
  });

  it("sets a value in two environments as one request, applied with the values read again", async () => {
    const asked = await s.call("/api/variables/set", "con", { method: "POST", body: { changes: [{ environment: "dev", items: [{ schemaName: "ex_ApiUrl", value: "https://api2.example.com" }] }, { environment: "prod", items: [{ schemaName: "ex_ApiUrl", value: "https://api2.example.com" }] }], reason: "New API address" } });
    assert.equal(asked.json.status, "approval-needed", JSON.stringify(asked.json));
    const summary = (await s.call("/api/me?overview=1", "vic")).json[0];
    assert.equal(summary.waiting, 1);
    assert.equal(summary.requests.at(-1).v, 1);
    assert.doesNotMatch(JSON.stringify(summary), /api2.example.com|New API address/);
    assert.equal(writes(ms.sent).length, 0);
    const ok = await s.call("/api/admin/approvals/decide", "alex", { method: "POST", body: { id: asked.json.approval.id, approve: true } });
    assert.equal(ok.json.status, "applied", JSON.stringify(ok.json));
    // DEV has a value (PATCH it); PROD has none yet (POST one).
    assert.deepEqual(writes(ms.sent).map((w) => `${w.method} ${/https:\/\/([a-z-]+)\./.exec(w.url)![1]}`), ["PATCH acme-dev", "POST acme"]);
  });
});

describe("pieces", () => {
  it("reads the connection references a flow names", () => {
    assert.deepEqual(flowEntries(JSON.stringify({ properties: { connectionReferences: { a: { connection: { connectionReferenceLogicalName: "Ex_Ref" } }, b: { connectionName: "shared-x" } } } })), [
      { key: "a", referenceLogicalName: "ex_ref" },
      { key: "b", connectionName: "shared-x" }
    ]);
    assert.deepEqual(flowEntries("not json"), []);
  });

  it("matches a variable by its whole schema name only", () => {
    const u = usedBy([{ name: "A", clientdata: "ex_ApiUrl2" }, { name: "B", clientdata: "'ex_ApiUrl'" }], ["ex_ApiUrl"]);
    assert.deepEqual(u.vars, { ex_ApiUrl: ["B"] });
  });

  it("says business rules have no run history", async () => {
    const dv = { all: async () => [] } as unknown as Reader;
    assert.match((await recentFailures(dv, "rule")).note ?? "", /no run history/);
  });
});

describe("approving your own change: only on a local install", () => {
  const month = () => new Date().toISOString().slice(0, 7).replace("-", "");
  const batch = { kind: "flow", on: true, changes: [{ environment: "dev", items: [{ id: F3, name: "Old import" }] }, { environment: "prod", items: [{ id: F3, name: "Old import" }] }], reason: "Needed again" };

  it("on the hosted console, someone else has to approve your request", async () => {
    const ms = statefulMicrosoft();
    const s = await moduleServer([{ manifest: COMPONENTS_MANIFEST, handlers: COMPONENTS_HANDLERS, runners: { "components.": COMPONENTS_RUNNER } }], ms);
    try {
      assert.equal((await s.call("/api/me", "alex")).json.selfApprove, false);
      const asked = await s.call("/api/components/state", "alex", { method: "POST", body: batch });
      assert.equal(asked.json.status, "approval-needed");
      const own = await s.call("/api/admin/approvals/decide", "alex", { method: "POST", body: { id: asked.json.approval.id, approve: true } });
      assert.equal(own.status, 400);
      assert.match(own.json.error ?? JSON.stringify(own.json), /Someone else/);
      assert.equal(writes(ms.sent).length, 0);
    } finally {
      s.close();
    }
  });

  it("on a local install, you approve and apply your own batch, and the audit log says so", async () => {
    const ms = statefulMicrosoft();
    const s = await moduleServer([{ manifest: COMPONENTS_MANIFEST, handlers: COMPONENTS_HANDLERS, runners: { "components.": COMPONENTS_RUNNER } }], ms, { selfApprove: true });
    try {
      assert.equal((await s.call("/api/me", "alex")).json.selfApprove, true);
      const asked = await s.call("/api/components/state", "alex", { method: "POST", body: batch });
      assert.equal(asked.json.status, "approval-needed");
      assert.equal(writes(ms.sent).length, 0);
      const ok = await s.call("/api/admin/approvals/decide", "alex", { method: "POST", body: { id: asked.json.approval.id, approve: true } });
      assert.equal(ok.status, 200, JSON.stringify(ok.json));
      assert.equal(ok.json.status, "applied");
      assert.equal(ok.json.selfApproved, true);
      assert.equal(writes(ms.sent).length, 2);
      const audit = await s.call(`/api/admin/audit?month=${month()}`, "alex");
      assert.ok(audit.json.some((e: { what: string; detail?: { selfApproved?: boolean } }) => e.what === "approval.approved" && e.detail?.selfApproved === true));
      // Someone without the right to approve still can't, even on a local install.
      const other = await s.call("/api/components/state", "con", { method: "POST", body: batch });
      assert.equal((await s.call("/api/admin/approvals/decide", "con", { method: "POST", body: { id: other.json.approval.id, approve: true } })).status, 403);
    } finally {
      s.close();
    }
  });
});
