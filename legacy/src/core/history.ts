import { existsSync } from "node:fs";
import { join } from "node:path";
import type { EnvConfig } from "./config.js";
import type { Workspace } from "./environments.js";
import { listProblemJobs, type Job } from "./jobs.js";
import { buildRunReport, fetchRunData, type RunData, type RunReport } from "./runs.js";
import { dataHome, readSecure, writeSecure, writeSecureAsync } from "./secure.js";
import { slowStep } from "./util.js";

/** How far back the background fetch goes; the pages offer 24 hours, 7 days and 30 days from it. */
export const HISTORY_DAYS = 30;
/** Fetched again in the background once it's this old. */
export const REFRESH_MS = 15 * 60_000;
/** The cache file is written this long after the last change, once, rather than after each environment. */
const SAVE_DELAY_MS = 5_000;

export interface EnvHistory {
  url: string;
  fetchedAt?: string;
  runs?: RunData;
  jobs?: Job[];
  runsError?: string;
  jobsError?: string;
}

export interface HistoryStatus {
  env: string;
  state: "loading" | "ready" | "failed" | "not loaded";
  fetchedAt?: string;
  error?: string;
}

/** Where the run-history and background-jobs cache is kept on this machine. */
export function historyCachePath(): string {
  return join(dataHome(), "cache", "history.json");
}

/** Jobs created in a period: since `since`, and before `until` when a date range is chosen. */
export function inPeriod(jobs: Job[], since: Date, until?: Date): Job[] {
  const from = since.getTime(), to = until?.getTime() ?? Infinity;
  return jobs.filter((j) => { const t = Date.parse(j.created); return t >= from && t < to; });
}

/**
 * Flow runs, plug-in trace logs and problem background jobs for the last 30 days, per environment,
 * fetched in the background after sign-in so Run history and Background jobs open straight away.
 * Kept in memory and (on this machine) in a cache file readable only by you.
 */
export class HistoryCache {
  private data = new Map<string, EnvHistory>();
  private loading = new Map<string, Promise<void>>();
  private failedAt = new Map<string, number>();
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private saving: Promise<void> = Promise.resolve();

  constructor(
    private ws: Workspace,
    private opts: { file?: string; now?: () => Date } = {}
  ) {
    if (opts.file && existsSync(opts.file)) {
      try {
        const file = opts.file;
        const saved = slowStep("reading the run-history cache", () => JSON.parse(readSecure(file)) as { envs?: EnvHistory[] });
        for (const e of saved.envs ?? []) if (e.url) this.data.set(e.url.toLowerCase(), e);
      } catch {
        /* a damaged cache is simply fetched again */
      }
    }
  }

  private now = () => this.opts.now?.() ?? new Date();
  private key = (env: EnvConfig) => env.url.toLowerCase();

  private age(env: EnvConfig): number {
    const at = this.data.get(this.key(env))?.fetchedAt;
    return at ? this.now().getTime() - Date.parse(at) : Infinity;
  }

  /** Fetches one environment's 30 days (or joins a fetch already under way). */
  refreshEnv(env: EnvConfig): Promise<void> {
    const k = this.key(env);
    const running = this.loading.get(k);
    if (running) return running;
    const p = (async () => {
      const client = this.ws.client(env);
      const since = new Date(this.now().getTime() - HISTORY_DAYS * 86_400_000);
      const before = this.data.get(k);
      // Runs and plug-in logs from finished days don't change: with a copy less than two days old,
      // only read from the start of yesterday (a run started late yesterday can still be finishing).
      const yesterday = new Date(Date.UTC(this.now().getUTCFullYear(), this.now().getUTCMonth(), this.now().getUTCDate()) - 86_400_000);
      const recent = before?.runs && before.fetchedAt && this.now().getTime() - Date.parse(before.fetchedAt) < 2 * 86_400_000 && Date.parse(before.runs.since) <= since.getTime() + 86_400_000;
      const readFrom = recent ? yesterday : since;
      const [fresh, jobs] = await Promise.allSettled([fetchRunData(client, readFrom, { maxFlows: 10_000, maxLogs: 3_000 }), listProblemJobs(client, since, this.now(), 3_000)]);
      const runs: PromiseSettledResult<RunData> =
        fresh.status === "fulfilled" && recent
          ? { status: "fulfilled", value: mergeRuns(before!.runs!, fresh.value, readFrom, since) }
          : fresh;
      const prev = before;
      if (runs.status === "rejected" && jobs.status === "rejected") {
        // Keep what was there before (e.g. while signed out); say why it couldn't be refreshed.
        this.data.set(k, { ...(prev ?? { url: env.url }), runsError: (runs.reason as Error).message, jobsError: (jobs.reason as Error).message });
        this.failedAt.set(k, Date.now());
        return;
      }
      this.failedAt.delete(k);
      this.data.set(k, {
        url: env.url,
        fetchedAt: this.now().toISOString(),
        runs: runs.status === "fulfilled" ? runs.value : prev?.runs,
        jobs: jobs.status === "fulfilled" ? jobs.value : prev?.jobs,
        runsError: runs.status === "rejected" ? (runs.reason as Error).message : undefined,
        jobsError: jobs.status === "rejected" ? (jobs.reason as Error).message : undefined
      });
      this.scheduleSave();
    })().finally(() => this.loading.delete(k));
    this.loading.set(k, p);
    return p;
  }

