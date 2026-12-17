/**
 * Signing in with Microsoft as the person at the PC (local mode). The browser signs in (authorisation
 * code with PKCE, redirected back to http://localhost on this PC), and the console keeps that person's
 * refresh token, encrypted, per tenant. Each read then gets a token for its resource from the refresh
 * token, so the person only sees what their own account can see in that tenant.
 *
 * One sign-in serves every tenant the account can reach: the home sign-in is tried for any tenant that
 * has no sign-in of its own. A tenant that wants its own sign-in (MFA, consent) gets one, kept apart.
 *
 * The app is a public client (no secret). By default it's Microsoft's Power Platform CLI app, as the
 * current console uses; an organisation can use its own app registration instead.
 */
import { trimChar } from "../kernel/text.js";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import type { OrgStore } from "../storage/store.js";
import type { TenantContext } from "../tenancy/context.js";
import { writeAudit } from "../audit/audit.js";
import { SignInError, type TokenGrant, type TokenProvider } from "./tokens.js";

type Post = (url: string, init: { method: "POST"; headers: Record<string, string>; body: string }) => Promise<Response>;

const AUTHORITY = "https://login.microsoftonline.com";
const TENANT_GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TENANT_DOMAIN = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i;
/** Whether a tenant id is a GUID or a domain (or organizations). */
const isTenant = (s: string) => TENANT_GUID.test(s) || TENANT_DOMAIN.test(s) || s.toLowerCase() === "organizations";
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Microsoft's Power Platform CLI app: a public client that accepts http://localhost on any port. */
export const DEFAULT_SIGN_IN_APP = "9cee029c-6210-4654-90bb-17e6e9d36617";
/** Asked for at sign-in (as the current console): the Discovery service, a refresh token, and who the person is. */
export const SIGN_IN_SCOPE = "https://globaldisco.crm.dynamics.com/user_impersonation offline_access openid profile";
const PENDING_MS = 10 * 60_000;

/** Encrypts and decrypts small secrets kept in the store (refresh tokens). */
export interface Protector {
  protect(plain: string): string;
  unprotect(sealed: string): string;
}

/**
 * AES-256-GCM with a key held outside the store (local mode: a key file in the data folder, readable
 * only by the person's account). A copy of the store alone can't be used to sign in.
 */
export function aesProtector(key: Buffer): Protector {
  if (key.length !== 32) throw new Error("The sign-in key must be 32 bytes.");
  return {
    protect(plain) {
      const iv = randomBytes(12);
      const c = createCipheriv("aes-256-gcm", key, iv);
      const data = Buffer.concat([c.update(plain, "utf8"), c.final()]);
      return `v1.${Buffer.concat([iv, c.getAuthTag(), data]).toString("base64")}`;
    },
    unprotect(sealed) {
      if (!sealed.startsWith("v1.")) throw new SignInError("The saved sign-in can't be read: sign in again.");
      const b = Buffer.from(sealed.slice(3), "base64");
      try {
        const d = createDecipheriv("aes-256-gcm", key, b.subarray(0, 12));
        d.setAuthTag(b.subarray(12, 28));
        return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8");
      } catch {
        throw new SignInError("The saved sign-in can't be read (the key changed): sign in again.");
      }
    }
  };
}

/** A sign-in started in the browser and not finished yet. */
export interface PendingSignIn {
  state: string;
  verifier: string;
  orgId: string;
  principalId: string;
  /** The authority: "organizations" for the home sign-in, or one tenant. */
  tenant: string;
  appClientId: string;
  redirectUri: string;
  expiresAt: number;
}

/** What's kept for one person and one tenant (the refresh token encrypted). */
export interface SavedSignIn {
  sealed: string;
  account?: string;
  name?: string;
  appClientId: string;
  /** The tenant's id (from the id token). */
  tenantId: string;
  at: string;
}

/** The person's home sign-in: which tenant's entry it is, and the tenants they signed in to apart from it. */
interface AccountIndex {
  home: string;
  account?: string;
  name?: string;
  tenants: string[];
  /** Domains seen for a tenant id (a connection may name the tenant by domain). */
  aliases: Record<string, string>;
}

