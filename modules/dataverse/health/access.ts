import { list, result, source, unavailable } from "./source.js";

type Role = { _roletemplateid_value?: string };
const admin = (r: Role) => r._roletemplateid_value?.toLowerCase() === "627090ff-40a3-4053-8790-584edc5be201";
type User = { accessmode?: number; applicationid?: string; systemuserroles_association: Role[] };
type Team = { teamtype: number; teamroles_association: Role[] };

const people = source([
  "security.system-admins", "security.application-users-with-system-administrator", "security.role-assignment-hygiene"
], "enabled users and their roles", async (reader) => {
  const users = await list<User>(reader,
    "systemusers?$select=applicationid,accessmode&$expand=systemuserroles_association($select=_roletemplateid_value)&$filter=isdisabled eq false");
  if (users.some((u) => !Array.isArray(u.systemuserroles_association))) throw new Error("Missing roles");
  const enabled = users.filter((u) => !u.applicationid && (u.accessmode ?? 0) === 0);
  const admins = enabled.filter((u) => u.systemuserroles_association.some(admin)).length;
  const apps = users.filter((u) => u.applicationid && u.systemuserroles_association.some(admin)).length;
  const many = enabled.filter((u) => u.systemuserroles_association.length >= 5).length;
  const none = enabled.filter((u) => !u.systemuserroles_association.length).length;
  return [
    result(`${admins} of ${enabled.length} enabled people have System Administrator.`,
      "Keep administrator access to a small named group.", admins > 3, admins > 10 || (admins > 3 && admins / enabled.length > 0.05)),
    result(`${apps} application accounts have System Administrator.`, "Give integrations only the permissions they need.", apps > 0),
    result(`${many} people have at least five direct roles. ${none} have none and may inherit roles through teams.`,
      "Review overlapping roles and use team assignments where appropriate.", many > 0)
  ];
});

const teams = source(["security.teams-that-grant-system-administrator"], "teams and their roles", async (reader) => {
  const all = await list<Team>(reader, "teams?$select=teamtype&$expand=teamroles_association($select=_roletemplateid_value)");
  const teams = all.filter((t) => t.teamroles_association.some(admin));
  const groups = teams.filter((t) => t.teamtype === 2 || t.teamtype === 3).length;
  return [result(`${teams.length} teams grant administrator access, including ${groups} Entra groups.`,
    "Review membership and restrict administrator access to named people.", teams.length > 0, groups > 0)];
});

const disabled = source(["security.disabled-users-who-still-have-a-licence"], "Dataverse users", async (reader) => {
  const users = await list(reader, "systemusers?$select=systemuserid&$filter=isdisabled eq true and islicensed eq true and accessmode eq 0");
  return [result(`${users.length} disabled accounts still have a licence.`, "Review their assignments in Microsoft 365.", users.length > 0)];
});

const sendAs = source(["security.send-email-on-behalf-of-others"], "user settings and users", async (reader) => {
  const settings = await list<{ systemuserid: string }>(reader, "usersettingscollection?$select=systemuserid&$filter=issendasallowed eq true");
  const ids = new Set(settings.map((s) => s.systemuserid.toLowerCase()));
  const users = ids.size ? await list<{ systemuserid: string }>(reader,
    "systemusers?$select=systemuserid&$filter=isdisabled eq false and applicationid eq null") : [];
  const count = users.filter((u) => ids.has(u.systemuserid.toLowerCase())).length;
  return [result(`${count} people allow others to send email on their behalf.`, "Review whether each delegation is still needed.", count > 0)];
});

const counts = source(["processes.system-job-history-size", "security.record-sharing"], "record counts", async (reader) => {
  const response = await reader.get<{ EntityRecordCountCollection: { Keys: string[]; Values: number[] } }>(
    "RetrieveTotalRecordCount(EntityNames=@p)?@p=['asyncoperation','principalobjectaccess']");
  const { Keys, Values } = response.EntityRecordCountCollection;
  function count(key: string, label: string, amber: number, red: number, advice: string) {
    const n = Values[Keys.indexOf(key)];
    if (n == null || !Number.isSafeInteger(n) || n < 0) return unavailable("The record count was unavailable. Check table read access.");
    return result(n.toLocaleString("en-GB") + " " + label + ".", advice, n >= amber, n >= red);
  }
  return [count("asyncoperation", "system jobs", 250000, 1000000, "Review retention of completed system jobs."),
    count("principalobjectaccess", "sharing records", 1000000, 5000000, "Review widespread sharing and consider team access.")];
});

export const accessSources = [people, teams, disabled, sendAs, counts];
