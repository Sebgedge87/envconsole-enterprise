import { bcProblem, type BcRead } from "./bcread.js";
import type { AreaId, Evidence, Finding, Rag } from "./health.js";
import { healthScore, type HealthScore, type ScoreModel } from "./healthscore.js";
import { csvCell, mapLimit } from "./util.js";

/**
 * Business Central: the tenant's environments, the apps and extensions in each, users and their permission
 * sets, job queue entries, storage, and a health check on them, rated like the CE health check. Two
 * environments can be compared. Everything here only reads (through bcread.ts, which only sends GET).
 */

type Row = Record<string, unknown>;
const ADMIN = "/admin/v2.24";
const APP = "/admin/v2.24/applications/BusinessCentral";

/** One Business Central environment, as the admin center lists it. */
export interface BcEnvironment {
  name: string;
  /** Production or Sandbox. */
  type: string;
  country: string;
  version: string;
  platformVersion?: string;
  status: string;
  webClientUrl?: string;
}

/** An app as the admin center lists it (AppSource and Microsoft apps), or an available update for one. */
export interface BcApp {
  id: string;
  name: string;
  publisher: string;
  version: string;
  state?: string;
}

/** An extension as the environment itself lists it, including per-tenant and development extensions. */
export interface BcExtension {
  id: string;
  name: string;
  publisher: string;
  version: string;
  installed: boolean;
  /** Global (AppSource or Microsoft), PTE (per-tenant) or Dev (published from Visual Studio Code). */
  publishedAs: string;
}

/** A permission set assigned to a user, for one company or every company (company empty). */
export interface BcPermission {
  roleId: string;
  name: string;
  company: string;
}

/** A Business Central user and their permission sets. */
export interface BcUser {
  id: string;
  userName: string;
  displayName: string;
  enabled: boolean;
  permissions: BcPermission[];
}

/** A job queue entry in one company. */
export interface BcJob {
  company: string;
  id: string;
  description: string;
  object: string;
  status: string;
  /** When it was last set to run, or its earliest start, when the API says. */
  since?: string;
}

/** Everything read for one environment, and what couldn't be read. */
export interface BcEnvReport {
  env: BcEnvironment;
  apps: BcApp[];
  appUpdates: BcApp[];
  /** The selected version update, when one is scheduled. */
  update?: { targetVersion: string; date?: string; latestDate?: string };
  /** The update window (local times and their time zone). */
  window?: { start: string; end: string; timeZone: string };
  companies: { id: string; name: string }[];
  extensions: BcExtension[];
  users: BcUser[];
  jobs: BcJob[];
  /** Database storage the environment uses, in kilobytes. */
  storageKb?: number;
  errors: string[];
}

/** The tenant's storage capacity and what each environment uses. */
export interface BcStorage {
  capacityKb?: number;
  usedKb: Record<string, number>;
  errors: string[];
}

const str = (v: unknown) => (v === undefined || v === null ? "" : String(v));
const byName = (a: string, b: string) => a.localeCompare(b);
const pathEnv = (name: string) => encodeURIComponent(name);

/** An admin center environment row in this module's shape. Pure. */
export function toEnvironment(r: Row): BcEnvironment {
  return {
    name: str(r.name),
    type: str(r.type),
    country: str(r.countryCode),
    version: str(r.applicationVersion),
    ...(r.platformVersion ? { platformVersion: str(r.platformVersion) } : {}),
    status: str(r.status),
    ...(r.webClientLoginUrl ? { webClientUrl: str(r.webClientLoginUrl) } : {})
  };
}

/**
 * The tenant's Business Central environments (the admin center API: needs the Dynamics 365 or Business
 * Central administrator role). Reads only. Called by: GET /api/bc/environments and `pcx bc`.
 */
export async function bcEnvironments(read: BcRead): Promise<BcEnvironment[]> {
  const rows = await read.all<Row>(`${APP}/environments`);
  return rows.map(toEnvironment).sort((a, b) => (a.type === b.type ? byName(a.name, b.name) : a.type === "Production" ? -1 : 1));
}

/** Said once when the admin center can't be read: what's left out, and why. */
export const NO_ADMIN_NOTE = "Apps, updates, the update window and storage come from the Business Central admin center, which needs the Dynamics 365 or Business Central administrator role, so they aren't shown. Companies, extensions, users and the job queue are read from the environment itself.";

