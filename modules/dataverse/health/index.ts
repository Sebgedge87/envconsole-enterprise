import type { Evidence } from "./source.js";
import { checkGuide } from "./guide.js";
import { stepConfiguration } from "./steps.js";
import { governanceSources } from "./governance.js";
import { inventorySources } from "./inventory.js";
import { catalogueWorkbook, findingsWorkbook, healthDocument, healthHtml } from "./report.js";
import { schemaSources } from "./schema.js";
import { healthTrend } from "./trend.js";
import { catalogue } from "./catalogue.js";
import { workflowFindings, workflowChecks } from "./workflow.js";
import { randomUUID } from "node:crypto";
import { dataverseReader, DATAVERSE } from "../../../connectors/dataverse/index.js";
import { effectivePlan } from "../../../platform/entitlements/entitlements.js";
import { writeAudit } from "../../../platform/audit/audit.js";
import { defaultModel, scoreChecks, parseModel, type CheckResult, type ScoreModel } from "../../../platform/health/score.js";
import { HttpError, type RouteCall, type RouteHandler } from "../../../platform/http/server.js";
import { RunLimiter } from "../../../platform/jobs/runlimit.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";
import { can } from "../../../platform/identity/permissions.js";
import { deprecated, inspect, type Finding } from "./deprecated.js";

import { accessSources } from "./access.js";
import { performanceSources } from "./performance.js";
import { configurationSources } from "./configuration.js";
import { storageSources } from "./storage.js";
import { operationSources } from "./operations.js";
import { flowSources } from "./flows.js";

const sources = [...accessSources, ...operationSources, ...flowSources, ...configurationSources, ...storageSources, ...performanceSources, ...schemaSources, ...inventorySources, ...governanceSources, stepConfiguration];
const feature = "health-check";
/** Dataverse health is available on both plans. Run and Stop only affect console jobs. */
export const HEALTH_MANIFEST: ModuleManifest = {
  id: "health", name: "Dataverse health check", version: "1.0.0", dependsOn: [],
  permissions: [
    { id: "health.model.manage", name: "Manage health scores", description: "Change scoring for the whole organisation." },
    { id: "health.read", name: "Read health", description: "Read saved health checks." },
    { id: "health.run", name: "Run health", description: "Run or stop a health check." }
  ],
  features: [{ id: feature, name: "Health check", plan: "essentials", useCases: ["health", "healthtrend"] }],
  routes: [
    { method: "GET", path: "/api/health/model", permission: "health.model.manage", feature },
    { method: "PUT", path: "/api/health/model", permission: "health.model.manage", changesClientSystem: false, feature },
    { method: "POST", path: "/api/health/preview", permission: "health.model.manage", changesClientSystem: false, feature },
    { method: "GET", path: "/api/health/evidence", permission: "health.read", feature },
    { method: "GET", path: "/api/health/catalogue", permission: "health.read", feature },
    { method: "GET", path: "/api/health/html", permission: "health.read", feature },
    { method: "GET", path: "/api/health/workbook", permission: "health.read", feature },
    { method: "GET", path: "/api/health/word", permission: "health.read", feature },
    { method: "GET", path: "/api/health/trend", permission: "health.read", feature },
    { method: "GET", path: "/api/health/history", permission: "health.read", feature },
    { method: "POST", path: "/api/health/run", permission: "health.run", changesClientSystem: false, feature },
    { method: "POST", path: "/api/health/stop", permission: "health.run", changesClientSystem: false, feature }
  ],
  pages: [{ route: "#/admin/health-score", title: "Health score", group: "Admin", permission: "health.model.manage", feature },
    { route: "#/health", title: "Health check", group: "Dataverse & Power Platform", permission: "health.read", feature }],
  jobs: [], reports: [], mcpTools: [], useCases: ["health", "healthtrend"]
};

interface Run {
  id: string;
  at: string;
  product: "dataverse";
  checks: { id: string; version: number }[];
  version: number;
  incomplete: boolean;
  subset: boolean;
  findings: Finding[];
  model: ScoreModel;
  coverage: ReturnType<typeof scoreChecks>;
}

const limiter = new RunLimiter();
const active = new Map<string, { id: string; stop: boolean; done: number; steps: number }>();

async function scope(c: RouteCall) {
  const env = await c.environment(c.query.get("environment"));
  if (env.kind !== "dataverse" || !c.ctx.clientId) throw new HttpError(400, "Choose a Dataverse environment.");
  const collection = `client/${c.ctx.clientId}/health/dataverse/${env.id}`;
  const key = JSON.stringify([c.ctx.orgId, collection]);
  const history = async (limit = 30) => (await c.store.listRecords<Run>(collection, limit)).map((r) => r.data);
  return { env, collection, key, history };
}

