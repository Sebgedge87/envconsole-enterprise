/**
 * Signing in to a client's tenant as the person at the PC (local mode). The browser signs in with
 * Microsoft (authorisation code with PKCE, redirected back to this PC), and the console keeps that
 * person's refresh token for the client, encrypted. Each read then gets a token for its resource from
 * the refresh token, so the person only sees what their own account can see in that tenant.
 *
 * The app used is a public client (no secret): the partner's app or the client's own, registered with
 * the redirect address http://localhost and "Allow public client flows" on.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import type { OrgStore } from "../storage/store.js";
import type { TenantContext } from "../tenancy/context.js";
import { writeAudit } from "../audit/audit.js";
import { SignInError, type TokenGrant, type TokenProvider } from "./tokens.js";

type Post = (url: string, init: { method: "POST"; headers: Record<string, string>; body: string }) => Promise<Response>;

const AUTHORITY = "https://login.microsoftonline.com";
const TENANT = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[a-z0-9-]+(\.[a-z0-9-]+)+)$/i;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Asked for at sign-in: who the person is, and a refresh token. Resources are asked for one by one later. */
const SIGN_IN_SCOPE = "openid profile offline_access";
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
  clientId: string;
  principalId: string;
  tenantId: string;
  appClientId: string;
  redirectUri: string;
  expiresAt: number;
}

/** What's kept for one person and one client (the refresh token encrypted). */
export interface SavedSignIn {
  sealed: string;
  account?: string;
  name?: string;
  appClientId: string;
  tenantId: string;
  at: string;
}

const key = (clientId: string, principalId: string) => `signin/${clientId}/${principalId}`;

/**
 * The Microsoft sign-in address for a person and client, and what to remember until it comes back.
 * Pure apart from random values.
 */
export function startSignIn(o: { orgId: string; clientId: string; principalId: string; tenantId: string; appClientId: string; redirectUri: string; now?: number; loginHint?: string }): { url: string; pending: PendingSignIn } {
  if (!TENANT.test(o.tenantId)) throw new SignInError("The client's tenant id isn't valid.");
  if (!GUID.test(o.appClientId)) throw new SignInError("The sign-in app id should be a GUID.");
  if (!/^http:\/\/(localhost|127\.0\.0\.1):\d{1,5}\/signin\/callback$/.test(o.redirectUri)) throw new SignInError("Sign-in can only come back to this PC.");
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
  const pending: PendingSignIn = { state, verifier, orgId: o.orgId, clientId: o.clientId, principalId: o.principalId, tenantId: o.tenantId, appClientId: o.appClientId, redirectUri: o.redirectUri, expiresAt: (o.now ?? Date.now()) + PENDING_MS };
  return { url: `${AUTHORITY}/${encodeURIComponent(o.tenantId)}/oauth2/v2.0/authorize?${q}`, pending };
}

