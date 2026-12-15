import type { Store } from "./store.js";
import type { BcRead } from "./bcread.js";
import { NO_ADMIN_NOTE, bcEnvironmentReport, bcEnvironmentsOrChosen, bcFindings, bcScore, bcStorage, type BcEnvironment, type BcStorage } from "./businesscentral.js";
import { keptSourceLoads } from "./usage.js";

/**
 * The monthly audit for a Business Central environment: its health score and findings, the checks fixed
 * since last month, users with SUPER, failed job queue entries, the next update, storage, and page loads
 * when Application Insights is connected. Kept once a month like the Dataverse audit, so the monthly
 * messages, the service report and Improvements can use it. Only reads (GET, through bcread.ts).
 */

/** One Business Central environment's audit for a month. */
export interface BcMonthlyAudit {
  /** The month audited (YYYY-MM). */
  id: string;
  env: { name: string; type: string; version: string };
  ranAt: string;
  score: number | null;
  label: string;
  red: number;
  amber: number;
  previousScore?: number | null;
  /** The checks red or amber this month, so next month can say which were fixed. */
  open: { id: string; title: string; rag: "red" | "amber" }[];
  /** Checks red or amber last month that pass now. */
  fixed: string[];
  /** Checks that pass last month and are red or amber now. */
  worse: number;
  users: number;
  superUsers: number;
  failedJobs: number;
  extensions: number;
  update?: { targetVersion: string; date?: string };
  storageMb?: number;
  pageLoad?: { avgMs: number; p95Ms: number; views: number; signIns?: number };
  errors: string[];
}

const collection = (name: string) => `monthly|bc|${name.toLowerCase()}`;

/** One Business Central environment's monthly audits, newest first. */
export async function bcMonthlyAudits(store: Pick<Store, "listRecords">, name: string, limit = 36): Promise<BcMonthlyAudit[]> {
  return (await store.listRecords<BcMonthlyAudit>(collection(name), 200)).map((r) => r.data).sort((a, b) => b.id.localeCompare(a.id)).slice(0, limit);
}

/**
 * Audits one Business Central environment for `month` and keeps it (replacing that month's audit).
 *
 * Called by: runBcMonthlyAudit here.
 */
export async function bcMonthlyAudit(store: Store, read: BcRead, env: BcEnvironment, month: string, o: { now?: Date; storage?: BcStorage; admin?: boolean } = {}): Promise<BcMonthlyAudit> {
  const now = o.now ?? new Date();
  const report = await bcEnvironmentReport(read, env, { admin: o.admin !== false });
  const findings = bcFindings(report, o.storage, now).filter((f) => !f.error);
  const score = bcScore(findings);
  const open = findings.filter((f): f is typeof f & { rag: "red" | "amber" } => f.rag === "red" || f.rag === "amber").map((f) => ({ id: f.id, title: f.title, rag: f.rag }));
  const previous = (await bcMonthlyAudits(store, env.name)).find((a) => a.id < month);
  const nowOpen = new Set(open.map((f) => f.id));
  const before = new Set(previous?.open.map((f) => f.id) ?? []);
  const perf = (await keptSourceLoads(store, { kind: "bc", id: env.name }).catch(() => [])).find((p) => p.month === month);
  const audit: BcMonthlyAudit = {
    id: month, env: { name: env.name, type: env.type, version: env.version }, ranAt: now.toISOString(),
    score: score.value, label: score.label, red: open.filter((f) => f.rag === "red").length, amber: open.filter((f) => f.rag === "amber").length,
    previousScore: previous?.score, open,
    fixed: previous ? previous.open.filter((f) => !nowOpen.has(f.id)).map((f) => f.title) : [],
    worse: previous ? open.filter((f) => !before.has(f.id)).length : 0,
    users: report.users.filter((u) => u.enabled).length,
    superUsers: report.users.filter((u) => u.enabled && u.permissions.some((p) => p.roleId.toUpperCase() === "SUPER")).length,
    failedJobs: report.jobs.filter((j) => /error/i.test(j.status)).length,
    extensions: report.extensions.filter((e) => e.installed).length,
    update: report.update ? { targetVersion: report.update.targetVersion, date: report.update.date } : undefined,
    storageMb: report.storageKb !== undefined ? Math.round(report.storageKb / 1024) : undefined,
    pageLoad: perf ? { avgMs: perf.avgMs, p95Ms: perf.p95Ms, views: perf.views, signIns: perf.signIns } : undefined,
    errors: [...report.errors]
  };
  await store.putRecord(collection(env.name), month, audit);
  return audit;
}

/**
 * Audits `month` for each chosen Business Central environment (by name). A month already audited is
 * skipped unless `force` is set. An environment that can't be read is noted and the rest carry on.
 *
 * Called by: auditCommand in cli/changes.ts and monthlyRun in server/routes/changes.ts.
 */
export async function runBcMonthlyAudit(store: Store, read: BcRead, names: string[], month: string, o: { now?: Date; force?: boolean; output?: (t: string) => void } = {}): Promise<{ audits: BcMonthlyAudit[]; skipped: string[]; errors: string[] }> {
  const out = { audits: [] as BcMonthlyAudit[], skipped: [] as string[], errors: [] as string[] };
  if (!names.length) return out;
  const say = o.output ?? (() => undefined);
  let envs: BcEnvironment[];
  let admin = true;
  try {
    ({ envs, admin } = await bcEnvironmentsOrChosen(read, names));
  } catch (e) {
    out.errors.push(`Business Central environments couldn't be listed: ${(e as Error).message.split("\n")[0]}`);
    return out;
  }
  if (!admin) out.errors.push(NO_ADMIN_NOTE);
  const storage = admin ? await bcStorage(read).catch(() => undefined) : undefined;
  for (const name of names) {
    const env = envs.find((e) => e.name.toLowerCase() === name.toLowerCase());
    if (!env) { out.errors.push(`Business Central ${name}: not found in the tenant`); continue; }
    if (!o.force && (await bcMonthlyAudits(store, env.name)).some((a) => a.id === month)) { out.skipped.push(env.name); continue; }
    say(`Business Central ${env.name}: auditing ${month}…`);
    try {
      out.audits.push(await bcMonthlyAudit(store, read, env, month, { now: o.now, storage, admin }));
    } catch (e) {
      out.errors.push(`Business Central ${env.name}: ${(e as Error).message.split("\n")[0]}`);
    }
  }
  return out;
}