/** A chosen environment known only by its name (the admin center couldn't list it). Pure. */
export function namedEnvironment(name: string): BcEnvironment {
  return { name, type: "", country: "", version: "", status: "Added by name" };
}

/** Whether a read was refused for want of the admin role (a 403 that isn't a sign-in problem). */
export function isAdminRefusal(e: unknown): boolean {
  return (e as { status?: number })?.status === 403;
}

/**
 * The tenant's environments, or, when the admin center refuses (no admin role), the chosen ones by name,
 * so a person who can open an environment but isn't an administrator can still read it. Reads only.
 *
 * Called by: the Business Central routes, the monthly audit and `pcx bc`.
 * @throws what bcEnvironments throws, except the admin refusal.
 */
export async function bcEnvironmentsOrChosen(read: BcRead, chosen: string[]): Promise<{ envs: BcEnvironment[]; admin: boolean }> {
  try {
    return { envs: await bcEnvironments(read), admin: true };
  } catch (e) {
    if (!isAdminRefusal(e)) throw e;
    return { envs: chosen.map(namedEnvironment), admin: false };
  }
}

/**
 * An environment name from what a person pasted: a Business Central link
 * (https://businesscentral.dynamics.com/<tenant>/<environment>/…, or ?environment=…) or the name itself.
 * Undefined when it can't be one. Pure.
 */
export function bcNameFromText(text: string): { name: string; tenant?: string } | undefined {
  const t = text.trim();
  if (!t || t.length > 2000) return undefined;
  if (/^https?:\/\//i.test(t)) {
    let u: URL;
    try {
      u = new URL(t);
    } catch {
      return undefined;
    }
    if (!/(^|\.)businesscentral\.dynamics\.com$/i.test(u.hostname)) return undefined;
    const q = u.searchParams.get("environment") ?? u.searchParams.get("env");
    const parts = u.pathname.split("/").filter(Boolean).map((x) => decodeURIComponent(x));
    const isTenant = (x: string) => /^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(x) || /\./.test(x);
    const tenant = parts[0] && isTenant(parts[0]) ? parts[0] : undefined;
    const name = q ?? (tenant ? parts[1] : parts[0]);
    if (!name || !/^[A-Za-z0-9][A-Za-z0-9 _.-]{0,99}$/.test(name) || /\.aspx$/i.test(name)) return undefined;
    return { name, ...(tenant ? { tenant } : {}) };
  }
  return /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,99}$/.test(t) ? { name: t } : undefined;
}

/** Storage used by each environment, and the tenant's capacity. Reads only; failures are listed in `errors`. */
export async function bcStorage(read: BcRead): Promise<BcStorage> {
  const out: BcStorage = { usedKb: {}, errors: [] };
  const [used, cap] = await Promise.allSettled([read.all<Row>(`${ADMIN}/environments/usedstorage`), read<Row>(`${ADMIN}/capacity`)]);
  if (used.status === "fulfilled") for (const u of used.value) out.usedKb[str(u.environmentName)] = Number(u.databaseStorageInKilobytes ?? 0);
  else out.errors.push(bcProblem(used.reason, "Storage use", true));
  if (cap.status === "fulfilled") {
    const kb = Number(cap.value.storageInKilobytes ?? (cap.value.storage as Row | undefined)?.storageInKilobytes);
    if (Number.isFinite(kb) && kb > 0) out.capacityKb = kb;
  } else out.errors.push(bcProblem(cap.reason, "Storage capacity", true));
  return out;
}

/** "26.1.12345.0" from the four version parts an extension row has. */
const extVersion = (r: Row) => [r.versionMajor, r.versionMinor, r.versionBuild, r.versionRevision].map((x) => str(x ?? 0)).join(".");

/** A user row (with expanded userPermissions) in this module's shape. Pure. */
export function toUser(r: Row): BcUser {
  return {
    id: str(r.userSecurityId ?? r.id),
    userName: str(r.userName),
    displayName: str(r.displayName || r.userName),
    enabled: str(r.state).toLowerCase() !== "disabled",
    permissions: ((r.userPermissions as Row[] | undefined) ?? [])
      .map((p) => ({ roleId: str(p.roleId), name: str(p.displayName || p.roleId), company: str(p.company) }))
      .sort((a, b) => byName(a.roleId, b.roleId) || byName(a.company, b.company))
  };
}