const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const tenantKey = (tenantId: string, principalId: string) => `signin/tenant/${tenantId.toLowerCase()}/${principalId}`;
const accountKey = (principalId: string) => `signin/account/${principalId}`;

/**
 * The Microsoft sign-in address for a person, and what to remember until it comes back. `tenant` is
 * "organizations" for the home sign-in, or a tenant that wants its own. Pure apart from random values.
 */
export function startSignIn(o: { orgId: string; principalId: string; tenant: string; appClientId: string; redirectUri: string; now?: number; loginHint?: string }): { url: string; pending: PendingSignIn } {
  if (!isTenant(o.tenant)) throw new SignInError("That tenant id isn't valid.");
  if (!GUID.test(o.appClientId)) throw new SignInError("The sign-in app id should be a GUID.");
  if (!/^http:\/\/(localhost|127\.0\.0\.1):\d{1,5}$/.test(o.redirectUri)) throw new SignInError("Sign-in can only come back to this PC.");
  const verifier = randomBytes(48).toString("base64url");
  const state = randomBytes(24).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const q = new URLSearchParams({
    client_id: o.appClientId,
    response_type: "code",
    redirect_uri: o.redirectUri,
    response_mode: "query",
    scope: SIGN_IN_SCOPE,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    prompt: "select_account",
    ...(o.loginHint ? { login_hint: o.loginHint } : {})
  });
  const pending: PendingSignIn = { state, verifier, orgId: o.orgId, principalId: o.principalId, tenant: o.tenant, appClientId: o.appClientId, redirectUri: o.redirectUri, expiresAt: (o.now ?? Date.now()) + PENDING_MS };
  return { url: `${AUTHORITY}/${encodeURIComponent(o.tenant)}/oauth2/v2.0/authorize?${q}`, pending };
}

