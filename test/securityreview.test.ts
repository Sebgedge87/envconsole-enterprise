/** Fixes from the security review of the HTTP server and the admin routes. */
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { Directory } from "../platform/directory/directory.js";
import { OrgStore } from "../platform/storage/store.js";
import { systemContext } from "../platform/tenancy/context.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

describe("security review", () => {
  let s: Awaited<ReturnType<typeof moduleServer>>;
  let base = "";
  before(async () => {
    s = await moduleServer([], fakeMicrosoft([]));
    const sys = systemContext("org-a", undefined, "test");
    await new Directory(new OrgStore(s.backend, sys), sys).assign({ principal: "cla", roleId: "client-admin", clientId: "acme" });
    base = `http://127.0.0.1:${(s.server.address() as AddressInfo).port}`;
  });
  after(() => s.close());

  it("lets only an organisation admin mark a production environment as not production", async () => {
    const off = await s.call("/api/admin/environments", "cla", { method: "PATCH", body: { id: "prod", production: false } });
    assert.equal(off.status, 403, JSON.stringify(off.json));
    assert.equal((await s.call("/api/admin/environments", "cla", { method: "PATCH", body: { id: "prod", name: "PROD" } })).status, 200, "other edits are fine");
    assert.equal((await s.call("/api/admin/environments", "alex", { method: "PATCH", body: { id: "prod", production: false } })).status, 200);
    await s.call("/api/admin/environments", "alex", { method: "PATCH", body: { id: "prod", production: true } });
  });

  it("lets only an organisation admin point a client at another tenant", async () => {
    const other = "99999999-9999-9999-9999-999999999999";
    const moved = await s.call("/api/admin/connection", "cla", { method: "PUT", body: { tenantId: other, route: "partner-app" } });
    assert.equal(moved.status, 403, JSON.stringify(moved.json));
    const same = await s.call("/api/admin/connection", "cla", { method: "PUT", body: { tenantId: "11111111-1111-1111-1111-111111111111", route: "partner-app" } });
    assert.equal(same.status, 200, JSON.stringify(same.json));
  });

  it("refuses form and text bodies, and changes another site sends without Origin", async () => {
    const post = (headers: Record<string, string>, body: string) => fetch(`${base}/api/admin/approvals/decide`, { method: "POST", headers: { "x-test-user": "alex", "x-client": "acme", ...headers }, body });
    assert.equal((await post({ "content-type": "text/plain" }, '{"id":"x","approve":true}')).status, 415);
    assert.equal((await post({ "content-type": "application/x-www-form-urlencoded" }, "id=x&approve=true")).status, 415);
    assert.equal((await post({ "content-type": "application/json", "sec-fetch-site": "cross-site" }, '{"id":"x","approve":true}')).status, 403);
  });

  it("checks audit months are real, and caps the range", async () => {
    assert.equal((await s.call("/api/admin/audit?month=202613", "alex")).status, 400);
    assert.equal((await s.call("/api/admin/audit?from=202612&to=202700", "alex")).status, 400);
    assert.equal((await s.call("/api/admin/audit?month=202612", "alex")).status, 200);
  });
});
