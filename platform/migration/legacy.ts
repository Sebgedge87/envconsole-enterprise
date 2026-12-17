/**
 * Moves a current Env Console install into one organisation (design pack 1, part 8). The current
 * console writes an export bundle (its files are protected with Windows DPAPI, so only it can read
 * them); this reads the bundle:
 *
 * - each project becomes a client, and its environments, Business Central environments and SharePoint
 *   sites become that client's environments; environments in no project go to a "Not in a project" client;
 * - supported histories use client-scoped collections, with other records archived under legacy paths.
 *
 * It never overwrites: running it twice adds nothing the second time. Everything it does is audited.
 */
import { trimChar } from "../kernel/text.js";
import { legacyCollection } from "../legacy/bridge.js";
import { writeAudit } from "../audit/audit.js";
import { Directory, type Environment } from "../directory/directory.js";
import type { OrgStore } from "../storage/store.js";
import type { TenantContext } from "../tenancy/context.js";

/** What the current console exports. */
export interface LegacyBundle {
  format: "pcx-export";
  version: 1;
  exportedAt: string;
  config: {
    tenantId?: string;
    environments: { name: string; label?: string; url: string; managed: boolean }[];
    projects?: { name: string; environments: string[]; bcEnvironments?: string[]; spSites?: string[] }[];
  };
  records: { collection: string; id: string; data: unknown }[];
}

/** What an import did (or would do, on a dry run). */
export interface ImportReport {
  clients: { id: string; name: string; created: boolean }[];
  environments: { id: string; clientId: string; name: string; created: boolean }[];
  records: { copied: number; alreadyThere: number };
  notes: string[];
}

const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;

/** Turns a name into an id: lower case letters, digits and dashes. */
export function slug(name: string, fallback = "item"): string {
  const s = trimChar(name.toLowerCase().replace(/[^a-z0-9]+/g, "-"), "-").slice(0, 60);
  return s || fallback;
}

const hostOf = (url: string) => {
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return url.toLowerCase();
  }
};

const siteName = (url: string) => {
  try {
    return new URL(url).pathname.split("/").filter(Boolean).pop() ?? hostOf(url);
  } catch {
    return url;
  }
};

/** Checks a bundle's shape, with a plain message when it isn't one. */
export function checkBundle(b: unknown): LegacyBundle {
  const x = b as Partial<LegacyBundle> | undefined;
  if (!x || x.format !== "pcx-export") throw new Error("This isn't an Env Console export bundle.");
  if (x.version !== 1) throw new Error(`This bundle is version ${String(x.version)}; only version 1 can be read.`);
  if (!x.config || !Array.isArray(x.config.environments)) throw new Error("The bundle has no environments.");
  if (!Array.isArray(x.records)) throw new Error("The bundle has no records list.");
  const names = (items:unknown) => Array.isArray(items) && items.every(s=>typeof s==="string" && s.trim());
  if (x.config.projects !== undefined && (!Array.isArray(x.config.projects) || x.config.projects.some(p=>
    !p || typeof p.name!=="string" || !p.name.trim() || !names(p.environments) ||
    !names(p.bcEnvironments??[]) || !names(p.spSites??[])))) throw new Error("Invalid project in bundle.");
  if (x.config.environments.some(e=>!e || typeof e.name!=="string" || typeof e.url!=="string" ||
    !e.url.trim() || typeof e.managed!=="boolean" || (e.label!==undefined && typeof e.label!=="string")))
    throw new Error("Invalid environment in bundle.");
  if (x.records.some(r=>!r || typeof r.id!=="string" || typeof r.collection!=="string" || r.data===undefined))
    throw new Error("Invalid record in bundle.");
  if (x.config.tenantId!==undefined && typeof x.config.tenantId!=="string") throw new Error("Invalid tenant in bundle.");
  return x as LegacyBundle;
}

/** Refuse a bundle whose project names would merge into one client, or whose tenant differs from an existing client's. */
async function checkProjectNames(dir: Directory, b: LegacyBundle): Promise<void> {
  const projects=b.config.projects??[];
  const assigned=new Set(projects.flatMap(p=>p.environments.map(hostOf)));
  const projectNames=projects.map(p=>p.name);
  if (b.config.environments.some(e=>!assigned.has(hostOf(e.url)))) projectNames.push("Not in a project");
  const ids=new Set<string>();
  for (const name of projectNames) {
    const id=slug(name,"client");
    const existing=await dir.client(id);
    if (ids.has(id) || (existing && existing.name!==name.trim().slice(0,120)))
      throw new Error("Project names would merge into client "+id+". Give each project a unique name.");
    if (existing?.tenantId && b.config.tenantId && existing.tenantId.toLowerCase()!==b.config.tenantId.toLowerCase())
      throw new Error("Tenant mismatch for client "+id+".");
    ids.add(id);
  }
}