/**
 * Everything for one environment: apps and updates (admin center), then companies, extensions, users and
 * job queue entries (the environment's own APIs). Each part is read on its own: one failing adds a sentence
 * to `errors` and leaves the rest. Reads only.
 *
 * Called by: GET /api/bc/report and `pcx bc`.
 */
export async function bcEnvironmentReport(read: BcRead, env: BcEnvironment, o: { admin?: boolean } = {}): Promise<BcEnvReport> {
  const out: BcEnvReport = { env, apps: [], appUpdates: [], companies: [], extensions: [], users: [], jobs: [], errors: [] };
  const e = pathEnv(env.name);
  const base = `/v2.0/${e}/api`;
  // Without the admin role the admin center isn't asked at all (it would only refuse four times).
  const skipped = Promise.reject(Object.assign(new Error("skipped"), { status: 404 }));
  skipped.catch(() => undefined);
  const admin = o.admin !== false;
  const [apps, updates, upd, win, companies] = await Promise.allSettled([
    admin ? read.all<Row>(`${APP}/environments/${e}/apps`) : Promise.resolve([] as Row[]),
    admin ? read.all<Row>(`${APP}/environments/${e}/apps/availableUpdates`) : Promise.resolve([] as Row[]),
    admin ? read.all<Row>(`${APP}/environments/${e}/updates`) : skipped,
    admin ? read<Row>(`${APP}/environments/${e}/settings/upgrade`) : skipped,
    read.all<Row>(`${base}/v2.0/companies`)
  ]);
  const toApp = (r: Row): BcApp => ({ id: str(r.id ?? r.appId), name: str(r.name), publisher: str(r.publisher), version: str(r.version), ...(r.state ? { state: str(r.state) } : {}) });
  if (apps.status === "fulfilled") out.apps = apps.value.map(toApp).sort((a, b) => byName(a.name, b.name));
  else out.errors.push(bcProblem(apps.reason, "Apps", true));
  if (updates.status === "fulfilled") out.appUpdates = updates.value.map(toApp).sort((a, b) => byName(a.name, b.name));
  else out.errors.push(bcProblem(updates.reason, "App updates", true));
  if (upd.status === "fulfilled") {
    const pick = upd.value.find((u) => u.selected === true) ?? upd.value.find((u) => u.available === true);
    const sched = (pick?.scheduleDetails ?? {}) as Row;
    if (pick) out.update = { targetVersion: str(pick.targetVersion), ...(sched.selectedDateTime ? { date: str(sched.selectedDateTime) } : {}), ...(sched.latestSelectableDateTime ? { latestDate: str(sched.latestSelectableDateTime) } : {}) };
  } else if ((upd.reason as { status?: number }).status !== 404) out.errors.push(bcProblem(upd.reason, "Scheduled updates", true));
  if (win.status === "fulfilled") {
    const w = win.value;
    const start = str(w.preferredStartTime ?? w.preferredStartTimeUtc);
    if (start) out.window = { start, end: str(w.preferredEndTime ?? w.preferredEndTimeUtc), timeZone: str(w.timeZoneId || (w.preferredStartTimeUtc ? "UTC" : "")) };
  } else if ((win.reason as { status?: number }).status !== 404) out.errors.push(bcProblem(win.reason, "Update window", true));
  if (companies.status === "rejected") {
    out.errors.push(bcProblem(companies.reason, "Companies"));
    return out;
  }
  out.companies = companies.value.map((c) => ({ id: str(c.id), name: str(c.displayName || c.name) })).sort((a, b) => byName(a.name, b.name));
  const first = out.companies[0];
  if (!first) return out;
  // Extensions and users are the same in every company, so they're read through the first one.
  const auto = (c: { id: string }) => `${base}/microsoft/automation/v2.0/companies(${c.id})`;
  const [exts, users] = await Promise.allSettled([read.all<Row>(`${auto(first)}/extensions`), read.all<Row>(`${auto(first)}/users?$expand=userPermissions`)]);
  if (exts.status === "fulfilled") {
    out.extensions = exts.value
      .map((x) => ({ id: str(x.id ?? x.packageId), name: str(x.displayName), publisher: str(x.publisher), version: extVersion(x), installed: x.isInstalled !== false, publishedAs: str(x.publishedAs).trim() || "Global" }))
      .sort((a, b) => byName(a.name, b.name));
  } else out.errors.push(bcProblem(exts.reason, "Extensions"));
  if (users.status === "fulfilled") out.users = users.value.map(toUser).sort((a, b) => byName(a.displayName, b.displayName));
  else out.errors.push(bcProblem(users.reason, "Users and permission sets"));
  // Job queue entries are per company.
  const failed: string[] = [];
  await mapLimit(out.companies, 3, async (c) => {
    try {
      const rows = await read.all<Row>(`${auto(c)}/scheduledJobs`);
      for (const j of rows) {
        out.jobs.push({
          company: c.name,
          id: str(j.id),
          description: str(j.description || j.objectCaption),
          object: `${str(j.objectTypeToRun)} ${str(j.objectIdToRun)}`.trim(),
          status: str(j.status),
          ...(j.earliestStartDateTime || j.lastReadyState ? { since: str(j.lastReadyState || j.earliestStartDateTime) } : {})
        });
      }
    } catch (err) {
      failed.push(bcProblem(err, `Job queue entries in ${c.name}`));
    }
  });
  if (failed.length) out.errors.push(failed.length === out.companies.length ? failed[0]! : `${failed.length} of ${out.companies.length} companies' job queue entries couldn't be read. ${failed[0]}`);
  out.jobs.sort((a, b) => byName(a.company, b.company) || byName(a.description, b.description));
  return out;
}

