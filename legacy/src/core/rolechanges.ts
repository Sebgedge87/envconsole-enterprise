import { appendAction, type ActionEntry } from "./actionLog.js";
import { requireAccess } from "./access.js";
import { assertGuid, type DataverseClient } from "./dataverse.js";
import { listRoles } from "./security.js";
import { newestFirstId, type Store } from "./store.js";
import { ACTION_LABEL, currentPrivileges, LEVELS, levelOf, planRoles, type Catalogue, type Depth, type RolePlan, type RoleSpec } from "./rolebuilder.js";

/**
 * Role builder changes: applies planned roles to an environment (creates new roles, sets privileges,
 * adds them to a solution), keeps a snapshot of each role first so the change can be undone, and
 * gives a before-and-after record as CSV.
 *
 * Only System Administrators can apply or undo (Dataverse also refuses to grant a privilege, or a
 * level, that the person doesn't hold themselves). A reason is always needed. Managed roles are locked
 * unless the person turns on break-glass and types the role's name (see planRoles).
 *
 * Where it's used: server/routes/rolebuilder.ts and `pcx roles apply|undo`.
 */

/** A role as it was before a change, and what changed. */
export interface RoleSnapshotEntry {
  role: string;
  roleId: string;
  /** The role was made by this change (undo deletes it, if nobody has it yet). */
  created: boolean;
  managed: boolean;
  before: Record<string, Depth>;
  changes: { privilege: string; table?: string; action?: string; from: string; to: string }[];
  ok: boolean;
  error?: string;
}

/** One apply: who, when, where, why, and each role before it. */
export interface RoleSnapshot {
  id: string;
  env: string;
  envUrl: string;
  at: string;
  actor?: string;
  reason: string;
  solution?: string;
  roles: RoleSnapshotEntry[];
  undoneAt?: string;
}

export interface ApplyOptions {
  reason?: string;
  actor?: string;
  source: "cli" | "dashboard";
  /** An unmanaged solution to add the roles to (its unique name). */
  solution?: string;
  /** Break-glass: managed roles that may be changed, typed exactly as their names. */
  allowManaged?: string[];
}

/** Where an environment's role snapshots are kept in the store. */
export const snapshotCollection = (envUrl: string) => `roles|${new URL(envUrl).host}`;

/** A reason is always needed for a role change (at least 3 characters). */
function needReason(reason: string | undefined): string {
  const r = reason?.trim() ?? "";
  if (r.length < 3) throw new Error("Give a reason for changing security roles (at least 3 characters).");
  return r.slice(0, 500);
}

/** The unmanaged solution with this unique name, or an error. Reads only. */
async function checkSolution(client: DataverseClient, unique: string): Promise<void> {
  if (!/^\w{1,100}$/.test(unique)) throw new Error("A solution's unique name has only letters, numbers and _.");
  const r = await client.get<{ value: { ismanaged: boolean }[] }>(`solutions?$select=ismanaged&$filter=uniquename eq '${unique}'`);
  if (!r.value.length) throw new Error(`There's no solution "${unique}" in ${client.env.label ?? client.env.name}.`);
  if (r.value[0]!.ismanaged) throw new Error(`"${unique}" is a managed solution: choose an unmanaged one.`);
}

/** A privilege as the role actions take it. */
const rolePrivilege = (id: string, depth: Depth, businessUnit: string) => ({ PrivilegeId: id, Depth: depth, BusinessUnitId: businessUnit });

/** Makes a new role in the root business unit and returns its ID. */
async function createRole(client: DataverseClient, plan: RolePlan, rootBusinessUnit: string): Promise<string> {
  assertGuid(rootBusinessUnit);
  const made = await client.request<{ roleid: string }>(
    "POST",
    "roles?$select=roleid",
    { name: plan.role, ...(plan.description ? { description: plan.description } : {}), "businessunitid@odata.bind": `/businessunits(${rootBusinessUnit})` },
    { Prefer: "return=representation" }
  );
  return String(made.roleid).toLowerCase();
}

/**
 * Sets a role's privileges to the plan's "after". Exact mode replaces the whole set in one call;
 * otherwise privileges going down or away are removed first, then the new levels are added.
 */
async function setPrivileges(client: DataverseClient, roleId: string, plan: RolePlan, rootBusinessUnit: string): Promise<void> {
  const after = Object.entries(plan.after);
  if (plan.mode === "exact" || plan.create) {
    await client.request("POST", `roles(${roleId})/Microsoft.Dynamics.CRM.ReplacePrivilegesRole`, { Privileges: after.map(([id, d]) => rolePrivilege(id, d, rootBusinessUnit)) });
    return;
  }
  // A level only goes down reliably by removing the privilege and adding it again at the new level.
  const down = plan.changes.filter((c) => c.to === "None" || levelRank(c.to) < levelRank(c.from));
  for (const c of down) await client.request("POST", `roles(${roleId})/Microsoft.Dynamics.CRM.RemovePrivilegeRole`, { PrivilegeId: c.privilegeId });
  const add = plan.changes.filter((c) => c.to !== "None").map((c) => rolePrivilege(c.privilegeId, plan.after[c.privilegeId]!, rootBusinessUnit));
  if (add.length) await client.request("POST", `roles(${roleId})/Microsoft.Dynamics.CRM.AddPrivilegesRole`, { Privileges: add });
}