/** Where a legacy record goes in the new store, or undefined when its name can't be stored. */
function recordTarget(collection: string, envByHost: Map<string, string>, clientsByHost: Map<string, string>): string | undefined {
  const parts = collection.split("|");
  const f = slug(parts[0] ?? "", "misc");
  const host = parts.at(1);
  if (host === undefined) return "legacy/" + f;
  const h = host.toLowerCase();
  const clientId = clientsByHost.get(h);
  if (clientId && /^(monthly|process)\|[^|]+$|^changes\|[^|]+\|\d{4}-\d{2}$/.test(collection)) return legacyCollection(clientId, collection.replace(host, h));
  if (clientId && /^perf\|[^|]+$/.test(collection)) return "client/" + clientId + "/usage-perf/" + envByHost.get(h);
  if (envByHost.has(h)) return "legacy/" + f + "/" + envByHost.get(h);
  return SEGMENT.test(host) ? "legacy/" + f + "/" + h : undefined;
}

/** In a dry run, whether a record would be copied (false when it, or an earlier one in the bundle, is already there). */
async function wouldCopy(store: OrgStore, planned: Set<string>, target: string, id: string): Promise<boolean> {
  const key = target + "/" + id;
  const there = planned.has(key) || await store.getRecord(target, id) !== undefined;
  planned.add(key);
  return !there;
}

/** Imports a bundle into the organisation in `ctx`. With `dryRun`, reports what would happen and writes nothing. */
export async function importLegacy(store: OrgStore, ctx: TenantContext, bundle: LegacyBundle, o: { dryRun?: boolean } = {}): Promise<ImportReport> {
  const b = checkBundle(bundle);
  const dir = new Directory(store, ctx);
  const report: ImportReport = { clients: [], environments: [], records: { copied: 0, alreadyThere: 0 }, notes: [] };
  const current=await dir.allEnvironments();
  const usedEnvIds = new Set(current.map((e) => e.id));
  const clientsByHost=new Map<string,string>();
  // Reject ambiguous projects before creating any directory entries.
  await checkProjectNames(dir, b);
  const envByHost = new Map<string, string>();
  const placed = new Set<string>();

  const client = async (name: string, isTest = false) => {
    const id = slug(name, "client");
    const existing = await dir.client(id);
    if (!report.clients.some((c) => c.id === id)) report.clients.push({ id, name, created: !existing });
    if (!existing && !o.dryRun) await dir.createClient({ id, name, ...(b.config.tenantId ? { tenantId: b.config.tenantId } : {}), isTest });
    return id;
  };
  const environment = async (clientId: string, e: Omit<Environment, "id" | "clientId">) => {
    if (e.kind==="dataverse") clientsByHost.set(hostOf(e.address),clientId);
    const base=slug(`${clientId}-${e.name}`, "env");
    let id = base;
    const existing = (await dir.environments(clientId)).find((x) => x.address === e.address && x.kind === e.kind);
    if (existing) {
      report.environments.push({ id: existing.id, clientId, name: e.name, created: false });
      return existing.id;
    }
    let n = 2;
    while (usedEnvIds.has(id)) id = base+"-"+(n++);
    usedEnvIds.add(id);
    report.environments.push({ id, clientId, name: e.name, created: true });
    if (!o.dryRun) await dir.addEnvironment({ ...e, id, clientId });
    return id;
  };
  const dataverse = (url: string, group?: string) => {
    const env = b.config.environments.find((x) => hostOf(x.url) === hostOf(url));
    const name = env?.label || env?.name || hostOf(url);
    return {
      name,
      kind: "dataverse" as const,
      address: env?.url ?? url,
      production: /\b(prod|production|live)\b/i.test(`${env?.name ?? ""} ${env?.label ?? ""}`),
      ...(env?.managed ? { reasonRequired: true } : {}),
      ...(group ? { group } : {})
    };
  };

  for (const p of b.config.projects ?? []) {
    const clientId = await client(p.name);
    for (const url of p.environments) {
      const host = hostOf(url);
      if (placed.has(host)) {
        report.notes.push(`${host} is in more than one project; it was put with the first one only.`);
        continue;
      }
      placed.add(host);
      envByHost.set(host, await environment(clientId, dataverse(url, p.name)));
    }
    for (const bc of p.bcEnvironments ?? []) await environment(clientId, { name: bc, kind: "business-central", address: bc, production: /prod/i.test(bc), group: p.name });
    for (const site of p.spSites ?? []) await environment(clientId, { name: siteName(site), kind: "sharepoint", address: site, production: true, group: p.name });
  }
  const loose = b.config.environments.filter((e) => !placed.has(hostOf(e.url)));
  if (loose.length) {
    const clientId = await client("Not in a project");
    for (const e of loose) envByHost.set(hostOf(e.url), await environment(clientId, dataverse(e.url)));
  }

  const planned=new Set<string>();
  for (const r of b.records) {
    const target = recordTarget(r.collection, envByHost, clientsByHost);
    if (!target || !SEGMENT.test(r.id)) {
      report.notes.push(`Record ${r.collection} / ${r.id} was left out: its name can't be stored.`);
      continue;
    }
    const copied = o.dryRun ? await wouldCopy(store, planned, target, r.id) : await store.createRecord(target, r.id, r.data);
    if (copied) report.records.copied++;
    else report.records.alreadyThere++;
  }

  if (!o.dryRun) {
    await writeAudit(store, ctx, {
      what: "legacy.imported",
      result: "ok",
      detail: { exportedAt: b.exportedAt, clientsCreated: report.clients.filter((c) => c.created).length, environmentsCreated: report.environments.filter((e) => e.created).length, records: report.records }
    });
  }
  return report;
}
