import { execFile } from "node:child_process";

/**
 * Tokens for Azure services (Key Vault, Table Storage) as this app's own identity, with no secret:
 * the App Service managed identity when running there, otherwise your Azure CLI sign-in (for trying it
 * on your own machine). Tokens are reused until five minutes before they expire.
 */
type Fetch = (url: string, init: { method: string; headers: Record<string, string>; signal?: AbortSignal }) => Promise<{ status: number; ok: boolean; text(): Promise<string> }>;

export interface AzureTokenOptions {
  env?: NodeJS.ProcessEnv;
  fetchImpl?: Fetch;
  /** Runs `az account get-access-token`; replaceable in tests. */
  azCli?: (resource: string) => Promise<{ token: string; expiresAt: number }>;
}

const cache = new Map<string, { token: string; expiresAt: number }>();

/** A token for an Azure resource (Key Vault, Table Storage…) as the hosted site's managed identity, or, on your machine, from the Azure CLI. Cached until five minutes before it expires. */
export async function azureToken(resource: string, opts: AzureTokenOptions = {}): Promise<string> {
  const env = opts.env ?? process.env;
  const key = `${resource}|${env.IDENTITY_ENDPOINT ? "mi" : "cli"}`;
  const hit = cache.get(key);
  if (hit && hit.expiresAt - Date.now() > 5 * 60_000) return hit.token;
  let got: { token: string; expiresAt: number };
  if (env.IDENTITY_ENDPOINT && env.IDENTITY_HEADER) {
    // App Service / Functions managed identity.
    const u = new URL(env.IDENTITY_ENDPOINT);
    u.searchParams.set("resource", resource);
    u.searchParams.set("api-version", "2019-08-01");
    if (env.PCX_IDENTITY_CLIENT_ID) u.searchParams.set("client_id", env.PCX_IDENTITY_CLIENT_ID);
    const f = opts.fetchImpl ?? (globalThis.fetch as unknown as Fetch);
    const r = await f(u.toString(), { method: "GET", headers: { "X-IDENTITY-HEADER": env.IDENTITY_HEADER }, signal: AbortSignal.timeout(10_000) });
    const text = await r.text();
    if (!r.ok) throw new Error(`The app's managed identity couldn't get a token for ${resource} (${r.status}): ${text.slice(0, 200)}`);
    const j = JSON.parse(text) as { access_token: string; expires_on: string | number };
    got = { token: j.access_token, expiresAt: Number(j.expires_on) * 1000 };
  } else {
    got = await (opts.azCli ?? azCliToken)(resource);
  }
  cache.set(key, got);
  return got.token;
}

function azCliToken(resource: string): Promise<{ token: string; expiresAt: number }> {
  return new Promise((resolve, reject) => {
    execFile(process.platform === "win32" ? "az.cmd" : "az", ["account", "get-access-token", "--resource", resource, "-o", "json"], { timeout: 30_000, shell: process.platform === "win32" }, (err, stdout, stderr) => {
      if (err) return reject(new Error(`No managed identity here, and the Azure CLI couldn't get a token for ${resource}. Run az login. (${String(stderr || err.message).split("\n")[0]})`));
      try {
        const j = JSON.parse(stdout) as { accessToken: string; expires_on?: number; expiresOn?: string };
        resolve({ token: j.accessToken, expiresAt: j.expires_on ? j.expires_on * 1000 : Date.parse(j.expiresOn ?? "") || Date.now() + 30 * 60_000 });
      } catch {
        reject(new Error("The Azure CLI's token couldn't be read"));
      }
    });
  });
}

/** For tests. */
export function clearAzureTokens(): void {
  cache.clear();
}