/** A level's position, from None (0) to Organisation (4). */
const levelRank = (level: string) => LEVELS.indexOf(level as (typeof LEVELS)[number]);

/** Adds a role to an unmanaged solution (component type 20, security role). */
async function addToSolution(client: DataverseClient, roleId: string, solution: string): Promise<void> {
  await client.request("POST", "AddSolutionComponent", { ComponentId: roleId, ComponentType: 20, SolutionUniqueName: solution, AddRequiredComponents: false, DoNotIncludeSubcomponents: false });
}

/** The snapshot entry for one planned role, before anything is written. */
async function snapshotEntry(client: DataverseClient, plan: RolePlan): Promise<RoleSnapshotEntry> {
  const before = plan.roleId ? Object.fromEntries(await currentPrivileges(client, plan.roleId)) : {};
  return {
    role: plan.role,
    roleId: plan.roleId ?? "",
    created: plan.create,
    managed: plan.managed,
    before,
    changes: plan.changes.map((c) => ({ privilege: c.privilege, table: c.table, action: c.action ? ACTION_LABEL[c.action] : undefined, from: c.from, to: c.to })),
    ok: false
  };
}

/** Applies one role: create it if needed, set its privileges, add it to the solution. */
async function applyOne(client: DataverseClient, plan: RolePlan, entry: RoleSnapshotEntry, cat: Catalogue, solution: string | undefined, save: () => Promise<void>): Promise<void> {
  if (plan.create) {
    entry.roleId = await createRole(client, plan, cat.rootBusinessUnit);
    await save(); // so undo can find a role that was made, even if a later step fails
  }
  await setPrivileges(client, entry.roleId, plan, cat.rootBusinessUnit);
  if (solution) await addToSolution(client, entry.roleId, solution);
}

/** The result of applying roles. */
export interface ApplyResult {
  snapshotId: string;
  roles: { role: string; ok: boolean; error?: string; created: boolean; changes: number; managed: boolean }[];
  /** For each managed role changed (break-glass): how to remove the unmanaged layer later. */
  cleanUp: string[];
}

/**
 * Applies roles to an environment: checks the person is a System Administrator there and gave a
 * reason, plans again (so nothing out of date is applied), refuses if any role has a problem, saves a
 * snapshot, then creates and updates each role and adds it to the solution. Logs each role.
 *
 * Called by: POST /api/rolebuilder/apply and `pcx roles apply`.
 */
export async function applyRoles(client: DataverseClient, specs: RoleSpec[], o: ApplyOptions, store: Store, log: (e: ActionEntry) => void = appendAction): Promise<ApplyResult> {
  const reason = needReason(o.reason);
  await requireAccess(client, "admin", "change security roles");
  if (o.solution) await checkSolution(client, o.solution);
  const { plans, catalogue } = await planRoles(client, specs, { allowManaged: o.allowManaged });
  const blocked = plans.filter((p) => p.problems.length);
  if (blocked.length) throw new Error("Nothing was changed. " + blocked.map((p) => `${p.role}: ${p.problems.join(" ")}`).join(" "));
  const todo = plans.filter((p) => p.create || p.changes.length);
  const snapshot: RoleSnapshot = { id: newestFirstId(), env: client.env.name, envUrl: client.env.url, at: new Date().toISOString(), actor: o.actor, reason, solution: o.solution, roles: [] };
  for (const p of todo) snapshot.roles.push(await snapshotEntry(client, p));
  const save = () => store.putRecord(snapshotCollection(client.env.url), snapshot.id, snapshot);
  await save();
  for (const [i, plan] of todo.entries()) {
    const entry = snapshot.roles[i]!;
    try {
      await applyOne(client, plan, entry, catalogue, o.solution, save);
      entry.ok = true;
    } catch (e) {
      entry.error = (e as Error).message.split("\n")[0];
    }
    log({ at: new Date().toISOString(), env: client.env.name, action: plan.create ? "create role" : "update role", kind: "role", id: entry.roleId, name: plan.role, reason, actor: o.actor, source: o.source, ok: entry.ok, error: entry.error, layer: plan.managed || undefined });
  }
  await save();
  return {
    snapshotId: snapshot.id,
    roles: snapshot.roles.map((r) => ({ role: r.role, ok: r.ok, error: r.error, created: r.created, changes: r.changes.length, managed: r.managed })),
    cleanUp: snapshot.roles.filter((r) => r.managed && r.ok).map((r) => `${r.role} in ${client.env.label ?? client.env.name} now has an unmanaged layer. When the fix is in the solution, remove it: open the role in the maker portal or classic solution explorer, Solution layers › Remove active customizations.`)
  };
}

