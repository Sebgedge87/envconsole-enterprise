/**
 * Managed Environments: which environments are Managed Environments, and their sharing limits,
 * solution checker enforcement, usage insights and IP firewall, compared with good practice.
 * Reads only: the settings from the Power Platform admin list, the IP firewall from each
 * environment's organisation settings.
 */
import { DATAVERSE, dataverseReader } from "../../../connectors/dataverse/index.js";
import { POWER_AUTOMATE, adminReader } from "../../../connectors/power-automate/index.js";
import type { ConnectorHub } from "../../../platform/connect/hub.js";
import type { Environment } from "../../../platform/directory/directory.js";
import { tablesWorkbook } from "../../../platform/documents/tableexport.js";
import type { RouteHandler } from "../../../platform/http/server.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";

const F = "managedenv";
const API = "api-version=2021-04-01";

/** The module's manifest. */
export const MANAGEDENV_MANIFEST: ModuleManifest = {
  id: "managedenv",
  version: "1.0.0",
  name: "Managed Environments",
  dependsOn: [],
  permissions: [{ id: "managedenv.read", name: "See Managed Environments settings", description: "See which environments are Managed Environments and their governance settings. Reads only." }],
  features: [{ id: F, name: "Managed Environments", plan: "essentials", useCases: ["managedenv"] }],
  routes: [{ method: "GET", path: "/api/managedenv/settings", permission: "managedenv.read", feature: F }],
  pages: [{ route: "#/managedenv", title: "Managed Environments", group: "Tenant", permission: "managedenv.read", feature: F }],
  jobs: [],
  reports: [{ id: "managedenv.settings", name: "Managed Environments", audience: "internal", formats: ["xlsx"], feature: F, description: "Managed Environments and their governance settings against good practice.", page: "#/managedenv", route: "/api/managedenv/settings" }],
  mcpTools: [],
  useCases: ["managedenv"]
};

/** One setting compared with good practice. */
export interface Check { setting: string; value: string; level: "good" | "amber" | "grey"; advice: string }
/** One environment's settings. */
export interface ManagedRow { id: string; name: string; type: string; production: boolean; managed: boolean; found: boolean; checks: Check[] }

/** The IP firewall settings in an organisation's orgdborgsettings XML. Pure. */
export function firewallOf(xml: string): { on: boolean; audit: boolean; ranges: string } | null {
  if (!xml) return null;
  const get = (k: string) => new RegExp(`<${k}>([^<]*)</${k}>`, "i").exec(xml)?.[1]?.trim() ?? "";
  return { on: /^true$/i.test(get("EnableIpBasedFirewallRule")), audit: /^true$/i.test(get("EnableIpBasedFirewallRuleInAuditMode")), ranges: get("AllowedIpRangeForFirewall") };
}

