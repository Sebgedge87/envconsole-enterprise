/**
 * Local mode's sign-in to client tenants: the person at the PC signs in with Microsoft for each client
 * (browser, authorisation code with PKCE, back to http://localhost), and the console reads that
 * client's systems with their own account. The refresh token is kept encrypted with a key file in the
 * data folder. See platform/connect/delegated.ts.
 */
import { mkdirSync, readFileSync, writeFileSync, chmodSync, existsSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { getConnection } from "../../platform/connect/connections.js";
import { delegatedProvider, finishSignIn, signInStatus, signOut, startSignIn, type PendingSignIn, type Protector } from "../../platform/connect/delegated.js";
import { ConnectorHub } from "../../platform/connect/hub.js";
import { TokenCache } from "../../platform/connect/tokens.js";
import type { FetchLike } from "../../platform/connect/contract.js";
import { HttpError, type RouteHandler, type ServerOptions } from "../../platform/http/server.js";
import type { ModuleManifest } from "../../platform/kernel/manifest.js";
import { OrgStore, type Backend } from "../../platform/storage/store.js";
import { checkContext, type Principal } from "../../platform/tenancy/context.js";

type Post = (url: string, init: { method: "POST"; headers: Record<string, string>; body: string }) => Promise<Response>;

const F = "signin";
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The routes for signing in to a client from this PC. */
export const SIGNIN_MANIFEST: ModuleManifest = {
  id: "signin",
  version: "1.0.0",
  name: "Sign-in to clients",
  dependsOn: [],
  permissions: [],
  features: [{ id: F, name: "Sign-in to client tenants", plan: "essentials", useCases: [] }],
  routes: [
    { method: "GET", path: "/api/signin/status", permission: "client.read", feature: F },
    { method: "POST", path: "/api/signin/start", permission: "client.read", feature: F, changesClientSystem: false },
    { method: "POST", path: "/api/signin/sign-out", permission: "client.read", feature: F, changesClientSystem: false },
    { method: "PUT", path: "/api/signin/app", permission: "org.manage", feature: F, changesClientSystem: false }
  ],
  pages: [],
  jobs: [],
  reports: [],
  mcpTools: [],
  useCases: []
};

/** Reads the key that encrypts saved sign-ins, making it (readable only by this account) the first time. */
export function localKey(dataDir: string): Buffer {
  const dir = join(dataDir, "keys");
  const file = join(dir, "signin.key");
  if (!existsSync(file)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(file, randomBytes(32).toString("base64"), { mode: 0o600, flag: "wx" });
  }
  try {
    chmodSync(file, 0o600);
  } catch {
    // Windows ignores file modes; the data folder is under the person's own profile.
  }
  return Buffer.from(readFileSync(file, "utf8").trim(), "base64");
}

const html = (title: string, text: string) => {
  const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  return `<!doctype html><meta charset="utf-8"><title>${esc(title)}</title><style>body{font:16px/1.5 system-ui,sans-serif;margin:48px auto;max-width:560px;padding:0 16px;color:#242424}h1{font-size:24px}</style><h1>${esc(title)}</h1><p>${esc(text)}</p>`;
};

/**
 * Sign-in for local mode: the routes, the callback page, and the `connect` that reads client systems
 * with the person's own sign-in.
 */
export function localSignIn(o: { backend: Backend; orgId: string; principal: Principal; protector: Protector; port: () => number; fetch?: Post; readFetch?: FetchLike; now?: () => number }) {
  const pending = new Map<string, PendingSignIn>();
  const cache = new TokenCache(o.now);
  const now = o.now ?? Date.now;

  /** The app this client is signed in with: the client's own, or the organisation's sign-in app. */
  const appFor = async (store: OrgStore, clientId: string) => {
    const c = await getConnection(store, clientId);
    if (!c) return { connection: undefined, app: undefined };
    const app = c.route === "own-app" ? c.appClientId : ((await store.getState("signin-app")) ?? process.env.PCX_SIGNIN_APP_ID);
    return { connection: c, app: app && GUID.test(app) ? app : undefined };
  };

  const handlers: Record<string, RouteHandler> = {
    "GET /api/signin/status": async ({ ctx, store }) => {
      if (!ctx.clientId) throw new HttpError(400, "Choose a client first.");
      const { connection, app } = await appFor(store, ctx.clientId);
      const saved = await signInStatus(store, ctx.clientId, ctx.principal.id);
      return { connected: !!connection, app: app ?? null, appSource: connection?.route === "own-app" ? "client" : "organisation", signedIn: !!saved, ...(saved ? { account: saved.account ?? null, at: saved.at, stale: saved.tenantId.toLowerCase() !== connection?.tenantId.toLowerCase() } : {}) };
    },
    "POST /api/signin/start": async ({ ctx, store }) => {
      if (!ctx.clientId) throw new HttpError(400, "Choose a client first.");
      const { connection, app } = await appFor(store, ctx.clientId);
      if (!connection) throw new HttpError(400, "Set up this client's connection (its tenant) first.");
      if (!app) throw new HttpError(400, "Set the sign-in app's id first (the partner's app, registered as a public client with the redirect address http://localhost).");
      for (const [k, p] of pending) if (p.expiresAt < now()) pending.delete(k);
      if (pending.size > 50) throw new HttpError(429, "Too many sign-ins waiting: finish or close the open ones.");
      const { url, pending: p } = startSignIn({ orgId: o.orgId, clientId: ctx.clientId, principalId: ctx.principal.id, tenantId: connection.tenantId, appClientId: app, redirectUri: `http://localhost:${o.port()}/signin/callback`, now: now() });
      pending.set(p.state, p);
      return { url };
    },
    "POST /api/signin/sign-out": async ({ ctx, store }) => {
      if (!ctx.clientId) throw new HttpError(400, "Choose a client first.");
      await signOut(store, ctx, ctx.clientId, ctx.principal.id);
      cache.forget(ctx.orgId, ctx.clientId);
      return { signedIn: false };
    },
    "PUT /api/signin/app": async ({ store, body }) => {
      const id = String((body as { appClientId?: unknown } | undefined)?.appClientId ?? "").trim();
      if (!GUID.test(id)) throw new HttpError(400, "The sign-in app id should be a GUID.");
      await store.putState("signin-app", id);
      return { app: id };
    }
  };

  /** Microsoft sends the browser back here after sign-in. */
  const outside = async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> => {
    if (url.pathname !== "/signin/callback") return false;
    const answer = (status: number, title: string, text: string) => {
      res.writeHead(status, { "content-type": "text/html; charset=utf-8", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'", "referrer-policy": "no-referrer", "cache-control": "no-store" });
      res.end(html(title, text));
      return true;
    };
    if (req.method !== "GET") return answer(405, "Not allowed", "This address only takes the sign-in coming back from Microsoft.");
    const p = pending.get(url.searchParams.get("state") ?? "");
    if (!p) return answer(400, "Sign-in not recognised", "This sign-in wasn't started here, or it was already used. Start it again from the console.");
    pending.delete(p.state);
    const err = url.searchParams.get("error");
    if (err) return answer(400, "Sign-in didn't finish", `Microsoft said: ${(url.searchParams.get("error_description") ?? err).split("\r\n")[0]!.slice(0, 400)}`);
    const ctx = checkContext({ orgId: p.orgId, principal: o.principal, clientId: p.clientId });
    try {
      const r = await finishSignIn(new OrgStore(o.backend, ctx), ctx, p, url.searchParams.get("code") ?? "", o.protector, { ...(o.fetch ? { fetch: o.fetch } : {}), now: now() });
      cache.forget(p.orgId, p.clientId);
      return answer(200, "Signed in", `You're signed in to this client${r.account ? ` as ${r.account}` : ""}. You can close this tab and go back to the console.`);
    } catch (e) {
      return answer(400, "Sign-in didn't finish", (e as Error).message);
    }
  };

  /** Reaches a client's systems with the person's own sign-in. */
  const connect: NonNullable<ServerOptions["connect"]> = async (ctx, store, entitlement) =>
    new ConnectorHub(ctx, entitlement, await getConnection(store, entitlement.clientId), cache, delegatedProvider({ store, clientId: entitlement.clientId, principalId: ctx.principal.id, protector: o.protector, ...(o.fetch ? { fetch: o.fetch } : {}), now }), o.readFetch);

  return { module: { manifest: SIGNIN_MANIFEST, handlers }, outside, connect };
}
