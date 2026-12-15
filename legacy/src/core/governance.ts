import { trimChar } from "./util.js";
import type { TokenSource } from "./auth.js";
import { BAP_HOST, BAP_RESOURCE } from "./provision.js";

/**
 * Environment inventory and DLP (data policy) visibility: every Power Platform environment in the
 * tenant, as an admin sees it (type, region, Dataverse address, managed or not, security group), the
 * tenant's data policies with which connectors are business, non-business or blocked, which policies
 * apply to each environment, and plain-language governance findings (for example, an environment no
 * data policy covers).
 *
 * Reads only, from the Power Platform admin API, which needs the Power Platform administrator or
 * Dynamics 365 administrator role. Nothing is saved.
 * Where it's used: GET /api/governance (src/server/index.ts), `pcx governance` (src/cli/reviews.ts),
 * the Environments & DLP page (public/governance.js).
 */

/** One environment in the tenant, as the Power Platform admin API describes it. */
export interface TenantEnvironment {
  /** The Power Platform environment ID (a GUID; "Default-<tenant id>" for the default environment). */
  id: string;
  name: string;
  /** Production, Sandbox, Trial, Developer, Default or Teams. */
  type: string;
  region: string;
  isDefault: boolean;
  /** The Dataverse address, when the environment has a Dataverse database. */
  url?: string;
  version?: string;
  /** Managed environments (Microsoft's extra governance features) are switched on. */
  managed: boolean;
  /** A security group limits who can use the environment. */
  securityGroup: boolean;
  /** Enabled or Disabled (for example, a trial that ran out). */
  state?: string;
  createdTime?: string;
  createdBy?: string;
  /** When a trial ends (the admin API gives it for trials). */
  expiresAt?: string;
}

/** The three groups a data policy puts connectors in. */
export type ConnectorGroup = "business" | "nonBusiness" | "blocked";

/** One tenant (or environment-level) data policy. */
export interface DlpPolicy {
  id: string;
  name: string;
  /** all: every environment; except: all but those listed; only: just those listed. */
  scope: "all" | "except" | "only";
  /** The environment IDs listed with the scope. */
  environments: string[];
  /** Where connectors not listed (including new ones Microsoft adds) go. */
  defaultGroup: ConnectorGroup;
  connectors: Record<ConnectorGroup, { id: string; name: string }[]>;
  createdBy?: string;
  lastModified?: string;
}

/** One governance observation, rated like the health check. */
export interface GovernanceFinding {
  rag: "red" | "amber" | "info";
  title: string;
  /** What to do about it. */
  recommendation: string;
  /** The environments it's about (names). */
  environments: string[];
}

/** Everything the Environments & DLP page shows. Parts that couldn't be read say why. */
export interface GovernanceReport {
  environments: (TenantEnvironment & { policies: string[]; inConsole: boolean })[];
  policies: DlpPolicy[];
  findings: GovernanceFinding[];
  environmentsError?: string;
  policiesError?: string;
}

/** Thrown when the Power Platform admin API refuses or fails, saying what to do about it. */
export class GovernanceError extends Error {
  constructor(message: string, readonly status = 0) {
    super(message);
  }
}

/** The fetch the admin API reads go through (tests pass a stand-in). */
export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; signal?: AbortSignal }) => Promise<{ status: number; ok: boolean; text(): Promise<string> }>;

/** The admin API version for listing environments (the same one used to read capacity). */
export const ENVIRONMENTS_API_VERSION = "2021-04-01";
/**
 * The data policy (DLP) API: the "V2" policies Microsoft's admin PowerShell and the Power Platform for
 * Admins connector use. Older (V1) policies can't express the Blocked group.
 */
export const DLP_PATH = "/providers/PowerPlatform.Governance/v2/policies";
/** The API version sent with DLP_PATH. Check it against a real tenant if policies fail to read with a 400. */
export const DLP_API_VERSION = "2018-01-01";

/**
 * GETs every page of a Power Platform admin API list (following nextLink, only on the same host).
 *
 * Called by: listTenantEnvironments and listDlpPolicies.
 * @throws GovernanceError naming the missing role on 401/403.
 */
