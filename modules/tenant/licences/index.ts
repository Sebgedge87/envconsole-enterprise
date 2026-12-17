import { saveLicenceMonth } from "../../../legacy/src/core/improvements.js";
/**
 * Licences: what the client's tenant has bought, assigned and has spare, and who holds a licence.
 * Microsoft Graph and Dataverse, read only. Ported from the current console's licences.ts.
 */
import { buildXlsx, type XCell } from "../../../platform/documents/xlsx.js";
import { ConnectorError } from "../../../platform/connect/contract.js";
import type { ConnectorHub } from "../../../platform/connect/hub.js";
import { userActivity, type UserActivity } from "../../../legacy/src/core/useractivity.js";
import { licenceReclaim, type LicenceHolder } from "../../../legacy/src/core/licencereclaim.js";
import { legacyClient, legacyEnv, legacyStore } from "../../../platform/legacy/bridge.js";
import type { RouteCall, RouteHandler } from "../../../platform/http/server.js";
import { HttpError } from "../../../platform/http/server.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";
import { DATAVERSE, dataverseReader } from "../../../connectors/dataverse/index.js";
import { GRAPH, graphReader } from "../../../connectors/graph/index.js";

const F = "licences";

/** The licences module's manifest. */
export const LICENCES_MANIFEST: ModuleManifest = {
  id: "licences",
  version: "1.0.0",
  name: "Licences",
  dependsOn: [],
  permissions: [{ id: "licences.read", name: "Read licences", description: "See licences bought, assigned and spare, and who holds each." }],
  features: [{ id: F, name: "Licence summary", plan: "essentials", useCases: ["licences","useractivity"] }],
  routes: [
    { method:"GET", path:"/api/licences/activity", permission:"licences.read", feature:F },
    { method:"GET", path:"/api/licences/activity-book", permission:"licences.read", feature:F },
    { method: "GET", path: "/api/licences/workbook", permission: "licences.read", feature: F },
    { method: "GET", path: "/api/licences/environments", permission: "licences.read", feature: F },
    { method: "GET", path: "/api/licences/summary", permission: "licences.read", feature: F },
    { method: "GET", path: "/api/licences/holders", permission: "licences.read", feature: F }
  ],
  pages: [{ route: "#/licences", title: "Licences & activity", group: "Tenant", permission: "licences.read", feature: F }],
  jobs: [],
  reports: [
    {id:"licences.activity",name:"Licence activity and reclaim",description:"Internal user activity and licence review for four months.",audience:"internal",formats:["xlsx"],feature:F,page:"#/licences",route:"/api/licences/activity-book"},
    { id: "licences.workbook", name: "Tenant licences", feature: F, audience: "internal", formats: ["xlsx"],
    description: "Live Microsoft Graph licence totals and Dynamics 365 and Power Platform holders. Contains personal data.",
    page: "#/licences", route: "/api/licences/workbook" }],
  mcpTools: [],
  useCases: ["licences","useractivity"]
};

