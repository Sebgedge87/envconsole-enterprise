import { azureToken, type AzureTokenOptions } from "./azureidentity.js";

/** The secrets the hosted site keeps in Key Vault, and the names they have there. */
export const VAULT_SECRETS = { clientSecret: "pcx-client-secret", sessionSecret: "pcx-session-secret", storage: "pcx-storage", assistantKey: "pcx-assistant-key", teamsWebhook: "pcx-teams-webhook" } as const;

type Fetch = (url: string, init: { method: string; headers: Record<string, string>; signal?: AbortSignal }) => Promise<{ status: number; ok: boolean; text(): Promise<string> }>;

/** Checks a Key Vault address is https on vault.azure.net (or a sovereign cloud's) and returns its origin. */
export function normaliseVaultUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new Error("PCX_KEYVAULT_URL must be the vault's address, like https://kv-example.vault.azure.net");
  }
  if (u.protocol !== "https:" || !/\.vault\.(azure\.net|azure\.cn|usgovcloudapi\.net|microsoftazure\.de)$/i.test(u.hostname)) {
    throw new Error("PCX_KEYVAULT_URL must be an https Key Vault address, like https://kv-example.vault.azure.net");
  }
  return `https://${u.hostname}`;
}

/** Reads the latest version of a secret, as the app's identity. Undefined when it doesn't exist. */
export async function getVaultSecret(vaultUrl: string, name: string, opts: AzureTokenOptions & { fetchImpl?: Fetch } = {}): Promise<string | undefined> {
  const token = await azureToken("https://vault.azure.net", opts);
  const f = opts.fetchImpl ?? (globalThis.fetch as unknown as Fetch);
  const r = await f(`${normaliseVaultUrl(vaultUrl)}/secrets/${encodeURIComponent(name)}?api-version=7.4`, { method: "GET", headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) });
  if (r.status === 404) return undefined;
  const text = await r.text();
  if (!r.ok) {
    const hint = r.status === 403 ? " The app's identity needs the Key Vault Secrets User role on the vault." : "";
    throw new Error(`Key Vault refused to give the secret ${name} (${r.status}).${hint} ${text.slice(0, 160)}`);
  }
  return (JSON.parse(text) as { value?: string }).value;
}
