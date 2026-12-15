import { trimChar } from "./util.js";
import { createHash, createPrivateKey, createSign, randomUUID, X509Certificate } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import type { TokenSource } from "./auth.js";
import { AuthError } from "./auth.js";
import { normaliseResource, type PcxConfig, type ReaderAppConfig, DEFAULT_HOST_SUFFIXES } from "./config.js";
import { defaultProtector, type Protector } from "./signin.js";
import { dataHome, readSecure, writeSecure } from "./secure.js";

/**
 * The reader app: an optional app registration the console reads with, as itself (client credentials),
 * so reading doesn't depend on each person's permissions. It's used for Microsoft Graph (licences,
 * Purview audit searches) and, in the environments you choose, for Dataverse reads. Changes are always
 * made as the signed-in person, so they're recorded against them and use their own limits.
 *
 * Its credential is a certificate (a PEM file holding the private key and the certificate) or a client
 * secret. On your own machine the secret is kept in ~/.pcx/reader-app.json, encrypted with Windows DPAPI
 * where available; on the hosted site it comes from Key Vault (pcx-reader-secret), or the site's own
 * app registration is used.
 */

type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{ status: number; ok: boolean; text(): Promise<string> }>;

/** Where the reader app's secret is kept on this machine (encrypted with your Windows account where possible). */
export const readerSecretFile = () => join(dataHome(), "reader-app.json");

/** Saves the reader app's client secret on this machine, encrypted with your Windows account on Windows. Never in the config file. */
export async function saveReaderSecret(secret: string, protector: Protector = defaultProtector()): Promise<void> {
  const f = readerSecretFile();
  mkdirSync(dirname(f), { recursive: true, mode: 0o700 });
  let value = secret;
  let protectedWith: "dpapi" | "none" = "none";
  if (protector.kind === "dpapi") {
    value = await protector.protect(secret);
    protectedWith = "dpapi";
  }
  writeSecure(f, JSON.stringify({ protectedWith, secret: value }));
}
/** The reader app's saved client secret, decrypted; undefined when there isn't one. */
export async function loadReaderSecret(protector: Protector = defaultProtector()): Promise<string | undefined> {
  const f = readerSecretFile();
  if (!existsSync(f)) return undefined;
  const j = JSON.parse(readSecure(f)) as { protectedWith?: string; secret?: string };
  if (!j.secret) return undefined;
  return j.protectedWith === "dpapi" ? protector.unprotect(j.secret) : j.secret;
}
/** Whether a reader app secret is saved on this machine. */
export const hasReaderSecret = () => existsSync(readerSecretFile());
/** Removes the saved reader app secret (the app registration itself isn't touched). */
export const deleteReaderSecret = () => rmSync(readerSecretFile(), { force: true });

const b64url = (b: Buffer | string) => Buffer.from(b).toString("base64url");

