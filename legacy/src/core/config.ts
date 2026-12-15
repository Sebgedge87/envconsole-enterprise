import { modelChanges, scoreModel, type ScoreModel } from "./healthscore.js";
import { trimChar } from "./util.js";
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { readSecure, writeSecure } from "./secure.js";

/**
 * The console's settings (pcx.config.json): environments, sign-in, projects, alerts, reader app and so
 * on. Everything is checked by validateConfig before it's used or saved, and environment addresses are
 * limited to Dataverse hosts so tokens never go elsewhere.
 */

export type AuthProviderName = "builtin" | "azps" | "azcli";

export interface EnvConfig {
  /** Short name used in commands (--env UAT): letters, digits, _ and - only. */
  name: string;
  /** The environment's real display name, e.g. "FormusPro UAT". Shown in the dashboard. */
  label?: string;
  /** Environment URL, normalised to its origin: https://org.crm11.dynamics.com */
  url: string;
  /** Managed environments (everything after DEV) require a reason for every change. */
  managed: boolean;
  /** Found through the Discovery service rather than saved in the config. Never written to disk. */
  discovered?: boolean;
}

export interface PcxConfig {
  /** Entra tenant ID or domain. Optional; the signed-in default tenant is used when empty. */
  tenantId?: string;
  /**
   * builtin: the console signs in itself (no PowerShell); clientId picks the sign-in app. appSignIn: a
   * second app, your organisation's own registration, used only for Business Central and SharePoint, which
   * Microsoft doesn't let the console's normal sign-in app read.
   */
  auth: { provider: AuthProviderName; clientId?: string; appSignIn?: { clientId: string } };
  environments: EnvConfig[];
  /** Extra host suffixes to allow, for sovereign clouds. Defaults cover public, GCC, China. */
  allowedHostSuffixes?: string[];
  /** Where `pcx alerts run --post` sends new alerts. */
  alerts?: { teamsWebhook?: string };
  /**
   * true: load every environment the signed-in user can reach (Discovery service).
   * Default (off): only the environments you chose; others are reachable by --env on demand.
   */
  discovery?: boolean;
  /** Discovered environments the user chose to hide (their URLs). */
  hiddenEnvironments?: string[];
  /** Extra role names that also allow changes, besides System Administrator / System Customizer. */
  roles?: { customize?: string[]; admin?: string[] };
  /**
   * True to keep 30 days of run history and background jobs for every environment in the background
   * (refreshed every 15 minutes, kept on disk) so run pages open quickly. Off (the default): each page reads
   * what it shows from Dataverse when it opens, which uses far less memory. See history.ts.
   */
  backgroundHistory?: boolean;
  /** Read-only (health-check) mode: the console can look but never change anything. */
  readOnly?: boolean;
  /** Changes to how the health score is worked out (see healthscore.ts); left out = the defaults. */
  healthScore?: Partial<ScoreModel>;
  /** The order environments are shown in (their URLs), set by dragging cards on the Overview page. */
  environmentOrder?: string[];
  /** Extra folders or files with build checklists (JSON or CSV), e.g. a synced SharePoint folder. */
  checklistPaths?: string[];
  /**
   * Named groups of environments (e.g. one per programme of work in the tenant), chosen in the
   * dashboard's project picker or with --project. Environments are listed by URL; one can be in several.
   */
  projects?: Project[];
  /**
   * The Business Central environments chosen to work with (their names, unique in a tenant). Business
   * Central pages read only these; none chosen, they read nothing. See routes/bc.ts.
   */
  bcEnvironments?: string[];
  /**
   * The SharePoint sites chosen to work with (their addresses). SharePoint pages read only these; none
   * chosen, they read only the tenant's totals. See routes/sp.ts.
   */
  spSites?: string[];
  /**
   * An app registration the console reads with as itself (see readerapp.ts). Changes are always
   * made as the signed-in person.
   */
  readerApp?: ReaderAppConfig;
  /** Unmanaged layers that are allowed to stay (kept by the unmanaged layer explorer, marked as permitted). */
  permittedLayers?: { type?: string; name: string; note?: string }[];
  /**
   * Change approvals (hosted site only, where there's more than one person): changes in these
   * environments need an Env Console admin's approval first. See approvals.ts.
   */
  approvals?: ApprovalsConfig;
}

