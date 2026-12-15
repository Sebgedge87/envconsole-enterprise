import { collectDigest, digestMessage, digestSources, saveDigest, weekOf } from "./digest.js";
import { randomUUID } from "node:crypto";
import { monthlyMessages, postMessage, type Message } from "./monthlymessage.js";
import { getAppInsights, keepOtherSources, pageLoads } from "./usage.js";
import type { AzureDeps } from "./azure.js";
import { loadReleasePlans, releaseImpact, type ReleasePlanItem } from "./releaseplans.js";
import { captureSnapshot, SnapshotRepository, type DriftItem } from "./baselines.js";
import { deploymentReadiness, type ReadinessReport } from "./deploymentreadiness.js";
import { evaluateAlerts, postToTeams, type Alert, type Severity } from "./alerts.js";
import { withEnvironmentLease, OperationBusyError } from "./operationlock.js";
import type { EnvConfig } from "./config.js";
import type { Workspace } from "./environments.js";
import type { Store } from "./store.js";
import { readCapacity, saveCapacityReading } from "./capacity.js";
import { environmentId } from "./runs.js";
import { flagsFor, getApproved, getDiscovery, listDiscoveries, type DiscoverySnapshot } from "./cmdb.js";
import { auditedMonth, dailyChanges, monthDays, monthlyAudit, previousMonth, ranToday, type MonthlyParts } from "./changes.js";
import { capacityHistory } from "./capacity.js";
import { recordProcessDay } from "./improvements.js";
import { expiryAlerts, loadExpiring, saveExpiring, type ExpiringReport } from "./expiring.js";
import { linkPlans, loadMessageCenter, mcAlerts, saveMessageCenter, type McMessage, type McReport } from "./messagecenter.js";

/** One durable result for a single environment in an unattended monitoring run. */
export interface MonitorResult {
  environment: string;
  url: string;
  checkedAt: string;
  status: "healthy" | "warning" | "critical" | "failed";
  drift: DriftItem[];
  readiness?: ReadinessReport;
  alerts: Alert[];
  error?: string;
  notificationError?: string;
  /** Today's capacity reading couldn't be saved (usually a missing Power Platform admin permission); the rest of the run is unaffected. */
  capacityError?: string;
  /** Today's configuration discovery snapshot couldn't be taken; the rest of the run is unaffected. */
  discoveryError?: string;
  /** Today's change record couldn't be made, or last month's audit couldn't be done. */
  changesError?: string;
  monthlyError?: string;
}
export interface MonitorOptions {
  /** Optional Teams Workflows webhook. Omit to persist results without posting. */
  teamsWebhook?: string;
  /** Link included in Teams notifications. */
  dashboardUrl?: string;
  /** Only post alerts at or above this severity (default: warning). */
  minimumSeverity?: Severity;
  /** Stable test clock. */
  now?: Date;
  /** Inject notification delivery for deterministic tests. */
  notify?: (alerts: Alert[]) => Promise<void>;
  /** Posts a monthly message (tests stand one in; otherwise the Teams webhook). */
  postMessage?: (m: Message) => Promise<void>;
  /** How Application Insights is reached (tests pass stand-ins; otherwise the managed identity or Azure CLI). */
  azure?: AzureDeps;
  /** Business Central environments whose page loads to keep each month (those with Application Insights connected). */
  bcEnvironments?: string[];
  /**
   * Runs the monthly audit's health check for an environment. When given, the first run of each month
   * audits the month just finished (once per environment).
   */
  monthlyHealth?: (env: EnvConfig) => Promise<NonNullable<MonthlyParts["health"]>>;
  /**
   * Makes the weekly digest on the first run from Friday each week (once a week), and posts the team's
   * version to Teams when a channel is set. `fetchImpl` reads the public news feeds (tests stand one in).
   */
  weeklyDigest?: { fetchImpl?: typeof fetch };
  /**
   * Checks what's expiring (app secrets and certificates, Key Vault, trials, connections, Azure alerts) once
   * a day, keeps it for the Expiring page, and adds reminders at 60, 30, 14, 7 and 1 days. `collect` reads
   * the sources (the worker gives Graph, Azure and the admin APIs; tests stand one in).
   */
  expiring?: { collect: () => Promise<ExpiringReport> };
  /** Reads Microsoft 365 Message Center once a day (kept): Microsoft's posts about each change, with their tags and act-by dates. */
  messageCenter?: { read: () => Promise<McMessage[]> };
}