/** A signed client assertion (RFC 7523) from a PEM holding the private key and the certificate. */
export function clientAssertion(pem: string, clientId: string, audience: string, now = Date.now()): string {
  const certPem = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/.exec(pem)?.[0];
  if (!certPem) throw new AuthError("The certificate file has no certificate in it (-----BEGIN CERTIFICATE-----). Export it as PEM with the private key and the certificate.");
  const keyPem = /-----BEGIN (RSA |ENCRYPTED )?PRIVATE KEY-----[\s\S]+?-----END (RSA |ENCRYPTED )?PRIVATE KEY-----/.exec(pem)?.[0];
  if (!keyPem) throw new AuthError("The certificate file has no private key in it. Export it as PEM with the private key (not password-protected) and the certificate.");
  const cert = new X509Certificate(certPem);
  // Entra ID identifies the certificate by its SHA-1 thumbprint (the JWT "x5t" header). This is a name for
  // the certificate, not a security check: the signature below uses RSA-SHA256.
  const thumb = createHash("sha1").update(cert.raw).digest(); // NOSONAR: x5t is defined as a SHA-1 thumbprint
  const header = { alg: "RS256", typ: "JWT", x5t: b64url(thumb) };
  const t = Math.floor(now / 1000);
  const body = { aud: audience, iss: clientId, sub: clientId, jti: randomUUID(), nbf: t - 60, iat: t, exp: t + 600 };
  const data = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(body))}`;
  const sig = createSign("RSA-SHA256").update(data).sign(createPrivateKey(keyPem));
  return `${data}.${b64url(sig)}`;
}

export interface ReaderAppCredentials {
  tenantId: string;
  clientId: string;
  /** One of these. */
  secret?: () => Promise<string | undefined>;
  certificatePem?: () => string;
}

/** Tokens for the reader app itself, cached until five minutes before they expire. */
export class ReaderAppTokens implements TokenSource {
  private readonly cache = new Map<string, { token: string; expiresAt: number }>();
  private readonly pending = new Map<string, Promise<string>>();
  constructor(
    readonly creds: ReaderAppCredentials,
    private readonly opts: { fetchImpl?: Fetch; now?: () => number; suffixes?: string[]; authority?: string } = {}
  ) {}

  get clientId(): string {
    return this.creds.clientId;
  }

  async token(resource: string): Promise<string> {
    const res = normaliseResource(resource, this.opts.suffixes);
    const now = (this.opts.now ?? Date.now)();
    const hit = this.cache.get(res);
    if (hit && hit.expiresAt - now > 5 * 60_000) return hit.token;
    let p = this.pending.get(res);
    if (!p) {
      p = this.fetchToken(res).finally(() => this.pending.delete(res));
      this.pending.set(res, p);
    }
    return p;
  }

  private async fetchToken(res: string): Promise<string> {
    const endpoint = `${this.opts.authority ?? "https://login.microsoftonline.com"}/${encodeURIComponent(this.creds.tenantId)}/oauth2/v2.0/token`;
    const params: Record<string, string> = { grant_type: "client_credentials", client_id: this.creds.clientId, scope: `${trimChar(res, "/")}/.default` };
    if (this.creds.certificatePem) {
      params.client_assertion_type = "urn:ietf:params:oauth:client-assertion-type:jwt-bearer";
      params.client_assertion = clientAssertion(this.creds.certificatePem(), this.creds.clientId, endpoint);
    } else {
      const secret = await this.creds.secret?.();
      if (!secret) throw new AuthError("The reader app has no client secret saved. Add it in Settings › Reader app.");
      params.client_secret = secret;
    }
    const f = this.opts.fetchImpl ?? (globalThis.fetch as unknown as Fetch);
    const r = await f(endpoint, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(params).toString(), signal: AbortSignal.timeout(30_000) });
    const text = await r.text();
    let j: { access_token?: string; expires_in?: number; error?: string; error_description?: string; error_codes?: number[] };
    try {
      j = JSON.parse(text);
    } catch {
      throw new AuthError(`The reader app couldn't sign in (HTTP ${r.status}).`);
    }
    if (!j.access_token) throw new AuthError(explainReaderError(j, res));
    this.cache.set(res, { token: j.access_token, expiresAt: (this.opts.now ?? Date.now)() + (j.expires_in ?? 3600) * 1000 });
    return j.access_token;
  }
}

