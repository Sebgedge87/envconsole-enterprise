/**
 * The module contract. Each module exports a ModuleManifest; the kernel builds routes, the menu,
 * jobs, reports and MCP tools from manifests only. Every route, page, job, report and tool names
 * a permission and the feature it belongs to, so entitlements and permissions apply everywhere.
 */

/** The plan a feature needs. Add-on features also need the client to have that add-on. */
export interface FeaturePlan {
  plan: "essentials" | "professional";
  addOn?: "business-central" | "sharepoint" | "assistant-mcp";
}

/** One sellable feature of a module. */
export interface FeatureDef extends FeaturePlan {
  id: string;
  name: string;
  useCases: string[];
}

/** A permission a module defines, such as `health.run`. */
export interface PermissionDef {
  id: string;
  name: string;
  description: string;
}

/** An HTTP route. `changesClientSystem` routes must go through the guarded change route. */
export interface RouteDef {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  permission: string;
  feature: string;
  changesClientSystem?: boolean;
}

/** A page in the shell's menu. */
export interface PageDef {
  route: string;
  title: string;
  group?: string;
  permission: string;
  feature: string;
}

/** A background job. */
export interface JobDef {
  id: string;
  schedule: "hourly" | "daily" | "monthly";
  /** The job's name in Settings › Schedules (default: the module's name). */
  name?: string;
  /** One sentence on what it does, for Settings › Schedules. */
  description?: string;
  permission: string;
  feature: string;
}

/** A report a module can produce. */
export interface ReportDef {
  id: string;
  name: string;
  audience: "internal" | "client" | "both";
  formats: string[];
  feature: string;
  /** What the report holds, in a sentence, for the Reports page. */
  description: string;
  /** The page it is made on (one of the module's pages). The Reports page links there. */
  page: string;
  /**
   * The GET route that makes it on demand, when it needs nothing more than the choices in `ask`.
   * Without one, the report is made on its page (it needs a live check or choices made there).
   * The chosen format goes in the `format` query value.
   */
  route?: string;
  /** What the person chooses first, and the query name each goes in. */
  ask?: { environment?: string; month?: string; period?: string };
  /**
   * What gathers the kept data the report is made from, so the Reports page can run it when there's
   * nothing to report on yet (the download answers 404 or 409, or `ready` says so).
   */
  run?: ReportRun;
}

/** How the Reports page runs a report's function first. */
export interface ReportRun {
  /** One of the module's POST routes. */
  route: string;
  /** The chosen environments go one call each as `{ environment }`, or in one call as `{ environments: [...] }`. Without it, one call covers the client. */
  environments?: "each" | "list";
  /** A GET route to poll while the run carries on in the background; it is finished when it no longer reports `status: "running"`. */
  poll?: string;
  /** A GET route (given the chosen environment) whose `runs` list is empty, or holds only incomplete runs, until there's something to report on. */
  ready?: string;
}

/** A tile a module adds to the client's overview, filled from what the console has kept (never a live read). */
export interface TileDef {
  id: string;
  name: string;
  /** The page the tile opens. */
  route: string;
  permission: string;
  feature: string;
}

/** A tool offered to the assistant and MCP clients. */
export interface McpToolDef {
  name: string;
  permission: string;
  feature: string;
}

/** What a module declares about itself. */
export interface ModuleManifest {
  id: string;
  version: string;
  name: string;
  dependsOn: string[];
  permissions: PermissionDef[];
  features: FeatureDef[];
  routes: RouteDef[];
  pages: PageDef[];
  jobs: JobDef[];
  reports: ReportDef[];
  /** Tiles for the client overview. Optional. */
  tiles?: TileDef[];
  mcpTools: McpToolDef[];
  useCases: string[];
}

const MODULE_ID = /^[a-z][a-z0-9-]{1,40}$/;
const PERMISSION_ID = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/;

/**
 * Checks a manifest on its own: ids well formed and unique, and every route, page, job, report and
 * tool naming one of its own features and a permission that is either its own or in `known`.
 * Returns the problems found (empty when it's sound).
 */
