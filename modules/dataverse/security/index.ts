/**
 * Security roles (function 16): people and their roles, security roles and their privileges, and
 * teams (including Entra group teams) with their roles and members, in every Dataverse environment
 * side by side. Reads use the original console's code through the read-only bridge.
 *
 * Giving or taking a role from a team or person goes through the change route (security.assign):
 * a reason every time, approval in production, one audit entry per role, and a record kept in the
 * console's own storage so it can be undone. Ported from the current console's security.ts and
 * roleassign.ts.
 */
import { randomBytes } from "node:crypto";
import { listRoles, listTeams, listUserRoles, rolePrivileges, teamDetail } from "../../../legacy/src/core/security.js";
import { planAssign, type AssignKind, type AssignPlan, type AssignRequest } from "../../../legacy/src/core/roleassign.js";
import { DATAVERSE, dataverseBase, dataverseReader } from "../../../connectors/dataverse/index.js";
import { GRAPH, graphReader } from "../../../connectors/graph/index.js";
import { assertGuid, ConnectorError, type Reader } from "../../../platform/connect/contract.js";
import type { ConnectorHub } from "../../../platform/connect/hub.js";
import type { ChangeKind, ItemResult } from "../../../platform/changes/changes.js";
import type { ChangeRunner } from "../../../platform/changes/runners.js";
import type { ChangeTicket } from "../../../platform/changes/writer.js";
import type { Environment } from "../../../platform/directory/directory.js";
import { buildXlsx, type XCell } from "../../../platform/documents/xlsx.js";
import { can } from "../../../platform/identity/permissions.js";
import { legacyClient } from "../../../platform/legacy/bridge.js";
import type { RouteCall, RouteHandler } from "../../../platform/http/server.js";
import { HttpError } from "../../../platform/http/server.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";
import type { OrgStore } from "../../../platform/storage/store.js";
import { everyDataverse } from "../shared/every.js";
import { readCatalogue, rootRoles } from "../roles/builder.js";
import { accessHtml, accessReport, accessWorkbook } from "./access.js";

/**
 * The ids (lower case) of Microsoft's built-in root roles: those made from a role template.
 * Custom roles, including copies of built-in ones, have no template. Undefined if it can't be read.
 */
export async function builtInRoles(dv: Reader): Promise<Set<string> | undefined> {
  try {
    const rows = await dv.all<{ roleid: string }>("roles?$select=roleid&$filter=_parentroleid_value eq null and _roletemplateid_value ne null");
    return new Set(rows.map((r) => String(r.roleid).toLowerCase()));
  } catch { return undefined; }
}

const F = "security-roles";
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** The security roles module's manifest. */
export const SECURITY_MANIFEST: ModuleManifest = {
  id: "security",
  version: "1.0.0",
  name: "Security roles",
  dependsOn: [],
  permissions: [
    { id: "security.read", name: "See security roles", description: "See people, roles, privileges and teams in each environment." },
    { id: "security.change", name: "Change role assignments", description: "Give or take security roles from teams and people, through the change route." }
  ],
  features: [{ id: F, name: "Security roles", plan: "essentials", useCases: ["security"] }],
  routes: [
    { method: "GET", path: "/api/security/users", permission: "security.read", feature: F },
    { method: "GET", path: "/api/security/roles", permission: "security.read", feature: F },
    { method: "GET", path: "/api/security/teams", permission: "security.read", feature: F },
    { method: "GET", path: "/api/security/team", permission: "security.read", feature: F },
    { method: "GET", path: "/api/security/privileges", permission: "security.read", feature: F },
    { method: "GET", path: "/api/security/access", permission: "security.read", feature: F },
    { method: "GET", path: "/api/security/access/roles", permission: "security.read", feature: F },
    { method: "GET", path: "/api/security/group", permission: "security.read", feature: F },
    { method: "POST", path: "/api/security/assign/plan", permission: "security.read", feature: F, changesClientSystem: false },
    { method: "POST", path: "/api/security/assign/apply", permission: "security.change", feature: F, changesClientSystem: true },
    { method: "GET", path: "/api/security/assign/list", permission: "security.read", feature: F },
    { method: "GET", path: "/api/security/assign/record", permission: "security.read", feature: F },
    { method: "POST", path: "/api/security/assign/undo", permission: "security.change", feature: F, changesClientSystem: true }
  ],
  pages: [{ route: "#/security", title: "Security roles", group: "Access & security", permission: "security.read", feature: F }],
  jobs: [],
  reports: [{ id: "security.access", name: "Role access", audience: "internal", formats: ["html", "xlsx"], feature: F,
    description: "What each custom security role can do in each table, in plain words.",
    page: "#/security?tab=access", route: "/api/security/access", ask: { environment: "environment" } }],
  mcpTools: [],
  useCases: ["security"]
};

