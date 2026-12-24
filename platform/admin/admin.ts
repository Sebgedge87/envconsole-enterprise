/**
 * The admin module: clients, environments, roles and assignments, plan and entitlements, branding,
 * and the audit log. It is part of the platform core, declared with a manifest like any module, so
 * its routes get the same checks. Nothing here touches a client system.
 */
import { cancelApproval, decideApproval, listApprovals } from "../changes/approvals.js";
import { ITEM_LIMITS, type Risk } from "../changes/changes.js";
import { verifyAudit, writeAudit, type AuditEntry } from "../audit/audit.js";
import { forgetTenant } from "../connect/delegated.js";
import { ConnectionError, getConnection, saveConnection, type Connection, type ConnectorState } from "../connect/connections.js";
import { DirectoryError, type Environment } from "../directory/directory.js";
import { placesUsed, type ClientEntitlement } from "../entitlements/entitlements.js";
import type { RouteHandler } from "../http/server.js";
import { HttpError } from "../http/server.js";
import { can, visibleClients, type Assignment, type Role } from "../identity/permissions.js";
import { normaliseAddress } from "../kernel/address.js";
import type { ModuleManifest, RouteDef } from "../kernel/manifest.js";

const F = "admin";
const get = (path: string, permission: string): RouteDef => ({ method: "GET", path: `/api/admin/${path}`, permission, feature: F });
const change = (method: RouteDef["method"], path: string, permission: string): RouteDef => ({ method, path: `/api/admin/${path}`, permission, feature: F, changesClientSystem: false });

/** The admin module's manifest. */
export const ADMIN_MANIFEST: ModuleManifest = {
  id: "admin",
  version: "1.0.0",
  name: "Admin",
  dependsOn: [],
  permissions: [],
  features: [{ id: F, name: "Organisation admin", plan: "essentials", useCases: ["overview", "environments", "approvals", "activity", "help", "access", "reports"] }],
  routes: [
    get("clients", "client.read"),
    change("POST", "clients", "client.create"),
    change("PATCH", "clients", "client.manage"),
    change("DELETE", "clients", "client.create"),
    get("environments", "client.read"),
    change("POST", "environments", "client.manage"),
    change("PATCH", "environments", "client.manage"),
    change("DELETE", "environments", "client.manage"),
    get("roles", "org.roles.manage"),
    change("PUT", "roles", "org.roles.manage"),
    get("assignments", "org.users.manage"),
    change("POST", "assignments", "org.users.manage"),
    change("DELETE", "assignments", "org.users.manage"),
    change("POST", "client-contacts", "client.contacts.manage"),
    get("plan", "org.billing.read"),
    change("PUT", "plan", "org.manage"),
    get("places", "org.billing.read"),
    get("entitlement", "client.read"),
    change("PUT", "entitlement", "modules.manage"),
    get("branding", "org.branding.manage"),
    change("PUT", "branding", "org.branding.manage"),
    get("connection", "client.read"),
    change("PUT", "connection", "client.manage"),
    get("approvals", "client.read"),
    get("approvals/waiting", "client.read"),
    change("POST", "approvals/decide", "changes.approve"),
    change("POST", "approvals/cancel", "client.read"),
    get("schedules", "client.read"),
    change("PUT", "schedules", "client.manage"),
    change("POST", "schedules/run", "client.manage"),
    get("risk", "client.read"),
    change("PUT", "risk", "org.manage"),
    get("audit", "org.audit.read"),
    get("audit/verify", "org.audit.read"),
    get("audit/export", "org.audit.export")
  ],
  pages: [
    { route: "#/overview", title: "Overview", permission: "client.read", feature: F },
    { route: "#/reports", title: "Reports", group: "Shared", permission: "client.read", feature: F },
    { route: "#/exec", title: "Executive dashboard", group: "Shared", permission: "client.read", feature: F },
    { route: "#/help", title: "Help", group: "Shared", permission: "client.read", feature: F },
    { route: "#/admin/clients", title: "Clients", group: "Admin", permission: "client.create", feature: F },
    { route: "#/admin/roles", title: "Roles & permissions", group: "Admin", permission: "org.roles.manage", feature: F },
    { route: "#/admin/people", title: "Users & groups", group: "Admin", permission: "org.users.manage", feature: F },
    { route: "#/admin/modules", title: "Modules", group: "Admin", permission: "modules.manage", feature: F },
    { route: "#/admin/branding", title: "Branding", group: "Admin", permission: "org.branding.manage", feature: F },
    { route: "#/admin/approvals", title: "Approvals", group: "Admin", permission: "client.read", feature: F },
    { route: "#/admin/schedules", title: "Schedules", group: "Admin", permission: "client.manage", feature: F },
    { route: "#/admin/audit", title: "Audit log", group: "Admin", permission: "org.audit.read", feature: F },
    { route: "#/admin/billing", title: "Licences & billing", group: "Admin", permission: "org.billing.read", feature: F }
  ],
  jobs: [],
  reports: [],
  mcpTools: [],
  useCases: ["overview", "environments", "approvals", "activity", "help", "access", "reports"]
};

