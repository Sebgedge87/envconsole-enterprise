import { appendAction, type ActionEntry } from "./actionLog.js";
import { requireAccess } from "./access.js";
import { assertGuid, odataString, type DataverseClient } from "./dataverse.js";
import { whoAmI } from "./environments.js";
import { newestFirstId, type Store } from "./store.js";

/**
 * Role assignments: add security roles to, or remove them from, a team (owner team or Entra group team)
 * or a person, in one environment. The Security roles page plans the same change for several
 * environments at once (planAssign per environment) and applies each environment separately, so
 * approvals for managed environments still apply.
 *
 * Roles are copied into every business unit, and a team or person can only hold the copy in their own
 * business unit, so each role is looked up there. Planning only reads; applying needs System
 * Administrator (Dataverse also refuses to give a role with privileges you don't hold) and a reason,
 * keeps a snapshot for undo, and logs each change.
 * Where it's used: /api/security/assign/* (server/routes/security.ts) and `pcx security assign`.
 */

export type AssignKind = "team" | "user";

/** What to change: who, and the role names to add and remove. */
export interface AssignRequest {
  kind: AssignKind;
  /** A team's name, or a person's sign-in name. */
  name: string;
  add: string[];
  remove: string[];
}

/** One team or person found in the environment, with what would change for them. */
export interface AssignTarget {
  id: string;
  kind: AssignKind;
  name: string;
  businessUnit: string;
  businessUnitId: string;
  /** Every user in the business unit is in this team. */
  isDefault?: boolean;
  /** An Entra group team: everyone in the group gets these roles. */
  group?: boolean;
  current: string[];
  add: { role: string; roleId?: string; status: "add" | "has" | "missing" }[];
  remove: { role: string; roleId?: string; status: "remove" | "absent" }[];
}

/** What a change would do in one environment. */
export interface AssignPlan {
  env: string;
  targets: AssignTarget[];
  problems: string[];
  warnings: string[];
}

type Row = Record<string, unknown>;
const FV = "@OData.Community.Display.V1.FormattedValue";
const GUID_TEXT = (v: unknown) => String(v ?? "").toLowerCase();
/** Names without blanks or repeats (case kept, compared without case). */
function cleanNames(list: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const n of list.map((x) => x.trim()).filter(Boolean)) {
    if (n.length > 200 || seen.has(n.toLowerCase())) continue;
    seen.add(n.toLowerCase());
    out.push(n);
  }
  return out;
}

/** The team(s) with this name (one per business unit), or the person with this sign-in name, with their roles. */
async function findTargets(client: DataverseClient, kind: AssignKind, name: string): Promise<Omit<AssignTarget, "add" | "remove">[]> {
  const roles = (r: Row, nav: string) => ((r[nav] ?? []) as Row[]).map((x) => ({ id: GUID_TEXT(x.roleid), name: String(x.name ?? "") }));
  if (kind === "team") {
    const rows = await client.getAll<Row>(`teams?$select=teamid,name,teamtype,isdefault,_businessunitid_value&$filter=name eq ${odataString(name)}&$expand=teamroles_association($select=roleid,name)`);
    return rows.map((t) => ({ id: GUID_TEXT(t.teamid), kind, name: String(t.name), businessUnit: String(t[`_businessunitid_value${FV}`] ?? ""), businessUnitId: GUID_TEXT(t._businessunitid_value), isDefault: t.isdefault === true, group: Number(t.teamtype) === 2 || Number(t.teamtype) === 3, current: roles(t, "teamroles_association").map((x) => x.name) }));
  }
  const rows = await client.getAll<Row>(`systemusers?$select=systemuserid,fullname,domainname,_businessunitid_value&$filter=domainname eq ${odataString(name)}&$expand=systemuserroles_association($select=roleid,name)`);
  return rows.map((u) => ({ id: GUID_TEXT(u.systemuserid), kind, name: String(u.fullname || u.domainname), businessUnit: String(u[`_businessunitid_value${FV}`] ?? ""), businessUnitId: GUID_TEXT(u._businessunitid_value), current: roles(u, "systemuserroles_association").map((x) => x.name) }));
}

