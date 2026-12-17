/**
 * Schedules: the jobs modules declare (a daily picture of each environment, a daily capacity reading…),
 * each with a setting per client (on or off, and the hour it runs), the last run and the next.
 *
 * `runDueJobs` is called by a timer (every few minutes on a local install). For each client it runs the
 * jobs that are on, due and not yet run in their period. Each run claims its period with a conditional
 * write first, so two timers never run the same job for the same client twice in one period. A job only
 * reads client systems; what it finds is kept in the console's storage.
 *
 * Settings are kept per client under state `schedules-<client>`; runs under `jobs/<module>/<job>/<client>`,
 * one record per period.
 */
import type { ConnectorHub } from "../connect/hub.js";
import { recordCalls, type Metered } from "../connect/meter.js";
import { Directory, type Environment } from "../directory/directory.js";
import type { ClientEntitlement } from "../entitlements/entitlements.js";
import type { ModuleRegistry } from "../kernel/registry.js";
import type { Backend } from "../storage/store.js";
import { OrgStore } from "../storage/store.js";
import { systemContext, type TenantContext } from "../tenancy/context.js";

/** What a job gets: the client, its environments, its systems (signed in), and the time. */
export interface JobCall {
  ctx: TenantContext;
  store: OrgStore;
  environments: Environment[];
  systems: () => Promise<ConnectorHub>;
  now: Date;
}

/** A job's work for one client. Returns one line saying what it did. */
export type JobWork = (call: JobCall) => Promise<string>;

/** A job's setting for one client. */
export interface ScheduleSetting {
  on: boolean;
  /** The hour (0–23, this computer's time) a daily or monthly job runs from. */
  hour: number;
}

/** How a run went. */
export interface JobRunRecord {
  period: string;
  at: string;
  finishedAt?: string;
  ok?: boolean;
  summary?: string;
  error?: string;
  /** Run from Settings rather than by the schedule. */
  byHand?: boolean;
}

/** One job as Settings › Schedules shows it. */
export interface JobInfo {
  key: string;
  module: string;
  moduleName: string;
  job: string;
  name: string;
  description: string;
  schedule: "hourly" | "daily" | "monthly";
  setting: ScheduleSetting;
  /** Whether this build can run it yet. */
  available: boolean;
  last?: JobRunRecord;
  /** When it next runs (ISO), if it's on. */
  next?: string;
}

/** What the schedules need from the app: the modules, their jobs' work, and how to sign in to a client. */
export interface ScheduleDeps {
  registry: ModuleRegistry;
  works: Record<string, JobWork>;
  connect?: (ctx: TenantContext, store: OrgStore, entitlement: ClientEntitlement) => Promise<ConnectorHub>;
  log?: (e: unknown) => void;
}

/** The hour a job runs from unless a client sets another. */
export const DEFAULT_HOUR = 4;
const stateKey = (clientId: string) => `schedules-${clientId}`;
const runs = (key: string, clientId: string) => `jobs/${key}/${clientId}`;
const pad = (n: number) => String(n).padStart(2, "0");

/** The period a time falls in, in this computer's time: `2026-12-15T09`, `2026-12-15` or `2026-12`. */
export function localPeriod(schedule: JobInfo["schedule"], now: Date): string {
  const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  if (schedule === "hourly") return `${day}T${pad(now.getHours())}`;
  if (schedule === "daily") return day;
  return day.slice(0, 7);
}

/** Whether a job that's on is due at `now` (from its hour onwards, in its period). */
export function isDue(schedule: JobInfo["schedule"], setting: ScheduleSetting, now: Date): boolean {
  if (!setting.on) return false;
  return schedule === "hourly" || now.getHours() >= setting.hour;
}

/** When a job next runs, given whether it already ran in the current period. */
export function nextRun(schedule: JobInfo["schedule"], setting: ScheduleSetting, ranThisPeriod: boolean, now: Date): Date | undefined {
  if (!setting.on) return undefined;
  if (schedule === "hourly") return ranThisPeriod ? new Date(now.getFullYear(), now.getMonth(), now.getDate(), now.getHours() + 1) : now;
  if (schedule === "daily") {
    if (!ranThisPeriod) return now.getHours() >= setting.hour ? now : new Date(now.getFullYear(), now.getMonth(), now.getDate(), setting.hour);
    return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, setting.hour);
  }
  if (!ranThisPeriod) return now.getHours() >= setting.hour ? now : new Date(now.getFullYear(), now.getMonth(), now.getDate(), setting.hour);
  return new Date(now.getFullYear(), now.getMonth() + 1, 1, setting.hour);
}

/** A client's schedule settings, by job key (`module/job`). Jobs not set are on, from DEFAULT_HOUR. */
export async function readSettings(store: OrgStore, clientId: string): Promise<Record<string, ScheduleSetting>> {
  const raw = await store.getState(stateKey(clientId));
  return raw ? (JSON.parse(raw) as Record<string, ScheduleSetting>) : {};
}

/** Saves one job's setting for a client. */
export async function saveSetting(store: OrgStore, clientId: string, key: string, setting: ScheduleSetting): Promise<void> {
  if (!Number.isInteger(setting.hour) || setting.hour < 0 || setting.hour > 23) throw new Error("The hour must be 0 to 23.");
  await store.mutateState(stateKey(clientId), (prev) => JSON.stringify({ ...(prev ? (JSON.parse(prev) as Record<string, ScheduleSetting>) : {}), [key]: { on: !!setting.on, hour: setting.hour } }));
}

