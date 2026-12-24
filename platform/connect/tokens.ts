/**
 * Tokens for client tenants. The cache is keyed by organisation, client and resource, so one client's
 * token is never handed to another (acceptance criterion 6). Providers sign in to a client tenant:
 * the app's own permissions (client credentials, with a secret or a certificate) for scheduled reads,
 * or on behalf of the signed-in person, so they only see what their own account can see.
 */
import { trimChar } from "../kernel/text.js";
import { createHash, createPrivateKey, createSign, randomUUID, X509Certificate } from "node:crypto";
import type { TenantContext } from "../tenancy/context.js";
import type { TokenSource } from "./contract.js";

/** A token and when it stops working (ms since 1970). */
export interface TokenGrant {
  token: string;
  expiresAt: number;
}

/** Signs in to one tenant for one resource. */
export interface TokenProvider {
  /** A short name for the cache key, so app and on-behalf-of tokens don't mix. */
  readonly id: string;
  acquire(tenantId: string, resource: string): Promise<TokenGrant>;
}

/** A sign-in failure, with a message safe to show. */
export class SignInError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message);
  }
}

const EARLY_MS = 5 * 60_000;

/** Caches tokens per organisation, client, tenant, provider and resource, renewing five minutes before expiry. */
export class TokenCache {
  private readonly grants = new Map<string, TokenGrant>();
  private readonly pending = new Map<string, Promise<TokenGrant>>();

  constructor(private readonly now: () => number = Date.now) {}

  /** A token source for one client of one organisation. */
  source(ctx: TenantContext, client: { id: string; tenantId: string }, provider: TokenProvider): TokenSource {
    if (ctx.clientId && ctx.clientId !== client.id) throw new SignInError("The request is for a different client than this connection.");
    return {
      token: async (resource: string) => {
        // The tenant is part of the key, so fixing a client's tenant never reuses a token for the old one.
        const key = `${ctx.orgId}|${client.id}|${client.tenantId.toLowerCase()}|${provider.id}|${resource}`;
        const hit = this.grants.get(key);
        if (hit && hit.expiresAt - EARLY_MS > this.now()) return hit.token;
        let p = this.pending.get(key);
        if (!p) {
          p = provider.acquire(client.tenantId, resource).finally(() => this.pending.delete(key));
          this.pending.set(key, p);
        }
        const g = await p;
        this.grants.set(key, g);
        return g.token;
      }
    };
  }

  /** Forgets every token of one client (after its connection changes). */
  forget(orgId: string, clientId: string): void {
    for (const k of this.grants.keys()) if (k.startsWith(`${orgId}|${clientId}|`)) this.grants.delete(k);
  }

  /** Forgets every token (after a person signs in or out). */
  clear(): void {
    this.grants.clear();
  }
}

type Post = (url: string, init: { method: "POST"; headers: Record<string, string>; body: string }) => Promise<Response>;

const TENANT = /^[A-Za-z0-9.-]{1,100}$/;
const scopeFor = (resource: string) => `${trimChar(resource, "/", "end")}/.default`;
const b64url = (b: Buffer | string) => Buffer.from(b).toString("base64url");

async function tokenRequest(authority: string, tenantId: string, form: Record<string, string>, post: Post, now: () => number): Promise<TokenGrant> {
  if (!TENANT.test(tenantId)) throw new SignInError("The client's tenant id isn't valid.");
  // Sign-in to Microsoft Entra ID, not a change to a client system.
  const r = await post(`${authority}/${tenantId}/oauth2/v2.0/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form).toString() });
  const j = (await r.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string; error_description?: string };
  if (!r.ok || !j.access_token) {
    const code = /AADSTS\d+/.exec(j.error_description ?? "")?.[0];
    throw new SignInError(`Signing in to the client's tenant failed${code ? (" (" + code + ")") : ""}: ${(j.error_description ?? j.error ?? ("HTTP " + r.status)).split("\r\n")[0]}`, code);
  }
  return { token: j.access_token, expiresAt: now() + (j.expires_in ?? 3600) * 1000 };
}

/** The app's own credential: a secret, or a certificate (PEM) with its private key. */
export type AppCredential = { kind: "secret"; secret: string } | { kind: "certificate"; certificatePem: string; privateKeyPem: string };

/** Builds the signed client assertion Entra ID accepts in place of a secret. */
export function clientAssertion(clientId: string, audience: string, cert: { certificatePem: string; privateKeyPem: string }, now = Date.now()): string {
  const der = new X509Certificate(cert.certificatePem).raw;
  const header = { alg: "RS256", typ: "JWT", "x5t#S256": b64url(createHash("sha256").update(der).digest()) };
  const t = Math.floor(now / 1000);
  const payload = { aud: audience, iss: clientId, sub: clientId, jti: randomUUID(), nbf: t - 60, iat: t, exp: t + 600 };
  const unsigned = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  const sig = createSign("RSA-SHA256").update(unsigned).sign(createPrivateKey(cert.privateKeyPem));
  return `${unsigned}.${b64url(sig)}`;
}

/** Signs in as an app (the partner's multi-tenant app, or the client's own registration). */
export function appProvider(o: { clientId: string; credential: () => Promise<AppCredential>; authority?: string; fetch?: Post; now?: () => number }): TokenProvider {
  const authority = o.authority ?? "https://login.microsoftonline.com";
  const post = o.fetch ?? (globalThis.fetch as Post);
  const now = o.now ?? Date.now;
  return {
    id: `app:${o.clientId}`,
    async acquire(tenantId, resource) {
      const cred = await o.credential();
      const form: Record<string, string> = { grant_type: "client_credentials", client_id: o.clientId, scope: scopeFor(resource) };
      if (cred.kind === "secret") form.client_secret = cred.secret;
      else {
        form.client_assertion_type = "urn:ietf:params:oauth:client-assertion-type:jwt-bearer";
        form.client_assertion = clientAssertion(o.clientId, `${authority}/${tenantId}/oauth2/v2.0/token`, cred, now());
      }
      return tokenRequest(authority, tenantId, form, post, now);
    }
  };
}

/** Signs in on behalf of the signed-in person, from the token they used to sign in to the console. */
export function onBehalfOfProvider(o: { clientId: string; credential: () => Promise<AppCredential>; userToken: string; personId: string; authority?: string; fetch?: Post; now?: () => number }): TokenProvider {
  const authority = o.authority ?? "https://login.microsoftonline.com";
  const post = o.fetch ?? (globalThis.fetch as Post);
  const now = o.now ?? Date.now;
  return {
    id: `obo:${o.personId}`,
    async acquire(tenantId, resource) {
      const cred = await o.credential();
      const form: Record<string, string> = { grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", client_id: o.clientId, assertion: o.userToken, requested_token_use: "on_behalf_of", scope: scopeFor(resource) };
      if (cred.kind === "secret") form.client_secret = cred.secret;
      else {
        form.client_assertion_type = "urn:ietf:params:oauth:client-assertion-type:jwt-bearer";
        form.client_assertion = clientAssertion(o.clientId, `${authority}/${tenantId}/oauth2/v2.0/token`, cred, now());
      }
      return tokenRequest(authority, tenantId, form, post, now);
    }
  };
}
