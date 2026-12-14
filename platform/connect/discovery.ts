/**
 * Finding what a signed-in person can reach (local mode's "Sign in with Microsoft"): the tenants their
 * account belongs to, and each tenant's Dataverse environments from Microsoft's Global Discovery service.
 * Ported from the current console's discovery.ts. GET only.
 */
import type { FetchLike } from "./contract.js";

/** Global Discovery Service (commercial cloud). */
export const DISCOVERY_URL = "https://globaldisco.crm.dynamics.com";
/** Azure Resource Manager, which lists the tenants an account belongs to. */
export const ARM_URL = "https://management.azure.com";

const DATAVERSE_HOST = /^[a-z0-9-]+\.crm[0-9]*\.dynamics\.com$/i;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DOMAIN = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i;

/** A tenant the account belongs to. */
export interface FoundTenant {
  tenantId: string;
  name: string;
  domain?: string;
}

/** A Dataverse environment found by Discovery. */
export interface FoundEnvironment {
  friendlyName: string;
  url: string;
  /** Short name we suggest (DEV, TEST, UAT, PREPROD, PROD or a cleaned-up name). */
  suggestedName: string;
  /** Suggested only; the person confirms it. */
  production: boolean;
  enabled: boolean;
}

const PATTERNS: [RegExp, string][] = [
  [/\b(pre[-_ ]?prod(uction)?|staging|stage)\b/i, "PREPROD"],
  [/\b(uat|acceptance)\b/i, "UAT"],
  [/\b(test|testing|tst|qa|sit)\b/i, "TEST"],
  [/\b(dev|develop|development|sandbox)\b/i, "DEV"],
  [/\b(prod|production|live)\b/i, "PROD"]
];

/** Suggests a short environment name from its display name and address. */
export function suggestName(friendlyName: string, url: string): string {
  const host = new URL(url).hostname.split(".")[0] ?? "";
  const text = `${friendlyName} ${host.replace(/-/g, " ")}`;
  for (const [re, name] of PATTERNS) if (re.test(text)) return name;
  return (friendlyName || host).toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 32) || "ENV";
}

/** A Dataverse address cleaned to https://host, or undefined if it isn't one we'd send a token to. */
export function dataverseUrl(text: string): string | undefined {
  try {
    const u = new URL(/^https?:\/\//i.test(text.trim()) ? text.trim() : `https://${text.trim()}`);
    return u.protocol === "https:" && DATAVERSE_HOST.test(u.hostname) ? `https://${u.hostname.toLowerCase()}` : undefined;
  } catch {
    return undefined;
  }
}

async function getJson(f: FetchLike, url: string, token: string): Promise<unknown> {
  const r = await f(url, { method: "GET", headers: { authorization: `Bearer ${token}`, accept: "application/json" } });
  const text = await r.text();
  if (!r.ok) {
    let msg = `HTTP ${r.status}`;
    try {
      msg = (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? msg;
    } catch {
      // keep the status
    }
    throw new Error(msg);
  }
  return JSON.parse(text);
}

/** The tenants the account belongs to, from Azure Resource Manager. */
export async function listTenants(token: string, f: FetchLike): Promise<FoundTenant[]> {
  const j = (await getJson(f, `${ARM_URL}/tenants?api-version=2022-12-01`, token)) as { value?: { tenantId?: string; displayName?: string; defaultDomain?: string }[] };
  return (j.value ?? [])
    .filter((t) => t.tenantId && GUID.test(t.tenantId))
    .map((t) => ({ tenantId: (t.tenantId as string).toLowerCase(), name: t.displayName || t.defaultDomain || (t.tenantId as string), ...(t.defaultDomain ? { domain: t.defaultDomain } : {}) }));
}

/** The Dataverse environments the account can reach in one tenant (the token decides the tenant). */
export async function listEnvironments(token: string, f: FetchLike): Promise<FoundEnvironment[]> {
  const j = (await getJson(f, `${DISCOVERY_URL}/api/discovery/v2.0/Instances`, token)) as { value?: { FriendlyName?: string; UniqueName?: string; Url?: string; State?: number }[] };
  const out: FoundEnvironment[] = [];
  for (const r of j.value ?? []) {
    const url = dataverseUrl(r.Url ?? "");
    if (!url) continue;
    const suggestedName = suggestName(r.FriendlyName ?? "", url);
    out.push({ friendlyName: r.FriendlyName || r.UniqueName || url, url, suggestedName, production: suggestedName === "PROD", enabled: r.State === undefined || r.State === 0 });
  }
  return out.sort((a, b) => a.friendlyName.localeCompare(b.friendlyName));
}

/**
 * The tenant id for something the person typed: a tenant id, a domain (read from Microsoft's public
 * sign-in metadata), or a Dataverse address (read from the WWW-Authenticate header of an unsigned
 * request to its Web API). No token is sent.
 */
export async function tenantFromText(text: string, f: FetchLike): Promise<string> {
  const t = text.trim();
  if (GUID.test(t)) return t.toLowerCase();
  const env = dataverseUrl(t);
  if (env && /\./.test(t)) {
    const r = await f(`${env}/api/data/v9.2/`, { method: "GET", headers: { accept: "application/json" } });
    const header = r.headers.get("www-authenticate") ?? "";
    const tid = /login\.microsoftonline\.com\/([0-9a-f-]{36})/i.exec(header)?.[1];
    if (tid && GUID.test(tid)) return tid.toLowerCase();
    throw new Error("That environment didn't say which tenant it belongs to.");
  }
  if (DOMAIN.test(t)) {
    const r = await f(`https://login.microsoftonline.com/${encodeURIComponent(t)}/v2.0/.well-known/openid-configuration`, { method: "GET", headers: { accept: "application/json" } });
    if (!r.ok) throw new Error("Microsoft doesn't know that domain.");
    const issuer = String(((await r.json()) as { issuer?: string }).issuer ?? "");
    const tid = /microsoftonline\.com\/([0-9a-f-]{36})/i.exec(issuer)?.[1];
    if (tid && GUID.test(tid)) return tid.toLowerCase();
    throw new Error("Microsoft didn't say which tenant that domain belongs to.");
  }
  throw new Error("Paste an environment address (https://example.crm11.dynamics.com), a domain or a tenant id.");
}