const monitorKey = (url: string): string => `monitor-result:${new URL(url).origin.toLowerCase()}`;
const notificationKey = (url: string): string => `monitor-notified:${new URL(url).origin.toLowerCase()}`;
const severity: Record<Severity, number> = { critical: 0, warning: 1, info: 2 };

/**
 * Read the latest completed monitoring result for an environment.
 *
 * Called by: GET /api/monitor/latest in server/index.ts and report consumers.
 * Reads: Store.getState; never queries or modifies Dataverse.
 */
export async function latestMonitorResult(store: Pick<Store, "getState">, url: string): Promise<MonitorResult | undefined> {
  const json = await store.getState(monitorKey(url));
  return json ? JSON.parse(json) as MonitorResult : undefined;
}

/**
 * Turn a detected configuration drift into a stable, actionable alert.
 *
 * Called by: runMonitoringCycle. No network or storage side effects.
 * These alerts are compared against previously notified fingerprints, so a
 * resolved/reappearing drift is not silently hidden by a changing date.
 */
export function driftAlerts(environmentName: string, drift: DriftItem[]): Alert[] {
  return drift.map((item) => ({
    id: `${environmentName}|drift|${item.category}|${item.key}|${item.kind}|${item.after ?? "absent"}`,
    env: environmentName,
    severity: item.kind === "removed" ? "critical" : "warning",
    kind: "audit",
    title: `${item.category} ${item.name} ${item.kind}`,
    detail: `${item.before ?? "not present"} → ${item.after ?? "not present"}`,
    route: "#/baselines"
  }));
}

/**
 * Evaluate one environment without making any Dataverse changes.
 *
 * Called by: runMonitoringCycle, which isolates failures per environment.
 * Reads: Dataverse solutions, components, health alerts and readiness inputs.
 * Writes: operational snapshot and monitoring result to Store only.
 *
 * A failed scan is persisted as "failed", not as a healthy status. No partial
 * snapshot is saved if its inventory read fails.
 */
async function checkEnvironment(
  ws: Workspace, store: Store, env: EnvConfig, now: Date
): Promise<MonitorResult> {
  const repo = new SnapshotRepository(store);
  const [capture, readiness, currentAlerts] = await Promise.all([
    captureSnapshot(ws.client(env), now),
    deploymentReadiness(ws.client(env)),
    evaluateAlerts(ws, [env], new Date(now.getTime() - 24 * 3600_000), now)
  ]);
  const saved = await repo.save(capture);
  const alerts = [...currentAlerts, ...driftAlerts(env.name, saved.changes)];
  const critical = alerts.some((a) => a.severity === "critical") || readiness.status === "blocked";
  const warning = alerts.length > 0 || readiness.status === "warnings";
  return {
    environment: env.name, url: env.url, checkedAt: now.toISOString(),
    status: critical ? "critical" : warning ? "warning" : "healthy",
    drift: saved.changes, readiness, alerts
  };
}

/**
 * Deliver new alerts with a recoverable notification outbox.
 *
 * Called by: runMonitoringCycle. Storage: Store.mutateState with Azure ETags.
 * Each alert fingerprint is claimed with a 15-minute delivery lease. Once a
 * Teams post succeeds, the fingerprint becomes "sent" for fourteen days.
 * A crashed worker leaves an expired claim that a later job can retry.
 *
 * Exactly-once delivery is impossible without a transactional Teams endpoint:
 * a post accepted just before the worker crashes may be sent twice after
 * the claim expires. This deliberately favours delivery over lost alerts.
 */
