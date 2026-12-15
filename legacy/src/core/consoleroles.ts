/**
 * What a person may do in the console itself, on top of their Dataverse security roles.
 * On the hosted site these come from Entra app roles on the console's app registration;
 * on your own machine you're the only user and have every role.
 *
 *   Viewer:   look at everything, change nothing.
 *   Operator: also make changes in environments (switch flows and plug-ins, jobs, variables, auditing…).
 *   Admin:    also see who signed in and what they did (the Access page) and change the console's settings.
 *
 * Dataverse still checks its own privileges on every call, so a role here never grants more than
 * the person's Dataverse roles allow.
 */
export type ConsoleRole = "viewer" | "operator" | "admin";

/** The app role values on the app registration (what's in the token's "roles" claim). */
export const ROLE_VALUES: Record<ConsoleRole, string> = { admin: "EnvConsole.Admin", operator: "EnvConsole.Operator", viewer: "EnvConsole.Viewer" };
/** The console roles' names to show people: Admin, Operator, Viewer. */
export const ROLE_NAMES: Record<ConsoleRole, string> = { admin: "Admin", operator: "Operator", viewer: "Viewer" };
/** The console roles in order, so a check can ask "at least Operator". */
export const RANK: Record<ConsoleRole, number> = { viewer: 1, operator: 2, admin: 3 };

/** Whether a value is one of the console roles (viewer, operator, admin). */
export function isConsoleRole(v: unknown): v is ConsoleRole {
  return v === "viewer" || v === "operator" || v === "admin";
}

/** The highest console role in a token's roles claim; `fallback` when it has none. */
export function roleFromClaims(roles: string[], fallback: ConsoleRole | "none"): ConsoleRole | undefined {
  const held = (Object.keys(ROLE_VALUES) as ConsoleRole[]).filter((r) => roles.some((x) => x.toLowerCase() === ROLE_VALUES[r].toLowerCase()));
  if (held.length) return held.sort((a, b) => RANK[b] - RANK[a])[0];
  return fallback === "none" ? undefined : fallback;
}

/** Requests that change the console itself, or show everyone's sign-ins: Admin only. */
const ADMIN_PATHS = [/^\/api\/account\//, /^\/api\/access\/log(\.xlsx)?$/, /^\/api\/auditexplorer\/exports$/, /^\/api\/saved(\/clear)?$/, /^\/api\/cli\/run$/, /^\/api\/checklists\/(upload|paths)$/, /^\/api\/readerapp(\/test|\/clear)?$/, /^\/api\/clients\/(create|switch|remove)$/, /^\/api\/cmdb\/approved$/, /^\/api\/changes\/schedule$/, /^\/api\/usage\/appinsights$/, /^\/api\/digest\/sources$/, /^\/api\/improvements\/settings$/, /^\/api\/assistant\/(settings|test|clear)$/];
/** POST requests open to everyone: ones that only read, and saving your own profile. */
const READ_POSTS = new Set(["/api/usersettings/preview", "/api/profile", "/api/cascade", "/api/datamodel/check", "/api/datamodel/report", "/api/rolebuilder/add-tables", "/api/rolebuilder/export", "/api/rolebuilder/plan", "/api/handover/plan", "/api/security/assign/plan", "/api/export/xlsx", "/api/cmdb/discover", "/api/changes/run", "/api/expiring/run", "/api/messagecenter/run", "/api/monthly/run", "/api/reports/recent", "/api/assistant/ask", "/api/assistant/run", "/api/xlsx/read", "/api/xlsx/build"]);

/** The least role a request needs. Reading is Viewer; changes are Operator; console settings are Admin. */
export function requiredRole(method: string, path: string): ConsoleRole {
  if (ADMIN_PATHS.some((re) => re.test(path))) return "admin";
  if ((path === "/api/branding" || path === "/api/layers/permitted") && method !== "GET") return "admin";
  if (method === "GET" || method === "HEAD" || READ_POSTS.has(path)) return "viewer";
  return "operator";
}
