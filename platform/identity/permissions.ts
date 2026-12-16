/**
 * Permissions and roles. A role is a list of permissions; an assignment gives a person a role for
 * the whole organisation or for one client. `can` is the only check: routes, pages, jobs, reports
 * and tools all ask it.
 */
import type { TenantContext } from "../tenancy/context.js";

/** The permissions the platform core defines (pack 1, part 4). */
export const CORE_PERMISSIONS = [
  "org.manage",
  "org.users.manage",
  "client.contacts.manage",
  "org.roles.manage",
  "org.branding.manage",
  "org.billing.read",
  "org.audit.read",
  "org.audit.export",
  "client.create",
  "client.manage",
  "client.read",
  "modules.manage",
  "changes.approve"
] as const;

/** A role: a named list of permissions. `*` grants everything; `health.*` grants every `health.` permission. */
export interface Role {
  id: string;
  name: string;
  permissions: string[];
  builtIn?: boolean;
  /** Client contact roles can only be assigned for one client. */
  clientOnly?: boolean;
}

/** A role given to a person, for the organisation or one client. */
export interface Assignment {
  principal: string;
  roleId: string;
  clientId?: string;
}

/** The built-in roles. Organisations build their own from the same permissions. */
export const BUILT_IN_ROLES: Role[] = [
  { id: "org-admin", name: "Organisation admin", permissions: ["*"], builtIn: true },
  { id: "client-admin", name: "Client admin", permissions: ["client.read", "client.manage", "client.contacts.manage", "changes.approve", "*.read", "*.run", "*.change"], builtIn: true },
  { id: "consultant", name: "Consultant", permissions: ["client.read", "*.read", "*.run", "*.change"], builtIn: true },
  { id: "account-manager", name: "Account manager", permissions: ["client.read", "*.read", "reports.publish"], builtIn: true },
  { id: "viewer", name: "Viewer", permissions: ["client.read", "*.read"], builtIn: true },
  { id: "client-reader", name: "Client reader", permissions: ["reports.client.read"], builtIn: true, clientOnly: true },
  { id: "client-viewer", name: "Client viewer", permissions: ["reports.client.read", "findings.client.read", "dashboards.client.read"], builtIn: true, clientOnly: true }
];

/**
 * Whether one granted pattern covers a permission: exact, `*`, `prefix.*`, or `*.suffix`.
 * `*.read` and the like cover module permissions only: organisation admin (`org.*`) has to be granted by name.
 */
export function grants(pattern: string, permission: string): boolean {
  if (pattern === "*" || pattern === permission) return true;
  if (pattern.endsWith(".*")) return permission.startsWith(pattern.slice(0, -1));
  if (pattern.startsWith("*.")) return permission.startsWith("org.") ? false : permission.endsWith(pattern.slice(1));
  return false;
}

/** The roles and assignments `can` checks against, for one organisation. */
export interface AccessModel {
  roles: Role[];
  assignments: Assignment[];
}

/**
 * Whether the person in `ctx` has `permission`, for `clientId` when given (else the context's client).
 * Organisation-wide assignments count for every client; client assignments only for that client.
 * Client contacts never get organisation-wide permissions, whatever they're assigned.
 */
export function can(ctx: TenantContext, model: AccessModel, permission: string, clientId = ctx.clientId): boolean {
  const roles = new Map(model.roles.map((r) => [r.id, r]));
  for (const a of model.assignments) {
    if (a.principal !== ctx.principal.id && !ctx.principal.groups?.includes(a.principal)) continue;
    const role = roles.get(a.roleId);
    if (!role) continue;
    if (ctx.principal.kind === "contact" && (!a.clientId || !role.clientOnly)) continue;
    if (role.clientOnly && !a.clientId) continue;
    if (a.clientId && a.clientId !== clientId) continue;
    if (role.permissions.some((p) => grants(p, permission))) return true;
  }
  return false;
}

/** The clients a person can see: every client for an organisation-wide `client.read`, else those assigned. */
export function visibleClients(ctx: TenantContext, model: AccessModel, allClients: string[]): string[] {
  // With no client, only organisation-wide assignments can grant client.read.
  if (can({ ...ctx, clientId: undefined }, model, "client.read", undefined)) return [...allClients];
  const mine = new Set(model.assignments.filter((a) => (a.principal === ctx.principal.id || ctx.principal.groups?.includes(a.principal)) && a.clientId && (ctx.principal.kind !== "contact" || model.roles.some(r=>r.id===a.roleId && r.clientOnly))).map((a) => a.clientId as string));
  return allClients.filter((c) => mine.has(c));
}