/** Turns an Entra sign-in error for the reader app into a sentence saying what to fix (wrong or expired secret, no consent, not an application user…). */
export function explainReaderError(j: { error?: string; error_description?: string; error_codes?: number[] }, resource: string): string {
  const code = j.error_codes?.[0];
  const first = (j.error_description ?? j.error ?? "").split("\n")[0]!;
  const traceAt = first.toLowerCase().indexOf("trace id:");
  const desc = (traceAt < 0 ? first : first.slice(0, traceAt).trimEnd()).slice(0, 220);
  if (code === 7000215 || code === 7000222) return `The reader app's client secret is wrong or has expired. Make a new one in Entra ID › App registrations › Certificates & secrets and save it in Settings › Reader app. (${desc})`;
  if (code === 700016) return `There's no app registration with that client ID in this tenant. Check the client ID and the tenant. (${desc})`;
  if (code === 700027 || code === 700024) return `The reader app's certificate isn't accepted: upload the same certificate to the app registration (Certificates & secrets), and check this machine's clock. (${desc})`;
  if (code === 90002 || code === 900023) return `The tenant isn't right: set the tenant ID (a GUID or <tenant>.onmicrosoft.com) in Settings › Reader app. (${desc})`;
  if (code === 500011) return `${resource} isn't known in this tenant. (${desc})`;
  return `The reader app couldn't get a token for ${resource}: ${desc}`;
}

/** The reader app from the settings, or undefined when it isn't set up. */
export function readerAppFromConfig(cfg: PcxConfig, local: { secret?: () => Promise<string | undefined> } = {}, opts: ConstructorParameters<typeof ReaderAppTokens>[1] = {}): ReaderAppTokens | undefined {
  const r = cfg.readerApp;
  const tenantId = r?.tenantId || cfg.tenantId;
  if (!r?.clientId || !tenantId) return undefined;
  const certPath = r.certificatePath;
  return new ReaderAppTokens(
    { tenantId, clientId: r.clientId, ...(certPath ? { certificatePem: () => readFileSync(certPath, "utf8") } : { secret: local.secret ?? (() => loadReaderSecret()) }) },
    { suffixes: cfg.allowedHostSuffixes ? [...DEFAULT_HOST_SUFFIXES, ...cfg.allowedHostSuffixes] : undefined, ...opts }
  );
}

/** Reads (GET) in these environments go through the app; everything else uses the person's own sign-in. */
export interface AppReads {
  tokens: TokenSource;
  urls: () => Set<string>;
}

/** The environments (lower-case addresses) whose reads go through the reader app. */
export function appReadUrls(r: ReaderAppConfig | undefined): Set<string> {
  return new Set((r?.environments ?? []).map((u) => u.toLowerCase()));
}

/**
 * The hosted site's reader app, from its app settings: PCX_READER_APP ("site" for the site's own app
 * registration, or another app's client ID, whose secret is pcx-reader-secret in Key Vault),
 * PCX_READER_GRAPH=1, PCX_READER_VIEWERS=1 (Viewers read through it too), and PCX_READER_ENVIRONMENTS (environment names, comma-separated, or "all").
 */
export function readerAppFromEnv(env: NodeJS.ProcessEnv, config: PcxConfig): ReaderAppConfig | undefined {
  const which = (env.PCX_READER_APP ?? "").trim();
  if (!which) return undefined;
  const r: ReaderAppConfig = {};
  if (which.toLowerCase() !== "site") {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(which)) throw new Error('PCX_READER_APP must be "site" or an app registration\'s client ID');
    r.clientId = which.toLowerCase();
  }
  if (env.PCX_READER_GRAPH === "1" || env.PCX_READER_GRAPH === "true") r.graph = true;
  if (env.PCX_READER_VIEWERS === "1" || env.PCX_READER_VIEWERS === "true") r.viewers = true;
  const names = (env.PCX_READER_ENVIRONMENTS ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  const all = names.some((n) => n.toLowerCase() === "all");
  const unknown = names.filter((n) => n.toLowerCase() !== "all" && !config.environments.some((e) => e.name.toLowerCase() === n.toLowerCase()));
  if (unknown.length) throw new Error(`PCX_READER_ENVIRONMENTS names environments that aren't in PCX_ENVIRONMENTS: ${unknown.join(", ")}`);
  const envs = config.environments.filter((e) => all || names.some((n) => n.toLowerCase() === e.name.toLowerCase())).map((e) => e.url);
  if (envs.length) r.environments = envs;
  return r;
}
