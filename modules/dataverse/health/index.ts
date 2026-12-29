import { join } from "node:path";
import { legacyClient, legacyEnv, legacyStore } from "../../../platform/legacy/bridge.js";
import { checkerRuns, checkerResults, CheckerNotInstalledError } from "../../../legacy/src/core/solutionchecker.js";
import { getSystemAudit, listTableAudit, listColumnAudit } from "../../../legacy/src/core/audit.js";
import { listUnmanagedLayers, componentLayers } from "../../../legacy/src/core/unmanagedlayers.js";
import { layersWorkbook } from "../../../legacy/src/core/layersreport.js";
import { TEMPLATE_DIR, ChecklistError, checklistFromCsv, readChecklistFile, renderChecklistCsv, renderChecklistHtml, runChecklist, saveAnswer, validateChecklist, type Checklist, type ManualStatus } from "../../../legacy/src/core/checklist.js";
import { CHECKLIST_FIX_CHANGE, HEALTH_RUNNER, LAYER_REMOVE_CHANGE, SYSTEM_AUDIT_CHANGE, TABLE_AUDIT_CHANGE, checklistFixWriter, layerRemoveWriter, parseAuditTargets, parseChecklistFixes, parseLayerRemovals, parseSystemAudit, systemAuditWriter, tableAuditWriter } from "./changes.js";
export { HEALTH_RUNNER };
import { settings, valueReport } from "./value.js";
import { healthProject } from "./bi-project.js";
import { schemaSources } from "./schema.js";
import { healthTrend } from "./trend.js";
import { catalogue } from "./catalogue.js";
import { workflowFindings, workflowChecks } from "./workflow.js";
import { randomUUID } from "node:crypto";
import { dataverseReader, DATAVERSE } from "../../../connectors/dataverse/index.js";
import { effectivePlan } from "../../../platform/entitlements/entitlements.js";
import { defaultModel, scoreChecks } from "../../../platform/health/score.js";
import { loadRules, parseRules, saveRules, scoreWithRules } from "./rules.js";
import { HttpError, type RouteCall, type RouteHandler } from "../../../platform/http/server.js";
import { RunLimiter } from "../../../platform/jobs/runlimit.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";
import type { TileWork } from "../../../platform/kernel/tiles.js";
import { can } from "../../../platform/identity/permissions.js";
import { deprecated, inspect, type Finding } from "./deprecated.js";

import { accessSources } from "./access.js";
import { performanceSources } from "./performance.js";
import { configurationSources } from "./configuration.js";
import { storageSources } from "./storage.js";
import { operationSources } from "./operations.js";
import { flowSources } from "./flows.js";
import { advisorSources, readAdvisorSnapshot } from "./advisor.js";
import { publishSynapseAlerts, readSynapseSnapshot, synapseSources } from "./synapse.js";
import { legacyChecks, legacyFindings, liveFullCheck } from "./legacy.js";
import { renderHealthDocx } from "../../../legacy/src/core/healthdoc.js";
import { renderHealthHtml } from "../../../legacy/src/core/healthreport.js";
import { powerBiTables as fullBiTables } from "../../../legacy/src/core/powerbi.js";
import type { HealthTrendPoint } from "../../../legacy/src/core/healthtrend.js";
import { zipStore } from "../../../platform/documents/zip.js";
import { healthHtml, healthDocx, healthWorkbook, loadModel, parseModel, powerBiTables, powerBiWorkbook, saveModel, type SavedRun } from "./reports.js";
import { writeAudit } from "../../../platform/audit/audit.js";