export function manifestProblems(m: ModuleManifest, known: ReadonlySet<string> = new Set()): string[] {
  const p: string[] = [];
  if (!MODULE_ID.test(m.id)) p.push(`Module id "${m.id}" isn't valid.`);
  const own = permissionProblems(m, p);
  const features = featureProblems(m, p);
  const check = (what: string, permission: string | undefined, feature: string | undefined) => {
    if (!permission) p.push(`${m.id}: ${what} has no permission.`);
    else if (!own.has(permission) && !known.has(permission)) p.push(`${m.id}: ${what} uses unknown permission "${permission}".`);
    if (!feature || !features.has(feature)) p.push(`${m.id}: ${what} names no feature of this module.`);
  };
  routeProblems(m, p, check);
  for (const x of m.pages) check(`page ${x.route}`, x.permission, x.feature);
  for (const x of m.jobs) check(`job ${x.id}`, x.permission, x.feature);
  for (const x of m.reports) reportProblems(m, x, features, p);
  for (const x of m.tiles ?? []) {
    check(`tile ${x.id}`, x.permission, x.feature);
    if (!m.pages.some((pg) => pg.route === x.route)) p.push(`${m.id}: tile ${x.id} opens ${x.route}, which isn't one of its pages.`);
  }
  for (const x of m.mcpTools) check(`tool ${x.name}`, x.permission, x.feature);
  return p;
}

/** Check the module's own permission ids; returns the set it declares. */
function permissionProblems(m: ModuleManifest, p: string[]): Set<string> {
  const own = new Set<string>();
  for (const perm of m.permissions) {
    if (!PERMISSION_ID.test(perm.id)) p.push(`${m.id}: permission "${perm.id}" isn't valid.`);
    if (own.has(perm.id)) p.push(`${m.id}: permission "${perm.id}" is declared twice.`);
    own.add(perm.id);
  }
  return own;
}

/** Check the module's features; returns the set of feature ids it declares. */
function featureProblems(m: ModuleManifest, p: string[]): Set<string> {
  const features = new Set<string>();
  for (const f of m.features) {
    if (features.has(f.id)) p.push(`${m.id}: feature "${f.id}" is declared twice.`);
    features.add(f.id);
    if (f.plan !== "essentials" && f.plan !== "professional") p.push(`${m.id}: feature "${f.id}" has no valid plan.`);
  }
  return features;
}

/** Check each route is unique, lives under the module's path and says whether it changes a client system. */
function routeProblems(m: ModuleManifest, p: string[], check: (what: string, permission: string | undefined, feature: string | undefined) => void): void {
  const seenRoutes = new Set<string>();
  for (const r of m.routes) {
    const key = `${r.method} ${r.path}`;
    if (seenRoutes.has(key)) p.push(`${m.id}: route ${key} is declared twice.`);
    seenRoutes.add(key);
    if (!r.path.startsWith(`/api/${m.id}/`)) p.push(`${m.id}: route ${key} must live under /api/${m.id}/.`);
    if (r.method !== "GET" && r.changesClientSystem === undefined) p.push(`${m.id}: route ${key} must say whether it changes a client system.`);
    check(`route ${key}`, r.permission, r.feature);
  }
}

/** Check a report names a feature, page, routes and formats that the module really has. */
function reportProblems(m: ModuleManifest, x: ModuleManifest["reports"][number], features: Set<string>, p: string[]): void {
  const hasRoute = (method: string, path: string) => m.routes.some((r) => r.method === method && r.path === path);
  if (!features.has(x.feature)) p.push(`${m.id}: report ${x.id} names no feature of this module.`);
  if (!m.pages.some((pg) => pg.route === x.page.split("?")[0])) p.push(`${m.id}: report ${x.id} is made on ${x.page}, which isn't one of its pages.`);
  if (x.route && !hasRoute("GET", x.route)) p.push(`${m.id}: report ${x.id} uses ${x.route}, which isn't one of its GET routes.`);
  if (x.run && !hasRoute("POST", x.run.route)) p.push(`${m.id}: report ${x.id} runs ${x.run.route}, which isn't one of its POST routes.`);
  for (const g of [x.run?.poll, x.run?.ready]) if (g && !hasRoute("GET", g)) p.push(`${m.id}: report ${x.id} reads ${g}, which isn't one of its GET routes.`);
  if (!x.formats.length) p.push(`${m.id}: report ${x.id} has no format.`);
}