type Body = Record<string, unknown>;

function obj(body: unknown): Body {
  if (!body || typeof body !== "object" || Array.isArray(body) || Buffer.isBuffer(body)) throw new HttpError(400, "Send a JSON object.");
  return body as Body;
}

function str(b: Body, key: string, required = true): string | undefined {
  const v = b[key];
  if (v === undefined || v === null || v === "") {
    if (required) throw new HttpError(400, `"${key}" is needed.`);
    return undefined;
  }
  if (typeof v !== "string") throw new HttpError(400, `"${key}" must be text.`);
  return v;
}

function strings(b: Body, key: string): string[] {
  const v = b[key] ?? [];
  if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) throw new HttpError(400, `"${key}" must be a list of text.`);
  return v as string[];
}

function needClient(clientId: string | undefined): string {
  if (!clientId) throw new HttpError(400, "Choose a client first.");
  return clientId;
}

const MONTH = /^\d{4}(0[1-9]|1[0-2])$/;
/** The most months one audit read covers. */
const MAX_MONTHS = 24;

function months(q: URLSearchParams): string[] {
  const from = q.get("from") ?? q.get("month");
  const to = q.get("to") ?? from;
  if (!from || !to || !MONTH.test(from) || !MONTH.test(to) || from > to) throw new HttpError(400, "Give month=YYYYMM, or from and to.");
  const out: string[] = [];
  let y = Number(from.slice(0, 4));
  let m = Number(from.slice(4));
  while (out.length < MAX_MONTHS) {
    const id = `${y}${String(m).padStart(2, "0")}`;
    out.push(id);
    if (id === to) break;
    if (++m > 12) {
      m = 1;
      y++;
    }
  }
  return out;
}

async function entries(store: Parameters<RouteHandler>[0]["store"], ms: string[], scope:string|null): Promise<AuditEntry[]> {
  const out: AuditEntry[] = [];
  for (const m of ms) out.push(...(await store.listRecords<AuditEntry>(`audit/${m}`, 1_000_000)).map((r) => r.data));
  if (scope==="signins") return out.filter(e=>e.what==="hosted.signed-in" || e.what==="connection.signed-in" || e.what==="connection.signed-out");
  if (scope==="access") return out.filter(e=>e.what==="console.access" || e.what==="hosted.signed-in");
  if (scope && scope!=="all") throw new HttpError(400,"Unknown audit filter.");
  return out;
}