/** The roles with these names in one business unit: name (lower case) → role ID. */
async function rolesInUnit(client: DataverseClient, businessUnitId: string, names: string[]): Promise<Map<string, string>> {
  if (!names.length) return new Map();
  assertGuid(businessUnitId);
  const filter = names.map((n) => `name eq ${odataString(n)}`).join(" or ");
  const rows = await client.getAll<Row>(`roles?$select=roleid,name&$filter=_businessunitid_value eq ${businessUnitId} and (${filter})`);
  return new Map(rows.map((r) => [String(r.name).toLowerCase(), GUID_TEXT(r.roleid)]));
}

/** The roles each target holds, by ID (the plan only has names). */
async function heldRoleIds(client: DataverseClient, t: Omit<AssignTarget, "add" | "remove">): Promise<Map<string, string>> {
  const path = t.kind === "team" ? `teams(${t.id})/teamroles_association?$select=roleid,name` : `systemusers(${t.id})/systemuserroles_association?$select=roleid,name`;
  assertGuid(t.id);
  const rows = await client.getAll<Row>(path);
  return new Map(rows.map((r) => [String(r.name).toLowerCase(), GUID_TEXT(r.roleid)]));
}

/** Warnings about who a change reaches, and whether a person would be left with no roles. */
function targetWarnings(t: AssignTarget): string[] {
  const out: string[] = [];
  const changes = t.add.some((a) => a.status === "add") || t.remove.some((r) => r.status === "remove");
  if (!changes) return out;
  if (t.isDefault) out.push(`${t.name} is the default team of ${t.businessUnit}: every user in that business unit gets this change.`);
  if (t.group) out.push(`${t.name} is an Entra group team: everyone in the group gets this change.`);
  const left = t.current.filter((r) => !t.remove.some((x) => x.status === "remove" && x.role.toLowerCase() === r.toLowerCase())).length + t.add.filter((a) => a.status === "add").length;
  if (t.kind === "user" && left === 0) out.push(`${t.name} would have no roles left here, so they couldn't use the environment (unless a team gives them one).`);
  return out;
}

/** The plan for one target: each role to add and remove, with its status. */
async function planTarget(client: DataverseClient, t: Omit<AssignTarget, "add" | "remove">, req: AssignRequest): Promise<AssignTarget> {
  const has = new Set(t.current.map((r) => r.toLowerCase()));
  const inUnit = await rolesInUnit(client, t.businessUnitId, req.add.filter((r) => !has.has(r.toLowerCase())));
  const held = req.remove.some((r) => has.has(r.toLowerCase())) ? await heldRoleIds(client, t) : new Map<string, string>();
  return {
    ...t,
    add: req.add.map((role) => {
      if (has.has(role.toLowerCase())) return { role, status: "has" as const };
      const roleId = inUnit.get(role.toLowerCase());
      return roleId ? { role, roleId, status: "add" as const } : { role, status: "missing" as const };
    }),
    remove: req.remove.map((role) => {
      const roleId = held.get(role.toLowerCase());
      return roleId ? { role, roleId, status: "remove" as const } : { role, status: "absent" as const };
    })
  };
}

/**
 * What adding and removing these roles would do for the team or person in this environment. Reads only.
 *
 * Called by: POST /api/security/assign/plan (once per environment) and `pcx security assign`.
 */
export async function planAssign(client: DataverseClient, request: AssignRequest): Promise<AssignPlan> {
  const req: AssignRequest = { ...request, name: request.name.trim(), add: cleanNames(request.add), remove: cleanNames(request.remove) };
  const plan: AssignPlan = { env: client.env.name, targets: [], problems: [], warnings: [] };
  if (!req.name || req.name.length > 320) throw new Error(req.kind === "team" ? "Give the team's name" : "Give the person's sign-in name");
  if (!req.add.length && !req.remove.length) throw new Error("Choose at least one role to add or remove");
  const found = await findTargets(client, req.kind, req.name);
  if (!found.length) {
    plan.problems.push(req.kind === "team" ? `There's no team called "${req.name}" here.` : `There's no user ${req.name} here.`);
    return plan;
  }
  for (const t of found) plan.targets.push(await planTarget(client, t, req));
  for (const t of plan.targets) {
    for (const a of t.add.filter((x) => x.status === "missing")) plan.problems.push(`There's no role "${a.role}" in ${t.businessUnit || "the business unit"} of ${t.name}.`);
    plan.warnings.push(...targetWarnings(t));
  }
  if (await removesOwnAdmin(client, req, plan.targets)) plan.problems.push("You can't remove System Administrator from yourself here: you'd lose access to make or undo changes.");
  return plan;
}