const sources = [...accessSources, ...operationSources, ...flowSources, ...configurationSources, ...storageSources, ...performanceSources, ...schemaSources, ...advisorSources, ...synapseSources];
const feature = "health-check";
let cachedStandardBuild: Checklist | undefined;
const standardBuild = () => (cachedStandardBuild ??= readChecklistFile(join(TEMPLATE_DIR, "standard-build.json")));
/** Dataverse health is available on both plans. Run and Stop only affect console jobs. */
export const HEALTH_MANIFEST: ModuleManifest = {
  id: "health", name: "Dataverse health check", version: "1.0.0", dependsOn: [],
  permissions: [
    { id: "health.read", name: "Read health", description: "Read saved health checks." },
    { id: "health.run", name: "Run health", description: "Run or stop a health check." },
    { id: "health.change", name: "Change settings from health", description: "Change auditing settings or remove unmanaged layers, through the change route." }
  ],
  features: [{ id: feature, name: "Health check", plan: "essentials", useCases: ["health", "healthtrend", "value", "improvements", "checker", "plugins", "audit", "layers", "checklist"] }],
  routes: [
    { method: "GET", path: "/api/health/advisor", permission: "health.read", feature },
    { method: "GET", path: "/api/health/synapse", permission: "health.read", feature },
    { method: "GET", path: "/api/health/batch", permission: "health.read", feature },
    { method: "POST", path: "/api/health/batch", permission: "health.run", changesClientSystem: false, feature },
    { method: "POST", path: "/api/health/batch/stop", permission: "health.run", changesClientSystem: false, feature },
    { method: "GET", path: "/api/health/checker", permission: "health.read", feature },
    { method: "GET", path: "/api/health/auditing", permission: "health.read", feature },
    { method: "POST", path: "/api/health/auditing/system", permission: "health.change", changesClientSystem: true, feature },
    { method: "POST", path: "/api/health/auditing/targets", permission: "health.change", changesClientSystem: true, feature },
    { method: "GET", path: "/api/health/layers", permission: "health.read", feature },
    { method: "POST", path: "/api/health/layers/remove", permission: "health.change", changesClientSystem: true, feature },
    { method: "GET", path: "/api/health/checklists", permission: "health.read", feature },
    { method: "POST", path: "/api/health/checklists", permission: "health.run", changesClientSystem: false, feature },
    { method: "DELETE", path: "/api/health/checklists", permission: "health.run", changesClientSystem: false, feature },
    { method: "GET", path: "/api/health/checklist", permission: "health.read", feature },
    { method: "PUT", path: "/api/health/checklist", permission: "health.run", changesClientSystem: false, feature },
    { method: "POST", path: "/api/health/checklist/fix", permission: "health.change", changesClientSystem: true, feature },
    { method: "GET", path: "/api/health/value", permission: "health.read", feature },
    { method: "PUT", path: "/api/health/value-settings", permission: "org.manage", changesClientSystem: false, feature },
    { method: "GET", path: "/api/health/trend", permission: "health.read", feature },
    { method: "GET", path: "/api/health/history", permission: "health.read", feature },
    { method: "POST", path: "/api/health/run", permission: "health.run", changesClientSystem: false, feature },
    { method: "POST", path: "/api/health/stop", permission: "health.run", changesClientSystem: false, feature },
    { method: "POST", path: "/api/health/report", changesClientSystem: false, permission: "health.read", feature },
    { method: "GET", path: "/api/health/report", permission: "health.read", feature },
    { method: "GET", path: "/api/health/powerbi", permission: "health.read", feature },
    { method: "GET", path: "/api/health/model", permission: "health.read", feature },
    { method: "PUT", path: "/api/health/model", permission: "org.manage", changesClientSystem: false, feature },
    { method: "GET", path: "/api/health/rules", permission: "health.read", feature },
    { method: "PUT", path: "/api/health/rules", permission: "client.manage", changesClientSystem: false, feature },
    { method: "POST", path: "/api/health/rules/preview", permission: "health.read", changesClientSystem: false, feature }
  ],
  pages: [{ route: "#/admin/health-score", title: "Health score", group: "Admin", permission: "org.manage", feature },
    { route: "#/value", title: "Value delivered", group: "Health & monitoring", permission: "health.read", feature },
    { route: "#/health", title: "Health check", group: "Health & monitoring", permission: "health.read", feature }],
  tiles: [{ id: "score", name: "Health score", route: "#/health", permission: "health.read", feature }],
  jobs: [],
  reports: [
    { id: "health.value", name: "Value delivered", audience: "both", formats: ["docx","xlsx"], feature, page: "#/value", description: "Compare saved health reviews and export the estimated time and savings." },
    { id: "health.report", name: "Health check report", audience: "both", formats: ["docx", "xlsx", "html", "zip"], feature,
      description: "The latest finished health check for an environment: score, findings and what to do about them.",
      page: "#/health", route: "/api/health/report", ask: { environment: "environment" },
      run: { route: "/api/health/batch", environments: "list", poll: "/api/health/batch", ready: "/api/health/history" } },
    { id: "health.powerbi", name: "Health checks for Power BI", audience: "internal", formats: ["xlsx"], feature,
      description: "Every kept health check run for every Dataverse environment, as flat tables for a Power BI report.",
      page: "#/health", route: "/api/health/powerbi" }
  ],
  mcpTools: [], useCases: ["health", "healthtrend", "value", "improvements", "checker", "plugins", "audit", "layers", "checklist"]
};

export interface Run {
  id: string;
  at: string;
  product: "dataverse";
  checks: { id: string; version: number }[];
  version: number;
  incomplete: boolean;
  subset: boolean;
  findings: Finding[];
  model: typeof defaultModel;
  coverage: ReturnType<typeof scoreChecks>;
}

export interface HealthBatchItem {
  envId: string;
  envName: string;
  status: "queued" | "running" | "done" | "error" | "stopped";
  runId?: string;
  score?: number | null;
  red?: number;
  amber?: number;
  error?: string;
}

export interface HealthBatch {
  id: string;
  startedAt: string;
  finishedAt?: string;
  status: "running" | "completed" | "stopped";
  stop: boolean;
  checks: string[];
  items: HealthBatchItem[];
}

const limiter = new RunLimiter();

/** The day a time falls on in the UK, as yyyy-mm-dd. Pure. */
export const ukDay = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" }).format(d);

/**
 * Whether a health run may go ahead today. One complete run per environment per day; after that only the
 * checks that weren't green can be run again (to confirm a fix), unless someone runs it again with a reason. Pure.
 */
export function sameDay(runs: Pick<Run, "at" | "incomplete" | "findings">[], ids: string[], now: Date): { ok: true } | { ok: false; at: string } {
  const today = runs.find((r) => !r.incomplete && ukDay(new Date(r.at)) === ukDay(now));
  if (!today) return { ok: true };
  const open = new Set(today.findings.filter((f) => f.rating !== "green").map((f) => f.id));
  return ids.length && ids.every((id) => open.has(id)) ? { ok: true } : { ok: false, at: today.at };
}

/** The reason for running again on the same day, or an error. */
function againReason(body: unknown): string | undefined {
  const b = (body ?? {}) as { again?: unknown; reason?: unknown };
  if (b.again !== true) return undefined;
  const reason = typeof b.reason === "string" ? b.reason.trim() : "";
  if (reason.length < 3) throw new HttpError(400, "Give a reason for running the health check again today.");
  return reason.slice(0, 500);
}

const RAN_TODAY = (name: string, at: string) => `${name} was checked today at ${new Date(at).toLocaleTimeString("en-GB", { timeZone: "Europe/London", hour: "2-digit", minute: "2-digit" })}. Open today's results, run only the checks that weren't green, or run it again with a reason.`;
const active = new Map<string, { id: string; token?: string; stop: boolean; done: number; steps: number }>();
const activeBatches = new Map<string, HealthBatch>();

const batchKey = (c: RouteCall) => JSON.stringify([c.ctx.orgId, c.ctx.clientId]);
const batchCollection = (clientId: string) => `client/${clientId}/health/batch`;

async function scope(c: RouteCall) {
  const env = await c.environment(c.query.get("environment"));
  if (env.kind !== "dataverse" || !c.ctx.clientId) throw new HttpError(400, "Choose a Dataverse environment.");
  const collection = `client/${c.ctx.clientId}/health/dataverse/${env.id}`;
  const key = JSON.stringify([c.ctx.orgId, collection]);
  const history = async (limit = 30) => (await c.store.listRecords<Run>(collection, limit)).map((r) => r.data);
  return { env, collection, key, history };
}

