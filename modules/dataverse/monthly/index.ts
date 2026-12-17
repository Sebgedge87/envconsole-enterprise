/**
 * Monthly service: the monthly technical audit of each Dataverse environment (health, changes, sign-ins,
 * storage, page loads, improvements) and the client service report made from it. Ported from the
 * original's monthlyrun.ts, changes.ts (monthly audits) and servicereport.ts. Audits keep summaries
 * only; the health check behind them is read live and not kept. Reads client systems only.
 */
import { monthlyAudit, monthlyAudits, monthlyWorkbook, previousMonth, saveMonthlyAudit, monthDays, type DayRecord, type MonthlyAudit } from "../../../legacy/src/core/changes.js";
import { serviceReport, serviceReportDocx } from "../../../legacy/src/core/servicereport.js";
import { userActivity } from "../../../legacy/src/core/useractivity.js";
import { DATAVERSE } from "../../../connectors/dataverse/index.js";
import { writeAudit } from "../../../platform/audit/audit.js";
import type { ConnectorHub } from "../../../platform/connect/hub.js";
import type { Environment } from "../../../platform/directory/directory.js";
import { HttpError, type RouteCall, type RouteHandler } from "../../../platform/http/server.js";
import type { JobWork } from "../../../platform/jobs/schedules.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";
import { legacyClient, legacyEnv, legacyStore } from "../../../platform/legacy/bridge.js";
import type { OrgStore } from "../../../platform/storage/store.js";
import type { TenantContext } from "../../../platform/tenancy/context.js";
import { capacityHistory } from "../capacity/index.js";
import { liveFullCheck } from "../health/legacy.js";
import { keptLoads } from "../usage/index.js";

const F = "monthly-service";
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export const MONTHLY_MANIFEST: ModuleManifest = {
  id: "monthly",
  version: "1.0.0",
  name: "Monthly service",
  dependsOn: [],
  permissions: [
    { id: "monthly.read", name: "See monthly audits", description: "See each month's technical audit and make the client service report." },
    { id: "monthly.run", name: "Run the monthly audit", description: "Audit a month now. Reads the client's environments; the summary is kept in the console." }
  ],
  features: [{ id: F, name: "Monthly service", plan: "professional", useCases: ["monthly", "service"] }],
  routes: [
    { method: "GET", path: "/api/monthly/audits", permission: "monthly.read", feature: F },
    { method: "POST", path: "/api/monthly/run", permission: "monthly.run", feature: F, changesClientSystem: false },
    { method: "GET", path: "/api/monthly/workbook", permission: "monthly.read", feature: F },
    { method: "GET", path: "/api/monthly/report", permission: "monthly.read", feature: F }
  ],
  pages: [{ route: "#/monthly", title: "Monthly service", group: "Shared", permission: "monthly.read", feature: F }],
  jobs: [{ id: "monthly.audit", schedule: "monthly", name: "Monthly service: technical audit", description: "On the 1st, audits the month just finished for each Dataverse environment and keeps the summary. Reads only.", permission: "monthly.read", feature: F }],
  reports: [
    { id: "monthly.service", name: "Monthly client service report", audience: "client", formats: ["docx"], feature: F,
      description: "One document for the client: each environment's health, what changed, what got better, usage and what Microsoft turns on next.",
      page: "#/monthly", route: "/api/monthly/report", ask: { month: "month" }, run: { route: "/api/monthly/run", environments: "each" } },
    { id: "monthly.audit", name: "Monthly technical audit", audience: "internal", formats: ["xlsx"], feature: F,
      description: "Every figure from the month's audit for every environment, with each one's changes by area.",
      page: "#/monthly", route: "/api/monthly/workbook", ask: { month: "month" }, run: { route: "/api/monthly/run", environments: "each" } }
  ],
  mcpTools: [],
  useCases: ["monthly", "service"]
};

const monthOf = (v: unknown, now = new Date()) => {
  const m = typeof v === "string" && v ? v : previousMonth(now);
  if (!MONTH.test(m)) throw new HttpError(400, "The month must look like 2026-11.");
  return m;
};
const dataverse = async (c: RouteCall) => {
  if (!c.ctx.clientId) throw new HttpError(400, "Choose a client first.");
  return (await c.directory.environments(c.ctx.clientId)).filter((e) => e.kind === "dataverse");
};

/** Audits one environment's month and keeps the summary (replacing any earlier one for that month). */
export async function auditEnvironment(hub: ConnectorHub, store: OrgStore, ctx: TenantContext, env: Environment, month: string, now = new Date()): Promise<MonthlyAudit> {
  const legacy = legacyStore(store, ctx);
  const cfg = legacyEnv(env);
  const parts: Parameters<typeof monthlyAudit>[3] = {};
  try { parts.health = await liveFullCheck(hub, env); } catch (e) { parts.health = { error: (e as Error).message.split("\n")[0]! }; }
  try {
    const back = Math.max(1, (now.getUTCFullYear() - Number(month.slice(0, 4))) * 12 + now.getUTCMonth() + 2 - Number(month.slice(5, 7)));
    const ua = await userActivity(legacyClient(env, { hub, connector: DATAVERSE }), cfg, { months: Math.min(24, back), now, store: legacy });
    const i = ua.months.indexOf(month);
    if (ua.error) parts.signIns = { error: ua.error };
    else parts.signIns = { accessLogged: ua.accessLogged, people: i < 0 ? [] : ua.people.map((p) => p.months[i]!) };
  } catch (e) { parts.signIns = { error: (e as Error).message.split("\n")[0]! }; }
  parts.storage = await capacityHistory(store, env).catch(() => []);
  const audit = await monthlyAudit(legacy, cfg, month, parts, { now });
  // Page loads are kept by Usage & performance, not in the original's store.
  const perf = (await keptLoads(store, env).catch(() => [])).find((p) => p.month === month);
  if (perf && !audit.pageLoad) {
    audit.pageLoad = { avgMs: perf.avgMs, p95Ms: perf.p95Ms, views: perf.views };
    await saveMonthlyAudit(legacy, audit);
  }
  return audit;
}

