import assert from "node:assert/strict";
import { readXlsx } from "../platform/documents/xlsx.js";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { after, before, describe, it } from "node:test";
import { ADMIN_HANDLERS, ADMIN_MANIFEST, auditCsv } from "../platform/admin/admin.js";
import type { AuditEntry } from "../platform/audit/audit.js";
import { contrastWithWhite, Directory } from "../platform/directory/directory.js";
import { createApiServer, type RouteHandler } from "../platform/http/server.js";
import type { ModuleManifest } from "../platform/kernel/manifest.js";
import { ModuleRegistry } from "../platform/kernel/registry.js";
import { MemoryBackend, OrgStore } from "../platform/storage/store.js";
import { systemContext } from "../platform/tenancy/context.js";
import { startLocal } from "../apps/local/main.js";

const testModule: ModuleManifest = {
  id: "demo",
  version: "1.0.0",
  name: "Demo",
  dependsOn: [],
  permissions: [{ id: "demo.read", name: "Read demo", description: "Read the demo." }],
  features: [{ id: "demo", name: "Demo", plan: "professional", useCases: [] }],
  routes: [
    { method: "GET", path: "/api/demo/hello", permission: "demo.read", feature: "demo" },
    { method: "GET", path: "/api/demo/boom", permission: "demo.read", feature: "demo" }
  ],
  pages: [{ route: "#/demo", title: "Demo", permission: "demo.read", feature: "demo" }],
  jobs: [],
  reports: [],
  mcpTools: [],
  useCases: []
};
const testHandlers: Record<string, RouteHandler> = {
  "GET /api/demo/hello": async ({ ctx }) => ({ hello: ctx.clientId ?? null }),
  "GET /api/demo/boom": async () => {
    throw new Error("secret upstream detail");
  }
};

