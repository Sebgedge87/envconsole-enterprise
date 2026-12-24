/**
 * How the console signs in to each client's tenant (design pack 2): the partner's multi-tenant app,
 * consented once by the client's admin, or the client's own app registration. Secrets and certificates
 * live in the organisation's Key Vault; a connection only names them, and they're never shown back.
 * The connection check probes each connector and records connected, needs consent or missing permission.
 */
import { trimChar } from "../kernel/text.js";
import { writeAudit } from "../audit/audit.js";
import type { EventBus } from "../kernel/events.js";
import type { OrgStore } from "../storage/store.js";
import type { TenantContext } from "../tenancy/context.js";
import { ConnectorError, type ConnectorId, type ConnectorManifest } from "./contract.js";
import { appProvider, SignInError, type AppCredential, type TokenProvider } from "./tokens.js";

/** One client's connection. */
export interface Connection {
  clientId: string;
  tenantId: string;
  /** partner-app or own-app (hosted, app sign-in), or user: the person's own sign-in on this PC (local mode). */
  route: "partner-app" | "own-app" | "user";
  /** The client's own app registration (own-app only). */
  appClientId?: string;
  /** The Key Vault secret holding its secret or certificate (own-app only). */
  credentialName?: string;
  credentialKind?: "secret" | "certificate";
  /** Application Insights app ids, by environment id. */
  appInsights?: Record<string, string>;
}

/** Reads secrets from the organisation's Key Vault (or a stand-in). */
export interface SecretStore {
  get(name: string): Promise<string | undefined>;
}

/** The partner's multi-tenant app. */
export interface PartnerApp {
  clientId: string;
  credentialName: string;
  credentialKind: "secret" | "certificate";
}

/** A connection problem, with a message safe to show. */
export class ConnectionError extends Error {}

const TENANT_GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TENANT_DOMAIN = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i;
/** Whether a tenant id is a GUID or a domain. */
const isTenant = (s: string) => TENANT_GUID.test(s) || TENANT_DOMAIN.test(s);
const SECRET_NAME = /^[A-Za-z0-9-]{1,127}$/;

/** Splits a PEM bundle (Key Vault's certificate secret) into the certificate and its private key. */
export function splitPem(bundle: string): { certificatePem: string; privateKeyPem: string } {
  const cert = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/.exec(bundle)?.[0];
  const key = /-----BEGIN (?:RSA |EC )?PRIVATE KEY-----[\s\S]+?-----END (?:RSA |EC )?PRIVATE KEY-----/.exec(bundle)?.[0];
  if (!cert || !key) throw new ConnectionError("The certificate in Key Vault must be a PEM with its private key.");
  return { certificatePem: cert, privateKeyPem: key };
}

/** Reads a client's connection. */
export function getConnection(store: OrgStore, clientId: string): Promise<Connection | undefined> {
  return store.getRecord<Connection>("connection", clientId);
}

/** Saves a client's connection (audited). Only the names of secrets are stored, never values. */
export async function saveConnection(store: OrgStore, ctx: TenantContext, c: Connection, events?: EventBus): Promise<void> {
  if (!isTenant(c.tenantId)) throw new ConnectionError("The tenant id should be a GUID or a domain such as contoso.onmicrosoft.com.");
  if (c.route !== "partner-app" && c.route !== "own-app" && c.route !== "user") throw new ConnectionError("Choose the partner app, the client's own app, or your own sign-in.");
  if (c.route === "own-app") {
    if (!c.appClientId || !/^[0-9a-f-]{36}$/i.test(c.appClientId)) throw new ConnectionError("The client's app id should be a GUID.");
    if (!c.credentialName || !SECRET_NAME.test(c.credentialName)) throw new ConnectionError("Name the Key Vault secret that holds the app's secret or certificate.");
    if (c.credentialKind !== "secret" && c.credentialKind !== "certificate") throw new ConnectionError("Say whether it's a secret or a certificate.");
  }
  const clean: Connection = {
    clientId: c.clientId,
    tenantId: c.tenantId,
    route: c.route,
    ...(c.route === "own-app" ? { appClientId: c.appClientId as string, credentialName: c.credentialName as string, credentialKind: c.credentialKind as "secret" | "certificate" } : {}),
    ...(c.appInsights ? { appInsights: c.appInsights } : {})
  };
  await store.putRecord("connection", c.clientId, clean);
  await writeAudit(store, ctx, { what: "connection.saved", clientId: c.clientId, result: "ok", detail: { tenantId: c.tenantId, route: c.route, ...(clean.credentialName ? { credentialName: clean.credentialName } : {}) } });
  await events?.publish(ctx.orgId, "connection.changed", { clientId: c.clientId });
}

