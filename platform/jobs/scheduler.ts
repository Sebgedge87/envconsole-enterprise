/**
 * Jobs: modules declare jobs in their manifests ("hourly", "daily", "monthly"); the scheduler runs
 * each one for every client whose feature is on, once per period. Each run claims its period with a
 * conditional write, so two instances never run the same job for the same client in one period.
 * Locally a timer calls `runDue`; hosted, a queue trigger does.
 */
import type { ModuleRegistry, Entitled } from "../kernel/registry.js";
import type { OrgStore } from "../storage/store.js";
import { systemContext, type TenantContext } from "../tenancy/context.js";

/** How often a job runs. */
export type Schedule = "hourly" | "daily" | "monthly";

/** The work a job does for one client. */
export type JobHandler = (ctx: TenantContext, signal: AbortSignal) => Promise<void>;

/** The period a time falls in, for a schedule: `2026-12-14T10`, `2026-12-14` or `2026-12`. */
export function periodOf(schedule: Schedule, now: Date): string {
  const iso = now.toISOString();
  if (schedule === "hourly") return iso.slice(0, 13);
  if (schedule === "daily") return iso.slice(0, 10);
  return iso.slice(0, 7);
}

/** What happened to one job for one client. */
export interface JobRun {
  module: string;
  job: string;
  clientId: string;
  period: string;
  status: "ran" | "failed" | "skipped";
  error?: string;
}

/** One organisation's clients, as the scheduler needs them. */
export interface OrgClients {
  store: OrgStore;
  clients: (Entitled & { clientId: string })[];
}

/** Runs due jobs. Handlers are registered by `module/job`. */
export class Scheduler {
  private readonly handlers = new Map<string, JobHandler>();

  constructor(private readonly registry: ModuleRegistry) {}

  /** Registers the handler for a job a manifest declares. */
  handle(moduleId: string, jobId: string, handler: JobHandler): void {
    const m = this.registry.list().find((x) => x.id === moduleId);
    if (!m?.jobs.some((j) => j.id === jobId)) throw new Error(`${moduleId} declares no job "${jobId}".`);
    this.handlers.set(`${moduleId}/${jobId}`, handler);
  }

  /** Runs every job that is due in `now`'s period and hasn't run yet, for each client where its feature is on. */
  async runDue(orgs: OrgClients[], now = new Date(), signal: AbortSignal = new AbortController().signal): Promise<JobRun[]> {
    const runs: JobRun[] = [];
    for (const { store, clients } of orgs) {
      for (const c of clients) {
        for (const { module, job } of this.registry.jobs(c)) {
          const def = this.registry.list().find((m) => m.id === module)?.jobs.find((j) => j.id === job);
          const handler = this.handlers.get(`${module}/${job}`);
          if (!def || !handler) continue;
          const schedule: Schedule = def.schedule;
          const period = periodOf(schedule, now);
          const claimed = await store.createRecord(`jobs/${module}/${job}/${c.clientId}`, period, { at: now.toISOString() });
          if (!claimed) continue;
          const ctx = systemContext(store.orgId, c.clientId, `${module}/${job}`);
          try {
            await handler(ctx, signal);
            runs.push({ module, job, clientId: c.clientId, period, status: "ran" });
          } catch (e) {
            const error = (e as Error).message;
            await store.putRecord(`jobs/${module}/${job}/${c.clientId}`, period, { at: now.toISOString(), error });
            runs.push({ module, job, clientId: c.clientId, period, status: "failed", error });
          }
        }
      }
    }
    return runs;
  }
}
