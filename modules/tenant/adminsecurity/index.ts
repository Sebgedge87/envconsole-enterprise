/**
 * Tenant security: the accounts that matter most for Cyber Essentials and similar schemes, which
 * are admins (members of privileged directory roles) and the accounts that own cloud flows and
 * connection references, each checked for MFA registration and Conditional Access that requires
 * MFA. Plus Power Platform tenant isolation. Reads only.
 */
import { DATAVERSE, dataverseReader } from "../../../connectors/dataverse/index.js";
import { GRAPH, graphReader } from "../../../connectors/graph/index.js";
import { POWER_AUTOMATE } from "../../../connectors/power-automate/index.js";
import { createReader, type Reader } from "../../../platform/connect/contract.js";
import type { ConnectorHub } from "../../../platform/connect/hub.js";
import type { Environment } from "../../../platform/directory/directory.js";
import { tablesWorkbook } from "../../../platform/documents/tableexport.js";
import { HttpError, type RouteHandler } from "../../../platform/http/server.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";

const F = "adminsecurity";

/** The module's manifest. */
export const ADMINSECURITY_MANIFEST: ModuleManifest = {
  id: "adminsecurity",
  version: "1.0.0",
  name: "Tenant security",
  dependsOn: [],
  permissions: [{ id: "adminsecurity.read", name: "See admin and service account security", description: "See whether admins and the accounts that own flows have MFA and Conditional Access, and tenant isolation. Reads only." }],
  features: [{ id: F, name: "Tenant security", plan: "essentials", useCases: ["adminsecurity"] }],
  routes: [{ method: "GET", path: "/api/adminsecurity/report", permission: "adminsecurity.read", feature: F }],
  pages: [{ route: "#/adminsecurity", title: "Tenant security", group: "Tenant", permission: "adminsecurity.read", feature: F }],
  jobs: [],
  reports: [{ id: "adminsecurity.report", name: "Tenant security", audience: "internal", formats: ["xlsx"], feature: F, description: "Admins and flow owners against MFA and Conditional Access, and tenant isolation.", page: "#/adminsecurity", route: "/api/adminsecurity/report" }],
  mcpTools: [],
  useCases: ["adminsecurity"]
};

/** The privileged directory roles checked, by role template id. */
export const PRIVILEGED: Record<string, string> = {
  "62e90394-69f5-4237-9190-012177145e10": "Global Administrator",
  "e8611ab8-c189-46e8-94e1-60213ab1f814": "Privileged Role Administrator",
  "7be44c8a-adaf-4e2a-84d6-ab2649e08a13": "Privileged Authentication Administrator",
  "11648597-926c-4cf3-9c36-bcebb0ba8dcc": "Power Platform Administrator",
  "44367163-eba1-44c3-98af-f5787879f96a": "Dynamics 365 Administrator",
  "29232cdf-9323-42fd-ade2-1d097af3e4de": "Exchange Administrator",
  "f28a1f50-f6e7-4571-818b-6a12f2af6b6c": "SharePoint Administrator",
  "fe930be7-5e62-47db-91af-98c3a49a38b1": "User Administrator",
  "194ae4cb-b126-40b2-bd5b-6091b380977d": "Security Administrator",
  "9b895d92-2cd3-44c7-9d02-a6ac2d5ea5c3": "Application Administrator",
  "158c047a-c907-4556-b7ef-446551a6b5f7": "Cloud Application Administrator",
  "b1be1c3e-b65d-4f19-8427-f6fa0d97feb9": "Conditional Access Administrator",
  "3a2c62db-5318-420d-8d74-23affee5d9d5": "Intune Administrator"
};

/** A Conditional Access policy, as much as the check needs. */
export interface CaPolicy {
  displayName?: string; state?: string;
  conditions?: { users?: { includeUsers?: string[]; excludeUsers?: string[]; includeRoles?: string[]; excludeRoles?: string[]; includeGroups?: string[]; excludeGroups?: string[] }; applications?: { includeApplications?: string[] } };
  grantControls?: { builtInControls?: string[]; authenticationStrength?: unknown } | null;
}

