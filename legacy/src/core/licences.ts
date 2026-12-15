import type { TokenSource } from "./auth.js";
import type { DataverseClient } from "./dataverse.js";

/**
 * Licences: what the tenant has bought, assigned and has spare (Microsoft Graph), and who uses a
 * licence in each environment (Dataverse). Reads only.
 */

export interface Licence {
  skuId: string;
  /** Microsoft's code, e.g. DYN365_ENTERPRISE_CUSTOMER_SERVICE. */
  code: string;
  name: string;
  /** Bought and active. */
  purchased: number;
  assigned: number;
  spare: number;
  /** Bought but in their grace period (expired, not yet removed). */
  warning: number;
  suspended: number;
  status: string;
  /** A Dynamics 365 or Power Platform licence. */
  dynamics: boolean;
}

/** Friendly names for the licence codes seen most often with Dynamics 365 and the Power Platform. */
const NAMES: Record<string, string> = {
  DYN365_ENTERPRISE_SALES: "Dynamics 365 Sales Enterprise",
  DYN365_SALES_PREMIUM: "Dynamics 365 Sales Premium",
  D365_SALES_PRO: "Dynamics 365 Sales Professional",
  DYN365_ENTERPRISE_CUSTOMER_SERVICE: "Dynamics 365 Customer Service Enterprise",
  DYN365_CUSTOMER_SERVICE_PRO: "Dynamics 365 Customer Service Professional",
  D365_CUSTOMER_SERVICE_PRO: "Dynamics 365 Customer Service Professional",
  DYN365_ENTERPRISE_FIELD_SERVICE: "Dynamics 365 Field Service",
  DYN365_ENTERPRISE_PLAN1: "Dynamics 365 Customer Engagement Plan",
  DYN365_ENTERPRISE_P1_IW: "Dynamics 365 P1 trial for information workers",
  DYN365_TEAM_MEMBERS: "Dynamics 365 Team Members",
  DYN365_ENTERPRISE_TEAM_MEMBERS: "Dynamics 365 Team Members (Enterprise)",
  DYN365_MARKETING_APP: "Dynamics 365 Marketing",
  DYN365_MARKETING_USER: "Dynamics 365 Marketing (user)",
  DYN365_CUSTOMER_INSIGHTS_BASE: "Dynamics 365 Customer Insights",
  DYN365_BUSCENTRAL_ESSENTIAL: "Dynamics 365 Business Central Essentials",
  DYN365_BUSCENTRAL_PREMIUM: "Dynamics 365 Business Central Premium",
  POWERAPPS_PER_USER: "Power Apps per user",
  POWERAPPS_PER_APP: "Power Apps per app",
  POWERAPPS_PER_APP_NEW: "Power Apps per app",
  POWERAPPS_VIRAL: "Power Apps Plan 2 trial",
  POWERAPPS_DEV: "Power Apps developer plan",
  FLOW_FREE: "Power Automate (free)",
  FLOW_PER_USER: "Power Automate per user",
  POWERAUTOMATE_ATTENDED_RPA: "Power Automate per user with attended RPA",
  FLOW_PER_PROCESS: "Power Automate per flow",
  POWER_BI_PRO: "Power BI Pro",
  POWER_BI_STANDARD: "Power BI (free)",
  PBI_PREMIUM_PER_USER: "Power BI Premium per user",
  CCIBOTS_PRIVPREV_VIRAL: "Copilot Studio trial",
  POWER_PAGES_VTRIAL_FOR_MAKERS: "Power Pages trial for makers",
  SPE_E3: "Microsoft 365 E3",
  SPE_E5: "Microsoft 365 E5",
  ENTERPRISEPACK: "Office 365 E3",
  ENTERPRISEPREMIUM: "Office 365 E5",
  O365_BUSINESS_PREMIUM: "Microsoft 365 Business Standard",
  SPB: "Microsoft 365 Business Premium"
};
const DYNAMICS = /^(DYN365|D365|DYNAMICS|CRM|POWERAPPS|POWER_PAGES|FLOW|POWERAUTOMATE|CCIBOTS|POWER_BI|PBI_|PROJECT_)/i;

/** Reading licences from Microsoft Graph failed, with a message saying which permission is missing. */
export class LicenceError extends Error {}

type Fetch = (url: string, init: { method: string; headers: Record<string, string>; signal?: AbortSignal }) => Promise<{ status: number; ok: boolean; text(): Promise<string> }>;