/** One licence (SKU) in the tenant. */
export interface Licence {
  skuId: string;
  /** Microsoft's code, e.g. DYN365_ENTERPRISE_CUSTOMER_SERVICE. */
  code: string;
  name: string;
  /** Bought and active. */
  purchased: number;
  assigned: number;
  spare: number;
  /** In the grace period (expired, not yet removed). */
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

/** What to say when Graph refuses. */
const NEEDS = "Reading licences needs Organization.Read.All (and LicenseAssignment.Read.All, or User.Read.All, for who has which), consented for the client's tenant.";

const plain = (e: unknown): never => {
  if (e instanceof ConnectorError && (e.kind === "permission" || e.kind === "sign-in")) throw new ConnectorError(e.kind, `Microsoft Graph refused to show the licences. ${NEEDS}`, e.connector, e.status, "Until then, see them in the Microsoft 365 admin centre under Billing › Licences.");
  throw e;
};

/** The tenant's user licences: bought, assigned and spare, Dynamics 365 and Power Platform first. */
export async function tenantLicences(hub: ConnectorHub): Promise<Licence[]> {
  const rows = await graphReader(hub.use(GRAPH))
    .all<Record<string, unknown>>("subscribedSkus?$select=skuId,skuPartNumber,prepaidUnits,consumedUnits,capabilityStatus,appliesTo")
    .catch(plain);
  return rows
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

/** Who holds a licence (name and sign-in), up to 5,000. */
export async function licenceHolders(hub: ConnectorHub, skuId: string): Promise<{ name: string; login: string; enabled: boolean }[]> {
  if (!/^[0-9a-f-]{36}$/i.test(skuId)) throw new HttpError(400, "Not a licence id.");
  const rows = await graphReader({ ...hub.use(GRAPH), headers: { ConsistencyLevel: "eventual" } })
    .all<{ displayName?: string; userPrincipalName?: string; accountEnabled?: boolean }>(`users?$select=displayName,userPrincipalName,accountEnabled&$filter=assignedLicenses/any(x:x/skuId eq ${skuId})&$count=true&$top=999`, 5000)
    .catch(plain);
  return rows.map((u) => ({ name: u.displayName ?? "", login: (u.userPrincipalName ?? "").toLowerCase(), enabled: u.accountEnabled !== false })).sort((a, b) => a.name.localeCompare(b.name));
}

/** Whether there are enough: what's left after giving `needed` more people this licence. */
export function enough(l: Pick<Licence, "spare">, needed: number): { ok: boolean; left: number; short: number } {
  const left = l.spare - needed;
  return { ok: left >= 0, left: Math.max(0, left), short: Math.max(0, -left) };
}

/** Who uses a licence in this environment. */
async function envUsers(client: ReturnType<typeof dataverseReader>) {
  const count = async (filter: string, groupBy?: string) => {
    const fetch = `<fetch aggregate="true"><entity name="systemuser"><attribute name="systemuserid" alias="n" aggregate="count"/>${groupBy ? ("<attribute name=\"" + groupBy + "\" alias=\"g\" groupby=\"true\"/>") : ""}<filter>${filter}</filter></entity></fetch>`;
    return client.get<{ value: Record<string, unknown>[] }>(`systemusers?fetchXml=${encodeURIComponent(fetch)}`).then((r) => r.value);
  };
  const enabled = `<condition attribute="isdisabled" operator="eq" value="0"/><condition attribute="accessmode" operator="eq" value="0"/><condition attribute="applicationid" operator="null"/>`;
  const [all, lic, types, other] = await Promise.all([
    count(enabled),
    count(`${enabled}<condition attribute="islicensed" operator="eq" value="1"/>`),
    count(`${enabled}<condition attribute="islicensed" operator="eq" value="1"/>`, "caltype").catch(() => undefined),
    count(`<condition attribute="isdisabled" operator="eq" value="0"/><filter type="or"><condition attribute="accessmode" operator="ne" value="0"/><condition attribute="applicationid" operator="not-null"/></filter>`)
  ]);
  const number = (value: unknown) => {
    const n = Number(value);
    if (value == null || !Number.isSafeInteger(n) || n < 0) throw new Error("Missing account count");
    return n;
  };
  const counts: Record<string, number> = {
    "Enabled people": number(all[0]?.n), "Using a licence": number(lic[0]?.n), "Other accounts": number(other[0]?.n)
  };
  for (const t of types ?? []) {
    const key = "Licence: " + (t["g@OData.Community.Display.V1.FormattedValue"] ?? t.g ?? "Unknown");
    counts[key] = (counts[key] ?? 0) + number(t.n);
  }
  return { counts, typesAvailable: !!types };
}

async function activity(c:RouteCall) {
  if (!c.ctx.clientId) throw new HttpError(400,"Choose a client.");
  const months = Number(c.query.get("months") ?? 4);
  if (![4,6,12,24].includes(months)) throw new HttpError(400,"Choose 4, 6, 12 or 24 months.");
  const hub = await c.systems();
  const store = legacyStore(c.store,c.ctx);
  const holders = new Map<string,LicenceHolder>();
  const warnings:string[] = [];
  let complete = true;
  try {
    for (const sku of await tenantLicences(hub)) {
      if (!sku.dynamics || !sku.assigned) continue;
      const people = await licenceHolders(hub,sku.skuId);
      if (people.length>=5000) warnings.push(sku.name+" is limited to 5,000 holders.");
      for (const p of people) {
        if (!p.login) continue;
        const holder:LicenceHolder = holders.get(p.login) ?? {...p,licences:[]};
        holder.licences.push(sku.name);
        holders.set(p.login,holder);
      }
    }
  } catch {
    complete = false;
    holders.clear();
    warnings.push("Graph licence holders unavailable. Check User.Read.All and organisation permissions.");
  }
  const licencesOf = new Map([...holders].map(([login,h])=>[login,h.licences]));
  const now = new Date();
  const reports:UserActivity[] = [];
  for (const env of await c.directory.environments(c.ctx.clientId)) {
    if (env.kind!=="dataverse") continue;
    try {
      const r = await userActivity(legacyClient(env,{hub,connector:DATAVERSE}),legacyEnv(env),{months,now,store,licencesOf});
      r.env = env.name;
      reports.push(r);
      if (r.capped.length) warnings.push(env.name+" · Incomplete counts for "+r.capped.join(", "));
      if (r.error || !r.accessLogged) warnings.push(env.name+" · "+(r.error ?? "Access logging is off or unavailable."));
    } catch {
      warnings.push(env.name+" · Could not read users.");
      reports.push({env:env.name,url:env.address,months:[],people:[],accessLogged:false,fromStore:[],capped:[],error:"Users unavailable"});
    }
  }
  if (!reports.length) warnings.push("No Dataverse environments to check.");
  const review = complete ? licenceReclaim([...holders.values()],reports,now) : undefined;
  if (review && warnings.length) {
    for (const r of review.rows) {
      if (!r.accountEnabled || (r.verdict!=="reclaim" && r.verdict!=="light")) continue;
      review.totals[r.verdict]--;
      review.totals.check++;
      r.verdict="check";
      r.reason="Incomplete coverage. Check use before changing this licence.";
    }
  }
  if (review && !warnings.length) await saveLicenceMonth(store,review);
  return {reports,review,warnings};
}

/** The licences module's route handlers. */
export const LICENCES_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/licences/activity":activity,
  "GET /api/licences/activity-book":async c=>{
    const {reports,review,warnings} = await activity(c);
    const file = buildXlsx([
      {name:"Coverage",rows:[["Notes"],...[...warnings,...(review?.notes ?? [])].map(n=>[n])]},
      {name:"Licence review",rows:[["Holder","Sign-in","Licences","Last used","Environment","Average days","Suggestion","Reason"],
        ...(review?.rows ?? []).map(r=>[r.name,r.login,r.licences.join(", "),r.lastSignIn,r.lastEnv,r.avgDays,r.verdict,r.reason])]},
      {name:"Activity",rows:[["Environment","Name","Sign-in","Month","Active days","Sign-ins","Last sign-in"],
        ...reports.flatMap(r=>r.people.flatMap(p=>p.months.map((m,i)=>[r.env,p.name,p.login,r.months[i],m.days,m.signIns,p.lastSignIn])))]}
    ],{title:"Licences and activity",brand:(await c.directory.branding()).textColour!.slice(1)});
    return {file,name:"licence-activity.xlsx",type:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"};
  },
  "GET /api/licences/workbook": async c => {
    const hub = await c.systems();
    const licences = await tenantLicences(hub);
    const head = (...titles: string[]) => titles.map((v): XCell => ({ v, s: "head" }));
    const rows: XCell[][] = [head("Licence", "Code", "Purchased", "Assigned", "Spare", "Status")];
    const people: XCell[][] = [head("Licence", "Name", "Sign-in", "Account enabled")];
    for (const l of licences) {
      rows.push([l.name, l.code, l.purchased, l.assigned, l.spare, l.status]);
      if (!l.dynamics || !l.assigned) continue;
      const holders = await licenceHolders(hub, l.skuId);
      for (const h of holders) people.push([l.name, h.name, h.login, h.enabled ? "Yes" : "No"]);
      if (holders.length >= 5000) people.push([l.name, "Limited to 5,000 holders"]);
    }
    const file = buildXlsx([
      { name: "Licences", rows, widths: [42, 30, 16, 16, 14, 18], freezeRow: 1, filter: `A1:F${rows.length}` },
      { name: "Dynamics and platform holders", rows: people, widths: [42, 34, 48, 22], freezeRow: 1, filter: `A1:D${people.length}` }
    ], { title: "Tenant licences", brand: (await c.directory.branding()).textColour!.slice(1) });
    return { file, type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", name: "tenant-licences-" + new Date().toISOString().slice(0,10) + ".xlsx" };
  },
  "GET /api/licences/environments": async (c) => {
    if (!c.ctx.clientId) throw new HttpError(400, "Choose a client first.");
    const envs = (await c.directory.environments(c.ctx.clientId)).filter((e) => e.kind === "dataverse");
    const hub = await c.systems();
    const environments = await Promise.all(envs.map(async ({ id, name, production, address }) => {
      try {
        return { id, name, production, ...await envUsers(dataverseReader(address, hub.use(DATAVERSE))) };
      } catch {
        return { id, name, production, error: "Could not read Dataverse users." };
      }
    }));
    return { environments };
  },
  "GET /api/licences/summary": async (c) => {
    const licences = await tenantLicences(await c.systems());
    return { licences, spare: licences.filter((l) => l.dynamics).reduce((a, l) => a + Math.max(0, l.spare), 0) };
  },
  "GET /api/licences/holders": async (c) => ({ holders: await licenceHolders(await c.systems(), c.query.get("sku") ?? "") })
};