const rewritten = [
  { id: deprecated.id, sources: deprecated.probes.map((p) => p.id) },
  ...workflowChecks.map(({ id }) => ({ id, sources: [id] })),
  ...sources.flatMap((source) => source.ids.map((id) => ({ id, sources: [id] })))
];
/** Checks still run with the original code, through the bridge (legacy.ts). */
const fromOriginal = legacyChecks(new Set(rewritten.map((g) => g.id))).map((c) => c.id);
const groups = [...rewritten, ...fromOriginal.map((id) => ({ id, sources: [id] }))];
/** The finding ids behind a check. */
const sourcesOf = (check: string) => groups.find((g) => g.id === check)?.sources ?? [check];

function options(c: RouteCall) {
  const pro = effectivePlan(c.entitled.org) === "professional";
  const eligible = catalogue.filter((check) => pro || check.plan === "essentials");
  const available = eligible.filter((check) => groups.some((g) => g.id === check.id));
  return { eligible, available };
}

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/** A saved run by id, or the newest full run. */
async function chosenRun(c: RouteCall, history: (limit?: number) => Promise<Run[]>): Promise<Run> {
  const id = c.query.get("id");
  const runs = await history(100);
  const run = id ? runs.find((r) => r.id === id) : runs.find((r) => !r.incomplete);
  if (!run) throw new HttpError(404, id ? "That run wasn't found." : "There's no finished health check for this environment yet.");
  return run;
}

function reportName(value: unknown, label: string) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > 100 || /[\x00-\x1f]/.test(value))
    throw new HttpError(400, `Enter ${label} using up to 100 characters.`);
  return value.trim();
}

async function report(c: RouteCall, custom = false) {
  const { env, history } = await scope(c);
  const run = await chosenRun(c, history) as unknown as SavedRun;
  const body = c.body as { client?: unknown; preparedBy?: unknown } | undefined;
  const client = custom ? reportName(body?.client, "a client name") :
    (await c.directory.clients()).find(x => x.id === c.ctx.clientId)?.name ?? "Client";
  const preparedBy = custom ? reportName(body?.preparedBy, "who prepared the report") : c.ctx.principal.name;
  const brand0 = await c.directory.branding(), branding = { ...brand0, colour: brand0.textColour ?? brand0.colour };
  const details = { envName: env.name, client, preparedBy, branding };
  const base = `health-${env.name.replace(/[^A-Za-z0-9_-]/g, "-")}-${run.at.slice(0,10)}`;
  const format = c.query.get("format") ?? "xlsx";
  // Word and HTML are the original console's full report, from a live read-only check made for this
  // download. The evidence it gathers goes into the file only; nothing of it is kept.
  let live: Awaited<ReturnType<typeof liveFullCheck>> | undefined;
  if (format === "docx" || format === "html" || format === "zip") {
    try { live = await liveFullCheck(await c.systems(), env); } catch { live = undefined; }
  }
  await writeAudit(c.store, c.ctx, { what: "health.report", clientId: c.ctx.clientId, environment: env.id, result: "ok", detail: { format, evidence: !!live } });
  const opts = { client, ...(preparedBy ? { preparedBy } : {}) };
  const word = () => live ? renderHealthDocx([live], opts) : healthDocx(run, details);
  const excel = () => healthWorkbook(run, env.name, branding.colour, details);
  const html = () => live ? renderHealthHtml([live], opts) : healthHtml(run, details);
  switch (format) {
    case "docx": return { file: word(), type: DOCX, name: base + ".docx" };
    case "xlsx": return { file: excel(), type: XLSX, name: base + ".xlsx" };
    case "html": return { file: html(), type: "text/html; charset=utf-8", name: base + ".html" };
    case "zip": return { file: zipStore([["Health check.docx", word()], ["Supporting detail.xlsx", excel()], ["Health check.html", html()]]), type: "application/zip", name: base + ".zip" };
    default: throw new HttpError(400, "Choose Word, Excel, HTML or ZIP.");
  }
}