/** One role given to or taken from a team or person. */
export interface AssignItem {
  change: string;
  targetKind: AssignKind;
  targetId: string;
  target: string;
  op: "add" | "remove";
  role: string;
  roleId: string;
}

/** Changing role assignments: medium risk (approval in production), always with a reason. */
export const ROLE_ASSIGN: ChangeKind<AssignItem> = {
  id: "security.assign",
  name: "Change security role assignments",
  risk: "medium",
  permission: "security.change",
  alwaysReason: true,
  maxItems: 200,
  describe: (i) => `${i.op === "add" ? "Give" : "Take"} ${i.role} ${i.op === "add" ? "to" : "from"} ${i.targetKind === "team" ? "team " : ""}${i.target}`
};

/** Undoing a role assignment change: the same rules. */
export const ROLE_ASSIGN_UNDO: ChangeKind<AssignItem> = { ...ROLE_ASSIGN, id: "security.assign-undo", name: "Undo a security role change" };

/** One applied change in one environment, kept for undo and the record. */
export interface AssignRecord {
  id: string;
  environmentId: string;
  environmentName: string;
  at: string;
  actor: string;
  reason: string;
  kind: AssignKind;
  name: string;
  changes: (AssignItem & { ok: boolean; error?: string })[];
  undoneAt?: string;
}

/** Where an environment's role changes are kept in the console's own storage. */
export const assignCollection = (env: Pick<Environment, "clientId" | "id">) => `client/${env.clientId}/security-assign/${env.id}`;

/** The changes a plan makes, in order: removals first, then additions. Pure. */
export function itemsOf(plan: AssignPlan, change: string): AssignItem[] {
  const out: AssignItem[] = [];
  for (const t of plan.targets) {
    for (const r of t.remove.filter((x) => x.status === "remove" && x.roleId)) out.push({ change, targetKind: t.kind, targetId: t.id, target: t.name, op: "remove", role: r.role, roleId: r.roleId! });
    for (const a of t.add.filter((x) => x.status === "add" && x.roleId)) out.push({ change, targetKind: t.kind, targetId: t.id, target: t.name, op: "add", role: a.role, roleId: a.roleId! });
  }
  return out;
}

/** The writer: each role through the change route's writer, kept in the record as it goes. */
function assignWriter(hub: ConnectorHub, env: Environment, store: OrgStore, head: Pick<AssignRecord, "actor" | "reason" | "kind" | "name">, keepRecord: boolean) {
  return async (item: AssignItem, ticket: ChangeTicket) => {
    const base = dataverseBase(env.address);
    const w = hub.writer(ticket, DATAVERSE, base);
    const { set, nav } = item.targetKind === "team" ? { set: "teams", nav: "teamroles_association" } : { set: "systemusers", nav: "systemuserroles_association" };
    const entry = { ...item, ok: false } as AssignRecord["changes"][number];
    try {
      if (item.op === "add") await w.send("POST", `${set}(${assertGuid(item.targetId)})/${nav}/$ref`, { "@odata.id": `${base.endsWith("/") ? base : (String(base) + "/")}roles(${assertGuid(item.roleId)})` });
      else await w.send("DELETE", `${set}(${assertGuid(item.targetId)})/${nav}(${assertGuid(item.roleId)})/$ref`);
      entry.ok = true;
      return { before: item.op === "add" ? "without the role" : "with the role", after: item.op === "add" ? "with the role" : "without the role" };
    } catch (e) {
      entry.error = (e as Error).message.split("\n")[0];
      throw e;
    } finally {
      if (keepRecord) {
        const col = assignCollection(env);
        const r = (await store.getRecord<AssignRecord>(col, item.change)) ?? { id: item.change, environmentId: env.id, environmentName: env.name, at: new Date().toISOString(), ...head, changes: [] };
        r.changes = [...r.changes.filter((x) => !(x.targetId === item.targetId && x.roleId === item.roleId && x.op === item.op)), entry];
        await store.putRecord(col, r.id, r);
      }
    }
  };
}

