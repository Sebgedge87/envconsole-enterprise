import type { Reader } from "../../../platform/connect/contract.js";
import { msPrefix } from "./configuration.js";
import { customerProcesses } from "./deprecated.js";
import { list, result, source, unavailable, type RootRole, type RunContext } from "./source.js";

interface Grant { PrivilegeId: string; PrivilegeName?: string; Depth: string | number }
const adminLike = "security.admin-like-custom-roles";
const highRisk = "security.high-risk-privileges";
const risky = new Set(["prvActOnBehalfOfAnotherUser", "prvBulkDelete", "prvAssignRole", "prvWriteRole",
  "prvCreateEntity", "prvCreateAttribute", "prvPublishCustomizations"]);
const global = (g: Grant) => g.Depth === 3 || g.Depth === "Global" || g.Depth === "Organization";

export async function rootRoles(reader: Reader, context: RunContext) {
  return context.rootRoles ??= await list<RootRole>(reader, "roles?$select=roleid,_roletemplateid_value&$filter=_parentroleid_value eq null");
}

async function grants(reader: Reader, role: RootRole) {
  if (!/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(role.roleid)) throw new Error("Invalid role identifier");
  const { RolePrivileges } = await reader.get<{ RolePrivileges: Grant[] }>(`RetrieveRolePrivilegesRole(RoleId=${role.roleid})`);
  if (!Array.isArray(RolePrivileges) || RolePrivileges.some(g => !g.PrivilegeId ||
    ![0,1,2,3,"Basic","Local","Deep","Global","Organization"].includes(g.Depth))) throw new Error("Incomplete privileges");
  return RolePrivileges;
}

const privileges = source([adminLike, highRisk], "security roles and role privileges", async (reader, selected, context) => {
  const roots = await rootRoles(reader, context);
  const custom = roots.filter(r => !r._roletemplateid_value);
  const admin = roots.find(r => r._roletemplateid_value?.toLowerCase() === "627090ff-40a3-4053-8790-584edc5be201");
  const missing = unavailable("The System Administrator baseline could not be read. Check role access.");
  if (custom.length > 60) {
    const limit = unavailable("More than 60 custom roles were found. A partial review cannot establish the rating.");
    return [limit, limit];
  }
  const roles: Grant[][] = [];
  for (let i = 0; i < custom.length; i += 4) {
    if (context.stopped()) throw new Error("Stopped");
    const batch = await Promise.allSettled(custom.slice(i, i + 4).map(r => grants(reader, r)));
    for (const value of batch) {
      if (value.status === "rejected") throw value.reason;
      roles.push(value.value);
    }
  }
  let comparison = missing;
  if (selected.has(adminLike) && !context.stopped()) {
    const count = admin && custom.length ? await grants(reader, admin).then(rows => rows.length, () => 0) : 0;
    if (count || !custom.length) {
      const matches = roles.filter(p => p.length >= count * 0.8 && p.filter(global).length >= p.length * 0.5).length;
      comparison = result(`${matches} of ${roles.length} custom roles have at least 80% of the administrator privilege count and at least half at organisation level.`,
        "Rebuild these roles from a minimal base with only the access each job requires.", false, matches > 0);
    }
  }
  const unknown = unavailable("Some privilege names could not be resolved. Check access to the privilege catalogue.");
  if (!selected.has(highRisk) || context.stopped()) return [comparison, unknown];
  const names = new Map<string, string>();
  if (roles.some(row => row.some(p => !p.PrivilegeName))) {
    const catalogue = await list<{privilegeid:string; name:string}>(reader, "privileges?$select=privilegeid,name").catch(() => []);
    for (const p of catalogue) names.set(p.privilegeid.toLowerCase(), p.name);
  }
  let flagged = 0, impersonation = 0;
  for (const role of roles) {
    let hit = false;
    for (const grant of role) {
      const name = grant.PrivilegeName || names.get(grant.PrivilegeId.toLowerCase());
      if (!name) return [comparison, unknown];
      if (name === "prvActOnBehalfOfAnotherUser") impersonation++;
      if (risky.has(name) || (global(grant) && /^prvDelete(Account|Contact|Lead|Opportunity|Incident)$/.test(name))) hit = true;
    }
    if (hit) flagged++;
  }
  return [comparison, result(`${flagged} of ${roles.length} custom roles grant high-risk privileges. Impersonation grants: ${impersonation}.`,
    "Review impersonation, role management, customisation and deletion rights against each job.", flagged > 0, impersonation > 0)];
});