// ------------------------------------------------------------------ the health check

/** Enabled users holding SUPER above which a production environment is rated red. */
export const SUPER_RED = 5;
/** Days a job can stay On Hold before it's flagged. */
export const ON_HOLD_DAYS = 7;
/** Days ahead a scheduled version update is mentioned. */
export const UPDATE_SOON_DAYS = 14;
/** Publishers whose extensions are Microsoft's own. */
const MICROSOFT = /^microsoft$/i;

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;
const hasSuper = (u: BcUser) => u.permissions.some((p) => p.roleId.toUpperCase() === "SUPER");
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/**
 * The health check's findings for one environment, in the CE health check's shape, so they're scored the
 * same way. `storage` adds the tenant-wide storage check. Pure.
 *
 * Called by: GET /api/bc/report, `pcx bc health` and the tests.
 */
export function bcFindings(r: BcEnvReport, storage?: BcStorage, now = new Date()): Finding[] {
  const out: Finding[] = [];
  const prod = r.env.type.toLowerCase() === "production";
  const add = (area: AreaId, id: string, title: string, rag: Rag, summary: string, criteria: string, evidence: Evidence[], recommendation: string, effort: Finding["effort"] = "S") =>
    out.push({ id, area, title, rag, summary, criteria, evidence, recommendation, effort });

  if (r.extensions.length) {
    const dev = r.extensions.filter((x) => x.installed && /^dev$/i.test(x.publishedAs));
    add("alm", "bc-dev-extensions", "Development extensions", prod && dev.length ? "red" : dev.length ? "amber" : "green",
      dev.length ? `${plural(dev.length, "extension")} ${dev.length === 1 ? "was" : "were"} published from Visual Studio Code rather than deployed.` : "No extension was published from Visual Studio Code.",
      "Red: a development extension in production. Amber: in a sandbox.",
      dev.map((x) => ({ label: x.name, detail: `${x.publisher} ${x.version}` })),
      "Deploy extensions as per-tenant extensions (from the admin center or a pipeline), and remove the development copy.", "M");
    const pte = r.extensions.filter((x) => x.installed && /^pte$/i.test(x.publishedAs) && !MICROSOFT.test(x.publisher));
    add("alm", "bc-pte", "Per-tenant extensions", "info",
      pte.length ? `${plural(pte.length, "per-tenant extension")} installed: check each one's publisher and source are known.` : "No per-tenant extensions installed.",
      "Information: listed for review.", pte.map((x) => ({ label: x.name, detail: `${x.publisher} ${x.version}`, group: x.publisher })),
      "Keep each per-tenant extension's source in version control, with a known owner, and deploy it through a pipeline.");
  }

  if (!r.errors.some((e) => e.startsWith("App updates"))) {
    add("alm", "bc-app-updates", "App updates waiting", r.appUpdates.length ? "amber" : "green",
      r.appUpdates.length ? `${plural(r.appUpdates.length, "app")} ${r.appUpdates.length === 1 ? "has" : "have"} an update waiting.` : "Every app is on its latest version.",
      "Amber: any app with an update available.",
      r.appUpdates.map((a) => ({ label: a.name, detail: `${a.publisher}: update to ${a.version}`, group: a.publisher })),
      "Update the apps in a sandbox first, test, then update production (admin center › Environment › Apps).");
  }

  if (r.update) {
    const when = r.update.date ? new Date(r.update.date) : undefined;
    const daysTo = when ? Math.floor((when.getTime() - now.getTime()) / 86_400_000) : undefined;
    let rag: Rag = "green";
    let summary = `Version ${r.update.targetVersion} is available${r.update.latestDate ? `; it must be taken by ${day(r.update.latestDate)}` : ""}.`;
    if (daysTo !== undefined && daysTo < 0) {
      rag = "red";
      summary = `The update to ${r.update.targetVersion} was scheduled for ${day(r.update.date!)} and hasn't happened.`;
    } else if (daysTo !== undefined && daysTo <= UPDATE_SOON_DAYS) {
      rag = "amber";
      summary = `The update to ${r.update.targetVersion} is scheduled for ${day(r.update.date!)}${r.window ? `, in the window ${r.window.start}–${r.window.end} ${r.window.timeZone}` : ""}.`;
    }
    add("alm", "bc-version-update", "Version update", rag, summary,
      `Red: the scheduled date has passed. Amber: scheduled within ${UPDATE_SOON_DAYS} days (test it in a sandbox first).`,
      [{ label: r.env.name, detail: `${r.env.version} → ${r.update.targetVersion}` }],
      "Update a sandbox copy first and test your extensions on it, then let production update in its window.");
  }

  if (r.jobs.length || !r.errors.some((e) => e.startsWith("Job queue"))) {
    const errs = r.jobs.filter((j) => /^error$/i.test(j.status));
    add("processes", "bc-job-errors", "Job queue entries in Error", errs.length >= 10 ? "red" : errs.length ? "amber" : "green",
      errs.length ? `${plural(errs.length, "job queue entry", "job queue entries")} ${errs.length === 1 ? "has" : "have"} stopped with an error.` : "No job queue entry is in Error.",
      "Red: 10 or more. Amber: any.", errs.map((j) => ({ label: j.description || j.object, detail: j.object, group: j.company })),
      "Open Job Queue Entries, read each error in the log, fix the cause and set the entry back to Ready.");
    const held = r.jobs.filter((j) => /^on hold/i.test(j.status) && (!j.since || now.getTime() - new Date(j.since).getTime() > ON_HOLD_DAYS * 86_400_000));
    add("processes", "bc-job-onhold", "Job queue entries on hold", held.length ? "amber" : "green",
      held.length ? `${plural(held.length, "job queue entry", "job queue entries")} ${held.length === 1 ? "has" : "have"} been on hold for over ${ON_HOLD_DAYS} days.` : `No job queue entry has been on hold for over ${ON_HOLD_DAYS} days.`,
      `Amber: on hold for more than ${ON_HOLD_DAYS} days (or since an unknown date).`, held.map((j) => ({ label: j.description || j.object, detail: j.since ? `On hold since ${day(j.since)}` : "On hold", group: j.company })),
      "Set entries that should run back to Ready, and delete the ones no longer needed.");
  }

  if (r.users.length) {
    const sup = r.users.filter((u) => u.enabled && hasSuper(u));
    let rag: Rag = "green";
    if (sup.length > SUPER_RED) rag = prod ? "red" : "amber";
    else if (sup.length > 1) rag = "amber";
    add("security", "bc-super", "Users with SUPER", rag,
      `${plural(sup.length, "enabled user")} ${sup.length === 1 ? "has" : "have"} the SUPER permission set.`,
      `Red: more than ${SUPER_RED} in production. Amber: 2 or more (or more than ${SUPER_RED} in a sandbox).`,
      sup.map((u) => ({ label: u.displayName, detail: u.userName, person: true, group: u.permissions.filter((p) => p.roleId.toUpperCase() === "SUPER").map((p) => p.company || "All companies").join(", ") })),
      "Keep SUPER for one or two administrators; give everyone else permission sets for their job.", "M");
    const off = r.users.filter((u) => !u.enabled && hasSuper(u));
    add("security", "bc-super-disabled", "Disabled users with SUPER", off.length ? "amber" : "green",
      off.length ? `${plural(off.length, "disabled user")} still ${off.length === 1 ? "has" : "have"} SUPER.` : "No disabled user still has SUPER.",
      "Amber: any (re-enabling the user would bring back full access).", off.map((u) => ({ label: u.displayName, detail: u.userName, person: true })),
      "Remove SUPER from disabled users.");
  }

  if (storage?.capacityKb) {
    const total = Object.values(storage.usedKb).reduce((t, kb) => t + kb, 0);
    const share = total / storage.capacityKb;
    const mine = storage.usedKb[r.env.name];
    add("data", "bc-storage", "Storage", share >= 1 ? "red" : share >= 0.8 ? "amber" : "green",
      `The tenant uses ${Math.round(share * 100)}% of its Business Central storage${mine !== undefined ? `; this environment uses ${(mine / 1_048_576).toFixed(1)} GB` : ""}.`,
      "Red: 100% or more of capacity. Amber: 80% or more.",
      Object.entries(storage.usedKb).sort(([, a], [, b]) => b - a).map(([name, kb]) => ({ label: name, detail: `${(kb / 1_048_576).toFixed(1)} GB` })),
      "Delete sandboxes you no longer need, run the data clean-up and retention policies, or buy more capacity.", "M");
  }
  return out;
}