export async function notifyNew(
  store: Store, env: EnvConfig, alerts: Alert[], options: MonitorOptions, now: Date
): Promise<void> {
  const deliver = options.notify ?? (options.teamsWebhook
    ? (items: Alert[]) => postToTeams(options.teamsWebhook!, items, { dashboardUrl: options.dashboardUrl })
    : undefined);
  if (!deliver || !alerts.length) return;
  const cutoff = severity[options.minimumSeverity ?? "warning"];
  const candidates = alerts.filter((a) => severity[a.severity] <= cutoff);
  if (!candidates.length) return;
  const key = notificationKey(env.url);
  const owner = randomUUID();
  const claimed: Alert[] = [];
  type Delivery = { status: "sending" | "sent"; owner: string; at: string };
  await store.mutateState(key, (raw) => {
    // This updater may be called multiple times on ETag conflicts: clear the
    // claim list each time and only return entries won in the final version.
    claimed.length = 0;
    const state: Record<string, Delivery> = raw ? JSON.parse(raw) : {};
    const sentCutoff = now.getTime() - 14 * 86_400_000;
    const staleCutoff = now.getTime() - 15 * 60_000;
    for (const [id, delivery] of Object.entries(state)) {
      const age = Date.parse(delivery.at);
      if (!Number.isFinite(age) || (delivery.status === "sent" && age < sentCutoff)
        || (delivery.status === "sending" && age < staleCutoff)) delete state[id];
    }
    for (const alert of candidates) if (!state[alert.id]) {
      state[alert.id] = { status: "sending", owner, at: now.toISOString() };
      claimed.push(alert);
    }
    return JSON.stringify(state);
  });
  if (!claimed.length) return;
  try {
    await deliver(claimed);
    // Commit delivery success. Another execution is never allowed to mark our
    // notifications sent unless it owns the exact claim.
    await store.mutateState(key, (raw) => {
      const state: Record<string, Delivery> = raw ? JSON.parse(raw) : {};
      for (const alert of claimed) if (state[alert.id]?.owner === owner) {
        state[alert.id] = { status: "sent", owner, at: now.toISOString() };
      }
      return JSON.stringify(state);
    });
  } catch (error) {
    // Make transient webhook failures retryable immediately. If the worker dies
    // before this block, the next run can retry after the lease expires.
    await store.mutateState(key, (raw) => {
      const state: Record<string, Delivery> = raw ? JSON.parse(raw) : {};
      for (const alert of claimed) if (state[alert.id]?.owner === owner) delete state[alert.id];
      return JSON.stringify(state);
    });
    throw error;
  }
}

/**
 * Once a day: records what changed (configuration discovery, processes, settings; see changes.ts). Every run:
 * alerts for solutions not on the approved list, from the newest discovery snapshot.
 */
async function dailyDiscovery(ws: Workspace, store: Store, env: EnvConfig, now: Date, result: MonitorResult, plans: ReleasePlanItem[]): Promise<Alert[]> {
  if (!(await ranToday(store, env.url, now))) {
    try {
      const day = await dailyChanges(ws.client(env), env, store, { now });
      // Yesterday's flow and plug-in runs, for process completion on Improvements.
      await recordProcessDay(ws.client(env), store, env, now).catch((e: Error) => day.errors.push(`process runs: ${e.message.split("\n")[0]}`));
      if (day.errors.length) result.changesError = day.errors.join("; ");
    } catch (error) {
      result.changesError = (error as Error).message;
    }
  }
  const [snap] = await listDiscoveries(store, env.url, 1);
  if (!snap) return [];
  const approved = await getApproved(store, env.url);
  const expected = approved.baselineId ? await getDiscovery(store, env.url, approved.baselineId) : undefined;
  const flags: Alert[] = flagsFor(snap, approved, expected)
    .filter((f) => f.severity === "Red")
    .map((f) => ({ id: `${env.name}|configuration|${f.rule}|${f.name}`, env: env.name, severity: "warning", kind: "configuration", title: `${f.rule}: ${f.name}`, detail: f.detail, route: "#/discovery" }));
  return [...flags, ...releaseAlerts(plans, snap, env, now)];
}

/**
 * Features in Microsoft's release plans that turn on by themselves in the next 30 days, in a product the
 * environment has, and that touch its own components: one alert each (posted once, as other alerts are).
 */
export function releaseAlerts(plans: ReleasePlanItem[], snap: DiscoverySnapshot, env: EnvConfig, now: Date): Alert[] {
  if (!plans.length) return [];
  return releaseImpact(plans, snap, now.toISOString().slice(0, 10), { horizonDays: 30 })
    .filter((i) => i.automatic && i.components.length && i.next)
    .map((i) => ({ id: `${env.name}|release|${i.item.id}|${i.next!.stage}`, env: env.name, severity: "info", kind: "release", title: `${i.item.product}: "${i.item.feature}" turns on automatically (${i.next!.stage}, ${i.next!.date})`, detail: i.because, route: "#/releasewave" }));
}