export interface ApprovalsConfig {
  /** "managed": every managed (test and production) environment; or a list of environment URLs. */
  environments: "managed" | string[];
  /** How long an approval can be used for, in hours (default 24). */
  validHours?: number;
}

export interface ReaderAppConfig {
  /** The app registration's client ID. On the hosted site, leave it empty to use the site's own app. */
  clientId?: string;
  /** Its tenant; defaults to tenantId. */
  tenantId?: string;
  /** A PEM file with the private key and certificate; without one, a client secret is used. */
  certificatePath?: string;
  /** Read Microsoft Graph (licences, Purview audit searches) as the app. */
  graph?: boolean;
  /** Environments (their URLs) whose reads go through the app. */
  environments?: string[];
  /**
   * On the hosted site, whether Viewers read through the app too. Off by default: the app can see more
   * than a Viewer's own Dataverse roles allow, so Viewers read with their own account unless this is on.
   */
  viewers?: boolean;
}

export interface Project {
  name: string;
  environments: string[];
  /** Business Central environment names in this project (from the chosen ones). */
  bcEnvironments?: string[];
  /** SharePoint site addresses in this project (from the chosen ones). */
  spSites?: string[];
}

/** The most projects (groups of environments) a config can have. */
export const MAX_PROJECTS = 50;

/** The environments in a project (in the usual order), or all of them when no project is named. */
export function projectEnvironments(config: PcxConfig, project?: string | null): EnvConfig[] {
  if (!project) return config.environments;
  const p = config.projects?.find((x) => x.name.toLowerCase() === project.toLowerCase());
  if (!p) throw new ConfigError(`There's no project called "${project}". Projects: ${(config.projects ?? []).map((x) => x.name).join(", ") || "none yet"}`);
  const urls = new Set(p.environments.map((u) => u.toLowerCase()));
  return config.environments.filter((e) => urls.has(e.url.toLowerCase()));
}

/**
 * The chosen Business Central environment names, limited to a project's when one is named (an unknown project
 * shows none). Pure.
 */
export function projectBcEnvironments(config: PcxConfig, project?: string | null): string[] {
  const chosen = config.bcEnvironments ?? [];
  if (!project) return chosen;
  const p = config.projects?.find((x) => x.name.toLowerCase() === project.toLowerCase());
  const inProject = new Set((p?.bcEnvironments ?? []).map((n) => n.toLowerCase()));
  return chosen.filter((n) => inProject.has(n.toLowerCase()));
}

/**
 * The chosen SharePoint site addresses, limited to a project's when one is named (an unknown project shows
 * none). Pure.
 */
export function projectSpSites(config: PcxConfig, project?: string | null): string[] {
  const chosen = config.spSites ?? [];
  if (!project) return chosen;
  const p = config.projects?.find((x) => x.name.toLowerCase() === project.toLowerCase());
  const inProject = new Set((p?.spSites ?? []).map((n) => n.toLowerCase()));
  return chosen.filter((n) => inProject.has(n.toLowerCase()));
}

/** Checks a list of SharePoint site addresses: https on a *.sharepoint.com host, no user, password or port, no repeats (any case); trailing slashes dropped. */
function spUrls(raw: unknown, what: string): string[] {
  if (!Array.isArray(raw) || raw.length > 500) throw new ConfigError(`${what} must be a list of up to 500 SharePoint site addresses`);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const x of raw) {
    const text = String(x).trim().replace(/\/+$/, "");
    let u: URL | undefined;
    try {
      u = new URL(text);
    } catch {
      u = undefined;
    }
    if (!u || text.length > 400 || u.protocol !== "https:" || u.username || u.password || u.port || u.search || u.hash || !/^[a-z0-9][a-z0-9-]{0,62}\.sharepoint\.com$/i.test(u.hostname)) throw new ConfigError(`${what}: "${text.slice(0, 60)}" isn't a SharePoint site address (https://….sharepoint.com/…)`);
    if (seen.has(text.toLowerCase())) continue;
    seen.add(text.toLowerCase());
    out.push(text);
  }
  return out;
}