/** The areas the findings fall in, as the health score needs them. Areas with no findings aren't run. */
export function bcAreas(fs: Finding[]): { id: AreaId; name: string; red: number; amber: number; notRun?: boolean }[] {
  const names: Partial<Record<AreaId, string>> = { alm: "Updates and extensions", processes: "Job queue", security: "Users and permissions", data: "Storage" };
  return (Object.keys(names) as AreaId[]).map((id) => {
    const counted = fs.filter((f) => f.area === id && f.rag !== "info");
    return { id, name: names[id]!, red: counted.filter((f) => f.rag === "red").length, amber: counted.filter((f) => f.rag === "amber").length, ...(counted.length ? {} : { notRun: true }) };
  });
}

/** An environment's score from its findings (Settings › Health score applies). Pure. */
export function bcScore(fs: Finding[], model?: ScoreModel): HealthScore {
  return healthScore(bcAreas(fs), model);
}

// ------------------------------------------------------------------ names hidden, compare and Excel

/** The report with people's names replaced by Person 1, Person 2… (the same person, the same number). Pure. */
export function pseudonymiseBc(reports: BcEnvReport[]): BcEnvReport[] {
  const names = new Map<string, string>();
  const p = (key: string) => names.get(key.toLowerCase()) ?? (names.set(key.toLowerCase(), `Person ${names.size + 1}`), names.get(key.toLowerCase())!);
  return reports.map((r) => ({ ...r, users: r.users.map((u) => ({ ...u, displayName: p(u.userName || u.displayName), userName: p(u.userName || u.displayName) })) }));
}