const groups = [
  { id: deprecated.id, sources: deprecated.probes.map((p) => p.id) },
  ...workflowChecks.map(({ id }) => ({ id, sources: [id] })),
  ...sources.flatMap((source) => source.ids.map((id) => ({ id, sources: [id] })))
];

function options(c: RouteCall) {
  const pro = effectivePlan(c.entitled.org) === "professional";
  const eligible = catalogue.filter((check) => pro || check.plan === "essentials");
  const available = eligible.filter((check) => groups.some((g) => g.id === check.id)).map(check => ({ ...check, ...checkGuide.get(check.id) }));
  return { eligible, available };
}

/** Read history and run one job per environment, stopping between reads. */
const modelKey = "health-score-dataverse";
function requireManager(c: RouteCall) {
  if (!can({ ...c.ctx, clientId: undefined }, c.access, "health.model.manage"))
    throw new HttpError(403, "Organisation-wide permission is required.");
}
async function currentModel(c: RouteCall): Promise<ScoreModel> {
  const saved = await c.store.getState(modelKey);
  return saved ? JSON.parse(saved) : defaultModel;
}
function submitted(c: RouteCall) {
  requireManager(c);
  try { return parseModel(c.body, new Set(catalogue.map(check => check.id))); }
  catch (error) { throw new HttpError(400, (error as Error).message); }
}

