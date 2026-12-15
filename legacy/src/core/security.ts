import type { DataverseClient } from "./dataverse.js";
import { assertGuid, odataValue } from "./dataverse.js";

/**
 * Security: users and their roles, security roles and their privileges, teams (including Entra group
 * teams) with their roles and members. Reads only. The Security page uses this.
 */

export interface UserRoles {
  login: string;
  name: string;
  businessUnit?: string;
  /** Role names assigned directly to the user (roles through teams are listed separately). */
  roles: string[];
  teamRoles: string[];
  /** The teams the user is in that give roles, and which roles each gives. */
  teams?: { name: string; group: boolean; roles: string[] }[];
}

interface RawUser {
  systemuserid: string;
  fullname: string;
  domainname: string;
  "_businessunitid_value@OData.Community.Display.V1.FormattedValue"?: string;
  systemuserroles_association?: { name: string }[];
  teammembership_association?: { name: string; teamtype?: number; teamroles_association?: { name: string }[] }[];
}

/** Enabled interactive users with their roles (direct and through teams). Users are matched across environments by login. */
export async function listUserRoles(client: DataverseClient): Promise<UserRoles[]> {
  const rows = await client.getAll<RawUser>(
    "systemusers?$select=systemuserid,fullname,domainname,_businessunitid_value" +
      "&$expand=systemuserroles_association($select=name),teammembership_association($select=name,teamtype;$expand=teamroles_association($select=name))" +
      "&$filter=isdisabled eq false and accessmode eq 0&$orderby=fullname"
  ).catch(async () =>
    // Some environments refuse the nested expand; fall back to direct roles only.
    client.getAll<RawUser>("systemusers?$select=systemuserid,fullname,domainname,_businessunitid_value&$expand=systemuserroles_association($select=name)&$filter=isdisabled eq false and accessmode eq 0&$orderby=fullname")
  );
  return rows
    .filter((u) => u.domainname)
    .map((u) => ({
      login: u.domainname.toLowerCase(),
      name: u.fullname,
      businessUnit: u["_businessunitid_value@OData.Community.Display.V1.FormattedValue"],
      roles: [...new Set((u.systemuserroles_association ?? []).map((r) => r.name))].sort((a, b) => a.localeCompare(b)),
      teamRoles: [...new Set((u.teammembership_association ?? []).flatMap((t) => (t.teamroles_association ?? []).map((r) => r.name)))].sort((a, b) => a.localeCompare(b)),
      teams: (u.teammembership_association ?? [])
        .filter((t) => t.teamroles_association?.length)
        .map((t) => ({ name: t.name, group: t.teamtype === 2 || t.teamtype === 3, roles: (t.teamroles_association ?? []).map((r) => r.name).sort((a, b) => a.localeCompare(b)) }))
    }));
}

export interface RoleInfo {
  id: string;
  name: string;
  managed: boolean;
  /** Number of users holding it directly. */
  users: number;
  /** Number of teams (including Entra group teams) that give it. */
  teams?: number;
}

/** Roles in the root business unit (each role is copied into every business unit; the root copy is the definition). */
export async function listRoles(client: DataverseClient): Promise<RoleInfo[]> {
  type Raw = { roleid: string; name: string; ismanaged: boolean; systemuserroles_association?: { systemuserid: string }[]; teamroles_association?: { teamid: string }[] };
  const base = "roles?$select=roleid,name,ismanaged&$filter=_parentroleid_value eq null&$orderby=name&$expand=systemuserroles_association($select=systemuserid)";
  const rows = await client.getAll<Raw>(`${base},teamroles_association($select=teamid)`).catch(() => client.getAll<Raw>(base));
  // Roles given to teams are held by the business unit's copy of the role, so count teams by role name across copies.
  const teamCounts = new Map<string, number>();
  const copies = await client
    .getAll<{ name: string; teamroles_association?: { teamid: string }[] }>("roles?$select=name&$filter=_parentroleid_value ne null&$expand=teamroles_association($select=teamid)")
    .catch(() => []);
  for (const r of [...rows, ...copies]) teamCounts.set(r.name, (teamCounts.get(r.name) ?? 0) + (r.teamroles_association?.length ?? 0));
  return rows.map((r) => ({ id: r.roleid, name: r.name, managed: r.ismanaged, users: (r.systemuserroles_association ?? []).length, teams: teamCounts.get(r.name) ?? 0 }));
}

export interface PrivilegeEntry {
  name: string;
  depth: string;
}

const DEPTH: Record<string, string> = { Basic: "User", Local: "Business unit", Deep: "Parent: child BUs", Global: "Organization", "0": "User", "1": "Business unit", "2": "Parent: child BUs", "3": "Organization" };

/** The privileges a role grants, with their access level. */
export async function rolePrivileges(client: DataverseClient, roleId: string): Promise<PrivilegeEntry[]> {
  assertGuid(roleId);
  const r = await client.get<{ RolePrivileges: { PrivilegeName?: string; PrivilegeId: string; Depth: string | number }[] }>(`RetrieveRolePrivilegesRole(RoleId=${roleId})`);
  let names = new Map<string, string>();
  if (r.RolePrivileges.some((p) => !p.PrivilegeName)) {
    const all = await client.getAll<{ privilegeid: string; name: string }>("privileges?$select=privilegeid,name");
    names = new Map(all.map((p) => [p.privilegeid.toLowerCase(), p.name]));
  }
  return r.RolePrivileges.map((p) => ({ name: p.PrivilegeName ?? names.get(p.PrivilegeId.toLowerCase()) ?? p.PrivilegeId, depth: DEPTH[String(p.Depth)] ?? String(p.Depth) })).sort((a, b) => a.name.localeCompare(b.name));
}