/** The kept audits for a month (and the month before, for comparison), one per environment. */
async function auditsFor(store: OrgStore, ctx: TenantContext, envs: Environment[], month: string) {
  const legacy = legacyStore(store, ctx);
  const prev = previousMonth(new Date(`${month}-15T00:00:00Z`));
  const out: { env: Environment; audit?: MonthlyAudit; previous?: MonthlyAudit }[] = [];
  for (const env of envs) {
    const all = await monthlyAudits(legacy, legacyEnv(env).url);
    out.push({ env, ...(all.find((a) => a.id === month) ? { audit: all.find((a) => a.id === month)! } : {}), ...(all.find((a) => a.id === prev) ? { previous: all.find((a) => a.id === prev)! } : {}) });
  }
  return out;
}

/** The job: on the 1st, audit the month just finished. One environment failing doesn't stop the rest. */
export const MONTHLY_JOBS: Record<string, JobWork> = {
  "monthly.audit": async ({ ctx, store, environments, systems, now }) => {
    const envs = environments.filter((e) => e.kind === "dataverse");
    if (!envs.length) return "No Dataverse environments.";
    const month = previousMonth(now);
    const hub = await systems();
    const lines: string[] = [];
    for (const e of envs) {
      try { const a = await auditEnvironment(hub, store, ctx, e, month, now); const textPart = () => {
        if (a.errors.length) return " (" + a.errors.length + " part" + (a.errors.length === 1 ? "" : "s") + " missing)";
        return "";
      };
      lines.push(`${e.name}: done${textPart()}`); }
      catch (err) { lines.push(`${e.name}: failed (${(err as Error).message.split("\n")[0]})`); }
    }
    return `${month}: ${lines.join("; ")}`;
  }
};

/** The module's route handlers. */
export const MONTHLY_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/monthly/audits": async (c) => {
    const month = monthOf(c.query.get("month"));
    const rows = await auditsFor(c.store, c.ctx, await dataverse(c), month);
    return { month, environments: rows.map((r) => ({ id: r.env.id, name: r.env.name, production: r.env.production, audit: r.audit ?? null, previous: r.previous ?? null })) };
  },
  "POST /api/monthly/run": async (c) => {
    const b = (c.body ?? {}) as { month?: unknown; environment?: unknown };
    const month = monthOf(b.month);
    const envs = (await dataverse(c)).filter((e) => !b.environment || e.id === b.environment);
    if (!envs.length) throw new HttpError(404, "There's no Dataverse environment to audit.");
    const hub = await c.systems();
    const done: MonthlyAudit[] = [];
    for (const e of envs) done.push(await auditEnvironment(hub, c.store, c.ctx, e, month));
    await writeAudit(c.store, c.ctx, { what: "monthly.audit", clientId: c.ctx.clientId, result: "ok", detail: { month, environments: envs.map((e) => e.id) } });
    return { month, audits: done };
  },
  "GET /api/monthly/workbook": async (c) => {
    const month = monthOf(c.query.get("month"));
    const rows = (await auditsFor(c.store, c.ctx, await dataverse(c), month)).filter((r) => r.audit);
    if (!rows.length) throw new HttpError(404, `Nothing audited for ${month} yet. Run the audit first.`);
    const days = new Map<string, DayRecord[]>();
    for (const r of rows) days.set(r.audit!.env.url, await monthDays(legacyStore(c.store, c.ctx), r.audit!.env.url, month));
    return { file: monthlyWorkbook(rows.map((r) => r.audit!), days), type: XLSX, name: `monthly-audit-${month}.xlsx` };
  },
  "GET /api/monthly/report": async (c) => {
    const month = monthOf(c.query.get("month"));
    const envs = await dataverse(c);
    const rows = (await auditsFor(c.store, c.ctx, envs, month)).filter((r) => r.audit);
    if (!rows.length) throw new HttpError(404, `Nothing audited for ${month} yet. Run the audit first.`);
    const client = (await c.directory.clients()).find((x) => x.id === c.ctx.clientId)?.name ?? "Client";
    const rep = serviceReport({ month, today: new Date().toISOString().slice(0, 10), client, ...(c.ctx.principal.name ? { preparedBy: c.ctx.principal.name } : {}),
      pairs: rows.map((r) => ({ audit: r.audit!, ...(r.previous ? { previous: r.previous } : {}) })), wanted: envs.map((e) => e.name) });
    await writeAudit(c.store, c.ctx, { what: "monthly.report", clientId: c.ctx.clientId, result: "ok", detail: { month } });
    return { file: serviceReportDocx(rep), type: DOCX, name: `service-report-${month}.docx` };
  }
};
