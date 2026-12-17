/**
 * The module registry: holds every module's manifest, refuses unsound ones before the server starts,
 * and answers "what can this person see and use for this client" from manifests, permissions and
 * entitlements together.
 */
import { isOn, type ClientEntitlement, type OrgPlan } from "../entitlements/entitlements.js";
import { can, CORE_PERMISSIONS, type AccessModel } from "../identity/permissions.js";
import type { TenantContext } from "../tenancy/context.js";
import { manifestProblems, type FeatureDef, type ModuleManifest, type PageDef, type ReportDef, type RouteDef } from "./manifest.js";

/** Raised when manifests don't fit together; lists every problem. */
export class ManifestError extends Error {
  constructor(readonly problems: string[]) {
    super(`Modules can't start:\n- ${problems.join("\n- ")}`);
    this.name = "ManifestError";
  }
}

/** What the registry needs to know about the organisation and client to decide what's on. */
export interface Entitled {
  org: OrgPlan;
  client: ClientEntitlement;
  now?: Date;
}

/** The registry of modules for one running server. */
export class ModuleRegistry {
  private readonly modules = new Map<string, ModuleManifest>();

  /** Loads manifests; throws a ManifestError listing every problem if any manifest is unsound. */
  constructor(manifests: ModuleManifest[]) {
    const problems: string[] = [];
    const known = new Set<string>(CORE_PERMISSIONS);
    for (const m of manifests) for (const p of m.permissions) known.add(p.id);
    for (const m of manifests) {
      if (this.modules.has(m.id)) problems.push(`Module "${m.id}" is loaded twice.`);
      this.modules.set(m.id, m);
      problems.push(...manifestProblems(m, known));
    }
    for (const m of manifests) for (const d of m.dependsOn) if (!this.modules.has(d)) problems.push(`${m.id} depends on "${d}", which isn't loaded.`);
    if (problems.length) throw new ManifestError(problems);
  }

  /** Every loaded manifest. */
  list(): ModuleManifest[] {
    return [...this.modules.values()];
  }

  /** Every permission id: the core's and every module's. */
  permissions(): string[] {
    return [...CORE_PERMISSIONS, ...this.list().flatMap((m) => m.permissions.map((p) => p.id))];
  }

  /** The feature a module item belongs to. */
  feature(moduleId: string, featureId: string): FeatureDef | undefined {
    return this.modules.get(moduleId)?.features.find((f) => f.id === featureId);
  }

  /** Whether a module's feature is on for the client. */
  featureOn(moduleId: string, featureId: string, e: Entitled): boolean {
    const f = this.feature(moduleId, featureId);
    return !!f && isOn(f, moduleId, e.org, e.client, e.now);
  }

  /** Finds the route for a method and path. */
  route(method: string, path: string): { module: ModuleManifest; route: RouteDef } | undefined {
    for (const m of this.modules.values()) {
      const r = m.routes.find((x) => x.method === method && x.path === path);
      if (r) return { module: m, route: r };
    }
    return undefined;
  }

  /**
   * Decides a request: 404 for an unknown route, 403 when the feature is off for the client (hidden,
   * as if it weren't there to them) or the person lacks the permission, otherwise allowed.
   */
  authorise(ctx: TenantContext, access: AccessModel, e: Entitled, method: string, path: string): { status: 200 | 403 | 404; reason?: string; route?: RouteDef } {
    const hit = this.route(method, path);
    if (!hit) return { status: 404 };
    if (!this.featureOn(hit.module.id, hit.route.feature, e)) return { status: 403, reason: "Not available for this client." };
    if (!can(ctx, access, hit.route.permission)) return { status: 403, reason: `Needs the ${hit.route.permission} permission.` };
    return { status: 200, route: hit.route };
  }

  /** The menu for a person and client: pages whose feature is on and whose permission the person has. */
  menu(ctx: TenantContext, access: AccessModel, e: Entitled): (PageDef & { module: string })[] {
    return this.list().flatMap((m) =>
      m.pages.filter((p) => this.featureOn(m.id, p.feature, e) && can(ctx, access, p.permission)).map((p) => ({ ...p, module: m.id }))
    );
  }

  /**
   * The reports a person may make for a client: the feature is on and they may open the page it is
   * made on, and its route when it has one.
   */
  reports(ctx: TenantContext, access: AccessModel, e: Entitled): (ReportDef & { module: string })[] {
    return this.list().flatMap((m) => m.reports.filter((r) => {
      const page = m.pages.find((p) => p.route === r.page.split("?")[0]);
      const route = r.route ? m.routes.find((x) => x.method === "GET" && x.path === r.route) : undefined;
      return this.featureOn(m.id, r.feature, e) && !!page && this.featureOn(m.id, page.feature, e) && can(ctx, access, page.permission)
        && (!r.route || (!!route && this.featureOn(m.id, route.feature, e) && can(ctx, access, route.permission)));
    }).map((r) => {
      // Offer the run only to people allowed to run it.
      const run = r.run ? m.routes.find((x) => x.method === "POST" && x.path === r.run!.route) : undefined;
      const rest = { ...r };
      delete rest.run;
      return { ...rest, ...(r.run && run && this.featureOn(m.id, run.feature, e) && can(ctx, access, run.permission) ? { run: r.run } : {}), module: m.id };
    }));
  }

  /** The MCP tools to list for a person and client, filtered the same way as the menu. */
  tools(ctx: TenantContext, access: AccessModel, e: Entitled): string[] {
    return this.list().flatMap((m) => m.mcpTools.filter((t) => this.featureOn(m.id, t.feature, e) && can(ctx, access, t.permission)).map((t) => t.name));
  }

  /** The jobs that run for a client: those whose feature is on. */
  jobs(e: Entitled): { module: string; job: string }[] {
    return this.list().flatMap((m) => m.jobs.filter((j) => this.featureOn(m.id, j.feature, e)).map((j) => ({ module: m.id, job: j.id })));
  }
}