export type TeamKind = "Entra security group" | "Entra Microsoft 365 group" | "Owner team" | "Access team";

export interface TeamInfo {
  name: string;
  kind: TeamKind;
  /** The linked Entra group's object ID, for group teams. */
  groupId?: string;
  /** Which group members the team covers (members, owners, guests…), for group teams. */
  membership?: string;
  businessUnit?: string;
  /** The business unit's own default team. */
  isDefault: boolean;
  roles: string[];
  /** People in the team. For group teams, only people who have opened the environment since joining the group are listed. */
  members: number;
}

const KINDS: Record<number, TeamKind> = { 0: "Owner team", 1: "Access team", 2: "Entra security group", 3: "Entra Microsoft 365 group" };

/** Teams with the roles they give, including teams linked to Entra groups. Access teams are left out: they can't hold roles. */
export async function listTeams(client: DataverseClient): Promise<TeamInfo[]> {
  type Raw = {
    name: string; teamtype: number; azureactivedirectoryobjectid?: string; isdefault?: boolean;
    "membershiptype@OData.Community.Display.V1.FormattedValue"?: string;
    "_businessunitid_value@OData.Community.Display.V1.FormattedValue"?: string;
    teamroles_association?: { name: string }[]; teammembership_association?: { systemuserid: string }[];
  };
  const sel = "teams?$select=name,teamtype,azureactivedirectoryobjectid,membershiptype,isdefault,_businessunitid_value&$filter=teamtype ne 1&$orderby=name&$expand=teamroles_association($select=name)";
  const rows = await client.getAll<Raw>(`${sel},teammembership_association($select=systemuserid)`).catch(() => client.getAll<Raw>(sel));
  return rows.map((t) => ({
    name: t.name,
    kind: KINDS[t.teamtype] ?? "Owner team",
    groupId: t.azureactivedirectoryobjectid || undefined,
    membership: t.teamtype === 2 || t.teamtype === 3 ? t["membershiptype@OData.Community.Display.V1.FormattedValue"] : undefined,
    businessUnit: t["_businessunitid_value@OData.Community.Display.V1.FormattedValue"],
    isDefault: !!t.isdefault,
    roles: [...new Set((t.teamroles_association ?? []).map((r) => r.name))].sort((a, b) => a.localeCompare(b)),
    members: (t.teammembership_association ?? []).length
  }));
}

export interface TeamMember {
  name: string;
  login: string;
  /** Disabled in Dataverse (left, or licence removed). */
  disabled: boolean;
  /** An application user (an integration), not a person. */
  app: boolean;
}

export interface TeamDetail {
  name: string;
  kind: TeamKind;
  groupId?: string;
  membership?: string;
  businessUnit?: string;
  isDefault: boolean;
  roles: string[];
  members: TeamMember[];
}

/**
 * One team in this environment: the roles it gives and everyone in it. A name can be used by a team in
 * more than one business unit, so this is a list. For group teams, members are only the people who have
 * opened the environment since joining the group (see groupMembers for the whole group).
 */
export async function teamDetail(client: DataverseClient, name: string): Promise<TeamDetail[]> {
  if (!name.trim() || name.length > 160) throw new Error("Not a team name");
  type Raw = {
    name: string; teamtype: number; azureactivedirectoryobjectid?: string; isdefault?: boolean;
    "membershiptype@OData.Community.Display.V1.FormattedValue"?: string;
    "_businessunitid_value@OData.Community.Display.V1.FormattedValue"?: string;
    teamroles_association?: { name: string }[];
    teammembership_association?: { fullname?: string; domainname?: string; isdisabled?: boolean; applicationid?: string | null }[];
  };
  const rows = await client.getAll<Raw>(
    `teams?$select=name,teamtype,azureactivedirectoryobjectid,membershiptype,isdefault,_businessunitid_value&$filter=name eq ${odataValue(name)}` +
      "&$expand=teamroles_association($select=name),teammembership_association($select=fullname,domainname,isdisabled,applicationid)"
  );
  return rows.map((t) => ({
    name: t.name,
    kind: KINDS[t.teamtype] ?? "Owner team",
    groupId: t.azureactivedirectoryobjectid || undefined,
    membership: t.teamtype === 2 || t.teamtype === 3 ? t["membershiptype@OData.Community.Display.V1.FormattedValue"] : undefined,
    businessUnit: t["_businessunitid_value@OData.Community.Display.V1.FormattedValue"],
    isDefault: !!t.isdefault,
    roles: [...new Set((t.teamroles_association ?? []).map((r) => r.name))].sort((a, b) => a.localeCompare(b)),
    members: (t.teammembership_association ?? [])
      .map((m) => ({ name: m.fullname ?? "", login: (m.domainname ?? "").toLowerCase(), disabled: !!m.isdisabled, app: !!m.applicationid }))
      .sort((a, b) => a.name.localeCompare(b.name))
  }));
}