const microsoft = (name: string) => msPrefix.test(name) || /^(Microsoft|Mscrm)\./i.test(name);
const info = (detail: string) => ({ rating: "info" as const, detail });

interface Endpoint { solutionid?: string; name: string; authtype?: number; url?: string | null; namespaceaddress?: string | null }
const endpoints = source(["integrations.service-endpoints-and-webhooks"], "service endpoints and solution publishers", async reader => {
  const rows = await customerProcesses<Endpoint>(reader, "serviceendpoints?$select=name,authtype,url,namespaceaddress,solutionid");
  const ours = rows.filter(r => !microsoft(r.name));
  const retired = ours.filter(r => r.authtype === 1).length;
  const plain = ours.filter(r => /^http:\/\//i.test((r.url || r.namespaceaddress || "").trim())).length;
  const keys = ours.filter(r => r.authtype === 6).length;
  const detail = `${ours.length} custom endpoints. Retired ACS authentication: ${retired}. Unencrypted addresses: ${plain}. Keys in addresses: ${keys}.`;
  return [retired || plain || keys ? result(detail, "Replace ACS, use encrypted transport and keep keys out of addresses.", keys > 0, retired + plain > 0) : info(detail)];
});

interface Api { solutionid?: string; uniquename: string; executeprivilegename?: string | null; isprivate?: boolean }
const apis = source(["security.custom-apis-anyone-can-call"], "custom APIs and solution publishers", async reader => {
  const rows = await customerProcesses<Api>(reader, "customapis?$select=uniquename,executeprivilegename,isprivate,solutionid");
  const ours = rows.filter(r => !microsoft(r.uniquename));
  if (!ours.length) return [info("No custom APIs found.")];
  const open = ours.filter(r => !r.isprivate && !r.executeprivilegename?.trim()).length;
  return [result(`${open} of ${ours.length} custom APIs are public with no execute privilege specified.`,
    "Set Execute Privilege Name for the intended roles and confirm authorisation in the implementation.", open > 0)];
});

interface Settings { orgdborgsettings?: string; enabletdsendpoint?: boolean; blockedattachments?: string; inactivitytimeoutenabled?: boolean }
const settings = source(["security.security-settings"], "organisation security settings", async (reader, _, context) => {
  const [org] = await list<Settings>(reader, "organizations");
  if (!org) return [unavailable("No organisation settings were returned.")];
  const value = /<EnableTDSEndpoint>\s*(true|false)/i.exec(org.orgdborgsettings ?? "")?.[1];
  const tds = org.enabletdsendpoint ?? (value === undefined ? undefined : value.toLowerCase() === "true");
  const blocked = new Set(org.blockedattachments?.toLowerCase().split(/[;,\s]+/).map(s => s.replace(/^\./, "")).filter(Boolean));
  const issues: string[] = [];
  if (context.production && org.inactivitytimeoutenabled === false) issues.push("inactivity timeout off");
  if (org.blockedattachments != null && ["exe","js","vbs","ps1","bat","cmd","hta","msi","scr","jar","dll"].some(ext => !blocked.has(ext)))
    issues.push("incomplete attachment blocking");
  if (tds) issues.push("SQL endpoint enabled");
  if (issues.length) return [result("Review " + issues.join(", ") + ".", "Check privacy and security settings, block executable attachments and disable unused SQL access.", true)];
  if (tds == null || org.blockedattachments == null || (context.production && org.inactivitytimeoutenabled == null))
    return [unavailable("Some security settings could not be read. Review the SQL endpoint, blocked attachments and inactivity timeout.")];
  return [result("No issues found with the security settings checked.", "", false)];
});

export const governanceSources = [privileges, endpoints, apis, settings];