/** The items that undo a change: each role that worked, the other way round. Pure. */
export function undoItems(r: AssignRecord): AssignItem[] {
  return r.changes.filter((x) => x.ok).reverse().map(({ ok: _ok, error: _e, ...x }) => ({ ...x, op: x.op === "add" ? "remove" : "add" }));
}

/** Marks a change undone once every role was put back. */
async function markUndone(store: OrgStore, env: Pick<Environment, "clientId" | "id">, id: string, results: ItemResult[]): Promise<void> {
  if (!results.length || !results.every((x) => x.ok)) return;
  const r = await store.getRecord<AssignRecord>(assignCollection(env), id);
  if (r) await store.putRecord(assignCollection(env), id, { ...r, undoneAt: new Date().toISOString() });
}

/** Carries out an approved role change or undo (see platform/changes/runners.ts). */
export const SECURITY_RUNNER: ChangeRunner = async (call, kindId, items) => {
  const hub = await call.systems();
  const list = items as AssignItem[];
  const first = list[0];
  const head = { actor: call.ctx.principal.name ?? call.ctx.principal.id, reason: call.reason ?? "", kind: first?.targetKind ?? "user", name: first?.target ?? "" };
  if (kindId === ROLE_ASSIGN.id) {
    const write = assignWriter(hub, call.environment, call.store, head, true);
    return { kind: ROLE_ASSIGN as ChangeKind<unknown>, items, writer: (item, _s, ticket) => write(item as AssignItem, ticket) };
  }
  if (kindId === ROLE_ASSIGN_UNDO.id) {
    // Two undo requests can both be approved: only the first one runs.
    const done = (await call.store.getRecord<AssignRecord>(assignCollection(call.environment), first?.change ?? ""))?.undoneAt;
    if (done) throw new HttpError(409, `That change was already undone on ${done.slice(0, 16).replace("T", " ")}.`);
    const write = assignWriter(hub, call.environment, call.store, head, false);
    return { kind: ROLE_ASSIGN_UNDO as ChangeKind<unknown>, items, writer: (item, _s, ticket) => write(item as AssignItem, ticket), after: (results) => markUndone(call.store, call.environment, first?.change ?? "", results) };
  }
  throw new HttpError(400, `Unknown change: ${kindId}.`);
};

/** The team or person and the role names to add and remove, from a request body. */
function requestOf(b: Record<string, unknown>): AssignRequest {
  const names = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.length <= 200).slice(0, 50) : []);
  if (b.kind !== "team" && b.kind !== "user") throw new HttpError(400, "Choose a team or a person.");
  if (typeof b.name !== "string" || !b.name.trim() || b.name.length > 320) throw new HttpError(400, "Give the team's name or the person's sign-in name.");
  const r = { kind: b.kind, name: b.name.trim(), add: names(b.add), remove: names(b.remove) } as AssignRequest;
  if (!r.add.length && !r.remove.length) throw new HttpError(400, "Choose at least one role to give or take away.");
  return r;
}

const dataverseEnv = async (c: RouteCall, id: unknown) => {
  const env = await c.environment(typeof id === "string" ? id : null);
  if (env.kind !== "dataverse") throw new HttpError(400, "Security roles are in Dataverse environments.");
  return env;
};

const reasonOf = (b: Record<string, unknown>, what: string) => {
  const r = typeof b.reason === "string" ? b.reason.trim() : "";
  if (r.length < 3) throw new HttpError(400, `Give a reason for ${what} (at least 3 characters).`);
  return r.slice(0, 500);
};

const ID = /^[a-z0-9]{6,40}$/;

/** A change's record as a workbook. Pure. */
export function assignWorkbook(r: AssignRecord): Buffer {
  const H = (t: string): XCell => ({ v: t, s: "head" });
  return buildXlsx([{
    name: "Role change",
    rows: [
      [{ v: "Security role change", s: "title" }],
      [{ v: `${r.kind === "team" ? "Team" : "Person"} ${r.name} in ${r.environmentName}, ${r.at.slice(0, 16).replace("T", " ")} by ${r.actor}. Reason: ${r.reason}${r.undoneAt ? (". Undone " + r.undoneAt.slice(0, 16).replace("T", " ") + ".") : ""}`, s: "muted" }],
      [],
      ["Change", "Role", "Team or person", "Worked", "Error"].map(H),
      ...r.changes.map((x): XCell[] => [x.op === "add" ? "Given" : "Taken away", x.role, x.target, { v: x.ok ? "Yes" : "No", s: x.ok ? "green" : "red" }, x.error ?? ""])
    ],
    widths: [14, 40, 40, 10, 60],
    freezeRow: 4
  }], { title: "Security role change" });
}

