/**
 * Security roles: the role builder (plan, apply, undo) and the before-and-after record. Applying and
 * undoing go through the change route: a reason every time; approval in production; and approval
 * always (one role at a time) when a plan adds or raises a high-risk privilege or gives Delete,
 * Assign or Share at Organisation level. System Administrator and System Customizer are never
 * changed, and managed roles only with break-glass. A snapshot of each role is kept before it's
 * changed, so the change can be undone. Ported from the current console's rolechanges.ts.
 */
import { randomBytes } from "node:crypto";
import { assertGuid, type Reader } from "../../../platform/connect/contract.js";
import type { ConnectorHub } from "../../../platform/connect/hub.js";
import { isDeepStrictEqual } from "node:util";
import type { ChangeRunner, ReplayCall } from "../../../platform/changes/runners.js";
import type { ChangeKind, Risk, Writer } from "../../../platform/changes/changes.js";
import type { Environment } from "../../../platform/directory/directory.js";
import type { RouteHandler } from "../../../platform/http/server.js";
import { HttpError } from "../../../platform/http/server.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";
import type { OrgStore } from "../../../platform/storage/store.js";
import { DATAVERSE, dataverseBase, dataverseReader } from "../../../connectors/dataverse/index.js";
import {
  ACTION_LABEL,
  HIGH_RISK_MISC,
  LEVELS,
  currentPrivileges,
  levelOf,
  planRoles,
  readCatalogue,
  rootRoles,
  specFromJson,
  specFromRole,
  customTablesSpec,
  readRolesWorkbook,
  rolesWorkbook,
  type Catalogue,
  type Depth,
  type RolePlan
} from "./builder.js";

const F = "roles";

/** The roles module's manifest. */
export const ROLES_MANIFEST: ModuleManifest = {
  id: "roles",
  version: "1.0.0",
  name: "Role builder",
  dependsOn: [],
  permissions: [
    { id: "roles.read", name: "See security roles", description: "See roles, who has them, and plan role changes." },
    { id: "roles.change", name: "Change security roles", description: "Create, change and undo roles, through the change route." }
  ],
  features: [{ id: F, name: "Role builder", plan: "professional", useCases: ["rolebuilder"] }],
  routes: [
    { method: "GET", path: "/api/roles/list", permission: "roles.read", feature: F },
    { method: "GET", path: "/api/roles/spec", permission: "roles.read", feature: F },
    { method: "GET", path: "/api/roles/workbook", permission: "roles.read", feature: F },
    { method: "POST", path: "/api/roles/import", permission: "roles.read", feature: F, changesClientSystem: false },
    { method: "POST", path: "/api/roles/plan", permission: "roles.read", feature: F, changesClientSystem: false },
    { method: "POST", path: "/api/roles/apply", permission: "roles.change", feature: F, changesClientSystem: true },
    { method: "GET", path: "/api/roles/snapshots", permission: "roles.read", feature: F },
    { method: "GET", path: "/api/roles/record", permission: "roles.read", feature: F },
    { method: "POST", path: "/api/roles/undo", permission: "roles.change", feature: F, changesClientSystem: true }
  ],
  pages: [{ route: "#/roles", title: "Role builder", group: "Access & security", permission: "roles.read", feature: F }],
  jobs: [],
  reports: [
    { id: "roles.record", name: "Role change record", audience: "internal", formats: ["csv"], feature: F,
      description: "Every role change made through the console, with who asked, who approved and what changed.", page: "#/roles" },
    { id: "roles.workbook", name: "Security roles workbook", audience: "internal", formats: ["xlsx"], feature: F,
      description: "Chosen security roles' privileges side by side. Choose the roles on the Role builder page.", page: "#/roles" }
  ],
  mcpTools: [],
  useCases: ["rolebuilder"]
};

/** One role as it was before a change, and what changed. */
export interface RoleSnapshotEntry {
  role: string;
  roleId: string;
  /** Made by this change (undo deletes it, if nobody has it yet). */
  created: boolean;
  managed: boolean;
  before: Record<string, Depth>;
  changes: { privilege: string; table?: string; action?: string; from: string; to: string }[];
  ok: boolean;
}