/** Checks a list of Business Central environment names: trimmed, 1–100 characters, no repeats (any case). */
function bcNames(raw: unknown, what: string): string[] {
  if (!Array.isArray(raw) || raw.length > 200) throw new ConfigError(`${what} must be a list of up to 200 Business Central environment names`);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const x of raw) {
    const n = String(x).trim();
    if (!n || n.length > 100 || /[\u0000-\u001f]/.test(n)) throw new ConfigError(`${what}: "${n.slice(0, 40)}" isn't a Business Central environment name`);
    if (seen.has(n.toLowerCase())) continue;
    seen.add(n.toLowerCase());
    out.push(n);
  }
  return out;
}

/** Tokens are only ever requested for, and sent to, hosts ending in one of these. */
export const DEFAULT_HOST_SUFFIXES = [
  ".dynamics.com",
  ".dynamics.cn",
  ".microsoftdynamics.us",
  ".appsplatform.us",
  ".microsoftdynamics.de"
];

const NAME_RE = /^[A-Za-z0-9_-]{1,32}$/;
const TENANT_RE = /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}|[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+)$/;

/** A config that isn't valid, with a message saying which setting and why. */
export class ConfigError extends Error {}

/** Which config file to use: PCX_CONFIG, then pcx.config.json in the current folder, then config.json in the client's folder. */
export function defaultConfigPath(): string {
  if (process.env.PCX_CONFIG) return resolve(process.env.PCX_CONFIG);
  const local = resolve("pcx.config.json");
  if (existsSync(local)) return local;
  return join(homedir(), ".pcx", "config.json");
}

/** A config with no environments, signing in with the built-in Microsoft sign-in: what a new install starts with. */
export function emptyConfig(): PcxConfig {
  return { auth: { provider: "builtin" }, environments: [] };
}

/** Non-Dataverse APIs tokens may be requested for (exact match only): the Power Platform admin API, Azure Resource Manager, Microsoft Graph (read-only checklist checks), Power Automate (flow run history) and Business Central (read-only). */
export const API_RESOURCES = ["https://service.powerapps.com/", "https://management.azure.com/", "https://graph.microsoft.com/", "https://service.flow.microsoft.com/", "https://api.businesscentral.dynamics.com/"];

/** A SharePoint tenant's own host as a token resource (https://contoso.sharepoint.com/), for the read-only SharePoint pages. */
export const SP_RESOURCE_RE = /^https:\/\/[a-z0-9][a-z0-9-]{0,62}\.sharepoint\.com\/$/;

/** A token resource: one of API_RESOURCES as-is, a SharePoint tenant host, otherwise it must be a Dataverse environment URL. */
export function normaliseResource(raw: string, suffixes?: string[]): string {
  const t = raw.trim();
  if (API_RESOURCES.includes(t)) return t;
  if (SP_RESOURCE_RE.test(t.toLowerCase())) return t.toLowerCase();
  return normaliseEnvUrl(t, suffixes);
}

/** Checks an environment address is https on a Dataverse host (crm*.dynamics.com and the like, or the suffixes allowed in the config) and returns just its origin. Throws otherwise, so tokens are never sent anywhere else. */
export function normaliseEnvUrl(raw: string, suffixes: string[] = DEFAULT_HOST_SUFFIXES): string {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new ConfigError(`Not a valid URL: ${raw}`);
  }
  if (u.protocol !== "https:") throw new ConfigError(`Environment URL must use https: ${raw}`);
  if (u.username || u.password || u.port) throw new ConfigError(`Environment URL must not contain a user, password or port: ${raw}`);
  const host = u.hostname.toLowerCase();
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host)) throw new ConfigError(`Invalid host: ${host}`);
  if (!suffixes.some((s) => host.endsWith(s.toLowerCase()))) {
    throw new ConfigError(`Host ${host} is not a Dataverse host (allowed: ${suffixes.join(", ")}). Add it to allowedHostSuffixes if this is a sovereign cloud.`);
  }
  return `https://${host}`;
}