async function bapList<T>(tokens: TokenSource, first: string, what: string, fetchImpl: FetchLike): Promise<T[]> {
  let token: string;
  try {
    token = await tokens.token(BAP_RESOURCE);
  } catch (e) {
    throw new GovernanceError(`Couldn't get permission to read ${what}: ${(e as Error).message.split("\n")[0]}`);
  }
  const out: T[] = [];
  let next: string | undefined = first;
  for (let page = 0; next && page < 50; page++) {
    const res = await fetchImpl(next, { method: "GET", headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }, signal: AbortSignal.timeout(60_000) });
    const text = await res.text();
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) throw new GovernanceError(`Power Platform didn't allow reading ${what}. It needs the Power Platform administrator or Dynamics 365 administrator role.`, res.status);
      throw new GovernanceError(`Power Platform returned ${res.status} reading ${what}: ${text.slice(0, 160)}`, res.status);
    }
    const body = JSON.parse(text) as { value?: T[]; nextLink?: string; "@odata.nextLink"?: string };
    out.push(...(body.value ?? []));
    const link: string | undefined = body.nextLink ?? body["@odata.nextLink"];
    next = link && new URL(link).origin === BAP_HOST ? link : undefined;
  }
  return out;
}

interface RawEnvironment {
  name?: string;
  properties?: {
    displayName?: string;
    environmentSku?: string;
    azureRegion?: string;
    location?: string;
    isDefault?: boolean;
    createdTime?: string;
    createdBy?: { displayName?: string; userPrincipalName?: string; email?: string };
    linkedEnvironmentMetadata?: { instanceUrl?: string; version?: string; securityGroupId?: string };
    governanceConfiguration?: { protectionLevel?: string };
    states?: { runtime?: { id?: string } };
    expirationTime?: string;
  };
  location?: string;
}

/**
 * Every environment in the tenant, from the Power Platform admin API. Reads only.
 *
 * Called by: governanceReport.
 */
export async function listTenantEnvironments(tokens: TokenSource, fetchImpl: FetchLike = globalThis.fetch as unknown as FetchLike): Promise<TenantEnvironment[]> {
  const raw = await bapList<RawEnvironment>(tokens, `${BAP_HOST}/providers/Microsoft.BusinessAppPlatform/scopes/admin/environments?api-version=${ENVIRONMENTS_API_VERSION}`, "the tenant's environments", fetchImpl);
  return raw
    .filter((e) => e.name)
    .map((e) => {
      const p = e.properties ?? {};
      const meta = p.linkedEnvironmentMetadata ?? {};
      return {
        id: e.name!,
        name: p.displayName || e.name!,
        type: p.environmentSku ?? (p.isDefault ? "Default" : "Unknown"),
        region: p.azureRegion || p.location || e.location || "",
        isDefault: !!p.isDefault,
        url: meta.instanceUrl ? trimChar(meta.instanceUrl, "/") : undefined,
        version: meta.version,
        managed: (p.governanceConfiguration?.protectionLevel ?? "").toLowerCase() === "standard",
        securityGroup: !!meta.securityGroupId && !/^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(meta.securityGroupId),
        state: p.states?.runtime?.id,
        createdTime: p.createdTime,
        createdBy: p.createdBy?.displayName || p.createdBy?.userPrincipalName || p.createdBy?.email,
        ...(p.expirationTime ? { expiresAt: p.expirationTime } : {})
      };
    })
    .sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.name.localeCompare(b.name));
}

interface RawPolicy {
  name?: string;
  displayName?: string;
  environmentType?: string;
  environments?: { name?: string; id?: string }[];
  defaultConnectorsClassification?: string;
  connectorGroups?: { classification?: string; connectors?: { id?: string; name?: string }[] }[];
  createdBy?: { displayName?: string };
  lastModifiedTime?: string;
}

/** Microsoft's group names: Confidential is "Business", General is "Non-business". */
function groupOf(classification: string | undefined): ConnectorGroup {
  const c = (classification ?? "").toLowerCase();
  return c === "confidential" ? "business" : c === "blocked" ? "blocked" : "nonBusiness";
}

/**
 * The tenant's data policies (tenant-wide and environment-level), from the Power Platform admin API.
 * Reads only.
 *
 * Called by: governanceReport.
 */
export async function listDlpPolicies(tokens: TokenSource, fetchImpl: FetchLike = globalThis.fetch as unknown as FetchLike): Promise<DlpPolicy[]> {
  const raw = await bapList<RawPolicy>(tokens, `${BAP_HOST}${DLP_PATH}?api-version=${DLP_API_VERSION}`, "data policies", fetchImpl);
  return raw.map((r) => {
    const type = (r.environmentType ?? "").toLowerCase();
    const connectors: DlpPolicy["connectors"] = { business: [], nonBusiness: [], blocked: [] };
    for (const g of r.connectorGroups ?? [])
      for (const c of g.connectors ?? []) connectors[groupOf(g.classification)].push({ id: c.id ?? "", name: c.name || (c.id ?? "").split("/").pop() || "" });
    for (const list of Object.values(connectors)) list.sort((a, b) => a.name.localeCompare(b.name));
    return {
      id: r.name ?? "",
      name: r.displayName || r.name || "(unnamed policy)",
      scope: type === "exceptenvironments" ? "except" : type === "onlyenvironments" || type === "singleenvironment" ? "only" : "all",
      environments: (r.environments ?? []).map((e) => e.name || (e.id ?? "").split("/").pop() || "").filter(Boolean),
      defaultGroup: groupOf(r.defaultConnectorsClassification),
      connectors,
      createdBy: r.createdBy?.displayName,
      lastModified: r.lastModifiedTime
    };
  });
}