/** One apply: who, when, where, why, and each role before it. */
export interface RoleSnapshot {
  id: string;
  environmentId: string;
  at: string;
  actor: string;
  reason: string;
  solution?: string;
  roles: RoleSnapshotEntry[];
  undoneAt?: string;
}

const snapshots = (env: Pick<Environment, "clientId" | "id">) => `client/${env.clientId}/role-snapshots/${env.id}`;

/** Why a plan is high risk (empty when it isn't): a risky privilege added or raised, or Delete, Assign or Share at Organisation level. */
export function highRiskReasons(plan: Pick<RolePlan, "changes" | "managed">): string[] {
  const out: string[] = [];
  if (plan.managed && plan.changes.length) out.push("Break-glass changes to managed roles always need approval.");
  for (const c of plan.changes) {
    if (LEVELS.indexOf(c.to) <= LEVELS.indexOf(c.from)) continue;
    const risk = HIGH_RISK_MISC[c.privilege.toLowerCase()];
    if (risk) out.push(`${c.privilege}: ${risk}`);
    if (c.to === "Organisation" && (c.action === "Delete" || c.action === "Assign" || c.action === "Share")) out.push(`${c.table}: ${ACTION_LABEL[c.action]} at Organisation level.`);
  }
  return out;
}

/** The most roles one change can plan, apply or undo. */
export const MAX_ROLES = 25;

/** The change kind for applying role plans: high when any plan is high risk, medium otherwise. */
export function applyKind(risk: Risk): ChangeKind<RolePlan> {
  return {
    id: risk === "high" ? "roles.apply.high-risk" : "roles.apply",
    name: "Change security roles",
    risk,
    permission: "roles.change",
    alwaysReason: true,
    // One plan is one role: a high-risk plan raises the approval, not a one-role limit.
    maxItems: MAX_ROLES,
    describe: (p) => {
      const textPart = () => {
        if (p.managed) return "Break-glass: change";
        if (p.create) return "Create";
        return "Change";
      };
      return `${textPart()} ${p.role}: ${p.changes.length} privilege(s)`;
    }
  };
}

/** The change kind for undoing an apply. */
export const UNDO_KIND: ChangeKind<RoleSnapshotEntry> = {
  id: "roles.undo",
  name: "Undo a security role change",
  risk: "medium",
  permission: "roles.change",
  alwaysReason: true,
  maxItems: MAX_ROLES,
  describe: (r) => `${r.created ? "Delete" : "Restore"} ${r.role}`
};

const rolePrivilege = (id: string, depth: Depth, businessUnit: string) => ({ PrivilegeId: id, Depth: depth, BusinessUnitId: businessUnit });

/** The roles in the root business unit with how many people and teams hold each. Reads only. */
export async function listRoles(dv: Reader): Promise<{ id: string; name: string; managed: boolean; users: number; teams: number }[]> {
  type Raw = { roleid: string; name: string; ismanaged: boolean; systemuserroles_association?: { systemuserid: string }[]; teamroles_association?: { teamid: string }[] };
  const rows = await dv.all<Raw>("roles?$select=roleid,name,ismanaged&$filter=_parentroleid_value eq null&$orderby=name&$expand=systemuserroles_association($select=systemuserid),teamroles_association($select=teamid)");
  // Roles given to teams are held by each business unit's copy, so teams are counted by name across copies.
  const copies = await dv.all<{ name: string; teamroles_association?: { teamid: string }[] }>("roles?$select=name&$filter=_parentroleid_value ne null&$expand=teamroles_association($select=teamid)").catch(() => []);
  const teams = new Map<string, number>();
  for (const r of [...rows, ...copies]) teams.set(r.name, (teams.get(r.name) ?? 0) + (r.teamroles_association?.length ?? 0));
  return rows.map((r) => ({ id: r.roleid, name: r.name, managed: r.ismanaged, users: (r.systemuserroles_association ?? []).length, teams: teams.get(r.name) ?? 0 }));
}