/** Read history and run one job per environment, stopping between reads. */
export const HEALTH_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/health/checker": async c=>{
    const {env}=await scope(c);
    const run=c.query.get("run");
    if (run!==null && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(run))
      throw new HttpError(400,"Choose a valid Solution Checker run.");
    const client=legacyClient(env,{hub:await c.systems(),connector:DATAVERSE});
    try { return run ? await checkerResults(client,run) : await checkerRuns(client); }
    catch(e) {
      if (e instanceof CheckerNotInstalledError) throw new HttpError(404,"Solution Checker is not installed in this environment.");
      throw e;
    }
  },
  "GET /api/health/auditing": async c=>{
    const {env}=await scope(c);
    const table=c.query.get("table");
    if (table!==null && !/^[a-z0-9_]{1,128}$/.test(table)) throw new HttpError(400,"Choose a table logical name.");
    const client=legacyClient(env,{hub:await c.systems(),connector:DATAVERSE});
    if (table) return listColumnAudit(client,table);
    const [system,tables]=await Promise.all([getSystemAudit(client),listTableAudit(client)]);
    return {system,tables,canChange:can(c.ctx,c.access,"health.change")};
  },
  "POST /api/health/auditing/system": async (c) => {
    const { env } = await scope(c);
    const body = (c.body ?? {}) as { auditEnabled?: unknown; userAccessAudit?: unknown; reason?: unknown };
    const item = parseSystemAudit(body);
    const reason = typeof body.reason === "string" && body.reason.trim() ? { reason: body.reason.trim() } : {};
    const hub = await c.systems();
    return c.change(SYSTEM_AUDIT_CHANGE, { environmentId: env.id, items: [item], ...reason }, systemAuditWriter(hub, env));
  },
  "POST /api/health/auditing/targets": async (c) => {
    const { env } = await scope(c);
    const body = (c.body ?? {}) as { items?: unknown; changes?: unknown; reason?: unknown };
    const items = parseAuditTargets(body.items ?? body.changes);
    const reason = typeof body.reason === "string" && body.reason.trim() ? { reason: body.reason.trim() } : {};
    const hub = await c.systems();
    return c.change(TABLE_AUDIT_CHANGE, { environmentId: env.id, items, ...reason }, tableAuditWriter(hub, env));
  },
  "GET /api/health/layers": async (c) => {
    const { env } = await scope(c);
    const component = c.query.get("component");
    const type = c.query.get("type");
    if (component !== null || type !== null) {
      if (!component || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(component))
        throw new HttpError(400, "Choose a valid component.");
      if (!type || !/^\w{1,100}$/.test(type))
        throw new HttpError(400, "Choose a valid component type.");
      const client = legacyClient(env, { hub: await c.systems(), connector: DATAVERSE });
      return { layers: await componentLayers(client, component, type) };
    }
    const solution = c.query.get("solution")?.trim() || undefined;
    if (solution && !/^\w{1,100}$/.test(solution)) throw new HttpError(400, "Choose a valid solution.");
    const client = legacyClient(env, { hub: await c.systems(), connector: DATAVERSE });
    let result: Awaited<ReturnType<typeof listUnmanagedLayers>>;
    try {
      result = await listUnmanagedLayers(client, [], solution ? { solution } : {});
    } catch (e) {
      if (solution && /no managed solution called/.test((e as Error).message)) throw new HttpError(404, (e as Error).message);
      throw e;
    }
    if (c.query.get("format") === "xlsx") {
      const base = `unmanaged-layers-${env.name.replace(/[^A-Za-z0-9_-]/g, "-")}${solution ? `-${solution}` : ""}`;
      return { file: layersWorkbook({ [env.name]: result }), type: XLSX, name: `${base}.xlsx` };
    }
    return { ...result, canChange: can(c.ctx, c.access, "health.change") };
  },
  "POST /api/health/layers/remove": async (c) => {
    const { env } = await scope(c);
    const body = (c.body ?? {}) as { items?: unknown; reason?: unknown };
    const items = parseLayerRemovals(body.items);
    const reason = typeof body.reason === "string" && body.reason.trim() ? { reason: body.reason.trim() } : {};
    const hub = await c.systems();
    return c.change(LAYER_REMOVE_CHANGE, { environmentId: env.id, items, ...reason }, layerRemoveWriter(hub, env));
  },
  "GET /api/health/checklists": async (c) => {
    const builtIn = standardBuild();
    const saved = (await c.store.listRecords<Checklist>("health/checklists", 100)).map((r) => r.data);
    const toRow = (list: Checklist, isBuiltIn: boolean) => ({
      id: list.id,
      name: list.name,
      description: list.description,
      version: list.version ?? "1",
      builtIn: isBuiltIn,
      itemCount: list.sections.reduce((n, s) => n + s.items.length, 0)
    });
    const rows = [toRow(builtIn, true), ...saved.filter((l) => l.id !== builtIn.id).map((l) => toRow(l, false)).sort((a, b) => a.name.localeCompare(b.name))];
    return { checklists: rows, canManage: can(c.ctx, c.access, "health.run") };
  },
  "POST /api/health/checklists": async (c) => {
    const body = (c.body ?? {}) as { fileName?: unknown; content?: unknown };
    const fileName = typeof body.fileName === "string" && body.fileName.trim() ? body.fileName.trim().slice(0, 120) : "checklist.json";
    if (typeof body.content !== "string" || !body.content.trim()) throw new HttpError(400, "Paste or upload a JSON or CSV checklist.");
    if (body.content.length > 512_000) throw new HttpError(400, "Checklist templates must be 512 KB or smaller.");
    let parsed: Checklist;
    try {
      parsed = fileName.toLowerCase().endsWith(".csv")
        ? checklistFromCsv(body.content, fileName)
        : validateChecklist(JSON.parse(body.content), fileName);
    } catch (e) {
      if (e instanceof ChecklistError) throw new HttpError(400, e.message);
      throw new HttpError(400, `That is not a valid checklist: ${(e as Error).message}`);
    }
    const builtIn = standardBuild();
    if (parsed.id === builtIn.id) throw new HttpError(400, `Cannot overwrite the built-in "${builtIn.id}" checklist. Choose a different id or file name.`);
    const clean: Checklist = {
      id: parsed.id,
      name: parsed.name,
      ...(parsed.description ? { description: parsed.description } : {}),
      version: parsed.version ?? "1.0",
      ...(parsed.values ? { values: parsed.values } : {}),
      sections: parsed.sections
    };
    await c.store.putRecord("health/checklists", clean.id, clean);
    await writeAudit(c.store, c.ctx, {
      what: "health.checklist.template",
      ...(c.ctx.clientId ? { clientId: c.ctx.clientId } : {}),
      result: "ok",
      detail: { id: clean.id, name: clean.name, version: clean.version, items: clean.sections.reduce((n, s) => n + s.items.length, 0) }
    });
    return { checklist: { id: clean.id, name: clean.name, description: clean.description, version: clean.version, builtIn: false, itemCount: clean.sections.reduce((n, s) => n + s.items.length, 0) } };
  },
  "DELETE /api/health/checklists": async (c) => {
    const id = c.query.get("id")?.trim() ?? "";
    if (!id || !/^[A-Za-z0-9_.-]{1,80}$/.test(id)) throw new HttpError(400, "Choose a custom checklist to delete.");
    if (id === standardBuild().id) throw new HttpError(400, "The built-in standard build checklist cannot be deleted.");
    const existing = await c.store.getRecord<Checklist>("health/checklists", id);
    if (!existing) throw new HttpError(404, "That custom checklist was not found.");
    await c.store.deleteRecord("health/checklists", id);
    await writeAudit(c.store, c.ctx, {
      what: "health.checklist.template.delete",
      ...(c.ctx.clientId ? { clientId: c.ctx.clientId } : {}),
      result: "ok",
      detail: { id }
    });
    return { deleted: id };
  },
  "GET /api/health/checklist": async (c) => {
    const { env } = await scope(c);
    const wanted = c.query.get("checklist")?.trim();
    const builtIn = standardBuild();
    let list: Checklist = builtIn;
    if (wanted && wanted !== builtIn.id) {
      const saved = await c.store.getRecord<Checklist>("health/checklists", wanted);
      if (!saved) throw new HttpError(404, `Checklist "${wanted}" was not found.`);
      list = saved;
    }
    const client = legacyClient(env, { hub: await c.systems(), connector: DATAVERSE });
    const run = await runChecklist(client, legacyEnv(env), list, { store: legacyStore(c.store, c.ctx) });
    const format = c.query.get("format");
    const base = `checklist-${list.id}-${env.name.replace(/[^A-Za-z0-9_-]/g, "-")}`;
    if (format === "html") {
      const clientName = (await c.directory.clients()).find((x) => x.id === c.ctx.clientId)?.name ?? "Client";
      return { file: Buffer.from(renderChecklistHtml([run], { client: clientName, preparedBy: c.ctx.principal.name })), type: "text/html; charset=utf-8", name: `${base}.html` };
    }
    if (format === "csv") {
      return { file: Buffer.from(renderChecklistCsv([run])), type: "text/csv; charset=utf-8", name: `${base}.csv` };
    }
    const canChange = can(c.ctx, c.access, "health.change");
    const supported = new Set(["setting", "tableaudit", "flow", "workflow", "step"]);
    const specById = new Map(list.sections.flatMap((s) => s.items).map((i) => [i.id, i.check]));
    return {
      ...run,
      version: list.version ?? "1",
      description: list.description,
      canEdit: can(c.ctx, c.access, "health.run"),
      canChange,
      items: run.items.map(({ fix, ...item }) => {
        const spec = specById.get(item.id);
        const fixable = canChange && !!fix && !!spec && supported.has(spec.type) && (spec.type !== "setting" || spec.equals !== undefined);
        return fixable ? { ...item, fix } : item;
      })
    };
  },
  "PUT /api/health/checklist": async (c) => {
    const { env } = await scope(c);
    const wanted = c.query.get("checklist")?.trim();
    const builtIn = standardBuild();
    let list: Checklist = builtIn;
    if (wanted && wanted !== builtIn.id) {
      const saved = await c.store.getRecord<Checklist>("health/checklists", wanted);
      if (!saved) throw new HttpError(404, `Checklist "${wanted}" was not found.`);
      list = saved;
    }
    const envCfg = legacyEnv(env);
    const body = (c.body ?? {}) as { item?: unknown; status?: unknown; note?: unknown };
    const item = typeof body.item === "string" ? body.item.trim() : "";
    const target = list.sections.flatMap((s) => s.items).find((i) => i.id === item);
    if (!target || target.check.type !== "manual")
      throw new HttpError(400, "Choose a manual checklist item.");
    if (target.only && !target.only.some((o) => o.toUpperCase() === envCfg.name.toUpperCase()))
      throw new HttpError(400, "That checklist item does not apply to this environment.");
    const status = body.status as ManualStatus;
    if (status !== "done" && status !== "na" && status !== "pending")
      throw new HttpError(400, "Choose Done, Not applicable or To confirm.");
    if (body.note !== undefined && typeof body.note !== "string")
      throw new HttpError(400, "Enter a plain text note.");
    const note = typeof body.note === "string" ? body.note.trim().slice(0, 1000) || undefined : undefined;
    const answer = await saveAnswer(legacyStore(c.store, c.ctx), list, envCfg, item, {
      status,
      ...(note ? { note } : {}),
      by: c.ctx.principal.name || c.ctx.principal.id
    });
    await writeAudit(c.store, c.ctx, {
      what: "health.checklist",
      clientId: c.ctx.clientId,
      environment: env.id,
      result: "ok",
      detail: { checklist: list.id, version: list.version ?? "1", item, status }
    });
    return { item, answer };
  },
  "POST /api/health/checklist/fix": async (c) => {
    const { env } = await scope(c);
    const wanted = c.query.get("checklist")?.trim();
    const builtIn = standardBuild();
    let list: Checklist = builtIn;
    if (wanted && wanted !== builtIn.id) {
      const saved = await c.store.getRecord<Checklist>("health/checklists", wanted);
      if (!saved) throw new HttpError(404, `Checklist "${wanted}" was not found.`);
      list = saved;
    }
    const envCfg = legacyEnv(env);
    const body = (c.body ?? {}) as { items?: unknown; item?: unknown; reason?: unknown };
    let ids;
    if (Array.isArray(body.items)) ids = body.items;
    else if (typeof body.item === "string") ids = [body.item];
    else ids = [];
    if (!ids.length || ids.some((x) => typeof x !== "string" || !x.trim()))
      throw new HttpError(400, "Choose at least one checklist item to fix.");
    const byId = new Map(list.sections.flatMap((s) => s.items).map((i) => [i.id, i]));
    const fixItems = parseChecklistFixes(ids.map((rawId) => {
      const id = String(rawId).trim();
      const target = byId.get(id);
      if (!target) throw new HttpError(404, `Checklist item "${id}" was not found.`);
      if (target.only && !target.only.some((o) => o.toUpperCase() === envCfg.name.toUpperCase()))
        throw new HttpError(400, `Checklist item "${id}" does not apply to this environment.`);
      const spec = target.check;
      if (spec.type === "setting" && spec.equals !== undefined) {
        return { checklistId: list.id, itemId: target.id, title: target.title, fix: `Set ${spec.field} = ${JSON.stringify(spec.equals)}`, spec: { type: "setting", field: spec.field, equals: spec.equals } };
      }
      if (spec.type === "tableaudit") {
        const on = spec.on ?? true;
        return { checklistId: list.id, itemId: target.id, title: target.title, fix: `Turn ${spec.table} auditing ${on ? "on" : "off"}`, spec: { type: "tableaudit", table: spec.table, on } };
      }
      if (spec.type === "flow" || spec.type === "workflow" || spec.type === "step") {
        const on = spec.on ?? true;
        return { checklistId: list.id, itemId: target.id, title: target.title, fix: `Turn ${spec.name} ${on ? "on" : "off"}`, spec: { type: spec.type, name: spec.name, on } };
      }
      throw new HttpError(400, `Checklist item "${target.title}" cannot be fixed automatically.`);
    }));
    const reason = typeof body.reason === "string" && body.reason.trim() ? { reason: body.reason.trim() } : {};
    const hub = await c.systems();
    return c.change(CHECKLIST_FIX_CHANGE, { environmentId: env.id, items: fixItems, ...reason }, checklistFixWriter(hub, env));
  },
  "GET /api/health/value": c=>valueReport(c,can(c.ctx,c.access,"org.manage")),
  "PUT /api/health/value-settings": settings,
  "GET /api/health/report": c => report(c),
  "POST /api/health/report": c => report(c, true),
  // Every Dataverse environment's full runs as flat tables, for a Power BI report.
  "GET /api/health/powerbi": async (c) => {
    if (!c.ctx.clientId) throw new HttpError(400, "Choose a client first.");
    if (c.query.get("format") === "project") {
      // A full report with the data inside: a live read-only check of each Dataverse environment,
      // plus the kept score history. Used for this file only; nothing new is stored.
      const hub = await c.systems();
      const envs = (await c.directory.environments(c.ctx.clientId)).filter((e) => e.kind === "dataverse");
      const checks = [];
      for (const e of envs) { try { checks.push(await liveFullCheck(hub, e)); } catch { /* an environment that can't be read is left out */ } }
      if (!checks.length) throw new HttpError(502, "No environment could be read for the report.");
      const history: Record<string, HealthTrendPoint[]> = {};
      const data = fullBiTables(checks, history);
      const name = (await c.directory.clients()).find((x) => x.id === c.ctx.clientId)?.name ?? "Client";
      await writeAudit(c.store, c.ctx, { what: "health.powerbi", clientId: c.ctx.clientId, result: "ok", detail: { environments: checks.length } });
      return { file: healthProject(name, data, new Date().toISOString()), type: "application/zip", name: "Health-Power-BI.zip" };
    }
    const envs = (await c.directory.environments(c.ctx.clientId)).filter((e) => e.kind === "dataverse");
    const tables = powerBiTables(await Promise.all(envs.map(async (e) => ({
      id: e.id, name: e.name,
      runs: (await c.store.listRecords<Run>(`client/${c.ctx.clientId}/health/dataverse/${e.id}`, 100)).map((r) => r.data as unknown as SavedRun)
    }))));
    if (c.query.get("format") === "json") return tables;
    if (c.query.get("format") === "download-json") return { file: Buffer.from(JSON.stringify(tables)), type: "application/json", name: "Health.json" };
    return { file: powerBiWorkbook(tables), type: XLSX, name: "health-powerbi.xlsx" };
  },
  "GET /api/health/model": async (c) => ({ model: await loadModel(c.store), default: defaultModel, catalogue: catalogue.map(({ id, area, name }) => ({ id, area, name })), canEdit: can(c.ctx, c.access, "org.manage") }),
  "PUT /api/health/model": async (c) => {
    const body = (c.body ?? {}) as { model?: unknown; reset?: boolean };
    let model: typeof defaultModel | null = null;
    if (!body.reset) {
      try {
        model = parseModel(body.model);
      } catch (e) {
        throw new HttpError(400, (e as Error).message);
      }
    }
    await saveModel(c.store, model);
    await writeAudit(c.store, c.ctx, { what: "health.model", ...(c.ctx.clientId ? { clientId: c.ctx.clientId } : {}), result: "ok", detail: { model: model ?? "default" } });
    return { model: model ?? defaultModel };
  },
  "GET /api/health/rules": async (c) => {
    if (!c.ctx.clientId) throw new HttpError(400, "Choose a client first.");
    return { rules: await loadRules(c.store, c.ctx.clientId), catalogue: catalogue.map(({ id, area, name }) => ({ id, area, name })), canEdit: can(c.ctx, c.access, "client.manage") };
  },
  "PUT /api/health/rules": async (c) => {
    if (!c.ctx.clientId) throw new HttpError(400, "Choose a client first.");
    const rules = parseRules((c.body as { rules?: unknown } | undefined)?.rules, new Set(catalogue.map((x) => x.id)));
    await saveRules(c.store, c.ctx.clientId, rules);
    await writeAudit(c.store, c.ctx, { what: "health.rules", clientId: c.ctx.clientId, result: "ok", detail: { rules: rules.length } });
    return { rules };
  },
  "POST /api/health/rules/preview": async (c) => {
    const { history } = await scope(c);
    const rules = parseRules((c.body as { rules?: unknown } | undefined)?.rules, new Set(catalogue.map((x) => x.id)));
    const run = (await history()).find((r) => !r.incomplete && !r.subset);
    if (!run) throw new HttpError(409, "Run a full health check in this environment first.");
    const checks = run.checks.map(({ id }) => catalogue.find((x) => x.id === id)).filter((x): x is (typeof catalogue)[number] => !!x);
    const total = run.coverage.total;
    const model = await loadModel(c.store);
    const before = scoreWithRules({ findings: run.findings, checks, total, model, rules: [], sources: sourcesOf });
    const after = scoreWithRules({ findings: run.findings, checks, total, model, rules, sources: sourcesOf });
    const changed = after.findings.filter((f) => f.rule).map((f) => ({ id: f.id, title: f.title, from: f.ruledFrom, to: f.rating, rule: f.rule }));
    return { at: run.at, before: before.coverage, after: after.coverage, changed };
  },
  "GET /api/health/trend": async (c) => {
    const { history } = await scope(c);
    return healthTrend(await history(100));
  },
  "GET /api/health/history": async (c) => {
    const { key, history } = await scope(c);
    const runs = c.query.get("progress") === "1" ? [] : await history();
    const { eligible, available } = options(c);
    const job = active.get(key);
    return { runs, active: job, available, total: eligible.length, steps: job?.steps ?? deprecated.probes.length + 2 + sources.length, canRun: can(c.ctx, c.access, "health.run") };
  },
  "POST /api/health/stop": async (c) => {
    const { key } = await scope(c);
    const job = active.get(key);
    if (!job || job.id !== c.query.get("id")) throw new HttpError(409, "This run has already ended.");
    job.stop = true;
    return { stopping: true };
  },
  "GET /api/health/advisor": async (c) => {
    const { env } = await scope(c);
    const hub = await c.systems();
    const reader = dataverseReader(env.address, hub.use(DATAVERSE));
    return readAdvisorSnapshot(hub, env, reader);
  },
  "GET /api/health/synapse": async (c) => {
    const { env } = await scope(c);
    const hub = await c.systems();
    const reader = dataverseReader(env.address, hub.use(DATAVERSE));
    const snap = await readSynapseSnapshot(reader, env.name);
    await publishSynapseAlerts(c.store, c.ctx.clientId, env.id, env.name, snap);
    return snap;
  },
  "GET /api/health/batch": async (c) => {
    if (!c.ctx.clientId) throw new HttpError(400, "Choose a client first.");
    const live = activeBatches.get(batchKey(c));
    if (live) return { batch: live };
    const saved = await c.store.getRecord<HealthBatch>(batchCollection(c.ctx.clientId), "latest");
    return { batch: saved ?? null };
  },
  "POST /api/health/batch/stop": async (c) => {
    if (!c.ctx.clientId) throw new HttpError(400, "Choose a client first.");
    const live = activeBatches.get(batchKey(c));
    if (!live || live.status !== "running") throw new HttpError(409, "No multi-environment health run is active.");
    live.stop = true;
    for (const item of live.items) {
      if (item.status === "running") {
        const envKey = JSON.stringify([c.ctx.orgId, `client/${c.ctx.clientId}/health/dataverse/${item.envId}`]);
        const job = active.get(envKey);
        if (job) job.stop = true;
      }
    }
    return { stopping: true, batch: live };
  },
  "POST /api/health/batch": async (c) => {
    if (!c.ctx.clientId) throw new HttpError(400, "Choose a client first.");
    const bKey = batchKey(c);
    if (activeBatches.get(bKey)?.status === "running") throw new HttpError(409, "A multi-environment health run is already in progress for this client.");
    const body = (c.body ?? {}) as { environments?: unknown; checks?: unknown };
    const allEnvs = (await c.directory.environments(c.ctx.clientId)).filter((e) => e.kind === "dataverse");
    const reqEnvs = body.environments === undefined ? allEnvs.map((e) => e.id) : body.environments;
    if (!Array.isArray(reqEnvs) || !reqEnvs.length) throw new HttpError(400, "Choose at least one Dataverse environment.");
    const targets = reqEnvs.map((id) => {
      const found = typeof id === "string" ? allEnvs.find((e) => e.id === id) : undefined;
      if (!found) throw new HttpError(400, "Choose valid Dataverse environments for this client.");
      return found;
    });
    const { eligible, available } = options(c);
    const ids = body.checks === undefined ? available.map((check) => check.id) : body.checks;
    if (!Array.isArray(ids) || !ids.length || ids.some((id) => !available.some((check) => check.id === id)))
      throw new HttpError(400, "Choose at least one available check.");
    const reason = againReason(c.body);
    if (!reason) {
      const done: string[] = [];
      for (const e of targets) {
        const day = sameDay((await c.store.listRecords<Run>(`client/${c.ctx.clientId}/health/dataverse/${e.id}`, 10)).map((r) => r.data), ids as string[], new Date());
        if (!day.ok) done.push(e.name);
      }
      if (done.length) throw new HttpError(409, `Already checked today: ${done.join(", ")}. Leave ${done.length === 1 ? "it" : "them"} out, run only the checks that weren't green, or run again with a reason.`);
    }
    limiter.take(c.ctx.orgId, c.ctx.principal.id, false);
    if (reason) await writeAudit(c.store, c.ctx, { what: "health.run-again", clientId: c.ctx.clientId, result: "ok", detail: { reason, environments: targets.map((t) => t.id) } });
    const batch: HealthBatch = {
      id: randomUUID(),
      startedAt: new Date().toISOString(),
      status: "running",
      stop: false,
      checks: ids as string[],
      items: targets.map((e) => ({ envId: e.id, envName: e.name, status: "queued" }))
    };
    activeBatches.set(bKey, batch);
    const hub = await c.systems();
    const clientId = c.ctx.clientId;
    const orgId = c.ctx.orgId;
    const store = c.store;
    // Execute sequentially on the server so closing the browser tab does not interrupt remaining environments.
    void (async () => {
      try {
        for (let i = 0; i < targets.length; i++) {
          const item = batch.items[i]!;
          if (batch.stop) {
            item.status = "stopped";
            continue;
          }
          const env = targets[i]!;
          const collection = `client/${clientId}/health/dataverse/${env.id}`;
          const envKey = JSON.stringify([orgId, collection]);
          if (active.has(envKey)) {
            item.status = "error";
            item.error = "This environment is already being checked.";
            continue;
          }
          item.status = "running";
          try {
            const run = await executeHealthRun({ env, key: envKey, collection, store, hub, eligible, available, ids: batch.checks });
            item.runId = run.id;
            item.score = run.coverage.score;
            item.red = run.findings.filter((f) => f.rating === "red").length;
            item.amber = run.findings.filter((f) => f.rating === "amber").length;
            item.status = run.incomplete ? "stopped" : "done";
            if (run.incomplete) batch.stop = true;
          } catch (e) {
            item.status = "error";
            item.error = (e as Error).message || "Check failed.";
          }
        }
        batch.status = batch.stop ? "stopped" : "completed";
        batch.finishedAt = new Date().toISOString();
        await store.putRecord(batchCollection(clientId), "latest", batch);
      } finally {
        if (activeBatches.get(bKey)?.id === batch.id) activeBatches.delete(bKey);
      }
    })();
    return { batch };
  },
  "POST /api/health/run": async (c) => {
    const { env, key, collection } = await scope(c);
    if (active.has(key)) throw new HttpError(409, "This environment is already being checked.");
    const { eligible, available } = options(c);
    const requested = (c.body as { checks?: unknown } | undefined)?.checks;
    const ids = requested === undefined ? available.map((check) => check.id) : requested;
    if (!Array.isArray(ids) || !ids.length || ids.some((id) => !available.some((check) => check.id === id)))
      throw new HttpError(400, "Choose at least one available check.");
    const reason = againReason(c.body);
    if (!reason) {
      const day = sameDay((await c.store.listRecords<Run>(collection, 10)).map((r) => r.data), ids as string[], new Date());
      if (!day.ok) throw new HttpError(409, RAN_TODAY(env.name, day.at));
    }
    limiter.take(c.ctx.orgId, c.ctx.principal.id, false);
    if (reason) await writeAudit(c.store, c.ctx, { what: "health.run-again", ...(c.ctx.clientId ? { clientId: c.ctx.clientId } : {}), environment: env.id, result: "ok", detail: { reason } });
    const token = (c.body as { token?: unknown } | undefined)?.token;
    const hub = await c.systems();
    return executeHealthRun({
      env, key, collection, store: c.store, hub, eligible, available, ids: ids as string[],
      ...(typeof token === "string" && /^[a-f0-9-]{36}$/i.test(token) ? { token } : {})
    });
  }
};