async function graphGet(tokens: TokenSource, url: string, fetchImpl: Fetch = globalThis.fetch as unknown as Fetch, extra: Record<string, string> = {}): Promise<Record<string, unknown>> {
  let token: string;
  try {
    token = await tokens.token("https://graph.microsoft.com/");
  } catch (e) {
    throw new LicenceError(`Couldn't get permission to read the tenant's licences: ${(e as Error).message.split("\n")[0]}`);
  }
  const r = await fetchImpl(url, { method: "GET", headers: { Authorization: `Bearer ${token}`, Accept: "application/json", ...extra }, signal: AbortSignal.timeout(30_000) });
  const text = await r.text();
  if (!r.ok) {
    let msg = text;
    try {
      msg = (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? text;
    } catch {
      /* plain text */
    }
    if (r.status === 401 || r.status === 403) {
      throw new LicenceError(`Microsoft Graph refused to show the tenant's licences (${r.status}). Reading them needs the Organization.Read.All permission (LicenseAssignment.Read.All for who has which) for the console's sign-in app, granted by an admin. Until then, see them in the Microsoft 365 admin centre under Billing › Licences. ${msg.split("\n")[0]!.slice(0, 160)}`);
    }
    throw new LicenceError(`Microsoft Graph: ${msg.split("\n")[0]!.slice(0, 200)}`);
  }
  return JSON.parse(text) as Record<string, unknown>;
}

/** The tenant's licences: bought, assigned and spare. */
export async function tenantLicences(tokens: TokenSource, fetchImpl?: Fetch): Promise<Licence[]> {
  const j = await graphGet(tokens, "https://graph.microsoft.com/v1.0/subscribedSkus?$select=skuId,skuPartNumber,prepaidUnits,consumedUnits,capabilityStatus,appliesTo", fetchImpl);
  return ((j.value as Record<string, unknown>[]) ?? [])
    .filter((s) => (s.appliesTo ?? "User") === "User")
    .map((s) => {
      const units = (s.prepaidUnits ?? {}) as { enabled?: number; warning?: number; suspended?: number };
      const code = String(s.skuPartNumber ?? "");
      const purchased = Number(units.enabled ?? 0);
      const assigned = Number(s.consumedUnits ?? 0);
      return {
        skuId: String(s.skuId),
        code,
        name: NAMES[code.toUpperCase()] ?? code.replace(/_/g, " "),
        purchased,
        assigned,
        spare: purchased - assigned,
        warning: Number(units.warning ?? 0),
        suspended: Number(units.suspended ?? 0),
        status: String(s.capabilityStatus ?? ""),
        dynamics: DYNAMICS.test(code)
      };
    })
    .sort((a, b) => Number(b.dynamics) - Number(a.dynamics) || a.name.localeCompare(b.name));
}

/** Who has a licence (name and sign-in), up to 999. */
export async function licenceHolders(tokens: TokenSource, skuId: string, fetchImpl?: Fetch): Promise<{ name: string; login: string; enabled: boolean }[]> {
  if (!/^[0-9a-f-]{36}$/i.test(skuId)) throw new LicenceError("Not a licence ID");
  const j = await graphGet(
    tokens,
    `https://graph.microsoft.com/v1.0/users?$select=displayName,userPrincipalName,accountEnabled&$filter=assignedLicenses/any(x:x/skuId eq ${skuId})&$count=true&$top=999`,
    fetchImpl,
    { ConsistencyLevel: "eventual" }
  );
  return ((j.value as { displayName?: string; userPrincipalName?: string; accountEnabled?: boolean }[]) ?? [])
    .map((u) => ({ name: u.displayName ?? "", login: (u.userPrincipalName ?? "").toLowerCase(), enabled: u.accountEnabled !== false }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export interface EnvUsers {
  /** Enabled people who can sign in (read-write access). */
  enabled: number;
  /** Of those, the ones Dataverse counts as using a licence. */
  licensed: number;
  /** Licensed people by licence type (Professional, Basic, Device…). */
  byType: { type: string; count: number }[];
  /** Enabled accounts that aren't people (application users, administrative and read-only access). */
  other: number;
}

/** Who uses a licence in this environment. */
export async function envUsers(client: DataverseClient): Promise<EnvUsers> {
  const count = async (filter: string, groupBy?: string) => {
    const fetch = `<fetch aggregate="true"><entity name="systemuser"><attribute name="systemuserid" alias="n" aggregate="count"/>${groupBy ? `<attribute name="${groupBy}" alias="g" groupby="true"/>` : ""}<filter>${filter}</filter></entity></fetch>`;
    return client.get<{ value: Record<string, unknown>[] }>(`systemusers?fetchXml=${encodeURIComponent(fetch)}`).then((r) => r.value);
  };
  const enabled = `<condition attribute="isdisabled" operator="eq" value="0"/><condition attribute="accessmode" operator="eq" value="0"/><condition attribute="applicationid" operator="null"/>`;
  const [all, lic, types, other] = await Promise.all([
    count(enabled),
    count(`${enabled}<condition attribute="islicensed" operator="eq" value="1"/>`),
    count(`${enabled}<condition attribute="islicensed" operator="eq" value="1"/>`, "caltype").catch(() => []),
    count(`<condition attribute="isdisabled" operator="eq" value="0"/><filter type="or"><condition attribute="accessmode" operator="ne" value="0"/><condition attribute="applicationid" operator="not-null"/></filter>`)
  ]);
  return {
    enabled: Number(all[0]?.n ?? 0),
    licensed: Number(lic[0]?.n ?? 0),
    byType: types.map((t) => ({ type: String(t["g@OData.Community.Display.V1.FormattedValue"] ?? t.g ?? "Unknown"), count: Number(t.n ?? 0) })).sort((a, b) => b.count - a.count),
    other: Number(other[0]?.n ?? 0)
  };
}

/** Whether there are enough: spare after giving `needed` more people this licence. */
export function enough(l: Pick<Licence, "spare">, needed: number): { ok: boolean; left: number; short: number } {
  const left = l.spare - needed;
  return { ok: left >= 0, left: Math.max(0, left), short: Math.max(0, -left) };
}
