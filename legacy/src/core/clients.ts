import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ConfigError, emptyConfig, validateConfig } from "./config.js";
import { dataHome, forgetClientKey, readSecure, writeSecure } from "./secure.js";

/**
 * Clients: one folder per client you work for, each with its own tenant, sign-in, environments,
 * projects, saved copies, logs and reader app, so nothing from one client's tenant is mixed with
 * another's. The first (your folder from before clients existed) is "Default"; others live in
 * <root>/clients/<name>. Your logo, checklist templates and the dashboard key are shared.
 *
 * Everything that's kept on disk follows PCX_HOME, so choosing a client points PCX_HOME (and
 * PCX_CONFIG) at its folder. PCX_ROOT keeps where the clients themselves are.
 */

export const DEFAULT_CLIENT = "Default";
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,39}$/;

/** The folder that holds the clients (and the shared logo, checklists and dashboard key). */
export const pcxRoot = () => process.env.PCX_ROOT || dataHome();

const folderName = (name: string) => name.trim().replace(/\s+/g, "-");

/** The folder a client's settings, logs and saved copies live in (the default client uses the root folder). */
export function clientFolder(name: string, root = pcxRoot()): string {
  if (sameName(name, DEFAULT_CLIENT)) return root;
  if (!NAME_RE.test(name.trim())) throw new ConfigError("A client's name can have letters, digits, spaces, dots, - and _ (up to 40), starting with a letter or digit.");
  return join(root, "clients", folderName(name));
}

const sameName = (a: string, b: string) => folderName(a).toLowerCase() === folderName(b).toLowerCase();

export interface ClientInfo {
  name: string;
  folder: string;
  tenantId?: string;
  /** Who last signed in for this client (built-in sign-in), from its folder. */
  account?: string;
  environments: number;
}

function readJson<T>(file: string): T | undefined {
  try {
    return existsSync(file) ? (JSON.parse(readSecure(file)) as T) : undefined;
  } catch {
    return undefined;
  }
}

function info(name: string, folder: string): ClientInfo {
  const cfg = readJson<{ tenantId?: string; environments?: unknown[] }>(join(folder, "config.json"));
  const signin = readJson<{ account?: string }>(join(folder, "signin.json"));
  return { name, folder, tenantId: cfg?.tenantId, account: signin?.account, environments: cfg?.environments?.length ?? 0 };
}

/** Every client: Default first, then the rest by name. */
export function listClients(root = pcxRoot()): ClientInfo[] {
  const dir = join(root, "clients");
  const names = existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name) : [];
  const saved = readJson<{ names?: Record<string, string> }>(join(root, "clients.json"))?.names ?? {};
  return [info(DEFAULT_CLIENT, root), ...names.sort((a, b) => a.localeCompare(b)).map((n) => info(saved[n] ?? n.replace(/-/g, " "), join(dir, n)))];
}

/** Finds a client by name (any case), or throws saying which clients there are and how to add one. */
export function findClient(name: string, root = pcxRoot()): ClientInfo {
  const c = listClients(root).find((x) => sameName(x.name, name) || folderName(name).toLowerCase() === x.folder.split(/[\\/]/).pop()!.toLowerCase());
  if (!c) throw new ConfigError(`There's no client called "${name}". Clients: ${listClients(root).map((x) => x.name).join(", ")}. Add one with: pcx client add "${name}" --tenant <tenant>.onmicrosoft.com`);
  return c;
}

/** The client chosen last (Default when none has been). */
export function currentClient(root = pcxRoot()): string {
  const name = readJson<{ current?: string }>(join(root, "clients.json"))?.current;
  if (!name) return DEFAULT_CLIENT;
  try {
    return findClient(name, root).name;
  } catch {
    return DEFAULT_CLIENT;
  }
}

function saveIndex(root: string, change: (j: { current?: string; names: Record<string, string> }) => void): void {
  const file = join(root, "clients.json");
  const j = { names: {}, ...readJson<{ current?: string; names?: Record<string, string> }>(file) } as { current?: string; names: Record<string, string> };
  change(j);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  writeSecure(file, JSON.stringify(j, null, 2));
}

/** Makes a client the one the console and CLI use from now on. */
export function setCurrentClient(name: string, root = pcxRoot()): void {
  const c = findClient(name, root);
  saveIndex(root, (j) => (j.current = c.name));
}

/** A new client: its folder, and settings with its tenant (sign in to it next). */
export function createClient(name: string, tenantId: string, opts: { root?: string; signinApp?: { provider: "builtin" | "azps" | "azcli"; clientId?: string } } = {}): ClientInfo {
  const root = opts.root ?? pcxRoot();
  const clean = name.trim();
  if (sameName(clean, DEFAULT_CLIENT)) throw new ConfigError(`"${DEFAULT_CLIENT}" is already a client.`);
  const folder = clientFolder(clean, root);
  if (existsSync(folder)) throw new ConfigError(`There's already a client called "${clean}".`);
  // Checks the tenant (a GUID or <tenant>.onmicrosoft.com) the same way as the settings do.
  const cfg = validateConfig({ ...emptyConfig(), tenantId: tenantId.trim(), auth: opts.signinApp ?? { provider: "builtin" } });
  if (!cfg.tenantId) throw new ConfigError("Enter the client's tenant: its ID, or <tenant>.onmicrosoft.com.");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  writeSecure(join(folder, "config.json"), JSON.stringify(cfg, null, 2));
  saveIndex(root, (j) => (j.names[folder.split(/[\\/]/).pop()!] = clean));
  return info(clean, folder);
}

/**
 * Removes a client: destroys its data key first (so its files, and any copies of them, can't be read
 * again), then deletes its folder and its entry in the client list. Default can't be removed.
 */
export function removeClient(name: string, root = pcxRoot()): ClientInfo {
  const c = findClient(name, root);
  if (c.name === DEFAULT_CLIENT) throw new ConfigError(`"${DEFAULT_CLIENT}" can't be removed.`);
  forgetClientKey(c.folder);
  rmSync(c.folder, { recursive: true, force: true });
  saveIndex(root, (j) => {
    delete j.names[c.folder.split(/[\\/]/).pop()!];
    if (j.current && sameName(j.current, c.name)) delete j.current;
  });
  return c;
}

/**
 * Points this process at a client's folder. The config file is the client's own, unless one was
 * named with --config (kept for Default).
 */
export function useClient(name: string, opts: { root?: string; explicitConfig?: string } = {}): ClientInfo {
  const root = opts.root ?? pcxRoot();
  const c = findClient(name, root);
  process.env.PCX_ROOT = root;
  process.env.PCX_HOME = c.folder;
  if (c.name === DEFAULT_CLIENT) {
    if (opts.explicitConfig) process.env.PCX_CONFIG = opts.explicitConfig;
    else delete process.env.PCX_CONFIG;
  } else process.env.PCX_CONFIG = join(c.folder, "config.json");
  return c;
}