async function executeHealthRun(p: {
  env: Awaited<ReturnType<RouteCall["environment"]>>;
  key: string;
  collection: string;
  store: RouteCall["store"];
  hub: Awaited<ReturnType<RouteCall["systems"]>>;
  eligible: typeof catalogue[number][];
  available: typeof catalogue[number][];
  ids: string[];
  token?: string;
}): Promise<Run> {
  const { env, key, collection, store, hub, eligible, available, ids, token } = p;
  const selected = new Set<string>(ids);
  const retired = selected.has(deprecated.id) ? deprecated.probes : [];
  const workflows = workflowChecks.some((check) => selected.has(check.id));
  const reads = sources.filter((s) => s.ids.some((id) => selected.has(id)));
  const original = fromOriginal.filter((id) => selected.has(id));
  const job = { id: randomUUID(), ...(token ? { token } : {}), stop: false, done: 0, steps: retired.length + Number(workflows) + reads.length + Number(original.length > 0) };
  active.set(key, job);
  try {
    const previous = (await store.listRecords<Run>(collection, 30)).map((r) => r.data).filter((r) => !r.incomplete);
    const reader = dataverseReader(env.address, hub.use(DATAVERSE));
    const findings: Finding[] = [];
    const clientId = collection.startsWith("client/") ? collection.split("/")[1] : undefined;
    const context = { stopped: () => job.stop, hub, env, store, clientId };
    const steps = [
      ...retired.map((probe) => async () => [await inspect(reader, probe)]),
      ...(workflows ? [() => workflowFindings(reader)] : []),
      ...reads.map((source) => () => source.read(reader, selected, context)),
      ...(original.length ? [() => legacyFindings(hub, env, original)] : [])
    ];
    for (const read of steps) {
      if (job.stop) break;
      findings.push(...(await read()).filter((f) => selected.has(f.id) || retired.some((p) => p.id === f.id)));
      job.done++;
    }
    const historyRows = previous.flatMap((r) => r.findings);
    for (const f of findings) {
      const old = historyRows.find((x) => x.id === f.id && x.rating !== "not-run");
      const open = old?.rating === "amber" || old?.rating === "red";
      if (f.rating === "amber" || f.rating === "red") f.change = open ? "Still open" : "New";
      if (f.rating === "green" && open) f.change = "Fixed";
    }
    const rules = clientId ? await loadRules(store, clientId) : [];
    const chosen = groups.filter((g) => selected.has(g.id)).map(({ id }) => eligible.find((item) => item.id === id)!);
    const scored = scoreWithRules({ findings, checks: chosen, total: eligible.length, model: await loadModel(store), rules, sources: sourcesOf, stopped: job.stop });
    const results = scored.results.map((r) => ({ ...r, version: chosen.find((c) => c.id === r.id)!.version }));
    const run: Run = {
      id: job.id, at: new Date().toISOString(), product: "dataverse", checks: results,
      version: 7, subset: selected.size < available.length, incomplete: job.stop, model: scored.model, findings: scored.findings,
      coverage: scored.coverage
    };
    await store.putRecord(collection, `${9999999999999 - Date.parse(run.at)}-${run.id}`, run);
    return run;
  } finally {
    active.delete(key);
  }
}