/** The first run of a month audits the month just finished (once): the health check, its changes and storage. */
async function monthlyIfDue(store: Store, env: EnvConfig, now: Date, options: MonitorOptions, result: MonitorResult): Promise<void> {
  if (!options.monthlyHealth) return;
  const month = previousMonth(now);
  if (await auditedMonth(store, env.url, month)) return;
  // Only once there's something to audit: daily records from that month.
  if (!(await monthDays(store, env.url, month)).length) return;
  const parts: MonthlyParts = { storage: await capacityHistory(store, env.url).catch(() => []) };
  // Page loads: read Application Insights so the month just finished is kept (it isn't needed for the rest).
  const appId = await getAppInsights(store, env.url).catch(() => undefined);
  if (appId) await pageLoads(store, env.url, appId, { now, months: 3, ...options.azure }).catch(() => undefined);
  try {
    parts.health = await options.monthlyHealth(env);
  } catch (error) {
    parts.health = { error: (error as Error).message.split("\n")[0]! };
  }
  const audit = await monthlyAudit(store, env, month, parts, { now });
  if (audit.errors.length) result.monthlyError = audit.errors.join("; ");
}

/**
 * Posts the month's three messages (technical, client summary, customer success report) to Teams once,
 * when every environment with daily records for the month just finished has been audited.
 */
async function postMonthlyMessage(store: Store, environments: EnvConfig[], now: Date, options: MonitorOptions): Promise<void> {
  if (!options.monthlyHealth || (!options.teamsWebhook && !options.postMessage)) return;
  const month = previousMonth(now);
  const key = `monthly-message:${month}`;
  if (await store.getState(key)) return;
  for (const e of environments) {
    if ((await monthDays(store, e.url, month)).length && !(await auditedMonth(store, e.url, month))) return;
  }
  const messages = await monthlyMessages(store, environments, month);
  if (!messages.length) return;
  const post = options.postMessage ?? ((m: Message) => postMessage(options.teamsWebhook!, m, { dashboardUrl: options.dashboardUrl }));
  for (const m of messages) await post(m);
  await store.putState(key, now.toISOString());
}

/** Makes and keeps the week's digest from Friday on (once a week), posting the team's version to Teams. */
async function weeklyDigestIfDue(store: Store, now: Date, options: MonitorOptions): Promise<void> {
  if (!options.weeklyDigest || ![5, 6, 0].includes(now.getUTCDay())) return;
  const key = `digest-week:${weekOf(now)}`;
  if (await store.getState(key)) return;
  const d = await collectDigest(await digestSources(store), { now, fetchImpl: options.weeklyDigest.fetchImpl });
  await saveDigest(store, d);
  await store.putState(key, now.toISOString());
  if (!options.teamsWebhook && !options.postMessage) return;
  const plans = (await loadReleasePlans(store).catch(() => ({ items: [] as ReleasePlanItem[] }))).items;
  const post = options.postMessage ?? ((m: Message) => postMessage(options.teamsWebhook!, m, { dashboardUrl: options.dashboardUrl }));
  await post(digestMessage(d, plans, { mc: (await loadMessageCenter(store).catch(() => undefined))?.messages }));
}

/** Today's expiring check: read once a day (kept), otherwise the kept one. */
async function expiringToday(store: Store, now: Date, options: MonitorOptions): Promise<{ report?: ExpiringReport }> {
  const kept = await loadExpiring(store);
  if (!options.expiring || kept?.checkedAt.slice(0, 10) === now.toISOString().slice(0, 10)) return { report: kept };
  const report = await options.expiring.collect();
  await saveExpiring(store, report);
  return { report };
}

/** Today's Message Center read: once a day (kept, linked to the release plans), otherwise the kept one. A failed read is kept with its error. */
async function messageCenterToday(store: Store, now: Date, options: MonitorOptions, plans: ReleasePlanItem[]): Promise<McReport | undefined> {
  const kept = await loadMessageCenter(store);
  if (!options.messageCenter || kept?.checkedAt.slice(0, 10) === now.toISOString().slice(0, 10)) return kept;
  let report: McReport;
  try { report = { checkedAt: now.toISOString(), messages: linkPlans(await options.messageCenter.read(), plans) }; }
  catch (e) { report = { checkedAt: now.toISOString(), messages: kept?.messages ?? [], error: (e as Error).message.split("\n")[0] }; }
  await saveMessageCenter(store, report);
  return report;
}

/**
 * Execute one durable, unattended monitoring cycle across selected environments.
 *
 * Called by: src/worker/index.ts or a scheduler/CLI with an app-only reader token.
 * Authentication: the caller supplies a Workspace configured with readOnly=true.
 * Reads: Dataverse via user/app roles; the monitoring job requires app read roles.
 * Writes: Store operational snapshots, reports and deduplication state ONLY.
 * Alerts: Teams Workflows webhook is optional and must be explicitly configured.
 * Isolation: per environment origin; a failure in one environment does not skip
 * remaining environments.
 *
 * @returns One report per environment; failed environments remain visible.
 */