/** Which enabled policies require MFA of this account, and whether any covers every app. Pure. */
export function caCoverage(user: { id: string; roles: string[]; groups: string[] }, policies: CaPolicy[]): { policies: string[]; allApps: boolean } {
  const has = (list: string[] | undefined, ids: string[]) => (list ?? []).some((x) => ids.includes(x.toLowerCase()));
  const id = user.id.toLowerCase(), roles = user.roles.map((r) => r.toLowerCase()), groups = user.groups.map((g) => g.toLowerCase());
  const hits = policies.filter((p) => {
    if (p.state !== "enabled") return false;
    const g = p.grantControls;
    if (!g || !((g.builtInControls ?? []).includes("mfa") || g.authenticationStrength)) return false;
    const u = p.conditions?.users ?? {};
    const inScope = (u.includeUsers ?? []).some((x) => x === "All" || x.toLowerCase() === id) || has(u.includeRoles, roles) || has(u.includeGroups, groups);
    const out = (u.excludeUsers ?? []).some((x) => x.toLowerCase() === id) || has(u.excludeRoles, roles) || has(u.excludeGroups, groups);
    return inScope && !out;
  });
  return { policies: hits.map((p) => p.displayName ?? "Policy"), allApps: hits.some((p) => (p.conditions?.applications?.includeApplications ?? []).includes("All")) };
}

/** One account checked. */
export interface Account { id: string; name: string; upn: string; enabled: boolean; why: string[]; flows: number; mfaRegistered: boolean | null; methods: string[]; ca: string[]; caAllApps: boolean; looksLikeService: boolean; level: "good" | "amber" | "red"; advice: string }

/** The rating and advice for an account. Pure. */
export function rate(a: Pick<Account, "mfaRegistered" | "ca" | "caAllApps" | "enabled">): { level: Account["level"]; advice: string } {
  if (!a.enabled) return { level: "good", advice: "Disabled." };
  if (a.mfaRegistered === null) return { level: "amber", advice: a.ca.length ? "MFA registration couldn't be read for this account. Check it in Entra ID." : "MFA registration couldn't be read for this account, and no Conditional Access policy requires MFA. Check it in Entra ID." };
  const mfa = a.mfaRegistered === true, ca = a.ca.length > 0;
  if (mfa && ca && a.caAllApps) return { level: "good", advice: "" };
  if (!mfa && !ca) return { level: "red", advice: "No MFA registered and no Conditional Access requiring it. Register MFA and add the account to a policy that requires it." };
  if (!ca) return { level: "amber", advice: "MFA is registered but nothing requires it. Add a Conditional Access policy that requires MFA for this account." };
  if (!mfa) return { level: "amber", advice: "Conditional Access requires MFA but none is registered, so sign-in will ask to register. Register a method now." };
  return { level: "amber", advice: "Conditional Access requires MFA for some apps only. Cover all cloud apps." };
}

/** The most MFA registration rows read; past it, an account not read shows as unknown. */
const MFA_CAP = 20000;

const SERVICE = /svc|service|integration|automation|flow|system|sync|noreply|api/i;

/** The owners of cloud flows and connection references in one environment, by Entra object id with the number of flows. Reads only. */
async function owners(dv: Reader): Promise<Map<string, { name: string; upn: string; flows: number }>> {
  const [flows, refs] = await Promise.all([
    dv.all<{ _ownerid_value?: string }>("workflows?$select=_ownerid_value&$filter=category eq 5 and type eq 1", 5000).catch(() => []),
    dv.all<{ _ownerid_value?: string }>("connectionreferences?$select=_ownerid_value", 2000).catch(() => [])
  ]);
  const count = new Map<string, number>();
  for (const f of flows) if (f._ownerid_value) count.set(f._ownerid_value, (count.get(f._ownerid_value) ?? 0) + 1);
  for (const r of refs) if (r._ownerid_value && !count.has(r._ownerid_value)) count.set(r._ownerid_value, 0);
  const out = new Map<string, { name: string; upn: string; flows: number }>();
  const ids = [...count.keys()].slice(0, 200);
  for (let i = 0; i < ids.length; i += 40) {
    const list = ids.slice(i, i + 40).map((x) => `'${x}'`).join(",");
    const users = await dv.all<{ systemuserid: string; fullname?: string; domainname?: string; azureactivedirectoryobjectid?: string }>(`systemusers?$select=systemuserid,fullname,domainname,azureactivedirectoryobjectid&$filter=Microsoft.Dynamics.CRM.In(PropertyName='systemuserid',PropertyValues=[${list}])`, 100).catch(() => []);
    for (const u of users) if (u.azureactivedirectoryobjectid) out.set(u.azureactivedirectoryobjectid.toLowerCase(), { name: u.fullname ?? "", upn: u.domainname ?? "", flows: count.get(u.systemuserid) ?? 0 });
  }
  return out;
}