describe("web server", () => {
  const backend = new MemoryBackend();
  const logged: string[] = [];
  let server: Server;
  let base: string;
  let hostHeader: string;

  before(async () => {
    // Organisation set-up: alex is org admin, vic a viewer, cam client admin for acme only.
    const ctx = systemContext("org-a", undefined, "test");
    const dir = new Directory(new OrgStore(backend, ctx), ctx);
    await dir.assign({ principal: "alex", roleId: "org-admin" });
    await dir.assign({ principal: "vic", roleId: "viewer" });
    await dir.createClient({ id: "acme", name: "Example Manufacturing" });
    await dir.createClient({ id: "other", name: "Sample Housing" });
    await dir.assign({ principal: "cam", roleId: "client-admin", clientId: "acme" });
    server = createApiServer({
      backend,
      registry: new ModuleRegistry([ADMIN_MANIFEST, testModule]),
      handlers: { ...ADMIN_HANDLERS, ...testHandlers },
      authenticate: async (req) => {
        const who = req.headers["x-test-user"];
        return typeof who === "string" ? { orgId: "org-a", principal: { id: who, kind: "staff" } } : undefined;
      },
      log: (ref) => logged.push(ref)
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const port = (server.address() as AddressInfo).port;
    base = `http://127.0.0.1:${port}`;
    hostHeader = `127.0.0.1:${port}`;
  });
  after(() => server.close());

  const call = (path: string, who?: string, init: { method?: string; body?: unknown; client?: string; headers?: Record<string, string> } = {}) =>
    fetch(base + path, {
      method: init.method ?? "GET",
      headers: { ...(who ? { "x-test-user": who } : {}), ...(init.client ? { "x-client": init.client } : {}), ...(init.body !== undefined ? { "content-type": "application/json" } : {}), ...init.headers },
      ...(init.body !== undefined ? { body: typeof init.body === "string" ? init.body : JSON.stringify(init.body) } : {})
    });

  it("asks people to sign in, and sends the security headers on every answer", async () => {
    const r = await call("/api/me");
    assert.equal(r.status, 401);
    assert.match(r.headers.get("content-security-policy") ?? "", /default-src 'self'/);
    assert.match(r.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/);
    assert.equal(r.headers.get("x-content-type-options"), "nosniff");
    assert.equal(r.headers.get("strict-transport-security"), null);
  });

  it("returns who you are, your clients and a menu built from manifests", async () => {
    const me = (await (await call("/api/me", "alex")).json()) as { clients: { id: string }[]; menu: { route: string }[]; branding: { productName: string } };
    assert.deepEqual(me.clients.map((c) => c.id), ["acme", "other"]);
    assert.ok(me.menu.some((p) => p.route === "#/admin/clients"));
    assert.ok(!me.menu.some((p) => p.route === "#/demo"), "a Professional feature is hidden on Essentials");
    assert.equal(me.branding.productName, "Admin Console");
    const vic = (await (await call("/api/me", "vic")).json()) as { menu: { route: string }[] };
    assert.deepEqual(vic.menu.map((p) => p.route), ["#/overview", "#/reports", "#/exec", "#/help", "#/admin/approvals"], "a viewer sees Overview, Reports, the executive dashboard, Help and Approvals without administration controls");
    const cam = (await (await call("/api/me", "cam")).json()) as { clients: { id: string }[] };
    assert.deepEqual(cam.clients.map((c) => c.id), ["acme"]);
  });

  it("shows the executive dashboard for visible clients only, from kept readings, and exports it to Excel", async () => {
    const all = (await (await call("/api/overview/executive", "alex")).json()) as { id: string; tiles: unknown[] }[];
    assert.deepEqual(all.map((r) => r.id), ["acme", "other"]);
    const cam = (await (await call("/api/overview/executive", "cam")).json()) as { id: string }[];
    assert.deepEqual(cam.map((r) => r.id), ["acme"]);
    const x = await call("/api/overview/executive?format=xlsx", "alex");
    assert.equal(x.status, 200);
    assert.match(x.headers.get("content-disposition") ?? "", /executive-dashboard-.*\.xlsx/);
    const sheets = readXlsx(Buffer.from(await x.arrayBuffer()));
    assert.deepEqual(sheets.map((s) => s.name), ["Clients", "Details"]);
    assert.equal(sheets[0]!.rows.length, 3);
  });

  it("limits the overview to visible clients and enabled pages", async () => {
    const response = await call("/api/me?overview=1", "cam");
    assert.equal(response.status, 200);
    const rows = await response.json() as { id: string; waiting: number; routes: string[] }[];
    assert.deepEqual(rows.map((r) => r.id), ["acme"]);
    assert.equal(rows[0]!.waiting, 0);
    assert.ok(!rows[0]!.routes.includes("#/demo"));
    assert.equal((await call("/api/me?overview=1")).status, 401);
  });

  it("404s unknown routes and 403s (with an audit entry) missing permissions and hidden features", async () => {
    assert.equal((await call("/api/nothing", "alex")).status, 404);
    const r = await call("/api/admin/roles", "vic");
    assert.equal(r.status, 403);
    assert.match(((await r.json()) as { error: string }).error, /org\.roles\.manage/);
    assert.equal((await call("/api/demo/hello", "alex")).status, 403, "Professional feature on an Essentials plan");
    const month = new Date().toISOString().slice(0, 7).replace("-", "");
    const audit = (await (await call(`/api/admin/audit?month=${month}`, "alex")).json()) as AuditEntry[];
    assert.ok(audit.some((e) => e.who === "vic" && e.result === "refused" && e.what === "refused GET /api/admin/roles"));
  });

  it("refuses a client the person can't see", async () => {
    assert.equal((await call("/api/admin/environments", "cam", { client: "other" })).status, 403);
    assert.equal((await call("/api/admin/environments", "cam", { client: "acme" })).status, 200);
  });

  it("adds a client and environment, audited in an unbroken chain, and exports it", async () => {
    let r = await call("/api/admin/clients", "alex", { method: "POST", body: { id: "nw", name: "Northwind Example" } });
    assert.equal(r.status, 200);
    r = await call("/api/admin/clients", "alex", { method: "POST", body: { id: "nw", name: "Again" } });
    assert.equal(r.status, 400);
    r = await call("/api/admin/environments", "alex", { method: "POST", client: "nw", body: { id: "nw-prod", name: "PROD", kind: "dataverse", address: "https://nw.crm11.dynamics.example.com", production: true } });
    assert.equal(r.status, 200);
    const envs = (await (await call("/api/admin/environments", "alex", { client: "nw" })).json()) as { id: string }[];
    assert.deepEqual(envs.map((e) => e.id), ["nw-prod"]);
    const places = (await (await call("/api/admin/places", "alex")).json()) as { used: number };
    assert.equal(places.used, 1);
    const month = new Date().toISOString().slice(0, 7).replace("-", "");
    const check = (await (await call(`/api/admin/audit/verify?month=${month}`, "alex")).json()) as { ok: boolean; entries: number };
    assert.equal(check.ok, true);
    assert.ok(check.entries >= 3);
    const csv = await call(`/api/admin/audit/export?month=${month}`, "alex");
    assert.match(csv.headers.get("content-type") ?? "", /text\/csv/);
    assert.match(csv.headers.get("content-disposition") ?? "", /attachment; filename="audit-/);
    assert.match(await csv.text(), /client\.created/);
  });

  it("switches a Professional feature on with the plan, and off per client", async () => {
    assert.equal((await call("/api/admin/plan", "alex", { method: "PUT", body: { plan: "professional" } })).status, 200);
    const on = await call("/api/demo/hello", "alex", { client: "acme" });
    assert.deepEqual(await on.json(), { hello: "acme" });
    assert.equal((await call("/api/admin/entitlement", "alex", { method: "PUT", client: "acme", body: { addOns: [], modulesOff: ["demo"] } })).status, 200);
    assert.equal((await call("/api/demo/hello", "alex", { client: "acme" })).status, 403);
    assert.equal((await call("/api/admin/entitlement", "alex", { method: "PUT", client: "acme", body: { addOns: [], modulesOff: ["admin"] } })).status, 400);
  });

  it("saves a client's connection, names only, and refuses bad values", async () => {
    const bad = await call("/api/admin/connection", "alex", { method: "PUT", client: "acme", body: { tenantId: "nope", route: "partner-app" } });
    assert.equal(bad.status, 400);
    const ok = await call("/api/admin/connection", "alex", { method: "PUT", client: "acme", body: { tenantId: "contoso.example.com", route: "own-app", appClientId: "22222222-2222-2222-2222-222222222222", credentialName: "acme-console", credentialKind: "certificate", secret: "x" } });
    assert.equal(ok.status, 200);
    const got = (await (await call("/api/admin/connection", "alex", { client: "acme" })).json()) as { connection: Record<string, unknown>; status: null };
    assert.equal(got.connection.credentialName, "acme-console");
    assert.equal("secret" in got.connection, false);
    assert.equal(got.status, null);
  });

  it("takes any brand colour and works out readable text for it", async () => {
    assert.equal((await call("/api/admin/branding", "alex", { method: "PUT", body: { colour: "blue", level: "tinted" } })).status, 400);
    const light = await call("/api/admin/branding", "alex", { method: "PUT", body: { colour: "#3399ff", level: "header", textColour: "#ffffff" } });
    assert.equal(light.status, 200);
    const me = (await (await call("/api/me", "alex")).json()) as { branding: { colour: string; onBrand: string; textColour: string } };
    assert.deepEqual([me.branding.colour, me.branding.onBrand], ["#3399ff", "#1b1b1b"]);
    assert.ok(contrastWithWhite(me.branding.textColour) >= 4.5, me.branding.textColour);
    assert.ok(contrastWithWhite("#1b3a5c") >= 4.5);
    const ok = await call("/api/admin/branding", "alex", { method: "PUT", body: { colour: "#0f548c", level: "header", productName: "Example Console" } });
    assert.equal(((await ok.json()) as { productName: string }).productName, "Example Console");
  });

  it("lets a client admin give client contact roles for their client only", async () => {
    assert.equal((await call("/api/admin/client-contacts", "cam", { method: "POST", client: "acme", body: { principal: "pat", roleId: "client-reader" } })).status, 200);
    assert.equal((await call("/api/admin/client-contacts", "cam", { method: "POST", client: "acme", body: { principal: "pat", roleId: "org-admin" } })).status, 400);
    assert.equal((await call("/api/admin/assignments", "cam", { method: "POST", body: { principal: "pat", roleId: "org-admin" } })).status, 403);
  });

  it("hides unexpected errors behind a reference id", async () => {
    const r = await call("/api/demo/boom", "alex", { client: "other" });
    assert.equal(r.status, 500);
    const text = await r.text();
    assert.doesNotMatch(text, /secret upstream/);
    const ref = /Reference ([0-9a-f]{8})/.exec(text)?.[1];
    assert.ok(ref && logged.includes(ref));
  });

  it("refuses bad JSON, too-large bodies and changes from another site", async () => {
    assert.equal((await call("/api/admin/clients", "alex", { method: "POST", body: "{nope" })).status, 400);
    assert.equal((await call("/api/admin/clients", "alex", { method: "POST", body: "x".repeat(1_100_000) })).status, 413);
    const r = await call("/api/admin/clients", "alex", { method: "POST", body: { id: "evil", name: "Evil" }, headers: { origin: "https://evil.example.com" } });
    assert.equal(r.status, 403);
    assert.equal((await call("/api/admin/clients", "alex", { method: "POST", body: { id: "same", name: "Same site" }, headers: { origin: `http://${hostHeader}` } })).status, 200);
  });

  it("won't start when a route has no handler, or a handler no route", () => {
    const registry = new ModuleRegistry([ADMIN_MANIFEST]);
    const auth = async () => undefined;
    assert.throws(() => createApiServer({ backend, registry, handlers: {}, authenticate: auth }), /Missing handlers/);
    assert.throws(() => createApiServer({ backend, registry, handlers: { ...ADMIN_HANDLERS, "GET /api/admin/extra": async () => 1 }, authenticate: auth }), /GET \/api\/admin\/extra/);
  });

  it("adds HSTS when hosted", async () => {
    const s = createApiServer({ backend, registry: new ModuleRegistry([ADMIN_MANIFEST]), handlers: ADMIN_HANDLERS, authenticate: async () => undefined, hosted: true });
    await new Promise<void>((done) => s.listen(0, "127.0.0.1", done));
    const r = await fetch(`http://127.0.0.1:${(s.address() as AddressInfo).port}/api/me`);
    assert.match(r.headers.get("strict-transport-security") ?? "", /max-age=31536000/);
    s.close();
  });
});

describe("audit export", () => {
  it("makes formula-like values safe for Excel and quotes commas", () => {
    const csv = auditCsv([{ seq: 1, at: "2026-12-14T10:00:00Z", who: "sam", whoKind: "staff", what: "=HYPERLINK(\"x\")", result: "ok", reason: "a, b", prevHash: "0", hash: "h" }]);
    assert.match(csv, /"'=HYPERLINK\(""x""\)"/);
    assert.match(csv, /"a, b"/);
  });
});

describe("local mode", () => {
  it("makes the person at the PC org admin and refuses other host names", async () => {
    const { server, url } = await startLocal({ backend: new MemoryBackend(), port: 0 });
    try {
      const me = (await (await fetch(`${url}/api/me`)).json()) as { orgId: string; menu: unknown[] };
      assert.equal(me.orgId, "local");
      assert.ok(me.menu.length > 0);
      const port = new URL(url).port;
      // Node's fetch won't let us change Host, so ask through a raw request.
      const { request } = await import("node:http");
      const status = await new Promise<number>((done) => request({ host: "127.0.0.1", port, path: "/api/me", headers: { host: "attacker.example.com" } }, (res) => done(res.statusCode ?? 0)).end());
      assert.equal(status, 401);
      // The built shell is served with the security headers, unknown pages get the shell, and paths can't escape.
      const home = await fetch(`${url}/`);
      assert.match(await home.text(), /<div id="root">/);
      assert.match(home.headers.get("content-security-policy") ?? "", /script-src 'self'/);
      assert.match(await (await fetch(`${url}/admin/clients`)).text(), /<div id="root">/);
      assert.equal((await fetch(`${url}/app.js`)).headers.get("content-type"), "text/javascript; charset=utf-8");
      const sneaky = await new Promise<number>((done) => request({ host: "127.0.0.1", port, path: "/..%2f..%2fpackage.json", headers: { host: `127.0.0.1:${port}` } }, (res) => done(res.statusCode ?? 0)).end());
      assert.equal(sneaky, 404);
    } finally {
      server.close();
    }
  });
});