/** One difference between two environments. */
export interface BcDifference {
  kind: "Environment" | "App" | "Extension" | "Permission sets";
  name: string;
  a?: string;
  b?: string;
}

/**
 * The differences between two environments: their type, version, country and update window; apps and
 * extensions by name and publisher; and each user's permission sets. Pure.
 *
 * Called by: GET /api/bc/compare, `pcx bc compare` and the tests.
 */
export function compareBc(a: BcEnvReport, b: BcEnvReport): BcDifference[] {
  const out: BcDifference[] = [];
  const diff = (kind: BcDifference["kind"], x: Map<string, string>, y: Map<string, string>) => {
    for (const name of [...new Set([...x.keys(), ...y.keys()])].sort(byName)) if (x.get(name) !== y.get(name)) out.push({ kind, name, a: x.get(name), b: y.get(name) });
  };
  const envProps = (r: BcEnvReport) => new Map([["Type", r.env.type], ["Version", r.env.version], ["Country", r.env.country], ["Update window", r.window ? `${r.window.start}–${r.window.end} ${r.window.timeZone}` : ""]]);
  diff("Environment", envProps(a), envProps(b));
  const key = (x: { name: string; publisher: string }) => `${x.name} (${x.publisher})`;
  diff("App", new Map(a.apps.map((x) => [key(x), x.version])), new Map(b.apps.map((x) => [key(x), x.version])));
  const ext = (r: BcEnvReport) => new Map(r.extensions.filter((x) => x.installed && !MICROSOFT.test(x.publisher)).map((x) => [key(x), `${x.version} (${x.publishedAs})`]));
  diff("Extension", ext(a), ext(b));
  const perms = (r: BcEnvReport) => new Map(r.users.map((u) => [u.userName || u.displayName, u.permissions.map((p) => `${p.roleId}${p.company ? ` @ ${p.company}` : ""}`).join(", ")]));
  diff("Permission sets", perms(a), perms(b));
  return out;
}