/** The unmanaged solution with this unique name, or an error. Reads only. */
async function checkSolution(dv: Reader, unique: string, envName: string): Promise<void> {
  if (!/^\w{1,100}$/.test(unique)) throw new HttpError(400, "A solution's unique name has only letters, numbers and _.");
  const r = await dv.get<{ value: { ismanaged: boolean }[] }>(`solutions?$select=ismanaged&$filter=uniquename eq '${unique}'`);
  if (!r.value.length) throw new HttpError(400, `There's no solution "${unique}" in ${envName}.`);
  if (r.value[0]!.ismanaged) throw new HttpError(400, `"${unique}" is a managed solution: choose an unmanaged one.`);
}

function csvCell(v: unknown): string {
  const s = String(v ?? "");
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
}

/** A change's before-and-after record as CSV: each privilege changed, then each role's privileges before. Formulas made harmless for Excel. */
export function changeRecordCsv(s: RoleSnapshot, envName: string, cat?: Catalogue): string {
  const head = ["Environment", "Role", "Section", "Privilege", "Table", "Action", "Before", "After", "Changed by", "At", "Reason", "Solution"];
  const rows: unknown[][] = [];
  const tail = [s.actor, s.at, s.reason, s.solution ?? ""];
  for (const r of s.roles) {
    for (const c of r.changes) rows.push([envName, r.role, r.created ? "Created" : "Changed", c.privilege, c.table ?? "", c.action ?? "", c.from, c.to, ...tail]);
    for (const [id, depth] of Object.entries(r.before)) {
      const info = cat?.byId.get(id);
      rows.push([envName, r.role, "Before the change", info?.name ?? id, info?.table ?? "", info?.action ? ACTION_LABEL[info.action] : "", levelOf(depth), "", ...tail]);
    }
  }
  return [head, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

const dataverseEnv = (env: Environment) => {
  if (env.kind !== "dataverse") throw new HttpError(400, "Security roles are in Dataverse environments.");
  return env;
};

const specsFrom = (v: unknown) => {
  if (!Array.isArray(v) || !v.length || v.length > MAX_ROLES) throw new HttpError(400, `"specs" must be a list of 1 to ${MAX_ROLES} roles.`);
  try {
    return v.map(specFromJson);
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
};

const allowList = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, 20) : []);

function roleWriter(hub: ConnectorHub, store: OrgStore, env: Environment, actor: string, reason: string, catalogue: Catalogue, solution?: string) {
  const dv = dataverseReader(env.address, hub.use(DATAVERSE));
  const snapshot: RoleSnapshot = { id: `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`, environmentId: env.id, at: new Date().toISOString(), actor: actor, reason: reason.trim().slice(0, 500), ...(solution ? { solution } : {}), roles: [] };
  const save = () => store.putRecord(snapshots(env), snapshot.id, snapshot);
  const writer: Writer<RolePlan> = async (plan, _signal, ticket) => {
    const w = hub.writer(ticket, DATAVERSE, dataverseBase(env.address));
    const existing = (await rootRoles(dv)).get(plan.role.toLowerCase());
    if (existing?.id !== plan.roleId || (existing?.managed ?? false) !== plan.managed)
      throw new Error("The role has changed since planning. Plan it again.");
    // The snapshot is saved before each role is touched, so undo can find whatever was done.
    const entry: RoleSnapshotEntry = {
      role: plan.role,
      roleId: plan.roleId ?? "",
      created: plan.create,
      managed: plan.managed,
      before: plan.roleId ? Object.fromEntries(await currentPrivileges(dv, plan.roleId)) : {},
      changes: plan.changes.map((c) => ({ privilege: c.privilege, ...(c.table ? { table: c.table } : {}), ...(c.action ? { action: ACTION_LABEL[c.action] } : {}), from: c.from, to: c.to })),
      ok: false
    };
    if (!isDeepStrictEqual(entry.before, plan.before)) throw new Error("Privileges have changed since planning. Plan again.");
    snapshot.roles.push(entry);
    await save();
    const root = assertGuid(catalogue.rootBusinessUnit);
    if (plan.create) {
      const made = await w.send<{ roleid: string }>("POST", "roles?$select=roleid", { name: plan.role, ...(plan.description ? { description: plan.description } : {}), "businessunitid@odata.bind": `/businessunits(${root})` }, { Prefer: "return=representation" });
      entry.roleId = assertGuid(String(made?.roleid ?? "").toLowerCase());
      await save();
    }
    const id = assertGuid(entry.roleId);
    const after = Object.entries(plan.after);
    if (plan.mode === "exact" || plan.create) {
      await w.send("POST", `roles(${id})/Microsoft.Dynamics.CRM.ReplacePrivilegesRole`, { Privileges: after.map(([pid, d]) => rolePrivilege(pid, d, root)) });
    } else {
      // A level only goes down reliably by removing the privilege and adding it at the new level.
      const down = plan.changes.filter((c) => c.to === "None" || LEVELS.indexOf(c.to) < LEVELS.indexOf(c.from));
      for (const c of down) await w.send("POST", `roles(${id})/Microsoft.Dynamics.CRM.RemovePrivilegeRole`, { PrivilegeId: c.privilegeId });
      const add = plan.changes.filter((c) => c.to !== "None").map((c) => rolePrivilege(c.privilegeId, plan.after[c.privilegeId]!, root));
      if (add.length) await w.send("POST", `roles(${id})/Microsoft.Dynamics.CRM.AddPrivilegesRole`, { Privileges: add });
    }
    if (solution) await w.send("POST", "AddSolutionComponent", { ComponentId: id, ComponentType: 20, SolutionUniqueName: solution, AddRequiredComponents: false, DoNotIncludeSubcomponents: false });
    entry.ok = true;
    await save();
    return { before: { role: plan.role, privileges: Object.keys(entry.before).length, snapshot: snapshot.id }, after: { role: plan.role, changes: plan.changes.length, created: plan.create } };
  };
  return { writer, snapshot };
}

async function prepareUndo(call: ReplayCall, snapshotId: string) {
  const env = dataverseEnv(call.environment);
  const s = await call.store.getRecord<RoleSnapshot>(snapshots(env), snapshotId);
  if (!s) throw new HttpError(404, "That change wasn't found for this environment.");
  if (s.undoneAt) throw new HttpError(409, `That change was already undone on ${s.undoneAt.slice(0, 16).replace("T", " ")}.`);
  const hub = await call.systems();
  const dv = dataverseReader(env.address, hub.use(DATAVERSE));
  const units = await dv.get<{ value: { businessunitid: string }[] }>("businessunits?$select=businessunitid&$filter=_parentbusinessunitid_value eq null");
  const root = assertGuid(String(units.value[0]?.businessunitid ?? ""));
  const holders = new Map((await listRoles(dv)).map((r) => [r.name.toLowerCase(), r.users + r.teams]));
  const items = s.roles.filter((r) => r.roleId).map((r) => ({ ...r, snapshotId }));
  const kind = items.some((r) => r.managed) ? { ...UNDO_KIND, risk: "high" as const } : UNDO_KIND;
  const writer: Writer<RoleSnapshotEntry> = async (r, _signal, ticket) => {
    const w = hub.writer(ticket, DATAVERSE, dataverseBase(env.address));
    const id = assertGuid(r.roleId);
    const current = (await rootRoles(dv)).get(r.role.toLowerCase());
    if (current?.id !== id || current.managed !== r.managed) throw new Error("The role has changed. Check it before undoing.");
    if (r.created) {
      if (holders.get(r.role.toLowerCase())) throw new Error(`${r.role} was made by this change but people or teams have it now, so it wasn't deleted.`);
      await w.send("DELETE", `roles(${id})`);
      return { before: { role: r.role, existed: true }, after: { role: r.role, deleted: true } };
    }
    await w.send("POST", `roles(${id})/Microsoft.Dynamics.CRM.ReplacePrivilegesRole`, { Privileges: Object.entries(r.before).map(([pid, d]) => rolePrivilege(pid, d, root)) });
    return { before: { role: r.role, snapshot: s.id }, after: { role: r.role, restored: Object.keys(r.before).length } };
  };
  const after = async (results: { ok: boolean }[]) => {
    if (results.length && results.every((x) => x.ok)) await call.store.putRecord(snapshots(env), s.id, { ...s, undoneAt: new Date().toISOString() });
  };
  return { kind, items, writer, after };
}

/** Rebuilds the approved role change using the requester's connection and the original plan. */
export const ROLES_RUNNER: ChangeRunner = async (call, id, items) => {
  if (id === UNDO_KIND.id) {
    const undo = await prepareUndo(call, (items[0] as { snapshotId: string }).snapshotId);
    if (!isDeepStrictEqual(undo.items, items)) throw new HttpError(409, "The saved change has changed. Ask again.");
    return { ...undo, writer: undo.writer as Writer<unknown> };
  }
  const env = dataverseEnv(call.environment);
  const plans = items as (RolePlan & { solution?: string })[];
  const kind = applyKind(plans.some((p) => highRiskReasons(p).length) ? "high" : "medium");
  if (id !== kind.id || plans.some((p) => p.problems.length)) throw new HttpError(409, "Plan the role changes again.");
  const hub = await call.systems();
  const dv = dataverseReader(env.address, hub.use(DATAVERSE));
  const solution = plans[0]?.solution;
  if (solution) await checkSolution(dv, solution, env.name);
  const { writer } = roleWriter(hub, call.store, env, call.ctx.principal.id, call.reason ?? "", await readCatalogue(dv), solution);
  return { kind, items, writer: writer as Writer<unknown> };
};

/** Applies role plans: snapshots each role, then creates it or sets its privileges, and adds it to the solution. */
async function applyRoles(hub: ConnectorHub, store: OrgStore, env: Environment, call: Parameters<RouteHandler>[0], b: { specs?: unknown; reason?: string; allowManaged?: unknown; solution?: unknown }) {
  const dv = dataverseReader(env.address, hub.use(DATAVERSE));
  const solution = typeof b.solution === "string" && b.solution ? b.solution : undefined;
  if (solution) await checkSolution(dv, solution, env.name);
  const { plans, catalogue } = await planRoles(dv, specsFrom(b.specs), { allowManaged: allowList(b.allowManaged) });
  const blocked = plans.filter((p) => p.problems.length);
  if (blocked.length) throw new HttpError(400, "Nothing was changed. " + blocked.map((p) => `${p.role}: ${p.problems.join(" ")}`).join(" "));
  const todo = plans.filter((p) => p.create || p.changes.length);
  if (!todo.length) return { status: "nothing-to-change" };
  const risk: Risk = todo.some((p) => highRiskReasons(p).length) ? "high" : "medium";
  const { writer, snapshot } = roleWriter(hub, store, env, call.ctx.principal.id, b.reason ?? "", catalogue, solution);
  const items = todo.map((p) => ({ ...p, ...(solution ? { solution } : {}) }));
  const result = await call.change(applyKind(risk), { environmentId: env.id, items, ...(b.reason ? { reason: b.reason } : {}) }, writer);
  return {
    ...result,
    risk,
    ...(risk === "high" ? { why: todo.flatMap(highRiskReasons) } : {}),
    ...(result.status === "applied" ? { snapshotId: snapshot.id, cleanUp: snapshot.roles.filter((r) => r.managed && r.ok).map((r) => `${r.role} now has an unmanaged layer. When the fix is in the solution, remove it: the role's Solution layers › Remove active customizations.`) } : {})
  };
}

/** The roles module's route handlers. */
export const ROLES_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/roles/list": async (c) => {
    const env = dataverseEnv(await c.environment(c.query.get("environment")));
    return { roles: await listRoles(dataverseReader(env.address, (await c.systems()).use(DATAVERSE))) };
  },
  "GET /api/roles/spec": async (c) => {
    const env = dataverseEnv(await c.environment(c.query.get("environment")));
    const dv = dataverseReader(env.address, (await c.systems()).use(DATAVERSE));
    const cat = await readCatalogue(dv);
    const from = c.query.get("from") ?? "";
    if (from === "custom-tables") return customTablesSpec(cat, (c.query.get("name") ?? "New role").slice(0, 100));
    const role = (await rootRoles(dv)).get(from.toLowerCase());
    if (!role) throw new HttpError(404, `There's no role called "${from}".`);
    return specFromRole(dv, cat, role);
  },
  "GET /api/roles/workbook": async (c) => {
    const env = dataverseEnv(await c.environment(c.query.get("environment")));
    const dv = dataverseReader(env.address, (await c.systems()).use(DATAVERSE));
    const names = (c.query.get("roles") ?? "").split(",").map((n) => n.trim()).filter(Boolean);
    if (!names.length || names.length > 20) throw new HttpError(400, "Choose 1 to 20 roles to put in the workbook.");
    const cat = await readCatalogue(dv);
    const roles = await rootRoles(dv);
    const specs = [];
    for (const name of names) {
      if (name === "custom-tables") {
        specs.push(customTablesSpec(cat, "New role"));
        continue;
      }
      const role = roles.get(name.toLowerCase());
      if (!role) throw new HttpError(404, `There's no role called "${name}".`);
      specs.push(await specFromRole(dv, cat, role));
    }
    const brand = (await c.directory.branding()).textColour!.replace("#", "");
    return { file: rolesWorkbook(specs, cat, env.name, brand), type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", name: `security-roles-${env.name}.xlsx` };
  },
  "POST /api/roles/import": async (c) => {
    if (!Buffer.isBuffer(c.body)) throw new HttpError(400, "Send the Excel workbook (.xlsx) as the request body.");
    const env = dataverseEnv(await c.environment(c.query.get("environment")));
    let read: ReturnType<typeof readRolesWorkbook>;
    try {
      read = readRolesWorkbook(c.body);
    } catch (e) {
      throw new HttpError(400, `The file couldn't be read: ${(e as Error).message}.`);
    }
    const todo = read.specs.filter((s) => s.action !== "Leave");
    if (todo.length > MAX_ROLES) throw new HttpError(400, `The workbook has more than ${MAX_ROLES} roles to change; split it into smaller files.`);
    if (!todo.length) return { specs: read.specs, problems: read.problems, plans: [] };
    const { plans } = await planRoles(dataverseReader(env.address, (await c.systems()).use(DATAVERSE)), todo);
    return { specs: read.specs, problems: read.problems, plans: plans.map((p) => ({ ...p, highRisk: highRiskReasons(p) })) };
  },
  "POST /api/roles/plan": async (c) => {
    const b = (c.body ?? {}) as { environment?: string; specs?: unknown; allowManaged?: unknown };
    const env = dataverseEnv(await c.environment(b.environment));
    const { plans } = await planRoles(dataverseReader(env.address, (await c.systems()).use(DATAVERSE)), specsFrom(b.specs), { allowManaged: allowList(b.allowManaged) });
    return { plans: plans.map((p) => ({ ...p, highRisk: highRiskReasons(p) })) };
  },
  "POST /api/roles/apply": async (c) => {
    const b = (c.body ?? {}) as { environment?: string; specs?: unknown; reason?: string; allowManaged?: unknown; solution?: unknown };
    const env = dataverseEnv(await c.environment(b.environment));
    return applyRoles(await c.systems(), c.store, env, c, b);
  },
  "GET /api/roles/snapshots": async (c) => {
    const env = dataverseEnv(await c.environment(c.query.get("environment")));
    return (await c.store.listRecords<RoleSnapshot>(snapshots(env), 500)).map((r) => r.data).sort((a, b) => b.at.localeCompare(a.at)).slice(0, 50);
  },
  "GET /api/roles/record": async (c) => {
    const env = dataverseEnv(await c.environment(c.query.get("environment")));
    const s = await c.store.getRecord<RoleSnapshot>(snapshots(env), c.query.get("snapshot") ?? "");
    if (!s) throw new HttpError(404, "That change wasn't found for this environment.");
    return { file: changeRecordCsv(s, env.name), type: "text/csv; charset=utf-8", name: `role-change-${env.name}-${s.at.slice(0, 10)}.csv` };
  },
  "POST /api/roles/undo": async (c) => {
    const b = (c.body ?? {}) as { environment?: string; snapshot?: string; reason?: string };
    const env = dataverseEnv(await c.environment(b.environment));
    const undo = await prepareUndo({ ctx: c.ctx, store: c.store, environment: env, systems: c.systems }, typeof b.snapshot === "string" ? b.snapshot : "");
    const result = await c.change(undo.kind, { environmentId: env.id, items: undo.items, ...(b.reason ? { reason: b.reason } : {}) }, undo.writer);
    if (result.status === "applied") await undo.after(result.results);
    return result;
  }
};