export async function runMonitoringCycle(
  ws: Workspace, store: Store, environments: EnvConfig[], options: MonitorOptions = {}
): Promise<MonitorResult[]> {
  if (!ws.readOnly) throw new Error("Monitoring requires a read-only Workspace");
  const now = options.now ?? new Date();
  const reports: MonitorResult[] = [];
  // Microsoft's release plans, if imported: read once for every environment.
  const plans = (await loadReleasePlans(store).catch(() => ({ items: [] as ReleasePlanItem[] }))).items;
  const expiring = await expiringToday(store, now, options).catch((e: Error) => ({ error: e.message }));
  const mc = await messageCenterToday(store, now, options, plans).catch(() => undefined);
  for (const env of environments) {
    let result: MonitorResult;
    try {
      // Include the entire monitoring transaction under a single lease so that
      // no other writer captures an inconsistent baseline before this one finishes.
      result = await withEnvironmentLease(store, env.url, "scheduled monitoring", async (leaseSignal) => {
        const checked = await checkEnvironment(ws.withSignal(leaseSignal), store, env, now);
        // A capacity reading a day builds up growth on the Capacity page; its own failure doesn't fail the run.
        try {
          const id = await environmentId(ws.withSignal(leaseSignal).client(env));
          if (!id) throw new Error("The environment's Power Platform ID couldn't be read.");
          await saveCapacityReading(store, env.url, await readCapacity(ws.tokens, id, ws.clientOptions.fetchImpl as never, now));
        } catch (error) {
          checked.capacityError = (error as Error).message;
        }
        // A configuration discovery snapshot a day gives the day, week and month change reports; solutions
        // not on the approved list are alerted.
        try {
          checked.alerts.push(...(await dailyDiscovery(ws.withSignal(leaseSignal), store, env, now, checked, plans)));
        } catch (error) {
          checked.discoveryError = (error as Error).message;
        }
        try {
          await monthlyIfDue(store, env, now, options, checked);
        } catch (error) {
          checked.monthlyError = (error as Error).message;
        }
        if ("error" in expiring) checked.discoveryError = [checked.discoveryError, `Expiring items not checked: ${expiring.error}`].filter(Boolean).join("; ");
        else checked.alerts.push(...expiryAlerts(expiring.report, env, env === environments[0], now));
        checked.alerts.push(...mcAlerts(mc, env, env === environments[0], now));
        await store.putState(monitorKey(env.url), JSON.stringify(checked));
        try {
          await notifyNew(store, env, checked.alerts, options, now);
        } catch (error) {
          // Do not convert a valid Dataverse assessment into a failed health
          // scan when only the outbound notification failed.
          checked.notificationError = (error as Error).message;
          await store.putState(monitorKey(env.url), JSON.stringify(checked));
        }
        return checked;
      }, 60);
    } catch (error) {
      result = {
        environment: env.name, url: env.url, checkedAt: now.toISOString(), status: "failed",
        drift: [], alerts: [], error: (error as Error).message
      };
      // A busy environment shouldn't overwrite a successful report from the
      // operation that currently owns the lease.
      if (!(error instanceof OperationBusyError)) await store.putState(monitorKey(env.url), JSON.stringify(result));
    }
    reports.push(result);
  }
  try {
    await postMonthlyMessage(store, environments, now, options);
  } catch (error) {
    for (const r of reports) r.monthlyError = [r.monthlyError, `Monthly message not posted: ${(error as Error).message}`].filter(Boolean).join("; ");
  }
  // Business Central and Power Pages page loads: kept once a month, as each Dataverse environment's are.
  const othersKey = `perf-others:${previousMonth(now)}`;
  if (options.monthlyHealth && !(await store.getState(othersKey).catch(() => "x"))) {
    await keepOtherSources(store, options.bcEnvironments ?? [], { now, ...options.azure }).catch(() => undefined);
    await store.putState(othersKey, now.toISOString()).catch(() => undefined);
  }
  try {
    await weeklyDigestIfDue(store, now, options);
  } catch (error) {
    for (const r of reports) r.monthlyError = [r.monthlyError, `Weekly digest not made: ${(error as Error).message}`].filter(Boolean).join("; ");
  }
  return reports;
}
