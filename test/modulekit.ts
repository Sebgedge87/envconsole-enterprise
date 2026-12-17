/**
 * A test server for modules: one organisation with a connected client ("acme", tenant example.com),
 * a stand-in Microsoft that answers from a route table and records every request, and helpers to call
 * the API as an org admin or a viewer.
 */
import type { JobWork } from "../platform/jobs/schedules.js";
import type { TileWork } from "../platform/kernel/tiles.js";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { ADMIN_HANDLERS, ADMIN_MANIFEST } from "../platform/admin/admin.js";
import { saveConnection } from "../platform/connect/connections.js";
import type { ChangeRunner } from "../platform/changes/runners.js";
import type { FetchLike } from "../platform/connect/contract.js";
import { ConnectorHub } from "../platform/connect/hub.js";
import { TokenCache } from "../platform/connect/tokens.js";
import { Directory, type Environment } from "../platform/directory/directory.js";
import { createApiServer, type RouteHandler } from "../platform/http/server.js";
import type { ModuleManifest } from "../platform/kernel/manifest.js";
import { ModuleRegistry } from "../platform/kernel/registry.js";
import { MemoryBackend, OrgStore } from "../platform/storage/store.js";
import { systemContext, type TenantContext } from "../platform/tenancy/context.js";

/** One request the stand-in Microsoft saw. */
export interface Sent {
  method: string;
  url: string;
  body?: unknown;
}

/** Answers: [method, url regex, status, body] tried in order; anything unmatched is a 404. */
export type FakeRoute = [string, RegExp, number, unknown];

/** A stand-in for Microsoft's APIs that records every request. */
export function fakeMicrosoft(routes: FakeRoute[]): { fetch: FetchLike & typeof fetch; sent: Sent[] } {
  const sent: Sent[] = [];
  const f = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    const method = (init?.method ?? "GET").toUpperCase();
    sent.push({ method, url: u, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
    for (const [m, re, status, body] of routes) {
      if (m === method && re.test(u)) return new Response(body === undefined || status === 204 ? null : typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({ error: { message: "not here" } }), { status: 404 });
  }) as FetchLike & typeof fetch;
  return { fetch: f, sent };
}

/** The environments the test client has. */
export const ENVS: Environment[] = [
  { id: "dev", clientId: "acme", name: "DEV", kind: "dataverse", address: "https://acme-dev.crm11.dynamics.com", production: false },
  { id: "prod", clientId: "acme", name: "PROD", kind: "dataverse", address: "https://acme.crm11.dynamics.com", production: true, reasonRequired: true }
];

/** Starts a server with the admin module and the given modules. */
export async function moduleServer(modules: { manifest: ModuleManifest; handlers: Record<string, RouteHandler>; runners?: Record<string, ChangeRunner>; jobs?: Record<string, JobWork>; tiles?: Record<string, TileWork> }[], ms: { fetch: FetchLike & typeof fetch }, opts: { selfApprove?: boolean } = {}) {
  const backend = new MemoryBackend();
  const sys = systemContext("org-a", undefined, "test");
  const dir = new Directory(new OrgStore(backend, sys), sys);
  await dir.assign({ principal: "alex", roleId: "org-admin" });
  await dir.assign({ principal: "vic", roleId: "viewer" });
  await dir.assign({ principal: "con", roleId: "consultant" });
  await dir.createClient({ id: "acme", name: "Example Manufacturing", tenantId: "11111111-1111-1111-1111-111111111111" });
  await dir.setPlan({ ...(await dir.plan()), plan: "professional" });
  for (const e of ENVS) await dir.addEnvironment(e);
  const cctx: TenantContext = { orgId: "org-a", clientId: "acme", principal: { id: "alex", kind: "staff" } };
  await saveConnection(new OrgStore(backend, cctx), cctx, { clientId: "acme", tenantId: "11111111-1111-1111-1111-111111111111", route: "partner-app" });
  const cache = new TokenCache();
  const all = [{ manifest: ADMIN_MANIFEST, handlers: ADMIN_HANDLERS }, ...modules];
  const server: Server = createApiServer({
    backend,
    registry: new ModuleRegistry(all.map((m) => m.manifest)),
    handlers: Object.assign({}, ...all.map((m) => m.handlers)),
    runners: Object.assign({}, ...modules.map((m) => m.runners ?? {})),
    authenticate: async (req) => {
      const who = req.headers["x-test-user"];
      return typeof who === "string" ? { orgId: "org-a", principal: { id: who, kind: "staff" } } : undefined;
    },
    connect: async (ctx, store, entitlement) => {
      const { getConnection } = await import("../platform/connect/connections.js");
      return new ConnectorHub(ctx, entitlement, await getConnection(store, entitlement.clientId), cache, { id: "test", acquire: async () => ({ token: "t", expiresAt: Date.now() + 3_600_000 }) }, ms.fetch);
    },
    log: (_ref, e) => console.error(e),
    ...(opts.selfApprove ? { selfApprove: true } : {}),
    jobs: Object.fromEntries(modules.flatMap((m) => Object.entries(m.jobs ?? {}).map(([id, w]) => [`${m.manifest.id}/${id}`, w]))),
    tiles: Object.fromEntries(modules.flatMap((m) => Object.entries(m.tiles ?? {}).map(([id, w]) => [`${m.manifest.id}/${id}`, w])))
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (path: string, who = "alex", init: { method?: string; body?: unknown; client?: string } = {}) => {
    const raw = Buffer.isBuffer(init.body);
    const r = await fetch(base + path, {
      method: init.method ?? "GET",
      headers: { "x-test-user": who, "x-client": init.client ?? "acme", ...(init.body !== undefined ? { "content-type": raw ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : "application/json" } : {}) },
      ...(init.body !== undefined ? { body: raw ? new Uint8Array(init.body as Buffer) : JSON.stringify(init.body) } : {})
    });
    if (!(r.headers.get("content-type") ?? "").match(/json|text/)) return { status: r.status, json: undefined as any, bytes: Buffer.from(await r.arrayBuffer()), headers: r.headers };
    const text = await r.text();
    let json: any;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = text;
    }
    return { status: r.status, json, bytes: Buffer.from(text), headers: r.headers };
  };
  return { server, call, backend, store: new OrgStore(backend, cctx), ctx: cctx, close: () => server.close() };
}