/** The data policies that apply to an environment (by its Power Platform ID), by name. Pure. */
export function policiesFor(envId: string, policies: DlpPolicy[]): string[] {
  const id = envId.toLowerCase();
  const listed = (p: DlpPolicy) => p.environments.some((e) => e.toLowerCase() === id);
  return policies.filter((p) => (p.scope === "all" ? true : p.scope === "except" ? !listed(p) : listed(p))).map((p) => p.name);
}

/**
 * Plain-language governance findings across the tenant's environments and data policies. Pure.
 *
 * Called by: governanceReport (and the tests). Policies are only judged when they could be read.
 */
export function governanceFindings(envs: TenantEnvironment[], policies?: DlpPolicy[]): GovernanceFinding[] {
  const out: GovernanceFinding[] = [];
  const names = (list: TenantEnvironment[]) => list.map((e) => e.name);
  const add = (rag: GovernanceFinding["rag"], list: TenantEnvironment[], title: string, recommendation: string) => {
    if (list.length) out.push({ rag, title: title.replace("{n}", String(list.length)), recommendation, environments: names(list) });
  };
  if (policies) {
    if (!policies.length) add("red", envs, "No data policies: every connector can be used with any other, in every environment", "Create a tenant-wide data policy that puts connectors that hold client data in Business, and blocks those that shouldn't be used.");
    else {
      add("red", envs.filter((e) => policiesFor(e.id, policies).length === 0), "{n} environment(s) aren't covered by any data policy", "Add them to a data policy (or remove them from a policy's exceptions) so connectors can't move data freely.");
      const lax = policies.filter((p) => p.defaultGroup === "business");
      if (lax.length)
        out.push({ rag: "amber", title: `${lax.length} data polic${lax.length === 1 ? "y puts" : "ies put"} new connectors in Business by default`, recommendation: "Set the default group to Non-business (or Blocked), so a connector Microsoft adds later can't share data with business connectors until someone has reviewed it.", environments: lax.map((p) => p.name) });
    }
  }
  add("amber", envs.filter((e) => e.url && !e.isDefault && !e.securityGroup && (e.type === "Production" || e.type === "Sandbox")), "{n} production or sandbox environment(s) have no security group", "Set a security group so only the right people can be added to the environment (Power Platform admin centre › the environment › Edit).");
  add("amber", envs.filter((e) => e.type === "Production" && !e.managed), "{n} production environment(s) aren't managed environments", "Consider managed environments for production: sharing limits, solution checker enforcement, usage insights and more.");
  add("info", envs.filter((e) => e.type === "Trial"), "{n} trial environment(s), which expire", "Convert any trial that's still needed to a sandbox or production environment before it expires; delete the rest.");
  add("info", envs.filter((e) => e.state && e.state.toLowerCase() === "disabled"), "{n} environment(s) are disabled", "Check whether they're still needed; disabled environments still use capacity.");
  add("info", envs.filter((e) => e.type === "Developer"), "{n} developer environment(s)", "Check they're still in use; each belongs to one person.");
  return out;
}

/**
 * Reads the tenant's environments and data policies and works out the findings. The two reads are
 * independent: if one fails, the other is still shown with the reason. Reads only.
 *
 * Called by: GET /api/governance and `pcx governance`.
 * @param consoleUrls The Dataverse addresses already in the console, marked "in console" on the page.
 */
export async function governanceReport(tokens: TokenSource, consoleUrls: string[], o: { fetchImpl?: FetchLike } = {}): Promise<GovernanceReport> {
  const [envs, policies] = await Promise.all([listTenantEnvironments(tokens, o.fetchImpl).catch((e: Error) => e), listDlpPolicies(tokens, o.fetchImpl).catch((e: Error) => e)]);
  const known = new Set(consoleUrls.map((u) => trimChar(u, "/").toLowerCase()));
  const report: GovernanceReport = { environments: [], policies: [], findings: [] };
  if (envs instanceof Error) report.environmentsError = envs.message;
  if (policies instanceof Error) report.policiesError = policies.message;
  else report.policies = policies;
  if (!(envs instanceof Error)) {
    report.environments = envs.map((e) => ({ ...e, policies: policies instanceof Error ? [] : policiesFor(e.id, policies), inConsole: !!e.url && known.has(e.url.toLowerCase()) }));
    report.findings = governanceFindings(envs, policies instanceof Error ? undefined : policies);
  }
  return report;
}