/** Whether the change removes System Administrator from the signed-in person (which would lock them out). */
async function removesOwnAdmin(client: DataverseClient, req: AssignRequest, targets: AssignTarget[]): Promise<boolean> {
  if (req.kind !== "user" || !req.remove.some((r) => r.toLowerCase() === "system administrator")) return false;
  const me = (await whoAmI(client).catch(() => undefined))?.userId?.toLowerCase();
  return !!me && targets.some((t) => t.id === me);
}

// ------------------------------------------------------------------ apply and undo

/** One role added or removed. */
export interface AssignChange {
  targetKind: AssignKind;
  targetId: string;
  target: string;
  op: "add" | "remove";
  role: string;
  roleId: string;
  ok: boolean;
  error?: string;
}

/** One applied change in one environment, kept for undo and the record. */
export interface AssignSnapshot {
  id: string;
  env: string;
  envUrl: string;
  at: string;
  actor?: string;
  reason: string;
  kind: AssignKind;
  name: string;
  changes: AssignChange[];
  undoneAt?: string;
}

/** Where an environment's role-assignment snapshots are kept in the store. */
export const assignCollection = (envUrl: string) => `roleassign|${new URL(envUrl).host}`;

/** The relationship that holds a team's or person's roles. */
const navOf = (kind: AssignKind) => (kind === "team" ? { set: "teams", nav: "teamroles_association" } : { set: "systemusers", nav: "systemuserroles_association" });

/** Gives a role to, or takes it from, a team or person. */
async function setRole(client: DataverseClient, c: Pick<AssignChange, "targetKind" | "targetId" | "roleId">, add: boolean): Promise<void> {
  assertGuid(c.targetId);
  assertGuid(c.roleId);
  const { set, nav } = navOf(c.targetKind);
  if (add) await client.request("POST", `${set}(${c.targetId})/${nav}/$ref`, { "@odata.id": client.url(`roles(${c.roleId})`) });
  else await client.request("DELETE", `${set}(${c.targetId})/${nav}(${c.roleId})/$ref`);
}

/** The changes a plan makes, in order (removals first, then additions). */
function changesOf(plan: AssignPlan): AssignChange[] {
  const out: AssignChange[] = [];
  for (const t of plan.targets) {
    for (const r of t.remove.filter((x) => x.status === "remove")) out.push({ targetKind: t.kind, targetId: t.id, target: t.name, op: "remove", role: r.role, roleId: r.roleId!, ok: false });
    for (const a of t.add.filter((x) => x.status === "add")) out.push({ targetKind: t.kind, targetId: t.id, target: t.name, op: "add", role: a.role, roleId: a.roleId!, ok: false });
  }
  return out;
}

/**
 * Adds and removes the roles in this environment: checks System Administrator and a reason, plans
 * again, refuses if there's a problem, saves a snapshot, then makes each change and logs it.
 *
 * Called by: POST /api/security/assign/apply (one environment per request) and `pcx security assign --yes`.
 */