/** The app sign-in for a connection, reading its credential from Key Vault when a token is needed. */
export function providerFor(c: Connection, secrets: SecretStore, partner: PartnerApp, o: { fetch?: Parameters<typeof appProvider>[0]["fetch"] } = {}): TokenProvider {
  const app = c.route === "own-app" ? { clientId: c.appClientId as string, credentialName: c.credentialName as string, credentialKind: c.credentialKind as "secret" | "certificate" } : partner;
  const credential = async (): Promise<AppCredential> => {
    const value = await secrets.get(app.credentialName);
    if (!value) throw new ConnectionError(`Key Vault has no secret called ${app.credentialName}.`);
    return app.credentialKind === "secret" ? { kind: "secret", secret: value } : { kind: "certificate", ...splitPem(value) };
  };
  return appProvider({ clientId: app.clientId, credential, ...(o.fetch ? { fetch: o.fetch } : {}) });
}

/** One connector's state for a client. */
export interface ConnectorState {
  connector: ConnectorId;
  state: "connected" | "needs-consent" | "missing-permission" | "sign-in-failed" | "unavailable" | "off";
  message?: string;
  fix?: string;
  permissions: string[];
}

/** A connector to check, with a small read that proves it works. */
export interface Probe {
  manifest: ConnectorManifest;
  /** Off for this client (an add-on it doesn't have, or nothing to read yet). */
  off?: boolean;
  read: () => Promise<unknown>;
}

/** Checks each connector for a client, keeps the result and publishes `connection.changed` when it changes. */
export async function checkConnection(store: OrgStore, ctx: TenantContext, clientId: string, probes: Probe[], events?: EventBus): Promise<ConnectorState[]> {
  const out: ConnectorState[] = [];
  for (const p of probes) {
    const base = { connector: p.manifest.id, permissions: p.manifest.tenantPermissions };
    if (p.off) {
      out.push({ ...base, state: "off" });
      continue;
    }
    try {
      await p.read();
      out.push({ ...base, state: "connected" });
    } catch (e) {
      const ce = e instanceof ConnectorError ? e : undefined;
      let state: ConnectorState["state"];
      if (ce?.kind === "consent") state = "needs-consent";
      else if (ce?.kind === "permission") state = "missing-permission";
      else if (ce?.kind === "sign-in" || !ce) state = "sign-in-failed";
      else state = "unavailable";
      // Only errors the console wrote are shown; anything else (a file or code error) gets a plain line.
      const known = ce || e instanceof SignInError || e instanceof ConnectionError;
      out.push({ ...base, state, message: known ? (e as Error).message : "Something went wrong checking this. See the console's log.", ...(ce?.fix ? { fix: ce.fix } : {}) });
    }
  }
  const summary = JSON.stringify(out.map((s) => [s.connector, s.state]));
  let changed = false;
  await store.mutateState(`connection-status/${clientId}`, (prev) => {
    changed = !prev || JSON.stringify((JSON.parse(prev) as { states: ConnectorState[] }).states.map((s) => [s.connector, s.state])) !== summary;
    return JSON.stringify({ checkedAt: new Date().toISOString(), states: out });
  });
  if (changed) await events?.publish(ctx.orgId, "connection.changed", { clientId });
  return out;
}

/** Reads secrets from an Azure Key Vault with a token for https://vault.azure.net (GET only). */
export function keyVaultSecrets(o: { vaultUrl: string; token: () => Promise<string>; fetch?: typeof fetch }): SecretStore {
  const base = trimChar(o.vaultUrl, "/", "end");
  if (!/^https:\/\/[a-z0-9-]+\.vault\.(azure\.net|usgovcloudapi\.net|azure\.cn)$/i.test(base)) throw new ConnectionError("The Key Vault address should look like https://example.vault.azure.net.");
  const f = o.fetch ?? fetch;
  return {
    async get(name) {
      if (!SECRET_NAME.test(name)) throw new ConnectionError("That isn't a valid Key Vault secret name.");
      const r = await f(`${base}/secrets/${name}?api-version=7.4`, { method: "GET", headers: { authorization: `Bearer ${await o.token()}` } });
      if (r.status === 404) return undefined;
      if (!r.ok) throw new ConnectionError(`Key Vault refused to give the secret ${name} (${r.status}).`);
      return ((await r.json()) as { value?: string }).value;
    }
  };
}