/** The overview tile: the lowest latest health score across the client's Dataverse environments, from kept runs. */
export const HEALTH_TILES: Record<string, TileWork> = {
  score: async ({ ctx, store, environments }) => {
    const latest: { env: string; run: Run; trend: { at: string; v: number }[] }[] = [];
    for (const env of environments.filter((e) => e.kind === "dataverse")) {
      const runs = (await store.listRecords<Run>(`client/${ctx.clientId}/health/dataverse/${env.id}`, 20)).map((r) => r.data).filter((r) => !r.incomplete && !r.subset);
      if (!runs.length) continue;
      const trend = runs.filter((r) => r.coverage?.score != null).slice(0, 10).reverse().map((r) => ({ at: r.at.slice(0, 10), v: r.coverage.score as number }));
      latest.push({ env: env.name, run: runs[0]!, trend });
    }
    if (!latest.length) return undefined;
    const scored = latest.filter((x) => x.run.coverage?.score != null).sort((a, b) => (a.run.coverage.score as number) - (b.run.coverage.score as number));
    const red = (r: Run) => r.findings.filter((f) => f.rating === "red").length;
    const amber = (r: Run) => r.findings.filter((f) => f.rating === "amber").length;
    const worst = scored[0];
    const reds = latest.reduce((n, x) => n + red(x.run), 0);
    const toneValue = () => {
      if (!worst) return "neutral";
      if ((worst.run.coverage.score as number) < 60) return "bad";
      if ((worst.run.coverage.score as number) < 80) return "warn";
      return "good";
    };
    const subValue = () => {
      if (worst) return `Lowest, in ${worst.env}. ${reds} red finding${reds === 1 ? "" : "s"} in all.`;
      return "Too few checks ran for a score.";
    };
    return {
      value: worst ? (worst.run.coverage.score as number) : "Not scored",
      sub: subValue(),
      tone: toneValue(),
      ...(worst && worst.trend.length > 1 ? { trend: worst.trend } : {}),
      parts: latest.flatMap((x) => [{ name: x.env, group: "Red", v: red(x.run), tone: "bad" as const }, { name: x.env, group: "Amber", v: amber(x.run), tone: "warn" as const }]),
      partsLabel: "Findings by environment",
      series: latest.filter((x) => x.trend.length > 1).map((x) => ({ name: x.env, points: x.trend })),
      seriesLabel: "Health score over time"
    };
  }
};