export async function applyAssign(client: DataverseClient, request: AssignRequest, o: { reason?: string; actor?: string; source: "cli" | "dashboard" }, store: Store, log: (e: ActionEntry) => void = appendAction): Promise<AssignSnapshot> {
  const reason = o.reason?.trim() ?? "";
  if (reason.length < 3) throw new Error("Give a reason for changing security roles (at least 3 characters).");
  await requireAccess(client, "admin", "change security role assignments");
  const plan = await planAssign(client, request);
  if (plan.problems.length) throw new Error("Nothing was changed. " + plan.problems.join(" "));
  const snapshot: AssignSnapshot = { id: newestFirstId(), env: client.env.name, envUrl: client.env.url, at: new Date().toISOString(), actor: o.actor, reason, kind: request.kind, name: request.name.trim(), changes: changesOf(plan) };
  await store.putRecord(assignCollection(client.env.url), snapshot.id, snapshot);
  for (const c of snapshot.changes) {
    try {
      await setRole(client, c, c.op === "add");
      c.ok = true;
    } catch (e) {
      c.error = (e as Error).message.split("\n")[0];
    }
    log({ at: new Date().toISOString(), env: client.env.name, action: c.op === "add" ? `add role ${c.role}` : `remove role ${c.role}`, kind: "role assignment", id: c.targetId, name: c.target, reason, actor: o.actor, source: o.source, ok: c.ok, error: c.error });
  }
  await store.putRecord(assignCollection(client.env.url), snapshot.id, snapshot);
  return snapshot;
}

/** The role-assignment changes kept for an environment, newest first. Reads only. */
export async function listAssigns(store: Store, envUrl: string, limit = 50): Promise<AssignSnapshot[]> {
  return (await store.listRecords<AssignSnapshot>(assignCollection(envUrl), limit)).map((r) => r.data);
}

/**
 * Undoes a change: each role that was added is removed again, and each removed role is given back.
 * Needs System Administrator and a reason. Logs each.
 *
 * Called by: POST /api/security/assign/undo and `pcx security assign undo`.
 */
export async function undoAssign(client: DataverseClient, id: string, o: { reason?: string; actor?: string; source: "cli" | "dashboard" }, store: Store, log: (e: ActionEntry) => void = appendAction): Promise<AssignChange[]> {
  const reason = o.reason?.trim() ?? "";
  if (reason.length < 3) throw new Error("Give a reason for undoing it (at least 3 characters).");
  await requireAccess(client, "admin", "undo a role change");
  const s = await store.getRecord<AssignSnapshot>(assignCollection(client.env.url), id);
  if (!s) throw new Error("That change wasn't found (it may be from another environment).");
  if (s.undoneAt) throw new Error(`That change was already undone on ${s.undoneAt.slice(0, 16).replace("T", " ")}.`);
  const results: AssignChange[] = [];
  for (const c of [...s.changes].reverse().filter((x) => x.ok)) {
    const r: AssignChange = { ...c, op: c.op === "add" ? "remove" : "add", ok: false, error: undefined };
    try {
      await setRole(client, r, r.op === "add");
      r.ok = true;
    } catch (e) {
      r.error = (e as Error).message.split("\n")[0];
    }
    log({ at: new Date().toISOString(), env: client.env.name, action: `undo: ${r.op} role ${r.role}`, kind: "role assignment", id: r.targetId, name: r.target, reason, actor: o.actor, source: o.source, ok: r.ok, error: r.error });
    results.push(r);
  }
  if (results.every((r) => r.ok)) await store.putRecord(assignCollection(client.env.url), s.id, { ...s, undoneAt: new Date().toISOString() });
  return results;
}

/** A CSV cell, quoted, with a leading = + - @ made harmless (Excel would run it as a formula). */
function csvCell(v: unknown): string {
  const s = String(v ?? "");
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
}

/**
 * A change's record as CSV: each role added or removed, for whom, whether it worked, with who, when
 * and why. Pure.
 *
 * Called by: GET /api/security/assign/record and `pcx security assign --yes`.
 */
export function assignCsv(s: AssignSnapshot): string {
  const head = ["Environment", "Team or person", "Kind", "Change", "Role", "Worked", "Error", "Changed by", "At", "Reason", "Undone"];
  const rows = s.changes.map((c) => [s.env, c.target, c.targetKind === "team" ? "Team" : "Person", c.op === "add" ? "Added" : "Removed", c.role, c.ok ? "Yes" : "No", c.error ?? "", s.actor ?? "", s.at, s.reason, s.undoneAt ?? ""]);
  return [head, ...rows].map((row) => row.map((v) => csvCell(v)).join(",")).join("\r\n") + "\r\n";
}