/** The claims of a JWT, for display only (the token came straight from Microsoft over TLS). */
function claims(jwt: string | undefined): Record<string, unknown> {
  try {
    return jwt ? (JSON.parse(Buffer.from(jwt.split(".")[1] ?? "", "base64url").toString("utf8")) as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

async function tokenCall(tenantId: string, form: Record<string, string>, post: Post): Promise<{ access_token?: string; refresh_token?: string; id_token?: string; expires_in?: number }> {
  // Sign-in to Microsoft Entra ID, not a change to a client system.
  const r = await post(`${AUTHORITY}/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form).toString() });
  const j = (await r.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; id_token?: string; expires_in?: number; error?: string; error_description?: string };
  if (!r.ok) {
    const code = /AADSTS\d+/.exec(j.error_description ?? "")?.[0];
    const hint =
      code === "AADSTS65001" ? " The client's admin needs to consent to the app first."
      : code === "AADSTS7000218" ? " Turn on \"Allow public client flows\" on the app registration."
      : code === "AADSTS50011" ? " Add http://localhost as a Mobile and desktop redirect address on the app registration."
      : j.error === "invalid_grant" ? " Sign in to this client again."
      : "";
    throw new SignInError(`Microsoft refused the sign-in${code ? ` (${code})` : ""}.${hint}`, code ?? j.error);
  }
  return j;
}

/**
 * Finishes a sign-in: swaps the code for tokens, and keeps the refresh token (encrypted) for this person
 * and client. Audited. Returns the account signed in with.
 */
export async function finishSignIn(store: OrgStore, ctx: TenantContext, p: PendingSignIn, code: string, protector: Protector, o: { fetch?: Post; now?: number } = {}): Promise<{ account?: string }> {
  if ((o.now ?? Date.now()) > p.expiresAt) throw new SignInError("The sign-in took too long: start it again.");
  if (!code || code.length > 4000) throw new SignInError("Microsoft didn't send a sign-in code.");
  const j = await tokenCall(p.tenantId, { grant_type: "authorization_code", client_id: p.appClientId, code, redirect_uri: p.redirectUri, code_verifier: p.verifier, scope: SIGN_IN_SCOPE }, o.fetch ?? (globalThis.fetch as Post));
  if (!j.refresh_token) throw new SignInError("Microsoft didn't send a refresh token: the app needs the offline_access permission.");
  const c = claims(j.id_token);
  const account = typeof c.preferred_username === "string" ? c.preferred_username : typeof c.upn === "string" ? c.upn : undefined;
  const saved: SavedSignIn = { sealed: protector.protect(j.refresh_token), appClientId: p.appClientId, tenantId: p.tenantId, at: new Date(o.now ?? Date.now()).toISOString(), ...(account ? { account } : {}), ...(typeof c.name === "string" ? { name: c.name } : {}) };
  await store.putState(key(p.clientId, p.principalId), JSON.stringify(saved));
  await writeAudit(store, ctx, { what: "connection.signed-in", clientId: p.clientId, result: "ok", detail: { tenantId: p.tenantId, ...(account ? { account } : {}) } });
  return account ? { account } : {};
}

/** The saved sign-in of a person for a client, without the token. */
export async function signInStatus(store: OrgStore, clientId: string, principalId: string): Promise<Omit<SavedSignIn, "sealed"> | undefined> {
  const raw = await store.getState(key(clientId, principalId));
  if (!raw) return undefined;
  const { sealed: _drop, ...rest } = JSON.parse(raw) as SavedSignIn;
  return rest;
}

/** Forgets a person's sign-in for a client (audited). */
export async function signOut(store: OrgStore, ctx: TenantContext, clientId: string, principalId: string): Promise<void> {
  await store.deleteState(key(clientId, principalId));
  await writeAudit(store, ctx, { what: "connection.signed-out", clientId, result: "ok" });
}

/**
 * Gets tokens for each resource from a person's saved sign-in for a client. Microsoft may send a new
 * refresh token; it replaces the saved one. With no sign-in, it says where to sign in.
 */
export function delegatedProvider(o: { store: OrgStore; clientId: string; principalId: string; protector: Protector; fetch?: Post; now?: () => number }): TokenProvider {
  const post = o.fetch ?? (globalThis.fetch as Post);
  const now = o.now ?? Date.now;
  return {
    id: `user:${o.principalId}`,
    async acquire(tenantId, resource): Promise<TokenGrant> {
      const raw = await o.store.getState(key(o.clientId, o.principalId));
      if (!raw) throw new SignInError("You haven't signed in to this client yet: use Sign in to this client in Admin › Clients › Connection.", "not-signed-in");
      const saved = JSON.parse(raw) as SavedSignIn;
      if (saved.tenantId.toLowerCase() !== tenantId.toLowerCase()) throw new SignInError("The client's tenant changed since you signed in: sign in to this client again.", "tenant-changed");
      const j = await tokenCall(tenantId, { grant_type: "refresh_token", client_id: saved.appClientId, refresh_token: o.protector.unprotect(saved.sealed), scope: `${resource.replace(/\/+$/, "")}/.default offline_access` }, post);
      if (!j.access_token) throw new SignInError("Microsoft didn't send a token.");
      if (j.refresh_token) await o.store.putState(key(o.clientId, o.principalId), JSON.stringify({ ...saved, sealed: o.protector.protect(j.refresh_token) }));
      return { token: j.access_token, expiresAt: now() + (j.expires_in ?? 3600) * 1000 };
    }
  };
}