/** Each setting against good practice. Production is held to the full standard; other environments only where it matters. Pure. */
export function checksFor(settings: Record<string, unknown>, managed: boolean, production: boolean, firewall: ReturnType<typeof firewallOf> | undefined): Check[] {
  const s = (k: string) => (settings[k] === undefined || settings[k] === null ? "" : String(settings[k]));
  const out: Check[] = [];
  const strict = (bad: boolean): Check["level"] => {
    if (!bad) return "good";
    return production ? "amber" : "grey";
  };
  out.push({ setting: "Managed Environment", value: managed ? "On" : "Off", level: strict(!managed), advice: managed ? "" : "Turn on Managed Environments for production so the settings below can be used." });
  if (!managed) return out;
  const mode = s("limitSharingMode"), most = s("maxLimitUserSharing");
  const limited = /excludeSharingToSecurityGroups/i.test(mode) || (most !== "" && most !== "-1");
  let sharing = "No limit";
  if (limited) sharing = [/excludeSharingToSecurityGroups/i.test(mode) && "Not with security groups", most && most !== "-1" && `Up to ${most} people`].filter(Boolean).join("; ");
  out.push({ setting: "Sharing limits", value: sharing, level: strict(!limited), advice: limited ? "" : "Limit canvas app sharing (no security groups, or a maximum number of people)." });
  const checker = s("solutionCheckerMode").toLowerCase() || "none";
  let checkerLevel: Check["level"] = "good";
  if (checker === "none") checkerLevel = strict(true);
  else if (checker === "warn" && production) checkerLevel = "grey";
  out.push({ setting: "Solution checker", value: { none: "Off", warn: "Warn", block: "Block" }[checker] ?? checker, level: checkerLevel, advice: checker === "block" ? "" : "Set solution checker enforcement to Block, so solutions with critical issues can't be imported." });
  const excluded = /^true$/i.test(s("excludeEnvironmentFromAnalysis"));
  out.push({ setting: "Usage insights", value: excluded ? "Off" : "On", level: strict(excluded), advice: excluded ? "Include the environment in the weekly usage insights email." : "" });
  if (firewall === undefined) out.push({ setting: "IP firewall", value: "Couldn't be read", level: "grey", advice: "" });
  else if (firewall === null) out.push({ setting: "IP firewall", value: "Not set", level: strict(true), advice: "Turn on the IP firewall for production, in audit mode first." });
  else {
    let value = "Off";
    if (firewall.on) value = firewall.audit ? "Audit only" : "On";
    if (firewall.ranges) value += ` (${firewall.ranges.split(/[,;]/).length} ranges)`;
    let level: Check["level"] = "good";
    if (!firewall.on) level = strict(true);
    else if (firewall.audit && production) level = "amber";
    out.push({ setting: "IP firewall", value, level, advice: firewall.on && !firewall.audit ? "" : "Turn on the IP firewall for production; run it in audit mode first, then enforce it." });
  }
  return out;
}

interface PpEnv { name: string; properties?: { displayName?: string; environmentSku?: string; linkedEnvironmentMetadata?: { instanceUrl?: string }; governanceConfiguration?: { protectionLevel?: string; settings?: { extendedSettings?: Record<string, unknown> } } } }
const host = (u: string | undefined) => { try { return u ? new URL(u).host.toLowerCase() : ""; } catch { return ""; } };

/** Settings for each of the client's Dataverse environments. Reads only. */
export async function readManaged(hub: ConnectorHub, envs: Environment[]): Promise<ManagedRow[]> {
  const list = (await adminReader(hub.use(POWER_AUTOMATE)).get<{ value?: PpEnv[] }>(`environments?${API}`)).value ?? [];
  const dvs = envs.filter((e) => e.kind === "dataverse");
  return Promise.all(dvs.map(async (e) => {
    const pp = list.find((p) => host(p.properties?.linkedEnvironmentMetadata?.instanceUrl) === host(e.address));
    const gov = pp?.properties?.governanceConfiguration;
    const managed = /^standard$/i.test(gov?.protectionLevel ?? "");
    const type = pp?.properties?.environmentSku ?? "";
    const production = /^production$/i.test(type) || !!e.production;
    let firewall: ReturnType<typeof firewallOf> | undefined;
    if (managed) {
      firewall = await dataverseReader(e.address, hub.use(DATAVERSE)).get<{ value?: { orgdborgsettings?: string }[] }>("organizations?$select=orgdborgsettings")
        .then((r) => firewallOf(r.value?.[0]?.orgdborgsettings ?? "")).catch(() => undefined);
    }
    return { id: e.id, name: e.name, type, production, managed, found: !!pp, checks: pp ? checksFor(gov?.settings?.extendedSettings ?? {}, managed, production, firewall) : [] };
  }));
}

/** The module's route handlers. */
export const MANAGEDENV_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/managedenv/settings": async (c) => {
    const clientId = c.ctx.clientId!;
    const rows = await readManaged(await c.systems(), await c.directory.environments(clientId));
    if (c.query.get("format") === "xlsx") {
      const file = tablesWorkbook("Managed Environments", [
        { sheet: "Settings", title: "Managed Environments settings", columns: ["Environment", "Type", "Setting", "Value", "Rating", "Advice"], rows: rows.flatMap((r) => (r.checks.length ? r.checks : [{ setting: "Managed Environment", value: "Not in the admin list", level: "grey", advice: "" }]).map((k) => [r.name, r.type, k.setting, k.value, { good: "Good", amber: "Attention", grey: "Information" }[k.level] ?? k.level, k.advice])) }
      ]);
      return { file, type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", name: "managed-environments.xlsx" };
    }
    return { environments: rows };
  }
};