/** The whole report. Reads only. */
export async function readSecurity(hub: ConnectorHub, envs: Environment[]) {
  const graph = graphReader(hub.use(GRAPH));
  const notes: string[] = [];
  type Member = { id: string; displayName?: string; userPrincipalName?: string; accountEnabled?: boolean; "@odata.type"?: string };
  const [roles, policies, regs, org] = await Promise.all([
    // Members are read per role and paged: $expand=members stops at 20.
    graph.all<{ id: string; roleTemplateId?: string }>("directoryRoles?$select=id,roleTemplateId", 200).then((list) => Promise.all(list
      .filter((r) => PRIVILEGED[(r.roleTemplateId ?? "").toLowerCase()] && /^[0-9a-f-]{36}$/i.test(r.id))
      .map(async (r) => ({ ...r, members: await graph.all<Member>(`directoryRoles/${r.id}/members?$select=id,displayName,userPrincipalName,accountEnabled`, 5000) })))),
    graph.all<CaPolicy>("identity/conditionalAccess/policies", 500).catch((e: Error) => { notes.push(`Conditional Access policies couldn't be read (needs Policy.Read.All): ${e.message.slice(0, 120)}`); return null; }),
    graph.all<{ id: string; isMfaRegistered?: boolean; methodsRegistered?: string[] }>("reports/authenticationMethods/userRegistrationDetails?$select=id,isMfaRegistered,methodsRegistered", MFA_CAP).catch((e: Error) => { notes.push(`MFA registration couldn't be read (needs AuditLog.Read.All and Entra ID P1): ${e.message.slice(0, 120)}`); return null; }),
    graph.get<{ value?: { id: string }[] }>("organization?$select=id").then((r) => r.value?.[0]?.id ?? "").catch(() => "")
  ]);
  const people = new Map<string, { name: string; upn: string; enabled: boolean; roles: string[]; why: string[]; flows: number }>();
  for (const r of roles) {
    const t = (r.roleTemplateId ?? "").toLowerCase();
    const name = PRIVILEGED[t];
    if (!name) continue;
    for (const m of r.members ?? []) {
      if (m["@odata.type"] && !/user$/i.test(m["@odata.type"])) continue;
      const p = people.get(m.id.toLowerCase()) ?? { name: m.displayName ?? "", upn: m.userPrincipalName ?? "", enabled: m.accountEnabled !== false, roles: [], why: [], flows: 0 };
      p.roles.push(t); p.why.push(name);
      people.set(m.id.toLowerCase(), p);
    }
  }
  const dvs = envs.filter((e) => e.kind === "dataverse");
  const owned = await Promise.all(dvs.map((e) => owners(dataverseReader(e.address, hub.use(DATAVERSE))).catch(() => new Map<string, { name: string; upn: string; flows: number }>())));
  for (const map of owned) for (const [id, o] of map) {
    const p = people.get(id) ?? { name: o.name, upn: o.upn, enabled: true, roles: [], why: [], flows: 0 };
    p.flows += o.flows;
    if (!p.why.includes("Owns flows or connections")) p.why.push("Owns flows or connections");
    people.set(id, p);
  }
  const reg = new Map((regs ?? []).map((r) => [r.id.toLowerCase(), r]));
  const regsCapped = (regs?.length ?? 0) >= MFA_CAP;
  if (regsCapped) notes.push(`MFA registration was read for the first ${MFA_CAP.toLocaleString("en-GB")} accounts; accounts past that show as unknown.`);
  if (people.size > 300) notes.push(`Only the first 300 of ${people.size} admins and flow owners are checked.`);
  const ids = [...people.keys()].slice(0, 300);
  const groups = new Map<string, string[] | null>();
  if (policies?.some((p) => p.conditions?.users?.includeGroups?.length || p.conditions?.users?.excludeGroups?.length)) {
    // Every account checked needs its groups, or a policy that excludes a group would look like it covers them.
    for (let i = 0; i < ids.length; i += 10) {
      await Promise.all(ids.slice(i, i + 10).map(async (id) => groups.set(id, await graph.all<{ id: string }>(`users/${id}/transitiveMemberOf/microsoft.graph.group?$select=id`, 2000).then((g) => g.map((x) => x.id)).catch(() => null))));
    }
  }
  const accounts: Account[] = ids.map((id) => {
    const p = people.get(id)!;
    const r = reg.get(id);
    const memberOf = groups.get(id);
    // Groups that couldn't be read leave coverage unknown, so nothing is claimed for that account.
    const cov = policies && memberOf !== null ? caCoverage({ id, roles: p.roles, groups: memberOf ?? [] }, policies) : { policies: [], allApps: false };
    let mfaRegistered: boolean | null = null;
    if (regs && r) mfaRegistered = r.isMfaRegistered ?? false;
    else if (regs && !regsCapped) mfaRegistered = false;
    const base = { id, name: p.name, upn: p.upn, enabled: p.enabled, why: p.why, flows: p.flows, mfaRegistered, methods: r?.methodsRegistered ?? [], ca: cov.policies, caAllApps: cov.allApps, looksLikeService: SERVICE.test(`${p.name} ${p.upn}`) };
    return { ...base, ...rate(base) };
  }).sort((a, b) => ["red", "amber", "good"].indexOf(a.level) - ["red", "amber", "good"].indexOf(b.level) || b.why.length - a.why.length || a.name.localeCompare(b.name));
  let isolation: { on: boolean | null; allowed: number; detail: string } = { on: null, allowed: 0, detail: "" };
  if (org) {
    const governance = createReader(POWER_AUTOMATE, { ...hub.use(POWER_AUTOMATE), base: "https://api.bap.microsoft.com/providers/PowerPlatform.Governance/v1/" });
    isolation = await governance.get<{ properties?: { isDisabled?: boolean; allowedTenants?: unknown[] } }>(`tenants/${encodeURIComponent(org)}/tenantIsolationPolicy?api-version=2020-06-01`)
      .then((x) => ({ on: x.properties ? !x.properties.isDisabled : false, allowed: x.properties?.allowedTenants?.length ?? 0, detail: "" }))
      .catch((e: Error) => ({ on: null, allowed: 0, detail: e.message.slice(0, 160) }));
  }
  notes.push("Power Platform tenant settings (who can create environments and trials, Copilot settings) are read by a POST call that isn't an agreed exception to the read-only rule, so they aren't shown yet.");
  return { accounts, policiesRead: policies !== null, mfaRead: regs !== null, isolation, notes };
}