/** The snapshots kept for an environment, newest first. Reads only. */
export async function listSnapshots(store: Store, envUrl: string, limit = 50): Promise<RoleSnapshot[]> {
  return (await store.listRecords<RoleSnapshot>(snapshotCollection(envUrl), limit)).map((r) => r.data);
}

/** Puts one role back as it was: deletes a role the change made (if nobody has it), or restores its privileges. */
async function undoOne(client: DataverseClient, r: RoleSnapshotEntry, rootBusinessUnit: string, holders: Map<string, number>): Promise<void> {
  assertGuid(r.roleId);
  if (r.created) {
    if (holders.get(r.role.toLowerCase())) throw new Error(`${r.role} was made by this change but people or teams have it now, so it wasn't deleted.`);
    await client.request("DELETE", `roles(${r.roleId})`);
    return;
  }
  await client.request("POST", `roles(${r.roleId})/Microsoft.Dynamics.CRM.ReplacePrivilegesRole`, { Privileges: Object.entries(r.before).map(([id, d]) => rolePrivilege(id, d, rootBusinessUnit)) });
}

/**
 * Undoes an apply: each role goes back to its snapshot (roles it made are deleted if nobody has them
 * yet). Needs System Administrator and a reason, like applying. Logs each role.
 *
 * Called by: POST /api/rolebuilder/undo and `pcx roles undo`.
 */
export async function undoRoles(client: DataverseClient, snapshotId: string, o: { reason?: string; actor?: string; source: "cli" | "dashboard" }, store: Store, log: (e: ActionEntry) => void = appendAction): Promise<{ role: string; ok: boolean; error?: string }[]> {
  const reason = needReason(o.reason);
  await requireAccess(client, "admin", "change security roles");
  const snapshot = await store.getRecord<RoleSnapshot>(snapshotCollection(client.env.url), snapshotId);
  if (!snapshot) throw new Error("That change wasn't found (it may be from another environment).");
  if (snapshot.undoneAt) throw new Error(`That change was already undone on ${snapshot.undoneAt.slice(0, 16).replace("T", " ")}.`);
  const units = await client.get<{ value: { businessunitid: string }[] }>("businessunits?$select=businessunitid&$filter=_parentbusinessunitid_value eq null");
  const root = String(units.value[0]?.businessunitid ?? "");
  const holders = new Map((await listRoles(client)).map((r) => [r.name.toLowerCase(), r.users + (r.teams ?? 0)]));
  const results = [];
  for (const r of snapshot.roles.filter((x) => x.roleId)) {
    let ok = true;
    let error: string | undefined;
    try {
      await undoOne(client, r, root, holders);
    } catch (e) {
      ok = false;
      error = (e as Error).message.split("\n")[0];
    }
    log({ at: new Date().toISOString(), env: client.env.name, action: "undo role change", kind: "role", id: r.roleId, name: r.role, reason, actor: o.actor, source: o.source, ok, error, layer: r.managed || undefined });
    results.push({ role: r.role, ok, error });
  }
  if (results.every((r) => r.ok)) await store.putRecord(snapshotCollection(client.env.url), snapshot.id, { ...snapshot, undoneAt: new Date().toISOString() });
  return results;
}

/** A CSV cell, quoted, with a leading = + - @ made harmless (Excel would run it as a formula). */
function csvCell(v: unknown): string {
  const s = String(v ?? "");
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
}

/**
 * A change's before-and-after record as CSV: one row per privilege that changed, with the role,
 * environment, who, when and why, then each role's privileges before the change. Pure.
 *
 * Called by: GET /api/rolebuilder/record and `pcx roles apply` (saved next to the workbook).
 */
export function changeRecordCsv(s: RoleSnapshot, cat?: Catalogue): string {
  const head = ["Environment", "Role", "Section", "Privilege", "Table", "Action", "Before", "After", "Changed by", "At", "Reason", "Solution"];
  const rows: unknown[][] = [];
  const common = (role: string) => [s.env, role];
  const tail = [s.actor ?? "", s.at, s.reason, s.solution ?? ""];
  for (const r of s.roles) {
    for (const c of r.changes) rows.push([...common(r.role), r.created ? "Created" : "Changed", c.privilege, c.table ?? "", c.action ?? "", c.from, c.to, ...tail]);
    for (const [id, depth] of Object.entries(r.before)) {
      const info = cat?.byId.get(id);
      rows.push([...common(r.role), "Before the change", info?.name ?? id, info?.table ?? "", info?.action ? ACTION_LABEL[info.action] : "", levelOf(depth), "", ...tail]);
    }
  }
  return [head, ...rows].map((row) => row.map((v) => csvCell(v)).join(",")).join("\r\n") + "\r\n";
}