  /**
   * Starts a background fetch for each environment whose history is missing or older than 15 minutes.
   * Doesn't wait. An environment that just failed (for example while signed out) is retried after a minute.
   */
  warm(envs: EnvConfig[], force = false): void {
    for (const e of envs) {
      const k = this.key(e);
      if (this.loading.has(k)) continue;
      if (!force && this.age(e) < REFRESH_MS) continue;
      if (!force && Date.now() - (this.failedAt.get(k) ?? 0) < 60_000) continue;
      void this.refreshEnv(e).catch(() => undefined);
    }
  }

  /** Waits for history that's missing or being fetched; stale history is returned at once and refreshed behind it. */
  private async ready(env: EnvConfig, force: boolean): Promise<EnvHistory> {
    const k = this.key(env);
    if (force || !this.data.get(k)?.fetchedAt) await this.refreshEnv(env);
    else if (this.loading.has(k)) await this.loading.get(k);
    else if (this.age(env) >= REFRESH_MS) this.warm([env]);
    return this.data.get(k) ?? { url: env.url };
  }

  async runs(env: EnvConfig, since: Date, force = false, until?: Date): Promise<RunReport & { cachedAt?: string }> {
    const h = await this.ready(env, force);
    if (!h.runs) throw new Error(h.runsError ?? "Run history couldn't be read");
    return { ...buildRunReport(h.runs, env, since, until), cachedAt: h.fetchedAt };
  }

  async jobs(env: EnvConfig, since: Date, force = false, until?: Date): Promise<{ jobs: Job[]; cachedAt?: string }> {
    const h = await this.ready(env, force);
    if (!h.jobs) throw new Error(h.jobsError ?? "Background jobs couldn't be read");
    return { jobs: inPeriod(h.jobs, since, until), cachedAt: h.fetchedAt };
  }

  /** After the plug-in trace setting is changed, so the page shows the new one without fetching everything again. */
  setTraceSetting(env: EnvConfig, setting: NonNullable<RunData["plugins"]["setting"]>): void {
    const h = this.data.get(this.key(env));
    if (h?.runs) h.runs.plugins.setting = setting;
  }

  /** After cancelling or resuming jobs, the cached list is out of date: fetch it again. */
  invalidate(env: EnvConfig): void {
    const h = this.data.get(this.key(env));
    if (h) h.fetchedAt = undefined;
  }

  status(envs: EnvConfig[]): HistoryStatus[] {
    return envs.map((e) => {
      const h = this.data.get(this.key(e));
      const state = this.loading.has(this.key(e)) ? "loading" : h?.fetchedAt ? "ready" : h?.runsError ? "failed" : "not loaded";
      return { env: e.name, state, fetchedAt: h?.fetchedAt, error: state === "failed" ? h?.runsError : undefined };
    });
  }

  /** Forgets everything, on disk too (on sign-out): written straight away, not after the usual delay. */
  clear(): void {
    this.data.clear();
    this.failedAt.clear();
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    const file = this.opts.file;
    if (file) {
      try {
        writeSecure(file, JSON.stringify({ savedAt: this.now().toISOString(), days: HISTORY_DAYS, envs: [] }));
      } catch {
        /* the cache is a convenience */
      }
    }
  }

  /** Saves the cache a few seconds after the last change (several environments finishing together make one write). */
  private scheduleSave(): void {
    if (!this.opts.file) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => { this.saveTimer = undefined; void this.save(); }, SAVE_DELAY_MS);
    this.saveTimer.unref?.();
  }

  /** Writes any change waiting to be saved now, and waits for the write. */
  async flush(): Promise<void> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = undefined;
      void this.save();
    }
    await this.saving;
  }

  /**
   * Writes the cache. Everything it holds is in memory (read once at start), so the file isn't read again;
   * turning it into text and encrypting it is timed, and the write itself doesn't hold up the server.
   */
  private save(): Promise<void> {
    const file = this.opts.file;
    if (!file) return Promise.resolve();
    const run = async () => {
      try {
        const envs = [...this.data.values()].filter((e) => e.fetchedAt);
        const text = slowStep("saving the run-history cache", () => JSON.stringify({ savedAt: this.now().toISOString(), days: HISTORY_DAYS, envs }));
        await writeSecureAsync(file, text);
      } catch {
        /* the cache is a convenience; the pages still work without it */
      }
    };
    this.saving = this.saving.then(run, run);
    return this.saving;
  }
}

/** The kept runs and logs before `cut`, and the freshly read ones after it, within the period. */
function mergeRuns(kept: RunData, fresh: RunData, cut: Date, since: Date): RunData {
  const c = cut.getTime();
  const s = since.getTime();
  const old = <T>(xs: T[], at: (x: T) => string) => xs.filter((x) => Date.parse(at(x)) < c && Date.parse(at(x)) >= s);
  return {
    since: since.toISOString(),
    flows: { ...fresh.flows, runs: fresh.flows.available ? [...fresh.flows.runs, ...old(kept.flows.runs, (r) => r.start)] : kept.flows.runs },
    plugins: { ...fresh.plugins, logs: [...fresh.plugins.logs, ...old(kept.plugins.logs, (l) => l.at)] }
  };
}
