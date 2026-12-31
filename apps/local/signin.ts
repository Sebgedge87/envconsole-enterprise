/**
 * Local mode's "Sign in with Microsoft": the person at the PC signs in once (browser, authorisation
 * code with PKCE, back to http://localhost on this PC), the console finds the tenants and Dataverse
 * environments their account can reach, and the ones they tick become clients, read with that same
 * sign-in. The refresh token is kept encrypted with a key file in the data folder. See
 * platform/connect/delegated.ts and platform/connect/discovery.ts.
 */
import { trimChar } from "../../platform/kernel/text.js";
import { localKeyProtector } from "../../platform/legacy/bridge.js";
import { renameSync, unlinkSync, mkdirSync, readFileSync, writeFileSync, chmodSync, existsSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { ConnectionError, getConnection, saveConnection } from "../../platform/connect/connections.js";
import { accountStatus, DEFAULT_SIGN_IN_APP, delegatedProvider, delegatedToken, finishSignIn, NEEDS_OWN_SIGN_IN, signInStatus, signOut, startSignIn, type PendingSignIn, type Protector } from "../../platform/connect/delegated.js";
import { ARM_URL, DISCOVERY_URL, dataverseUrl, listEnvironments, listTenants, tenantFromText, type FoundEnvironment, type FoundTenant } from "../../platform/connect/discovery.js";
import { ConnectorHub } from "../../platform/connect/hub.js";
import { SignInError, TokenCache } from "../../platform/connect/tokens.js";
import type { FetchLike } from "../../platform/connect/contract.js";
import { DirectoryError } from "../../platform/directory/directory.js";
import { HttpError, type RouteHandler, type ServerOptions } from "../../platform/http/server.js";
import type { ModuleManifest } from "../../platform/kernel/manifest.js";
import { OrgStore, type Backend } from "../../platform/storage/store.js";
import { checkContext, type Principal } from "../../platform/tenancy/context.js";

type Post = (url: string, init: { method: "POST"; headers: Record<string, string>; body: string }) => Promise<Response>;

const F = "signin";
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_TENANTS = 30;

/** The routes for signing in with Microsoft from this PC and adding what it finds. */
export const SIGNIN_MANIFEST: ModuleManifest = {
  id: "signin",
  version: "2.0.0",
  name: "Sign in with Microsoft",
  dependsOn: [],
  permissions: [],
  features: [{ id: F, name: "Sign in with Microsoft and find clients", plan: "essentials", useCases: [] }],
  routes: [
    { method: "GET", path: "/api/signin/status", permission: "client.read", feature: F },
    { method: "POST", path: "/api/signin/start", permission: "client.read", feature: F, changesClientSystem: false },
    { method: "POST", path: "/api/signin/sign-out", permission: "client.read", feature: F, changesClientSystem: false },
    { method: "PUT", path: "/api/signin/app", permission: "org.manage", feature: F, changesClientSystem: false },
    { method: "GET", path: "/api/signin/discover", permission: "client.create", feature: F },
    { method: "POST", path: "/api/signin/tenant", permission: "client.create", feature: F, changesClientSystem: false },
    { method: "POST", path: "/api/signin/add", permission: "client.create", feature: F, changesClientSystem: false }
  ],
  pages: [],
  jobs: [],
  reports: [],
  mcpTools: [],
  useCases: []
};

const protectedPrefix = "dpapi:v1:";

function decodeKey(raw: string): Buffer {
  const key = Buffer.from(raw,"base64");
  if (key.length !== 32 || key.toString("base64") !== raw)
    throw new Error("Invalid local sign-in key. Restore the original key file.");
  return key;
}

/** Wrap the existing key in place only after a successful current-user round trip. */
export async function localKey(dataDir: string, protector = localKeyProtector()): Promise<Buffer> {
  const dir = join(dataDir, "keys");
  const file = join(dir, "signin.key");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const exists = existsSync(file);
  if (exists && process.platform !== "win32") chmodSync(file, 0o600);
  const raw = exists ? readFileSync(file, "utf8").trim() : randomBytes(32).toString("base64");
  if (raw.startsWith(protectedPrefix)) {
    if (protector.kind !== "dpapi") throw new Error("This sign-in key needs the original Windows account.");
    return decodeKey(await protector.unprotect(raw.slice(protectedPrefix.length)));
  }
  const key = decodeKey(raw);
  if (exists && protector.kind === "none") return key;
  let encoded = raw;
  if (protector.kind === "dpapi") {
    const wrapped = await protector.protect(raw);
    if (!wrapped || wrapped === raw || await protector.unprotect(wrapped) !== raw)
      throw new Error("Could not verify Windows protection for the local sign-in key.");
    encoded = protectedPrefix + wrapped;
  }
  if (!exists) {
    writeFileSync(file, encoded, { mode: 0o600, flag: "wx", flush: true });
  } else {
    const temp = file + "." + randomBytes(12).toString("hex");
    writeFileSync(temp, encoded, { mode: 0o600, flag: "wx", flush: true });
    try { renameSync(temp, file); }
    catch (error) { unlinkSync(temp); throw error; }
  }
  return key;
}

const html = (title: string, text: string) => {
  const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  return `<!doctype html><meta charset="utf-8"><title>${esc(title)}</title><style>body{font:16px/1.5 system-ui,sans-serif;margin:48px auto;max-width:560px;padding:0 16px;color:#242424}h1{font-size:24px}</style><h1>${esc(title)}</h1><p>${esc(text)}</p>`;
};

/** A short id from a name, not yet in `taken`. */
function slug(name: string, taken: Set<string>): string {
  const base = trimChar(name.toLowerCase().replace(/[^a-z0-9]+/g, "-"), "-").slice(0, 40) || "client";
  let id = base;
  let n = 2;
    while (taken.has(id)) id = `${base}-${n++}`;
  taken.add(id);
  return id;
}

/** One tenant as found, for the page. */
export interface FoundTenantView extends FoundTenant {
  /** The client already made for this tenant. */
  clientId?: string;
  /** This tenant wants its own sign-in (MFA, consent) before its environments can be listed. */
  needsSignIn?: boolean;
  error?: string;
  environments: (FoundEnvironment & { added: boolean })[];
}

/**
 * Sign-in for local mode: the routes, the page Microsoft sends the browser back to, and the `connect`
 * that reads client systems with the person's own sign-in.
 */
/** Microsoft's sign-out page: ends the person's Microsoft session in this browser. Public client apps can't revoke a refresh token, so this is the way to end it there. */
export const MICROSOFT_SIGN_OUT = "https://login.microsoftonline.com/organizations/oauth2/v2.0/logout";

export function localSignIn(o: { backend: Backend; orgId: string; principal: Principal; protector: Protector; port: () => number; fetch?: Post; readFetch?: FetchLike; now?: () => number }) {
  const pending = new Map<string, PendingSignIn>();
  const cache = new TokenCache(o.now);
  const now = o.now ?? Date.now;
  const readFetch: FetchLike = o.readFetch ?? (globalThis.fetch as unknown as FetchLike);
  const tokenOpts = (store: OrgStore) => ({ store, principalId: o.principal.id, protector: o.protector, ...(o.fetch ? { fetch: o.fetch } : {}), now });
  const extraKey = `signin/extra/${o.principal.id}`;

  /** The app to sign in with: a client's own app, the organisation's, or Microsoft's Power Platform CLI app. */
  const appFor = async (store: OrgStore, clientId?: string): Promise<{ app: string; source: "client" | "organisation" | "default" }> => {
    const c = clientId ? await getConnection(store, clientId) : undefined;
    if (c?.route === "own-app" && c.appClientId && GUID.test(c.appClientId)) return { app: c.appClientId, source: "client" };
    const org = (await store.getState("signin-app")) ?? process.env.PCX_SIGNIN_APP_ID;
    return org && GUID.test(org) ? { app: org, source: "organisation" } : { app: DEFAULT_SIGN_IN_APP, source: "default" };
  };

  const extraTenants = async (store: OrgStore): Promise<string[]> => JSON.parse((await store.getState(extraKey)) ?? "[]") as string[];

  const handlers: Record<string, RouteHandler> = {
    "GET /api/signin/status": async ({ ctx, store }) => {
      const acc = await accountStatus(store, o.principal.id);
      const { app, source } = await appFor(store, ctx.clientId);
      const out: Record<string, unknown> = { signedIn: !!acc, account: acc?.account ?? null, name: acc?.name ?? null, tenants: acc?.tenants ?? [], app, appSource: source };
      if (ctx.clientId) {
        const c = await getConnection(store, ctx.clientId);
        const s = c ? await signInStatus(store, o.principal.id, c.tenantId) : undefined;
        out.client = { connected: !!c, route: c?.route ?? null, tenantId: c?.tenantId ?? null, signedIn: !!s, own: !!s?.own, account: s?.account ?? null, at: s?.at ?? null };
      }
      return out;
    },
    "POST /api/signin/start": async ({ ctx, store, body }) => {
      const b = (body ?? {}) as { tenant?: unknown; forClient?: unknown };
      let tenant = typeof b.tenant === "string" && b.tenant.trim() ? b.tenant.trim() : "organizations";
      if (b.forClient === true) {
        if (!ctx.clientId) throw new HttpError(400, "Choose a client first.");
        const c = await getConnection(store, ctx.clientId);
        if (!c) throw new HttpError(400, "Set up this client's connection (its tenant) first.");
        tenant = c.tenantId;
      }
      const { app } = await appFor(store, b.forClient === true ? ctx.clientId : undefined);
      for (const [k, p] of pending) if (p.expiresAt < now()) pending.delete(k);
      if (pending.size > 50) throw new HttpError(429, "Too many sign-ins waiting: finish or close the open ones.");
      const acc = await accountStatus(store, o.principal.id);
      try {
        const { url, pending: p } = startSignIn({ orgId: o.orgId, principalId: o.principal.id, tenant, appClientId: app, redirectUri: `http://localhost:${o.port()}`, now: now(), ...(tenant !== "organizations" && acc?.account ? { loginHint: acc.account } : {}) });
        pending.set(p.state, p);
        return { url };
      } catch (e) {
        if (e instanceof SignInError) throw new HttpError(400, e.message);
        throw e;
      }
    },
    "POST /api/signin/sign-out": async ({ ctx, store }) => {
      await signOut(store, ctx, o.principal.id);
      cache.clear();
      // Forgetting the sign-in here doesn't end it with Microsoft; the page opens this address to do that.
      return { signedIn: false, microsoftSignOut: MICROSOFT_SIGN_OUT };
    },
    "PUT /api/signin/app": async ({ store, body }) => {
      const id = String((body as { appClientId?: unknown } | undefined)?.appClientId ?? "").trim();
      if (!id) {
        await store.deleteState("signin-app");
        return { app: DEFAULT_SIGN_IN_APP, appSource: "default" };
      }
      if (!GUID.test(id)) throw new HttpError(400, "The sign-in app id should be a GUID.");
      await store.putState("signin-app", id);
      return { app: id, appSource: "organisation" };
    },
    "GET /api/signin/discover": async ({ store, directory }) => {
      const acc = await accountStatus(store, o.principal.id);
      if (!acc) return { signedIn: false, tenants: [] };
      const tok = async (tenant: string, resource: string) => (await delegatedToken(tokenOpts(store), tenant, resource)).token;
      let tenants: FoundTenant[] = [];
      let note: string | undefined;
      try {
        tenants = await listTenants(await tok(acc.home, ARM_URL), readFetch);
      } catch {
        note = "Microsoft didn't list your other tenants, so only the ones you've signed in to are shown. Add another tenant below by an environment address or a domain.";
      }
      for (const t of [acc.home, ...acc.tenants, ...(await extraTenants(store))]) if (!tenants.some((x) => x.tenantId === t)) tenants.push({ tenantId: t, name: t === acc.home && acc.account?.includes("@") ? (acc.account.split("@")[1] as string) : t });
      const clients = await directory.clients();
      const known = new Set((await directory.allEnvironments()).map((e) => e.address.toLowerCase()));
      const out: FoundTenantView[] = [];
      for (const t of tenants.slice(0, MAX_TENANTS)) {
        const clientId = clients.find((c) => c.tenantId?.toLowerCase() === t.tenantId)?.id;
        const view: FoundTenantView = { ...t, ...(clientId ? { clientId } : {}), environments: [] };
        try {
          view.environments = (await listEnvironments(await tok(t.tenantId, DISCOVERY_URL), readFetch)).map((e) => ({ ...e, added: known.has(e.url) }));
        } catch (e) {
          if (e instanceof SignInError && e.code && NEEDS_OWN_SIGN_IN.has(e.code)) view.needsSignIn = true;
          else view.error = (e as Error).message;
        }
        out.push(view);
      }
      out.sort((a, b) => {
        if (a.tenantId === acc.home) return -1;
        if (b.tenantId === acc.home) return 1;
        return a.name.localeCompare(b.name);
      });
      return { signedIn: true, account: acc.account ?? null, home: acc.home, tenants: out, ...(note ? { note } : {}), ...(tenants.length > MAX_TENANTS ? { more: tenants.length - MAX_TENANTS } : {}) };
    },
    "POST /api/signin/tenant": async ({ store, body }) => {
      const text = String((body as { text?: unknown } | undefined)?.text ?? "").slice(0, 300);
      let tenantId: string;
      try {
        tenantId = await tenantFromText(text, readFetch);
      } catch (e) {
        throw new HttpError(400, (e as Error).message);
      }
      const list = await extraTenants(store);
      if (!list.includes(tenantId)) await store.putState(extraKey, JSON.stringify([...list, tenantId].slice(-50)));
      return { tenantId };
    },
    "POST /api/signin/add": async ({ ctx, store, directory, body }) => {
      const list = (body as { clients?: unknown } | undefined)?.clients;
      if (!Array.isArray(list) || !list.length || list.length > 50) throw new HttpError(400, "Choose between 1 and 50 clients to add.");
      const clients = await directory.clients();
      const ids = new Set(clients.map((c) => c.id));
      const added: { clientId: string; name: string; created: boolean; environments: string[] }[] = [];
      for (const raw of list as { tenantId?: unknown; name?: unknown; environments?: unknown }[]) {
        const tenantId = String(raw?.tenantId ?? "").toLowerCase();
        const name = String(raw?.name ?? "").trim().slice(0, 120);
        if (!GUID.test(tenantId)) throw new HttpError(400, "Each client needs its tenant id.");
        if (!name) throw new HttpError(400, "Each client needs a name.");
        const envs = Array.isArray(raw.environments) ? (raw.environments as { url?: unknown; name?: unknown; production?: unknown }[]) : [];
        if (envs.length > 50) throw new HttpError(400, "Add at most 50 environments to a client at once.");
        const existing = clients.find((c) => c.tenantId?.toLowerCase() === tenantId);
        let clientId = existing?.id;
        try {
          if (!clientId) {
            clientId = slug(name, ids);
            clients.push(await directory.createClient({ id: clientId, name, tenantId }));
          }
          if (!(await getConnection(store, clientId))) await saveConnection(store, ctx, { clientId, tenantId, route: "user" });
          const have = await directory.environments(clientId);
          const envIds = new Set(have.map((e) => e.id));
          const addresses = new Set(have.map((e) => e.address.toLowerCase()));
          const done: string[] = [];
          for (const e of envs) {
            const url = dataverseUrl(String(e?.url ?? ""));
            const envName = String(e?.name ?? "").trim().slice(0, 80);
            if (!url || !envName) throw new HttpError(400, "Each environment needs a Dataverse address and a name.");
            if (addresses.has(url)) continue;
            await directory.addEnvironment({ id: slug(envName, envIds), clientId, name: envName, kind: "dataverse", address: url, production: e?.production === true });
            addresses.add(url);
            done.push(envName);
          }
          added.push({ clientId, name: existing?.name ?? name, created: !existing, environments: done });
        } catch (e) {
          if (e instanceof DirectoryError || e instanceof ConnectionError) throw new HttpError(400, e.message);
          throw e;
        }
      }
      return { added };
    }
  };

  /**
   * Microsoft sends the browser back to http://localhost:<port>/?code=…&state=… (the Power Platform CLI
   * app only allows the root). Answered here only when it carries a sign-in started on this PC;
   * otherwise the web shell loads as usual.
   */
  const outside = async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> => {
    const isCallback = (url.pathname === "/" || url.pathname === "/signin/callback") && url.searchParams.has("state") && (url.searchParams.has("code") || url.searchParams.has("error"));
    if (!isCallback) return false;
    const answer = (status: number, title: string, text: string) => {
      const nonce = status === 200 ? randomBytes(18).toString("base64") : "";
      const script = nonce ? `<script nonce="${nonce}">window.close()</script>` : "";
      res.writeHead(status, { "content-type": "text/html; charset=utf-8", "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'${nonce ? "; script-src 'nonce-" + nonce + "'" : ""}`, "referrer-policy": "no-referrer", "cache-control": "no-store" });
      res.end(html(title, text) + script);
      return true;
    };
    if (req.method !== "GET") return answer(405, "Not allowed", "This address only takes the sign-in coming back from Microsoft.");
    const p = pending.get(url.searchParams.get("state") ?? "");
    if (!p) return answer(400, "Sign-in not recognised", "This sign-in wasn't started here, or it was already used. Start it again from the console.");
    pending.delete(p.state);
    const err = url.searchParams.get("error");
    if (err) return answer(400, "Sign-in didn't finish", `Microsoft said: ${(url.searchParams.get("error_description") ?? err).split("\r\n")[0]!.slice(0, 400)}`);
    const ctx = checkContext({ orgId: p.orgId, principal: o.principal });
    try {
      const r = await finishSignIn(new OrgStore(o.backend, ctx), ctx, p, url.searchParams.get("code") ?? "", o.protector, { ...(o.fetch ? { fetch: o.fetch } : {}), now: now() });
      cache.clear();
      return answer(200, "Signed in", `You're signed in${r.account ? (" as " + r.account) : ""}. If this tab stays open, close it and return to the console.`);
    } catch (e) {
      // The console's own sign-in messages are shown; anything else gets a reference, and the detail goes to the log.
      if (e instanceof SignInError || e instanceof ConnectionError) return answer(400, "Sign-in didn't finish", e.message);
      const ref = "SI-" + randomBytes(4).toString("hex").toUpperCase();
      console.error(`[sign-in ${ref}]`, e);
      return answer(500, "Sign-in didn't finish", `Something went wrong finishing the sign-in. Start it again from the console. If it keeps happening, quote reference ${ref}.`);
    }
  };

  /** Reaches a client's systems with the person's own sign-in. */
  const connect: NonNullable<ServerOptions["connect"]> = async (ctx, store, entitlement) =>
    new ConnectorHub(ctx, entitlement, await getConnection(store, entitlement.clientId), cache, delegatedProvider(tokenOpts(store)), o.readFetch);

  return { module: { manifest: SIGNIN_MANIFEST, handlers }, outside, connect };
}