/** The claims of a JWT, for display only (the token came straight from Microsoft over TLS). */
function claims(jwt: string | undefined): Record<string, unknown> {
  try {
    return jwt ? (JSON.parse(Buffer.from(jwt.split(".")[1] ?? "", "base64url").toString("utf8")) as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Microsoft's codes that mean "this tenant wants its own sign-in" (MFA, consent, a policy). */
export const NEEDS_OWN_SIGN_IN = new Set(["AADSTS50076", "AADSTS50079", "AADSTS50158", "AADSTS50001", "AADSTS65001", "AADSTS53003", "AADSTS50072", "AADSTS16000", "AADSTS50020"]);

async function tokenCall(tenantId: string, form: Record<string, string>, post: Post): Promise<{ access_token?: string; refresh_token?: string; id_token?: string; expires_in?: number }> {
  // Sign-in to Microsoft Entra ID, not a change to a client system.
  const r = await post(`${AUTHORITY}/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form).toString() });
  const j = (await r.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; id_token?: string; expires_in?: number; error?: string; error_description?: string };
  if (!r.ok) {
    const code = /AADSTS\d+/.exec(j.error_description ?? "")?.[0];
    let hint;
    if (code === "AADSTS65001") hint = " The tenant's admin needs to consent to the sign-in app first.";
    else if (code === "AADSTS50076" || code === "AADSTS50079") hint = " This tenant wants multi-factor sign-in: sign in to it on its own.";
    else if (code === "AADSTS7000218") hint = " Turn on \"Allow public client flows\" on the app registration.";
    else if (code === "AADSTS50011") hint = " Add http://localhost as a Mobile and desktop redirect address on the app registration.";
    else if (j.error === "invalid_grant") hint = " Sign in again.";
    else hint = "";
    throw new SignInError(`Microsoft refused the sign-in${code ? (" (" + code + ")") : ""}.${hint}`, code ?? j.error);
  }
  return j;
}

async function readIndex(store: OrgStore, principalId: string): Promise<AccountIndex | undefined> {
  const raw = await store.getState(accountKey(principalId));
  return raw ? (JSON.parse(raw) as AccountIndex) : undefined;
}

/**
 * Finishes a sign-in: swaps the code for tokens, and keeps the refresh token (encrypted) for this person
 * and the tenant the id token names. The first sign-in (or one with "organizations") becomes the home
 * sign-in. Audited. Returns the account and tenant signed in to.
 */
export async function finishSignIn(store: OrgStore, ctx: TenantContext, p: PendingSignIn, code: string, protector: Protector, o: { fetch?: Post; now?: number } = {}): Promise<{ account?: string; tenantId: string }> {
  if ((o.now ?? Date.now()) > p.expiresAt) throw new SignInError("The sign-in took too long: start it again.");
  if (!code || code.length > 4000) throw new SignInError("Microsoft didn't send a sign-in code.");
  const j = await tokenCall(p.tenant, { grant_type: "authorization_code", client_id: p.appClientId, code, redirect_uri: p.redirectUri, code_verifier: p.verifier, scope: SIGN_IN_SCOPE }, o.fetch ?? (globalThis.fetch as Post));
  if (!j.refresh_token) throw new SignInError("Microsoft didn't send a refresh token: the app needs the offline_access permission.");
  const c = claims(j.id_token);
  let tid;
  if (typeof c.tid === "string" && GUID_RE.test(c.tid)) tid = c.tid.toLowerCase();
  else if (GUID_RE.test(p.tenant)) tid = p.tenant.toLowerCase();
  else tid = undefined;
  if (!tid) throw new SignInError("Microsoft didn't say which tenant you signed in to.");
  let account;
  if (typeof c.preferred_username === "string") account = c.preferred_username;
  else if (typeof c.upn === "string") account = c.upn;
  else account = undefined;
  const name = typeof c.name === "string" ? c.name : undefined;
  const saved: SavedSignIn = { sealed: protector.protect(j.refresh_token), appClientId: p.appClientId, tenantId: tid, at: new Date(o.now ?? Date.now()).toISOString(), ...(account ? { account } : {}), ...(name ? { name } : {}) };
  await store.putState(tenantKey(tid, p.principalId), JSON.stringify(saved));
  await store.mutateState(accountKey(p.principalId), (prev) => {
    const idx: AccountIndex = prev ? (JSON.parse(prev) as AccountIndex) : { home: tid, tenants: [], aliases: {} };
    if (p.tenant === "organizations" || !prev) Object.assign(idx, { home: tid, ...(account ? { account } : {}), ...(name ? { name } : {}) });
    if (!idx.tenants.includes(tid)) idx.tenants.push(tid);
    if (!GUID_RE.test(p.tenant) && p.tenant !== "organizations") idx.aliases[p.tenant.toLowerCase()] = tid;
    return JSON.stringify(idx);
  });
  await writeAudit(store, ctx, { what: "connection.signed-in", result: "ok", detail: { tenantId: tid, ...(account ? { account } : {}) } });
  return { tenantId: tid, ...(account ? { account } : {}) };
}

/** Who the person is signed in as, and the tenants they signed in to on their own; nothing secret. */
export async function accountStatus(store: OrgStore, principalId: string): Promise<{ home: string; account?: string; name?: string; tenants: string[] } | undefined> {
  const idx = await readIndex(store, principalId);
  return idx ? { home: idx.home, tenants: idx.tenants, ...(idx.account ? { account: idx.account } : {}), ...(idx.name ? { name: idx.name } : {}) } : undefined;
}

/** The sign-in used for a tenant: its own, else the home sign-in (tried in that tenant). */
async function signInFor(store: OrgStore, principalId: string, tenantId: string): Promise<{ key: string; saved: SavedSignIn; own: boolean } | undefined> {
  const idx = await readIndex(store, principalId);
  if (!idx) return undefined;
  const tid = (GUID_RE.test(tenantId) ? tenantId : idx.aliases[tenantId.toLowerCase()] ?? tenantId).toLowerCase();
  const ownRaw = await store.getState(tenantKey(tid, principalId));
  if (ownRaw) return { key: tenantKey(tid, principalId), saved: JSON.parse(ownRaw) as SavedSignIn, own: true };
  const homeRaw = await store.getState(tenantKey(idx.home, principalId));
  return homeRaw ? { key: tenantKey(idx.home, principalId), saved: JSON.parse(homeRaw) as SavedSignIn, own: false } : undefined;
}

/** Whether a tenant has a sign-in to try (its own, or the home one), without the token. */
export async function signInStatus(store: OrgStore, principalId: string, tenantId: string): Promise<{ account?: string; at: string; own: boolean } | undefined> {
  const s = await signInFor(store, principalId, tenantId);
  return s ? { at: s.saved.at, own: s.own, ...(s.saved.account ? { account: s.saved.account } : {}) } : undefined;
}

/**
 * Forgets one tenant's own sign-in for a person and drops it from their account index. The home
 * sign-in is kept (it is the person's Microsoft account, not the tenant's). Audited when something went.
 */
export async function forgetTenant(store: OrgStore, ctx: TenantContext, principalId: string, tenant: string): Promise<boolean> {
  const idx = await readIndex(store, principalId);
  if (!idx || !tenant) return false;
  const tid = (GUID_RE.test(tenant) ? tenant : idx.aliases[tenant.toLowerCase()] ?? "").toLowerCase();
  if (!tid || tid === idx.home) return false;
  await store.deleteState(tenantKey(tid, principalId));
  await store.mutateState(accountKey(principalId), (prev) => {
    const next = JSON.parse(prev ?? JSON.stringify(idx)) as AccountIndex;
    next.tenants = next.tenants.filter((t) => t !== tid);
    for (const [k, v] of Object.entries(next.aliases)) if (v === tid) delete next.aliases[k];
    return JSON.stringify(next);
  });
  await writeAudit(store, ctx, { what: "connection.signed-out", result: "ok", detail: { tenantId: tid } });
  return true;
}

/** Forgets all of a person's sign-ins (audited). */
export async function signOut(store: OrgStore, ctx: TenantContext, principalId: string): Promise<void> {
  const idx = await readIndex(store, principalId);
  for (const t of new Set([...(idx?.tenants ?? []), ...(idx ? [idx.home] : [])])) await store.deleteState(tenantKey(t, principalId));
  await store.deleteState(accountKey(principalId));
  await writeAudit(store, ctx, { what: "connection.signed-out", result: "ok" });
}

/**
 * A token for one resource in one tenant from the person's saved sign-in. Microsoft may send a new
 * refresh token; it replaces the saved one. With no sign-in, it says where to sign in.
 */
export async function delegatedToken(o: { store: OrgStore; principalId: string; protector: Protector; fetch?: Post; now?: () => number }, tenantId: string, resource: string): Promise<TokenGrant> {
  const now = o.now ?? Date.now;
  const s = await signInFor(o.store, o.principalId, tenantId);
  if (!s) throw new SignInError("You haven't signed in yet: use Sign in with Microsoft in Settings › Clients.", "not-signed-in");
  const j = await tokenCall(tenantId, { grant_type: "refresh_token", client_id: s.saved.appClientId, refresh_token: o.protector.unprotect(s.saved.sealed), scope: `${trimChar(resource, "/", "end")}/.default offline_access` }, o.fetch ?? (globalThis.fetch as Post));
  if (!j.access_token) throw new SignInError("Microsoft didn't send a token.");
  if (j.refresh_token) await o.store.putState(s.key, JSON.stringify({ ...s.saved, sealed: o.protector.protect(j.refresh_token) }));
  return { token: j.access_token, expiresAt: now() + (j.expires_in ?? 3600) * 1000 };
}

/** Gets tokens for each resource from the person's saved sign-in, for the client's tenant. */
export function delegatedProvider(o: { store: OrgStore; principalId: string; protector: Protector; fetch?: Post; now?: () => number }): TokenProvider {
  return {
    id: `user:${o.principalId}`,
    acquire: (tenantId, resource) => delegatedToken(o, tenantId, resource)
  };
}