/** Checks a whole config (environments, sign-in, projects, alerts, reader app…), throwing a ConfigError that names the setting when something's wrong, and returns it tidied. Everything that saves a config goes through this. */
export function validateConfig(input: unknown): PcxConfig {
  if (!input || typeof input !== "object") throw new ConfigError("Config must be a JSON object");
  const c = input as Record<string, unknown>;
  // New installs sign in with the built-in Microsoft sign-in; configs that name a provider keep it.
  const authIn = (c.auth ?? { provider: "builtin" }) as Record<string, unknown>;
  const provider = authIn.provider ?? "builtin";
  if (provider !== "builtin" && provider !== "azps" && provider !== "azcli") throw new ConfigError(`auth.provider must be "builtin", "azps" or "azcli", got ${String(provider)}`);
  const clientId = authIn.clientId;
  if (clientId !== undefined && (typeof clientId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(clientId))) throw new ConfigError("auth.clientId must be an application (client) ID (a GUID)");
  const appIn = authIn.appSignIn as { clientId?: unknown } | undefined | null;
  if (appIn !== undefined && appIn !== null && (typeof appIn !== "object" || typeof appIn.clientId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(appIn.clientId))) throw new ConfigError("auth.appSignIn.clientId must be an application (client) ID (a GUID)");
  const appSignIn = appIn ? { clientId: (appIn.clientId as string).toLowerCase() } : undefined;
  let tenantId: string | undefined;
  if (c.tenantId !== undefined && c.tenantId !== "") {
    if (typeof c.tenantId !== "string" || !TENANT_RE.test(c.tenantId)) throw new ConfigError("tenantId must be a GUID or a domain like <tenant>.onmicrosoft.com");
    tenantId = c.tenantId;
  }
  let suffixes = DEFAULT_HOST_SUFFIXES;
  if (c.allowedHostSuffixes !== undefined) {
    if (!Array.isArray(c.allowedHostSuffixes) || !c.allowedHostSuffixes.every((s) => typeof s === "string" && /^\.[a-z0-9.-]+$/i.test(s))) {
      throw new ConfigError("allowedHostSuffixes must be a list like [\".dynamics.com\"]");
    }
    suffixes = [...DEFAULT_HOST_SUFFIXES, ...(c.allowedHostSuffixes as string[])];
  }
  const envsIn = c.environments ?? [];
  if (!Array.isArray(envsIn)) throw new ConfigError("environments must be a list");
  const seen = new Set<string>();
  const environments: EnvConfig[] = envsIn.map((e, i) => {
    const r = (e ?? {}) as Record<string, unknown>;
    if (typeof r.name !== "string" || !NAME_RE.test(r.name)) throw new ConfigError(`environments[${i}].name must be 1-32 letters, digits, _ or -`);
    const key = r.name.toUpperCase();
    if (seen.has(key)) throw new ConfigError(`Duplicate environment name: ${r.name}`);
    seen.add(key);
    if (typeof r.url !== "string") throw new ConfigError(`environments[${i}].url is required`);
    const env: EnvConfig = { name: r.name, url: normaliseEnvUrl(r.url, suffixes), managed: r.managed === undefined ? true : r.managed === true };
    if (r.discovered === true) env.discovered = true;
    if (r.label !== undefined && r.label !== null && r.label !== "") {
      // eslint-disable-next-line no-control-regex
      if (typeof r.label !== "string" || r.label.length > 100 || /[\u0000-\u001f]/.test(r.label)) throw new ConfigError(`environments[${i}].label must be text of up to 100 characters`);
      env.label = r.label.trim();
    }
    return env;
  });
  const out: PcxConfig = { auth: { provider, ...(clientId ? { clientId: clientId as string } : {}), ...(appSignIn ? { appSignIn } : {}) }, environments };
  const alertsIn = c.alerts as Record<string, unknown> | undefined;
  if (alertsIn && typeof alertsIn === "object" && typeof alertsIn.teamsWebhook === "string" && alertsIn.teamsWebhook) {
    const u = (() => {
      try {
        return new URL(alertsIn.teamsWebhook as string);
      } catch {
        throw new ConfigError("alerts.teamsWebhook is not a valid URL");
      }
    })();
    if (u.protocol !== "https:") throw new ConfigError("alerts.teamsWebhook must use https");
    out.alerts = { teamsWebhook: u.toString() };
  }
  if (c.discovery === true) out.discovery = true;
  if (c.backgroundHistory === true) out.backgroundHistory = true;
  if (c.readOnly === true) out.readOnly = true;
  if (c.healthScore !== undefined) {
    try { const changes = modelChanges(scoreModel(c.healthScore)); if (changes) out.healthScore = changes; }
    catch (e) { throw new ConfigError(`healthScore: ${(e as Error).message}`); }
  }
  if (c.environmentOrder !== undefined) {
    if (!Array.isArray(c.environmentOrder) || c.environmentOrder.length > 500) throw new ConfigError("environmentOrder must be a list of environment URLs");
    const order = [...new Set((c.environmentOrder as unknown[]).map((u) => { try { return normaliseEnvUrl(String(u), suffixes); } catch { return ""; } }).filter(Boolean))];
    if (order.length) out.environmentOrder = order;
  }
  if (c.projects !== undefined) {
    if (!Array.isArray(c.projects) || c.projects.length > MAX_PROJECTS) throw new ConfigError(`projects must be a list of up to ${MAX_PROJECTS} projects`);
    const seen = new Set<string>();
    const projects: Project[] = [];
    for (const raw of c.projects as Record<string, unknown>[]) {
      const name = typeof raw?.name === "string" ? raw.name.trim() : "";
      if (!name || name.length > 60 || /[\u0000-\u001f]/.test(name)) throw new ConfigError("Each project needs a name of up to 60 characters");
      if (seen.has(name.toLowerCase())) throw new ConfigError(`Two projects are called "${name}"`);
      seen.add(name.toLowerCase());
      if (!Array.isArray(raw.environments) || raw.environments.length > 500) throw new ConfigError(`Project "${name}": environments must be a list of environment URLs`);
      const envs = [...new Set((raw.environments as unknown[]).map((u) => {
        const text = String(u).trim();
        try { return normaliseEnvUrl(/^https?:\/\//i.test(text) ? text : `https://${text}`, suffixes); } catch { return ""; }
      }).filter(Boolean))];
      const bc = raw.bcEnvironments === undefined ? [] : bcNames(raw.bcEnvironments, `Project "${name}": bcEnvironments`);
      const sp = raw.spSites === undefined ? [] : spUrls(raw.spSites, `Project "${name}": spSites`);
      projects.push({ name, environments: envs, ...(bc.length ? { bcEnvironments: bc } : {}), ...(sp.length ? { spSites: sp } : {}) });
    }
    if (projects.length) out.projects = projects;
  }
  if (c.bcEnvironments !== undefined) {
    const bc = bcNames(c.bcEnvironments, "bcEnvironments");
    if (bc.length) out.bcEnvironments = bc;
  }
  if (c.spSites !== undefined) {
    const sp = spUrls(c.spSites, "spSites");
    if (sp.length) out.spSites = sp;
  }
  if (c.checklistPaths !== undefined) {
    // eslint-disable-next-line no-control-regex
    if (!Array.isArray(c.checklistPaths) || c.checklistPaths.length > 20 || !c.checklistPaths.every((x) => typeof x === "string" && x.trim() && x.length <= 500 && !/[\u0000-\u001f]/.test(x))) {
      throw new ConfigError("checklistPaths must be a list of up to 20 folder or file paths");
    }
    if (c.checklistPaths.length) out.checklistPaths = [...new Set((c.checklistPaths as string[]).map((x) => x.trim()))];
  }
  if (c.permittedLayers !== undefined) {
    if (!Array.isArray(c.permittedLayers) || c.permittedLayers.length > 500) throw new ConfigError("permittedLayers must be a list of up to 500 rules");
    const rules = (c.permittedLayers as Record<string, unknown>[]).map((r) => {
      const name = typeof r.name === "string" ? r.name.trim() : "";
      if (!name || name.length > 200) throw new ConfigError("Each permitted layer needs a name pattern (up to 200 characters), e.g. account* or *Main form*");
      const type = typeof r.type === "string" && r.type.trim() ? r.type.trim().slice(0, 100) : undefined;
      const note = typeof r.note === "string" && r.note.trim() ? r.note.trim().slice(0, 300) : undefined;
      return { name, ...(type ? { type } : {}), ...(note ? { note } : {}) };
    });
    if (rules.length) out.permittedLayers = rules;
  }
  if (c.approvals !== undefined && c.approvals !== null) {
    const a = c.approvals as Record<string, unknown>;
    const envs = a.environments;
    if (envs !== "managed" && !(Array.isArray(envs) && envs.length <= 200 && envs.every((u) => typeof u === "string" && /^https:\/\//.test(u))))
      throw new ConfigError('approvals.environments must be "managed" or a list of environment URLs');
    const hours = a.validHours === undefined ? undefined : Number(a.validHours);
    if (hours !== undefined && !(Number.isInteger(hours) && hours >= 1 && hours <= 168)) throw new ConfigError("approvals.validHours must be a whole number of hours, 1-168");
    out.approvals = { environments: envs === "managed" ? "managed" : (envs as string[]).map((u) => trimChar(u, "/").toLowerCase()), ...(hours ? { validHours: hours } : {}) };
  }
  if (c.readerApp !== undefined && c.readerApp !== null) {
    const r = c.readerApp as Record<string, unknown>;
    const GUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
    const ra: ReaderAppConfig = {};
    if (r.clientId) {
      if (typeof r.clientId !== "string" || !GUID_RE.test(r.clientId.trim())) throw new ConfigError("readerApp.clientId must be the app registration's client ID (a GUID)");
      ra.clientId = r.clientId.trim().toLowerCase();
    }
    if (r.tenantId) {
      if (typeof r.tenantId !== "string" || !TENANT_RE.test(r.tenantId.trim())) throw new ConfigError("readerApp.tenantId must be a GUID or a domain like <tenant>.onmicrosoft.com");
      ra.tenantId = r.tenantId.trim();
    }
    if (r.certificatePath) {
      // eslint-disable-next-line no-control-regex
      if (typeof r.certificatePath !== "string" || r.certificatePath.length > 500 || /[\u0000-\u001f]/.test(r.certificatePath)) throw new ConfigError("readerApp.certificatePath must be a file path");
      ra.certificatePath = r.certificatePath.trim();
    }
    if (r.graph === true) ra.graph = true;
    if (r.viewers === true) ra.viewers = true;
    if (r.environments !== undefined) {
      if (!Array.isArray(r.environments)) throw new ConfigError("readerApp.environments must be a list of environment URLs");
      const urls = [...new Set((r.environments as unknown[]).map((u) => normaliseEnvUrl(String(u), suffixes)))];
      if (urls.length) ra.environments = urls;
    }
    if (Object.keys(ra).length) out.readerApp = ra;
  }
  if (c.hiddenEnvironments !== undefined) {
    if (!Array.isArray(c.hiddenEnvironments)) throw new ConfigError("hiddenEnvironments must be a list of URLs");
    out.hiddenEnvironments = [...new Set((c.hiddenEnvironments as unknown[]).map((u) => normaliseEnvUrl(String(u), suffixes)))];
  }
  if (c.roles !== undefined) {
    const r = c.roles as Record<string, unknown>;
    const list = (v: unknown, k: string) => {
      if (v === undefined) return undefined;
      if (!Array.isArray(v) || !v.every((x) => typeof x === "string" && x.trim() && x.length <= 100)) throw new ConfigError(`roles.${k} must be a list of role names`);
      return (v as string[]).map((x) => x.trim());
    };
    const roles = { customize: list(r?.customize, "customize"), admin: list(r?.admin, "admin") };
    if (roles.customize || roles.admin) out.roles = JSON.parse(JSON.stringify(roles));
  }
  if (tenantId) out.tenantId = tenantId;
  if (c.allowedHostSuffixes) out.allowedHostSuffixes = c.allowedHostSuffixes as string[];
  return out;
}

const STAGES: [RegExp, number][] = [
  [/\b(dev|develop|development|sandbox|build)\b/i, 0],
  [/\b(test|testing|tst|qa|sit|ditl|int|integration|sys|systest)\b/i, 1],
  [/\b(train|training|trn)\b/i, 2],
  [/\b(uat|acceptance)\b/i, 3],
  [/\b(pre[-_ ]?prod(uction)?|staging|stage|preprd)\b/i, 4],
  [/\b(prod|production|live|prd)\b/i, 5]
];
/** Where an environment sits on the path to live, from its names (production when none says otherwise). */
export function stageRank(e: EnvConfig): number {
  const text = `${e.label ?? ""} ${e.name} ${new URL(e.url).hostname.split(".")[0]!.replace(/[-_]/g, " ")}`;
  for (const [re, rank] of STAGES) if (re.test(text)) return rank;
  return 5;
}

/**
 * The order to show environments in: the saved order (from dragging cards) first; otherwise
 * unmanaged ones first, then along the path to live (DEV, test, training, UAT, pre-production,
 * production), then by name.
 */
export function orderEnvironments(envs: EnvConfig[], saved?: string[]): EnvConfig[] {
  const pos = new Map((saved ?? []).map((u, i) => [u, i]));
  const byDefault = (a: EnvConfig, b: EnvConfig) =>
    Number(a.managed) - Number(b.managed) || stageRank(a) - stageRank(b) || (a.label ?? a.name).localeCompare(b.label ?? b.name);
  return [...envs].sort((a, b) => {
    const pa = pos.get(a.url), pb = pos.get(b.url);
    if (pa !== undefined && pb !== undefined) return pa - pb;
    if (pa !== undefined) return -1;
    if (pb !== undefined) return 1;
    return byDefault(a, b);
  });
}

/** Reads and checks the config file; an empty config when there isn't one. */
export function loadConfig(path = defaultConfigPath()): PcxConfig {
  if (!existsSync(path)) return emptyConfig();
  let parsed: unknown;
  try {
    parsed = JSON.parse(readSecure(path));
  } catch (e) {
    throw new ConfigError(`Could not read ${path}: ${(e as Error).message}`);
  }
  const config = validateConfig(parsed);
  config.environments = orderEnvironments(config.environments, config.environmentOrder);
  return config;
}

/** Checks and saves the config file (environments found by discovery aren't saved; they're looked up again). */
export function saveConfig(config: PcxConfig, path = defaultConfigPath()): void {
  // Discovered environments are looked up fresh each time, not saved.
  const valid = validateConfig({ ...config, environments: config.environments.filter((e) => !e.discovered) });
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeSecure(path, JSON.stringify(valid, null, 2) + "\n");
}

/** Finds an environment by short name, display name or URL. */
export function findEnv(config: PcxConfig, name: string): EnvConfig {
  const want = name.trim().toUpperCase();
  const host = (() => {
    try {
      return new URL(name.includes("://") ? name : `https://${name}`).hostname.toUpperCase();
    } catch {
      return "";
    }
  })();
  const env =
    config.environments.find((e) => e.name.toUpperCase() === want) ??
    config.environments.find((e) => e.label?.toUpperCase() === want) ??
    config.environments.find((e) => host.includes(".") && new URL(e.url).hostname.toUpperCase() === host);
  if (!env) {
    const known = config.environments.map((e) => e.name).join(", ") || "none configured";
    throw new ConfigError(`Unknown environment "${name}". Known: ${known}`);
  }
  return env;
}

/** Whether a tenant is a GUID or a domain like <tenant>.onmicrosoft.com. */
export function isValidTenant(t: string): boolean {
  return TENANT_RE.test(t);
}
