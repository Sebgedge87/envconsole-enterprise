import type { DataverseClient } from "./dataverse.js";
import type { EnvConfig } from "./config.js";
import type { Store } from "./store.js";
import type { EnvHealthCheck } from "./health.js";
import { auditedMonth, monthDays, monthlyAudit, type DayRecord, type MonthlyAudit, type MonthlyParts } from "./changes.js";
import { userActivity } from "./useractivity.js";
import { capacityHistory } from "./capacity.js";
import { getAppInsights, pageLoads } from "./usage.js";
import { powerPagesFindings, powerPagesReport } from "./powerpages.js";

/**
 * The monthly full audit for a set of environments: for each, the full health check, the month's sign-ins,
 * storage and page loads, then the month's audit is kept. Shared by `pcx audit monthly` and the Reports
 * page (POST /api/monthly/run). Only reads the environments.
 */

/** What runMonthlyAudit needs from outside. */
export interface MonthlyRunDeps {
  /** Runs (and keeps) the full health check for one environment. */
  runHealth: (env: EnvConfig) => Promise<EnvHealthCheck>;
  /** A read-only client for one environment (for sign-ins). */
  client: (env: EnvConfig) => DataverseClient;
  /** Progress lines. */
  output?: (text: string) => void;
}

/** What one run produced. */
export interface MonthlyRunResult {
  month: string;
  audits: MonthlyAudit[];
  checks: EnvHealthCheck[];
  days: Map<string, DayRecord[]>;
  /** Environments left alone because the month was already audited (without force). */
  skipped: string[];
}

/** Months between the audited month and now, at least 1, so sign-ins reach back far enough. */
function monthsBack(month: string, now: Date): number {
  return Math.max(1, (now.getUTCFullYear() - Number(month.slice(0, 4))) * 12 + now.getUTCMonth() + 1 - Number(month.slice(5, 7)) + 1);
}

/**
 * Audits `month` for each environment. A month already audited is skipped unless `force` is set. One
 * part failing (health, sign-ins) is noted on that audit and doesn't stop the rest.
 *
 * Called by: auditCommand in cli/changes.ts and monthlyRun in server/routes/changes.ts.
 */
export async function runMonthlyAudit(store: Store, envs: EnvConfig[], month: string, deps: MonthlyRunDeps, o: { now?: Date; force?: boolean } = {}): Promise<MonthlyRunResult> {
  const now = o.now ?? new Date();
  const out = deps.output ?? (() => undefined);
  const result: MonthlyRunResult = { month, audits: [], checks: [], days: new Map(), skipped: [] };
  for (const env of envs) {
    const name = env.label ?? env.name;
    if (!o.force && (await auditedMonth(store, env.url, month))) {
      result.skipped.push(env.name);
      out(`${name}: ${month} already audited (use --force to run again).`);
      continue;
    }
    out(`${name}: auditing ${month}…`);
    const parts: MonthlyParts = {};
    try {
      const check = await deps.runHealth(env);
      result.checks.push(check);
      parts.health = check;
    } catch (e) {
      parts.health = { error: (e as Error).message.split("\n")[0]! };
    }
    try {
      const ua = await userActivity(deps.client(env), env, { months: Math.min(24, monthsBack(month, now)), now, store });
      const i = ua.months.indexOf(month);
      parts.signIns = ua.error ? { error: ua.error } : { accessLogged: ua.accessLogged, people: i < 0 ? [] : ua.people.map((p) => p.months[i]!) };
    } catch (e) {
      parts.signIns = { error: (e as Error).message.split("\n")[0]! };
    }
    // Power Pages sites, when the environment has any (an environment without them has nothing to say).
    try {
      const pp = await powerPagesReport(deps.client(env), env);
      if (pp.sites.length) {
        const findings = powerPagesFindings(pp.sites);
        parts.powerPages = { sites: pp.sites.length, red: findings.filter((f) => f.rag === "red").length, amber: findings.filter((f) => f.rag === "amber").length,
          changes: pp.sites.reduce((n, site) => n + site.changes.filter((c) => c.on.startsWith(month)).length, 0) };
      }
    } catch {
      // No Power Pages tables in this environment.
    }
    parts.storage = await capacityHistory(store, env.url).catch(() => []);
    const appId = await getAppInsights(store, env.url).catch(() => undefined);
    if (appId) await pageLoads(store, env.url, appId, { now, months: 3 }).catch((e: Error) => out(`${env.name}: page loads couldn't be read from Application Insights: ${e.message.split("\n")[0]}`));
    result.days.set(env.url, await monthDays(store, env.url, month));
    result.audits.push(await monthlyAudit(store, env, month, parts, { now }));
  }
  return result;
}