export const HEALTH_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/health/model": async c => {
    requireManager(c);
    return { model: await currentModel(c), catalogue, defaults: defaultModel };
  },
  "PUT /api/health/model": async c => {
    const model = submitted(c);
    await c.store.putState(modelKey, JSON.stringify(model));
    await writeAudit(c.store, c.ctx, { what: "health.model.changed", result: "ok", detail: { model } });
    return model;
  },
  "POST /api/health/preview": async c => {
    const model = submitted(c);
    if (!can(c.ctx, c.access, "health.read")) throw new HttpError(403, "Health read access is required.");
    const { history } = await scope(c);
    const run = (await history()).find(r => !r.incomplete && !r.subset && r.checks?.length &&
      r.checks.every(check => "rating" in check && "area" in check));
    if (!run) throw new HttpError(404, "No recent complete review with check ratings.");
    return { at: run.at, saved: run.coverage.score, preview: scoreChecks(run.checks as (CheckResult & {version:number})[], run.coverage.total, model).score };
  },
  "GET /api/health/evidence": async c => {
    if (c.ctx.principal.kind !== "staff") throw new HttpError(403, "Internal evidence is available to staff only.");
    const { history, collection } = await scope(c);
    const run = (await history()).find(r => r.id === c.query.get("run"));
    const finding = run?.findings.find(f => f.id === c.query.get("finding"));
    if (!run || !finding?.evidenceCount) throw new HttpError(404, "No saved evidence for this finding.");
    const rows = await c.store.getRecord<Evidence[]>(collection + "-evidence/" + run.id, finding.id);
    if (!rows) throw new HttpError(404, "Evidence is no longer available.");
    return rows;
  },
  "GET /api/health/catalogue": async c => {
    await scope(c);
    const { eligible, available } = options(c);
    const file = catalogueWorkbook(eligible, new Set(available.map(check => check.id)), await c.directory.branding());
    return { file, type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", name: "dataverse-checks.xlsx" };
  },
  "GET /api/health/html": savedReport("html"),
  "GET /api/health/word": savedReport("word"),
  "GET /api/health/workbook": savedReport("excel"),
  "GET /api/health/trend": async (c) => {
    const { history } = await scope(c);
    return healthTrend(await history(100));
  },
  "GET /api/health/history": async (c) => {
    const { key, history } = await scope(c);
    const runs = c.query.get("progress") === "1" ? [] : await history();
    const { eligible, available } = options(c);
    const job = active.get(key);
    return { runs, active: job, available, total: eligible.length, steps: job?.steps ?? deprecated.probes.length + 1 + sources.length, canRun: can(c.ctx, c.access, "health.run") };
  },
  "POST /api/health/stop": async (c) => {
    const { key } = await scope(c);
    const job = active.get(key);
    if (!job || job.id !== c.query.get("id")) throw new HttpError(409, "This run has already ended.");
    job.stop = true;
    return { stopping: true };
  },
  "POST /api/health/run": async (c) => {
    const { env, key, history, collection } = await scope(c);
    if (active.has(key)) throw new HttpError(409, "This environment is already being checked.");
    const { eligible, available } = options(c);
    const requested = (c.body as { checks?: unknown } | undefined)?.checks;
    const ids = requested === undefined ? available.map((check) => check.id) : requested;
    if (!Array.isArray(ids) || !ids.length || ids.some((id) => !available.some((check) => check.id === id)))
      throw new HttpError(400, "Choose at least one available check.");
    const selected = new Set<string>(ids);
    const model = await currentModel(c);
    const retired = selected.has(deprecated.id) ? deprecated.probes : [];
    const workflows = workflowChecks.some((check) => selected.has(check.id));
    const reads = sources.filter((s) => s.ids.some((id) => selected.has(id)));
    limiter.take(c.ctx.orgId, c.ctx.principal.id, false);
    // Match browser progress to this request without letting callers choose the saved ID.
    const token = (c.body as { token?: unknown } | undefined)?.token;
    const job = { id: randomUUID(), token: typeof token === "string" && /^[a-f0-9-]{36}$/i.test(token) ? token : undefined, stop: false, done: 0, steps: retired.length + Number(workflows) + reads.length };
    active.set(key, job);
    try {
      const previous = (await history()).filter((r) => !r.incomplete);
      const reader = dataverseReader(env.address, (await c.systems()).use(DATAVERSE));
      const findings: Finding[] = [];
      const evidence = new Map<string, Evidence[]>();
      const context = { evidence, production: env.production, stopped: () => job.stop };
      const steps = [
        ...retired.map((probe) => async () => [await inspect(reader, probe)]),
        ...(workflows ? [() => workflowFindings(reader)] : []),
        ...reads.map((source) => () => source.read(reader, selected, context))
      ];
      for (const read of steps) {
        if (job.stop) break;
        findings.push(...(await read()).filter((f) => selected.has(f.id) || retired.some((p) => p.id === f.id)));
        job.done++;
      }
      const historyRows = previous.flatMap((r) => r.findings);
      for (const f of findings) {
        const checkId = deprecated.probes.some(p => p.id === f.id) ? deprecated.id : f.id;
        const guide = checkGuide.get(checkId);
        if (guide) f.criteria = guide.criteria;
        if (model.checks?.[checkId]?.off) f.excluded = true;
        const old = historyRows.find((x) => x.id === f.id && x.rating !== "not-run");
        const open = old?.rating === "amber" || old?.rating === "red";
        if (f.rating === "amber" || f.rating === "red") f.change = open ? "Still open" : "New";
        if ((f.rating === "green" || f.rating === "info") && open) f.change = "Fixed";
      }
      const results = groups.filter((g) => selected.has(g.id)).map(({ id, sources }) => {
        const check = eligible.find((item) => item.id === id)!;
        const ratings = sources.map((key) => findings.find((f) => f.id === key)?.rating);
        const rating = job.stop || ratings.some((r) => !r || r === "not-run") ? "not-run"
          : ratings.includes("red") ? "red" : ratings.includes("amber") ? "amber" : ratings.includes("info") ? "info" : "green";
        return { id, area: check.area, version: check.version, rating } as const;
      });
      const run: Run = {
        id: job.id, at: new Date().toISOString(), product: "dataverse", checks: results,
        version: 11, subset: selected.size < available.length, incomplete: job.stop, model, findings,
        coverage: scoreChecks(results, eligible.length, model)
      };
      for (const finding of findings) {
        const items = evidence.get(finding.id);
        if (!items?.length || finding.rating === "not-run") continue;
        await c.store.putRecord(collection + "-evidence/" + run.id, finding.id, items);
        finding.evidenceCount = items.length;
      }
      // Reverse time keys keep the most recent records first on every storage backend.
      await c.store.putRecord(collection, `${9999999999999 - Date.parse(run.at)}-${run.id}`, run);
      return run;
    } finally {
      active.delete(key);
    }
  }
};

function savedReport(format: "word" | "excel" | "html"): RouteHandler {
  return async (c) => {
    const { env, history } = await scope(c);
    const run = (await history()).find(r => r.id === c.query.get("run"));
    if (!run) throw new HttpError(404, "Choose a recent run for this environment.");
    const brand = await c.directory.branding();
    if (format === "html") return { file: healthHtml(env.name, run, brand), type: "text/html; charset=utf-8", name: `health-${run.id}.html` };
    if (format === "excel") return { file: findingsWorkbook(env.name, run, brand), type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", name: `findings-${run.id}.xlsx` };
    return { file: healthDocument(env.name, run, brand), type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", name: `health-${run.id}.docx` };
  };
}