/** The reports as CSV rows for Excel: each environment's findings, apps, extensions, users and jobs. */
export function bcCsv(reports: BcEnvReport[], storage?: BcStorage, now = new Date()): string {
  const head = ["Environment", "Type", "Kind", "Name", "Detail", "Rating or status", "Company or group"];
  const rows: string[][] = [];
  for (const r of reports) {
    const e = [r.env.name, r.env.type];
    for (const f of bcFindings(r, storage, now)) {
      if (!f.evidence.length) rows.push([...e, "Check", f.title, f.summary, f.rag, ""]);
      for (const ev of f.evidence) rows.push([...e, "Check", f.title, `${ev.label}${ev.detail ? `: ${ev.detail}` : ""}`, f.rag, ev.group ?? ""]);
    }
    for (const a of r.apps) rows.push([...e, "App", a.name, `${a.publisher} ${a.version}`, a.state ?? "", ""]);
    for (const x of r.extensions) rows.push([...e, "Extension", x.name, `${x.publisher} ${x.version}`, `${x.publishedAs}${x.installed ? "" : ", not installed"}`, ""]);
    for (const u of r.users) rows.push([...e, "User", u.displayName, u.userName, u.enabled ? "Enabled" : "Disabled", u.permissions.map((p) => `${p.roleId}${p.company ? ` @ ${p.company}` : ""}`).join("; ")]);
    for (const j of r.jobs) rows.push([...e, "Job queue entry", j.description, j.object, j.status, j.company]);
    for (const err of r.errors) rows.push([...e, "Couldn't read", "", err, "", ""]);
  }
  return [head, ...rows].map((row) => row.map((c) => csvCell(c)).join(",")).join("\r\n");
}

/** Words in environment names that say what kind of environment it is, not whose. */
const ENV_WORDS = new Set(["prod", "production", "live", "uat", "test", "testing", "sit", "dev", "development", "sandbox", "sbx", "train", "training", "preprod", "staging", "stage", "copy", "env", "environment", "bc", "d365", "dynamics", "crm", "ce"]);
/** A name's words, lower case, without environment words and numbers. */
function nameWords(name: string): string[] {
  return name.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w && !ENV_WORDS.has(w) && !/^\d+$/.test(w));
}

/**
 * The project a Business Central environment probably belongs to, from its name: the project whose name's
 * words, or one of whose Dataverse environments' names' words, are all in it ("Contoso-Prod" → Contoso).
 * Undefined when no project matches, or more than one does. Pure; a suggestion only, never saved by itself.
 * @param dataverse The Dataverse environments (name, label, url), to match a project by its environments.
 */
export function suggestBcProject(bcName: string, projects: { name: string; environments: string[] }[], dataverse: { name: string; label?: string | null; url: string }[]): string | undefined {
  const words = new Set(nameWords(bcName));
  if (!words.size) return undefined;
  const fits = (name: string) => {
    const w = nameWords(name);
    return w.length > 0 && w.every((x) => words.has(x));
  };
  const matches = projects.filter((p) => {
    if (fits(p.name)) return true;
    const urls = new Set(p.environments.map((u) => u.toLowerCase()));
    return dataverse.some((e) => urls.has(e.url.toLowerCase()) && (fits(e.name) || (e.label ? fits(e.label) : false)));
  });
  return matches.length === 1 ? matches[0]!.name : undefined;
}