/** The security roles module's route handlers. */
export const SECURITY_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/security/users": async (c) => everyDataverse(c, (client) => listUserRoles(client)),
  "GET /api/security/roles": async (c) => ({ ...(await everyDataverse(c, (client) => listRoles(client))), canChange: can(c.ctx, c.access, "security.change") }),
  "GET /api/security/teams": async (c) => everyDataverse(c, (client) => listTeams(client)),
  "GET /api/security/team": async (c) => {
    const name = c.query.get("name") ?? "";
    if (!name.trim() || name.length > 160) throw new HttpError(400, "Choose a team.");
    return everyDataverse(c, (client) => teamDetail(client, name));
  },
  "GET /api/security/privileges": async (c) => {
    const role = c.query.get("role") ?? "";
    if (!role || role.length > 200) throw new HttpError(400, "Choose a role.");
    return everyDataverse(c, async (client) => {
      const r = (await listRoles(client)).find((x) => x.name === role);
      return r ? rolePrivileges(client, r.id) : null;
    });
  },
  // The roles to choose from for the access report, marking Microsoft's built-in ones.
  "GET /api/security/access/roles": async (c) => {
    const env = await dataverseEnv(c, c.query.get("environment"));
    const dv = dataverseReader(env.address, (await c.systems()).use(DATAVERSE));
    const [all, builtIn] = await Promise.all([rootRoles(dv), builtInRoles(dv)]);
    const roles = [...all.values()].map((r) => ({ name: r.name, builtIn: builtIn ? builtIn.has(r.id) : r.managed, managed: r.managed }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return { environment: env.name, roles };
  },
  // Role access report: each role's tables, the level per action and what it allows, as JSON, HTML or Excel.
  "GET /api/security/access": async (c) => {
    const env = await dataverseEnv(c, c.query.get("environment"));
    const which = (c.query.get("roles") ?? "custom").trim();
    const dv = dataverseReader(env.address, (await c.systems()).use(DATAVERSE));
    const [cat, all, builtIn] = await Promise.all([readCatalogue(dv), rootRoles(dv), builtInRoles(dv)]);
    let roles = [...all.values()];
    if (which === "custom") roles = roles.filter((r) => builtIn ? !builtIn.has(r.id) : !r.managed);
    else if (which !== "all") {
      const names = which.split("\n").map((n) => n.trim()).filter(Boolean);
      if (!names.length || names.length > 100) throw new HttpError(400, "Choose 1 to 100 roles.");
      const missing = names.filter((n) => !all.has(n.toLowerCase()));
      if (missing.length) throw new HttpError(404, `There's no role called ${missing.map((n) => "\"" + n + "\"").join(", ")} in ${env.name}.`);
      roles = names.map((n) => all.get(n.toLowerCase())!);
    }
    if (roles.length > 300) roles = roles.slice(0, 300);
    const report = await accessReport(dv, cat, roles, env.name);
    const format = c.query.get("format");
    const name = `role-access-${env.name}-${report.at.slice(0, 10)}`;
    if (format === "html") {
      const client = (await c.directory.clients()).find((x) => x.id === c.ctx.clientId)?.name;
      return { file: accessHtml(report, { ...(client ? { client } : {}), preparedBy: c.ctx.principal.name }), type: "text/html; charset=utf-8", name: `${name}.html` };
    }
    if (format === "xlsx") return { file: accessWorkbook(report), type: XLSX, name: `${name}.xlsx` };
    return report;
  },
  // Everyone in an Entra group, for teams linked to a group (Microsoft Graph, read only).
  "GET /api/security/group": async (c) => {
    const id = c.query.get("id") ?? "";
    assertGuid(id);
    try {
      const g = graphReader((await c.systems()).use(GRAPH));
      const rows = await g.all<{ displayName?: string; userPrincipalName?: string; mail?: string; "@odata.type"?: string }>(`groups/${id}/members?$select=displayName,userPrincipalName,mail&$top=999`, 5000);
      return { members: rows.map((m) => ({ name: m.displayName ?? "", login: m.userPrincipalName ?? m.mail ?? "", kind: (m["@odata.type"] ?? "").replace("#microsoft.graph.", "") })) };
    } catch (e) {
      if (e instanceof ConnectorError) return { error: e.kind === "permission" || e.kind === "sign-in" ? "Microsoft Graph didn't allow reading the group's members (it needs GroupMember.Read.All or Directory.Read.All)." : e.message };
      throw e;
    }
  },
  "POST /api/security/assign/plan": async (c) => {
    const b = (c.body ?? {}) as Record<string, unknown>;
    const request = requestOf(b);
    const ids = Array.isArray(b.environments) ? b.environments.filter((x): x is string => typeof x === "string").slice(0, 30) : [];
    if (!ids.length) throw new HttpError(400, "Choose at least one environment.");
    const hub = await c.systems();
    const plans = await Promise.all(ids.map(async (id) => {
      const env = await dataverseEnv(c, id);
      try {
        return { environment: { id: env.id, name: env.name, production: env.production }, ...(await planAssign(legacyClient(env, { hub, connector: DATAVERSE }), request)) };
      } catch (e) {
        return { environment: { id: env.id, name: env.name, production: env.production }, env: env.name, targets: [], problems: [(e as Error).message.split("\n")[0]!], warnings: [] };
      }
    }));
    return { plans };
  },
  /** One environment per request, so each is checked (and approved) on its own. Plans again first. */
  "POST /api/security/assign/apply": async (c) => {
    const b = (c.body ?? {}) as Record<string, unknown>;
    const env = await dataverseEnv(c, b.environment);
    const request = requestOf(b);
    const reason = reasonOf(b, "changing security roles");
    const hub = await c.systems();
    const plan = await planAssign(legacyClient(env, { hub, connector: DATAVERSE }), request);
    if (plan.problems.length) throw new HttpError(400, `Nothing was changed. ${plan.problems.join(" ")}`);
    const id = `${Date.now().toString(36)}${randomBytes(4).toString("hex")}`;
    const items = itemsOf(plan, id);
    if (!items.length) return { status: "nothing-to-change" };
    const write = assignWriter(hub, env, c.store, { actor: c.ctx.principal.name ?? c.ctx.principal.id, reason, kind: request.kind, name: request.name }, true);
    return { ...(await c.change(ROLE_ASSIGN, { environmentId: env.id, items, reason }, (item, _s, ticket) => write(item, ticket))), change: id, warnings: plan.warnings };
  },
  "GET /api/security/assign/list": async (c) => {
    const env = await dataverseEnv(c, c.query.get("environment"));
    const list = (await c.store.listRecords<AssignRecord>(assignCollection(env), 500)).map((r) => r.data).sort((a, b) => b.at.localeCompare(a.at)).slice(0, 50);
    return { changes: list.map((r) => ({ id: r.id, at: r.at, actor: r.actor, reason: r.reason, kind: r.kind, name: r.name, undoneAt: r.undoneAt, changes: r.changes.map((x) => ({ op: x.op, role: x.role, target: x.target, ok: x.ok })) })), canChange: can(c.ctx, c.access, "security.change") };
  },
  "GET /api/security/assign/record": async (c) => {
    const env = await dataverseEnv(c, c.query.get("environment"));
    const id = c.query.get("id") ?? "";
    const r = ID.test(id) ? await c.store.getRecord<AssignRecord>(assignCollection(env), id) : undefined;
    if (!r) throw new HttpError(404, "That change wasn't found.");
    return { file: assignWorkbook(r), type: XLSX, name: `role-change-${env.name}-${r.at.slice(0, 10)}.xlsx` };
  },
  "POST /api/security/assign/undo": async (c) => {
    const b = (c.body ?? {}) as Record<string, unknown>;
    const env = await dataverseEnv(c, b.environment);
    const reason = reasonOf(b, "undoing it");
    const id = typeof b.id === "string" ? b.id : "";
    const r = ID.test(id) ? await c.store.getRecord<AssignRecord>(assignCollection(env), id) : undefined;
    if (!r) throw new HttpError(404, "That change wasn't found (it may be from another environment).");
    if (r.undoneAt) throw new HttpError(400, `That change was already undone on ${r.undoneAt.slice(0, 16).replace("T", " ")}.`);
    const items = undoItems(r);
    if (!items.length) return { status: "nothing-to-change" };
    const write = assignWriter(await c.systems(), env, c.store, r, false);
    const out = await c.change(ROLE_ASSIGN_UNDO, { environmentId: env.id, items, reason }, (item, _s, ticket) => write(item, ticket));
    if (out.status === "applied") await markUndone(c.store, env, r.id, out.results);
    return out;
  }
};
