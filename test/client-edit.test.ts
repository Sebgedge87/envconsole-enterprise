/** Editing a client: name, logo, contact and test flag change the console's own record, audited. */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

describe("client edit", () => {
  let s: Awaited<ReturnType<typeof moduleServer>>;
  before(async () => { s = await moduleServer([], fakeMicrosoft([])); });
  after(() => s.close());

  it("changes name, logo and contact; a viewer can't; a bad logo is refused", async () => {
    const logo = "data:image/png;base64,iVBORw0KGgo=";
    const r = await s.call("/api/admin/clients", "alex", { method: "PATCH", body: { name: "Acme Example Ltd", logo, contact: "Sam Example" } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.name, "Acme Example Ltd");
    assert.equal(r.json.logo, logo);
    assert.equal(r.json.id, "acme");
    assert.equal((await s.call("/api/admin/clients", "vic", { method: "PATCH", body: { name: "Nope" } })).status, 403);
    assert.equal((await s.call("/api/admin/clients", "alex", { method: "PATCH", body: { logo: "data:text/html;base64,PGI+" } })).status, 400);
    const cleared = await s.call("/api/admin/clients", "alex", { method: "PATCH", body: { logo: null, contact: "" } });
    assert.equal(cleared.json.logo, undefined);
    assert.equal(cleared.json.contact, undefined);
  });

  it("deletes a client with its environments and kept data; needs the id typed; audit stays", async () => {
    assert.equal((await s.call("/api/admin/clients", "alex", { method: "POST", body: { id: "gone", name: "Gone Example" } })).status, 200);
    const added = await s.call("/api/admin/environments", "alex", { method: "POST", client: "gone", body: { id: "gonedev", name: "Dev", kind: "dataverse", address: "https://dev.example.com" } });
    assert.equal(added.status, 200, JSON.stringify(added.json));
    await s.store.putState("client/gone/health/rules", "[]");
    assert.equal((await s.call("/api/admin/clients", "vic", { method: "DELETE", client: "gone", body: { confirm: "gone" } })).status, 403);
    assert.equal((await s.call("/api/admin/clients", "alex", { method: "DELETE", client: "gone", body: { confirm: "nope" } })).status, 400);
    const r = await s.call("/api/admin/clients", "alex", { method: "DELETE", client: "gone", body: { confirm: "gone" } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.environments, 1);
    assert.equal(await s.store.getState("client/gone/health/rules"), undefined);
    assert.equal(await s.store.getRecord("env/gone", "gonedev"), undefined);
    const list = (await s.call("/api/admin/clients", "alex")).json as { id: string }[];
    assert.ok(!list.some((c) => c.id === "gone"));
    const res = await s.call("/api/admin/audit?month=" + new Date().toISOString().slice(0, 7).replace("-", ""), "alex");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    const audit = res.json as { what: string }[] | { entries: { what: string }[] };
    const entries = Array.isArray(audit) ? audit : audit.entries;
    assert.ok(entries.some((e) => e.what === "client.removed"));
  });

  it("removes an environment from the list; needs client.manage; audited", async () => {
    const added = await s.call("/api/admin/environments", "alex", { method: "POST", body: { id: "acme-old", name: "Old", kind: "dataverse", address: "https://old.example.com/main.aspx?appid=1" } });
    assert.equal(added.status, 200, JSON.stringify(added.json));
    assert.equal(added.json.address, "https://old.example.com", "a link with a path keeps only the origin");
    assert.equal((await s.call("/api/admin/environments", "vic", { method: "DELETE", body: { id: "acme-old" } })).status, 403);
    assert.equal((await s.call("/api/admin/environments", "alex", { method: "DELETE", body: { id: "acme-nope" } })).status, 400);
    const r = await s.call("/api/admin/environments", "alex", { method: "DELETE", body: { id: "acme-old" } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(await s.store.getRecord("env/acme", "acme-old"), undefined);
    const res = await s.call("/api/admin/audit?month=" + new Date().toISOString().slice(0, 7).replace("-", ""), "alex");
    const audit = res.json as { what: string }[] | { entries: { what: string }[] };
    assert.ok((Array.isArray(audit) ? audit : audit.entries).some((e) => e.what === "environment.removed"));
  });

  it("keeps the subscription ID from an Azure portal link and refuses an address without one", async () => {
    const link = "https://portal.azure.com/#@example.com/resource/subscriptions/C7081DBD-3146-4210-8D44-A7C17CD49659/overview";
    const r = await s.call("/api/admin/environments", "alex", { method: "POST", body: { id: "acme-sub", name: "Subscription", kind: "azure", address: link } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.address, "c7081dbd-3146-4210-8d44-a7c17cd49659");
    const bad = await s.call("/api/admin/environments", "alex", { method: "POST", body: { id: "acme-sub2", name: "Nope", kind: "azure", address: "https://portal.azure.com/" } });
    assert.equal(bad.status, 400);
    assert.match(String(bad.json.error), /subscription ID/);
  });
});