/** The module's route handlers. */
export const ADMINSECURITY_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/adminsecurity/report": async (c) => {
    if (!c.ctx.clientId) throw new HttpError(400, "Choose a client.");
    const r = await readSecurity(await c.systems(), await c.directory.environments(c.ctx.clientId));
    if (c.query.get("format") === "xlsx") {
      const yes = (b: boolean | null) => (b === null ? "Unknown" : b ? "Yes" : "No");
      const file = tablesWorkbook("Tenant security", [
        { sheet: "Accounts", title: "Admins and flow owners", columns: ["Name", "User name", "Why it matters", "Flows owned", "MFA registered", "Methods", "Conditional Access requiring MFA", "All apps", "Looks like a service account", "Rating", "Advice"], rows: r.accounts.map((a) => [a.name, a.upn, a.why.join("; "), a.flows, yes(a.mfaRegistered), a.methods.join(", "), a.ca.join("; "), yes(a.caAllApps), yes(a.looksLikeService), a.level, a.advice]) },
        { sheet: "Notes", title: "Notes", columns: ["Note"], rows: [[`Tenant isolation: ${r.isolation.on === null ? "couldn't be read" : r.isolation.on ? `on, ${r.isolation.allowed} allowed tenants` : "off"}`], ...r.notes.map((n) => [n])] }
      ]);
      return { file, type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", name: "tenant-security.xlsx" };
    }
    return r;
  }
};