const csvCell = (v: unknown) => {
  let s;
  if (v === undefined) s = "";
  else if (typeof v === "string") s = v;
  else s = JSON.stringify(v);
  // A leading = + - @ would run as a formula in Excel.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** Writes audit entries as CSV, with formula-like values made safe for Excel. */
export function auditCsv(list: AuditEntry[]): string {
  const cols: (keyof AuditEntry)[] = ["seq", "at", "who", "whoKind", "what", "clientId", "environment", "reason", "result", "detail", "hash"];
  return [cols.join(","), ...list.map((e) => cols.map((c) => csvCell(e[c])).join(","))].join("\r\n") + "\r\n";
}

/** The admin module's route handlers, keyed by "METHOD path". */
export const ADMIN_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/admin/clients": async ({ ctx, directory, access }) => {
    const all = await directory.clients();
    const visible = new Set(visibleClients(ctx, access, all.map((c) => c.id)));
    return all.filter((c) => visible.has(c.id));
  },
  "POST /api/admin/clients": async ({ directory, body }) => {
    const b = obj(body);
    return directory.createClient({ id: str(b, "id") as string, name: str(b, "name") as string, ...(str(b, "tenantId", false) ? { tenantId: str(b, "tenantId") as string } : {}), isTest: b.isTest === true });
  },
  "PATCH /api/admin/clients": async ({ ctx, directory, body }) => {
    const b = obj(body);
    const valueFor = () => {
      if (b.logo === null) return { logo: null };
      if (str(b, "logo", false)) return { logo: str(b, "logo") as string };
      return {};
    };
    return directory.updateClient(needClient(ctx.clientId), {
      ...(str(b, "name", false) ? { name: str(b, "name") as string } : {}),
      ...valueFor(),
      ...(typeof b.contact === "string" ? { contact: b.contact } : {}),
      ...(typeof b.isTest === "boolean" ? { isTest: b.isTest } : {})
    });
  },
  // Deletes the client from the console and forgets your own sign-in to its tenant. Client systems are not touched.
  "DELETE /api/admin/clients": async ({ ctx, directory, store, body }) => {
    const id = needClient(ctx.clientId);
    if (obj(body).confirm !== id) throw new HttpError(400, "Type the client's id to confirm.");
    const tenant = (await getConnection(store, id))?.tenantId ?? (await directory.client(id))?.tenantId;
    const out = await directory.removeClient(id);
    const signedOut = tenant ? await forgetTenant(store, ctx, ctx.principal.id, tenant) : false;
    return { ...out, signedOut };
  },
  "GET /api/admin/environments": async ({ ctx, directory }) => directory.environments(needClient(ctx.clientId)),
  "PATCH /api/admin/environments": async ({ ctx, directory, body, access }) => {
    const b = obj(body);
    // Production changes need approval, so only an organisation admin can say an environment isn't production.
    if (b.production === false && !can(ctx, access, "org.manage")) {
      const now = (await directory.environments(needClient(ctx.clientId))).find((e) => e.id === b.id);
      if (now?.production) throw new HttpError(403, "Only an organisation admin can mark a production environment as not production.");
    }
    return directory.updateEnvironment(needClient(ctx.clientId), str(b, "id") as string, { ...(str(b, "name", false) ? { name: str(b, "name") as string } : {}), ...(typeof b.production === "boolean" ? { production: b.production } : {}) });
  },
  // Removes an environment from the console's list. Nothing in the client's systems changes.
  "DELETE /api/admin/environments": async ({ ctx, directory, body }) => directory.removeEnvironment(needClient(ctx.clientId), str(obj(body), "id") as string),
  "POST /api/admin/environments": async ({ ctx, directory, body }) => {
    const b = obj(body);
    const kind = str(b, "kind") as Environment["kind"];
    if (!["dataverse", "business-central", "sharepoint", "azure"].includes(kind)) throw new HttpError(400, "Unknown kind of environment.");
    const read = normaliseAddress(kind, str(b, "address") as string);
    if ("problem" in read) throw new HttpError(400, read.problem);
    return directory.addEnvironment({
      id: str(b, "id") as string,
      clientId: needClient(ctx.clientId),
      name: str(b, "name") as string,
      kind,
      address: read.address,
      production: b.production === true,
      ...(str(b, "group", false) ? { group: str(b, "group") as string } : {}),
      ...(b.reasonRequired === true ? { reasonRequired: true } : {})
    });
  },
  "GET /api/admin/roles": async ({ directory }) => directory.roles(),
  "PUT /api/admin/roles": async ({ directory, body }) => {
    const b = obj(body);
    const role: Role = { id: str(b, "id") as string, name: str(b, "name") as string, permissions: strings(b, "permissions"), ...(b.clientOnly === true ? { clientOnly: true } : {}) };
    await directory.saveRole(role);
    return role;
  },
  "GET /api/admin/assignments": async ({ access }) => access.assignments,
  "POST /api/admin/assignments": async ({ directory, body }) => {
    const b = obj(body);
    const a: Assignment = { principal: str(b, "principal") as string, roleId: str(b, "roleId") as string, ...(str(b, "clientId", false) ? { clientId: str(b, "clientId") as string } : {}) };
    await directory.assign(a);
    return a;
  },
  "DELETE /api/admin/assignments": async ({ directory, body }) => {
    const b = obj(body);
    await directory.unassign({ principal: str(b, "principal") as string, roleId: str(b, "roleId") as string, ...(str(b, "clientId", false) ? { clientId: str(b, "clientId") as string } : {}) });
    return { ok: true };
  },
  // A client admin can give people at their client a client contact role, for that client only.
  "POST /api/admin/client-contacts": async ({ ctx, directory, body }) => {
    const b = obj(body);
    const clientId = needClient(ctx.clientId);
    const roleId = str(b, "roleId") as string;
    const role = (await directory.roles()).find((r) => r.id === roleId);
    if (!role?.clientOnly) throw new HttpError(400, "Only client contact roles can be given here.");
    const a: Assignment = { principal: str(b, "principal") as string, roleId, clientId };
    await directory.assign(a);
    return a;
  },
  "GET /api/admin/approvals": async ({ ctx, store, access }) => {
    const clientId = needClient(ctx.clientId);
    return { approvals: await listApprovals(store, clientId), canDecide: can(ctx, access, "changes.approve") };
  },
  // How many requests wait for a decision, for the count beside Approvals in the menu.
  "GET /api/admin/approvals/waiting": async ({ ctx, store }) => {
    const clientId = needClient(ctx.clientId);
    return { waiting: (await listApprovals(store, clientId)).filter((a) => a.status === "pending").length };
  },
  // The person who asked withdraws their request before it's decided.
  "POST /api/admin/approvals/cancel": async ({ ctx, store, body }) => {
    const b = obj(body);
    const clientId = needClient(ctx.clientId);
    const id = str(b, "id") as string;
    if (!(await listApprovals(store, clientId)).some((a) => a.id === id)) throw new HttpError(404, "There's no such request for this client.");
    const cancelled = await cancelApproval(store, ctx, id);
    await writeAudit(store, ctx, { what: "approval.cancelled", clientId, environment: cancelled.environmentId, result: "ok", detail: { id, kind: cancelled.kind } });
    return cancelled;
  },
  // Approving carries the change out at once (answer E), as the person who asked, and records how it went.
  "POST /api/admin/approvals/decide": async ({ ctx, store, body, apply, selfApprove }) => {
    const b = obj(body);
    const clientId = needClient(ctx.clientId);
    const id = str(b, "id") as string;
    if (typeof b.approve !== "boolean") throw new HttpError(400, '"approve" must be true or false.');
    const mine = (await listApprovals(store, clientId)).some((a) => a.id === id);
    if (!mine) throw new HttpError(404, "There's no such request for this client.");
    const decided = await decideApproval(store, ctx, id, b.approve, str(b, "note", false), { selfApprove });
    await writeAudit(store, ctx, { what: b.approve ? "approval.approved" : "approval.rejected", clientId, environment: decided.environmentId, result: "ok", detail: { id, kind: decided.kind, ...(decided.selfApproved ? { selfApproved: true } : {}), ...(decided.approvalsNeeded ? { approvals: `${decided.approvals?.length ?? 0} of ${decided.approvalsNeeded}` } : {}) } });
    // A change needing two approvers waits, still pending, until the second.
    return b.approve && decided.status === "approved" ? apply(decided) : decided;
  },
  // Scheduled jobs for the current client: what runs, when, and how the last run went.
  "GET /api/admin/schedules": async ({ schedules, access, ctx }) => ({ jobs: await schedules.list(), canManage: can(ctx, access, "client.manage") }),
  "PUT /api/admin/schedules": async ({ ctx, store, body, schedules }) => {
    const b = obj(body);
    const clientId = needClient(ctx.clientId);
    const key = str(b, "key") as string;
    if (typeof b.on !== "boolean" || !Number.isInteger(b.hour) || (b.hour as number) < 0 || (b.hour as number) > 23) throw new HttpError(400, '"on" must be true or false, and "hour" 0 to 23.');
    await schedules.set(key, { on: b.on, hour: b.hour as number });
    await writeAudit(store, ctx, { what: "schedule.changed", clientId, result: "ok", detail: { key, on: b.on, hour: b.hour } });
    return { jobs: await schedules.list() };
  },
  "POST /api/admin/schedules/run": async ({ ctx, store, body, schedules }) => {
    const b = obj(body);
    const clientId = needClient(ctx.clientId);
    const key = str(b, "key") as string;
    const run = await schedules.run(key);
    await writeAudit(store, ctx, { what: "schedule.run", clientId, result: run.ok ? "ok" : "failed", detail: { key, ...(run.error ? { error: run.error } : {}) } });
    return run;
  },
  "GET /api/admin/risk": async ({ store }) => ({ limits: ITEM_LIMITS, overrides: JSON.parse((await store.getState("risk-overrides")) ?? "{}") as Record<string, Risk> }),
  "PUT /api/admin/risk": async ({ ctx, store, body }) => {
    const b = obj(body);
    const overrides: Record<string, Risk> = {};
    for (const [k, v] of Object.entries(b)) {
      if (!/^[a-z][a-z0-9.-]{1,80}$/.test(k) || !["low", "medium", "high"].includes(String(v))) throw new HttpError(400, `"${k}" needs a risk of low, medium or high.`);
      overrides[k] = v as Risk;
    }
    await store.putState("risk-overrides", JSON.stringify(overrides));
    await writeAudit(store, ctx, { what: "org.risk.changed", result: "ok", detail: overrides });
    return { overrides };
  },
  "GET /api/admin/connection": async ({ ctx, store }) => {
    const clientId = needClient(ctx.clientId);
    const connection = await getConnection(store, clientId);
    const raw = await store.getState(`connection-status/${clientId}`);
    const partner = process.env.PCX_PARTNER_APP_ID;
    return {
      connection: connection ?? null,
      status: raw ? (JSON.parse(raw) as { checkedAt: string; states: ConnectorState[] }) : null,
      // The link the client's admin opens to consent to the partner's app in their tenant.
      consentUrl: connection?.route === "partner-app" && partner && /^[0-9a-f-]{36}$/i.test(partner) ? `https://login.microsoftonline.com/${encodeURIComponent(connection.tenantId)}/adminconsent?client_id=${partner}` : null
    };
  },
  "PUT /api/admin/connection": async ({ ctx, store, body, access, directory }) => {
    const b = obj(body);
    // A client admin can't point this client at another tenant: only an organisation admin can change the tenant.
    const recorded = (await directory.client(needClient(ctx.clientId)))?.tenantId;
    if (recorded && typeof b.tenantId === "string" && b.tenantId.toLowerCase() !== recorded.toLowerCase() && !can(ctx, access, "org.manage"))
      throw new HttpError(403, "This client's tenant is set on the client. Ask an organisation admin to change it.");
    const c: Connection = {
      clientId: needClient(ctx.clientId),
      tenantId: str(b, "tenantId") as string,
      route: str(b, "route") as Connection["route"],
      ...(str(b, "appClientId", false) ? { appClientId: str(b, "appClientId") as string } : {}),
      ...(str(b, "credentialName", false) ? { credentialName: str(b, "credentialName") as string } : {}),
      ...(str(b, "credentialKind", false) ? { credentialKind: str(b, "credentialKind") as "secret" | "certificate" } : {})
    };
    try {
      await saveConnection(store, ctx, c);
    } catch (e) {
      if (e instanceof ConnectionError) throw new HttpError(400, e.message);
      throw e;
    }
    return getConnection(store, c.clientId);
  },
  "GET /api/admin/plan": async ({ directory }) => directory.plan(),
  "PUT /api/admin/plan": async ({ directory, body }) => {
    const b = obj(body);
    const p = { plan: str(b, "plan") as "essentials" | "professional", ...(str(b, "trialEndsAt", false) ? { trialEndsAt: str(b, "trialEndsAt") as string } : {}) };
    await directory.setPlan(p);
    return p;
  },
  "GET /api/admin/places": async ({ directory }) => {
    const clients = await directory.clients();
    const ents = await Promise.all(clients.map((c) => directory.entitlement(c.id)));
    const used = placesUsed(ents, (await directory.allEnvironments()).map((e) => ({ clientId: e.clientId, production: e.production })));
    return { used: used.length, clients: used };
  },
  "GET /api/admin/entitlement": async ({ ctx, directory }) => directory.entitlement(needClient(ctx.clientId)),
  "PUT /api/admin/entitlement": async ({ ctx, directory, body }) => {
    const b = obj(body);
    const modulesOff = strings(b, "modulesOff");
    if (modulesOff.includes("admin")) throw new HttpError(400, "Admin can't be switched off.");
    const e: ClientEntitlement = { clientId: needClient(ctx.clientId), addOns: strings(b, "addOns") as ClientEntitlement["addOns"], modulesOff };
    await directory.setEntitlement(e);
    return e;
  },
  "GET /api/admin/branding": async ({ directory }) => directory.branding(),
  "PUT /api/admin/branding": async ({ directory, body }) => {
    const b = obj(body);
    const level = (str(b, "level", false) ?? "tinted") as "tinted" | "header" | "neutral";
    const branding = {
      productName: str(b, "productName", false) ?? "",
      colour: str(b, "colour") as string,
      level,
      ...(str(b, "supportUrl", false) ? { supportUrl: str(b, "supportUrl") as string } : {}),
      ...(str(b, "logo", false) ? { logo: str(b, "logo") as string } : {})
    };
    await directory.setBranding(branding);
    return directory.branding();
  },
  "GET /api/admin/audit": async ({ store, query }) => (await entries(store, months(query),query.get("scope"))).reverse().slice(0, 2000),
  "GET /api/admin/audit/verify": async ({ store, query }) => verifyAudit(store, months(query)),
  "GET /api/admin/audit/export": async ({ store, query }) => {
    const ms = months(query);
    const scope = query.get("scope");
    let tag;
    if (scope === "signins") tag = "signins-";
    else if (scope === "access") tag = "access-";
    else tag = "";
    return { file: auditCsv(await entries(store, ms, scope)), type: "text/csv; charset=utf-8", name: `audit-${tag}${ms[0]}-${ms[ms.length - 1]}.csv` };
  }
};

export { DirectoryError };