const settingOf = (all: Record<string, ScheduleSetting>, key: string): ScheduleSetting => all[key] ?? { on: true, hour: DEFAULT_HOUR };

/** The jobs that apply to a client (their feature is on), with settings, last run and next run. */
export async function listJobs(deps: ScheduleDeps, store: OrgStore, clientId: string, entitled: Parameters<ModuleRegistry["jobs"]>[0], now = new Date()): Promise<JobInfo[]> {
  const settings = await readSettings(store, clientId);
  const out: JobInfo[] = [];
  for (const { module, job } of deps.registry.jobs(entitled)) {
    const m = deps.registry.list().find((x) => x.id === module)!;
    const def = m.jobs.find((j) => j.id === job)!;
    const key = `${module}/${job}`;
    const setting = settingOf(settings, key);
    const history = (await store.listRecords<JobRunRecord>(runs(key, clientId))).map((r) => ({ ...r.data, period: r.data.period ?? r.id })).sort((a, b) => b.at.localeCompare(a.at));
    const last = history[0];
    const ran = history.some((r) => r.period === localPeriod(def.schedule, now) && !r.byHand);
    const next = deps.works[key] ? nextRun(def.schedule, setting, ran, now) : undefined;
    out.push({
      key, module, moduleName: m.name, job, name: def.name ?? m.name, description: def.description ?? "", schedule: def.schedule, setting, available: !!deps.works[key],
      ...(last ? { last } : {}), ...(next ? { next: next.toISOString() } : {})
    });
  }
  return out;
}

async function work(deps: ScheduleDeps, store: OrgStore, ctx: TenantContext, key: string, now: Date): Promise<{ ok: boolean; summary?: string; error?: string }> {
  const fn = deps.works[key];
  if (!fn) return { ok: false, error: "This job can't run in this build yet." };
  const clientId = ctx.clientId!;
  const dir = new Directory(store, ctx);
  try {
    const environments = await dir.environments(clientId);
    const entitlement = await dir.entitlement(clientId);
    const hubs: Metered[] = [];
    const systems = async () => {
      if (!deps.connect) throw new Error("Client systems can't be reached from here: sign-in isn't set up.");
      const hub = await deps.connect(ctx, store, entitlement);
      hubs.push(hub);
      return hub;
    };
    try {
      return { ok: true, summary: await fn({ ctx, store, environments, systems, now }) };
    } finally {
      await recordCalls(store, clientId, { module: key.split("/")[0] ?? "jobs", key: `job ${key}` }, hubs);
    }
  } catch (e) {
    return { ok: false, error: (e as Error).message.split("\n")[0]!.slice(0, 500) };
  }
}

/** Runs one job for one client now, whatever its schedule, and keeps how it went. */
export async function runJobNow(deps: ScheduleDeps, store: OrgStore, clientId: string, key: string, now = new Date()): Promise<JobRunRecord> {
  const ctx = systemContext(store.orgId, clientId, key.replace("/", "."));
  const at = now.toISOString();
  const r = await work(deps, store, ctx, key, now);
  const rec: JobRunRecord = { period: `byhand-${at.replace(/\D/g, "")}`, at, finishedAt: new Date().toISOString(), byHand: true, ...r };
  await store.putRecord(runs(key, clientId), rec.period, rec);
  return rec;
}

/** Runs every job that is on and due, once per period, for every client of an organisation. */
export async function runDueJobs(deps: ScheduleDeps, backend: Backend, orgId: string, now = new Date()): Promise<{ key: string; clientId: string; ok: boolean; error?: string }[]> {
  const sys = systemContext(orgId, undefined, "schedules");
  const dir = new Directory(new OrgStore(backend, sys), sys);
  const org = await dir.plan();
  const done: { key: string; clientId: string; ok: boolean; error?: string }[] = [];
  for (const c of await dir.clients()) {
    const store = new OrgStore(backend, systemContext(orgId, c.id, "schedules"));
    const entitled = { org, client: await dir.entitlement(c.id), now };
    const settings = await readSettings(store, c.id);
    for (const { module, job } of deps.registry.jobs(entitled)) {
      const key = `${module}/${job}`;
      if (!deps.works[key]) continue;
      const def = deps.registry.list().find((m) => m.id === module)!.jobs.find((j) => j.id === job)!;
      if (!isDue(def.schedule, settingOf(settings, key), now)) continue;
      const period = localPeriod(def.schedule, now);
      const at = now.toISOString();
      if (!(await store.createRecord(runs(key, c.id), period, { period, at }))) continue;
      const ctx = systemContext(orgId, c.id, key.replace("/", "."));
      const r = await work(deps, store, ctx, key, now);
      await store.putRecord(runs(key, c.id), period, { period, at, finishedAt: new Date().toISOString(), ...r });
      done.push({ key, clientId: c.id, ok: r.ok, ...(r.error ? { error: r.error } : {}) });
    }
  }
  return done;
}

/**
 * Starts the local timer: a first check shortly after start, then every five minutes. The timers don't
 * keep the process alive. Returns a function that stops them.
 */
export function startScheduleTimer(deps: ScheduleDeps, backend: Backend, orgId: string, o: { firstAfterMs?: number; everyMs?: number } = {}): () => void {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await runDueJobs(deps, backend, orgId);
    } catch (e) {
      deps.log?.(e);
    } finally {
      busy = false;
    }
  };
  const first = setTimeout(() => void tick(), o.firstAfterMs ?? 20_000);
  const every = setInterval(() => void tick(), o.everyMs ?? 300_000);
  first.unref();
  every.unref();
  return () => {
    clearTimeout(first);
    clearInterval(every);
  };
}
