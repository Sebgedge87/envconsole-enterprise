/**
 * Deployment pipelines: Power Platform Pipelines in a pipelines host environment, with their stages
 * and run history (reads only), and starting the deployment of a run that Microsoft has validated,
 * through the change route.
 *
 * The console never imports solutions itself: it only asks Microsoft's pipeline to carry out a run
 * that was already requested and validated (the DeployPackageAsync action on the stage run). Every
 * deployment always needs a reason and approval.
 */
import { DATAVERSE, dataverseBase, dataverseReader } from "../../../connectors/dataverse/index.js";
import type { ChangeKind, Writer } from "../../../platform/changes/changes.js";
import type { ChangeRunner } from "../../../platform/changes/runners.js";
import type { Reader } from "../../../platform/connect/contract.js";
import type { ConnectorHub } from "../../../platform/connect/hub.js";
import type { Environment } from "../../../platform/directory/directory.js";
import { HttpError, type RouteHandler } from "../../../platform/http/server.js";
import { can } from "../../../platform/identity/permissions.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";

const F = "pipelines";
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Days of run history read. */
export const RUN_DAYS = 90;

/** The module's manifest. */
export const PIPELINES_MANIFEST: ModuleManifest = {
  id: "pipelines",
  version: "1.0.0",
  name: "Deployment pipelines",
  dependsOn: [],
  permissions: [
    { id: "pipelines.read", name: "See deployment pipelines", description: "See Power Platform Pipelines, their stages and run history. Reads only." },
    { id: "pipelines.change", name: "Start validated deployments", description: "Ask Microsoft's pipeline to deploy a run it has validated, through the change route. Always needs a reason and approval." }
  ],
  features: [{ id: F, name: "Deployment pipelines", plan: "professional", useCases: ["pipelines"] }],
  routes: [
    { method: "GET", path: "/api/pipelines/list", permission: "pipelines.read", feature: F },
    { method: "POST", path: "/api/pipelines/deploy", permission: "pipelines.change", feature: F, changesClientSystem: true }
  ],
  pages: [{ route: "#/pipelines", title: "Deployment pipelines", group: "Change & release", permission: "pipelines.read", feature: F }],
  jobs: [],
  reports: [],
  mcpTools: [],
  useCases: ["pipelines"]
};

const fv = (r: Record<string, unknown>, k: string) => {
  const v = r[`${k}@OData.Community.Display.V1.FormattedValue`];
  return typeof v === "string" ? v : "";
};
const str = (v: unknown) => (typeof v === "string" ? v : "");

/** One pipeline with its stages in order. */
export interface Pipeline { id: string; name: string; description: string; stages: { id: string; name: string; target: string; previous?: string }[] }
/** One run of a stage. */
export interface StageRun {
  id: string; pipeline: string; stage: string; target: string; solution: string; version: string; status: string;
  requestedBy: string; started?: string; ended?: string; error: string; notes: string; deployable: boolean;
}

/** Whether a run is waiting to be deployed after Microsoft validated it. Pure. */
export function isDeployable(status: string): boolean {
  return /validation succeeded|ready to deploy|awaiting deployment/i.test(status);
}

/** Puts stages in pipeline order, following "previous stage". Pure. */
export function orderStages<S extends { id: string; previous?: string }>(stages: S[]): S[] {
  const out: S[] = [];
  let next = stages.find((s) => !s.previous || !stages.some((x) => x.id === s.previous));
  while (next && !out.includes(next)) {
    out.push(next);
    const at: S = next;
    next = stages.find((s) => s.previous === at.id);
  }
  return [...out, ...stages.filter((s) => !out.includes(s))];
}

/** Pipelines, stages and recent runs in a pipelines host environment. Reads only. */
export async function readPipelines(dv: Reader, now = new Date()): Promise<{ pipelines: Pipeline[]; runs: StageRun[] }> {
  const since = new Date(now.getTime() - RUN_DAYS * 86_400_000).toISOString();
  const [pipes, stages, runs] = await Promise.all([
    dv.all<Record<string, unknown>>("deploymentpipelines?$select=deploymentpipelineid,name,description&$filter=statecode eq 0", 500),
    dv.all<Record<string, unknown>>("deploymentstages?$select=deploymentstageid,name,_deploymentpipelineid_value,_targetdeploymentenvironmentid_value,_previousdeploymentstageid_value", 2000),
    dv.all<Record<string, unknown>>(`deploymentstageruns?$select=deploymentstagerunid,artifactname,artifactversion,statuscode,starttime,endtime,errormessage,deploymentnotes,_deploymentstageid_value,_createdby_value&$filter=createdon ge ${since}&$orderby=createdon desc`, 2000)
  ]);
  const stageRows = stages.map((s) => ({
    id: str(s.deploymentstageid), name: str(s.name), pipelineId: str(s._deploymentpipelineid_value),
    target: fv(s, "_targetdeploymentenvironmentid_value"), ...(str(s._previousdeploymentstageid_value) ? { previous: str(s._previousdeploymentstageid_value) } : {})
  }));
  const pipelines = pipes.map((p) => {
    const id = str(p.deploymentpipelineid);
    return { id, name: str(p.name), description: str(p.description), stages: orderStages(stageRows.filter((s) => s.pipelineId === id)).map(({ pipelineId: _p, ...s }) => s) };
  }).sort((a, b) => a.name.localeCompare(b.name));
  const stageById = new Map(stageRows.map((s) => [s.id, s]));
  const pipeById = new Map(pipelines.map((p) => [p.id, p.name]));
  return {
    pipelines,
    runs: runs.map((r) => {
      const stage = stageById.get(str(r._deploymentstageid_value));
      const status = fv(r, "statuscode") || String(r.statuscode ?? "");
      return {
        id: str(r.deploymentstagerunid), pipeline: stage ? pipeById.get(stage.pipelineId) ?? "" : "", stage: stage?.name ?? fv(r, "_deploymentstageid_value"), target: stage?.target ?? "",
        solution: str(r.artifactname), version: str(r.artifactversion), status, requestedBy: fv(r, "_createdby_value"),
        ...(str(r.starttime) ? { started: str(r.starttime) } : {}), ...(str(r.endtime) ? { ended: str(r.endtime) } : {}),
        error: str(r.errormessage).slice(0, 1000), notes: str(r.deploymentnotes).slice(0, 1000), deployable: isDeployable(status)
      };
    })
  };
}

/** A validated run to deploy. */
export interface DeployItem { runId: string; solution: string; version: string; stage: string; target: string }

/** Starting a validated deployment. */
export const DEPLOY_CHANGE: ChangeKind<DeployItem> = {
  id: "pipelines.deploy", name: "Start a validated deployment", risk: "high", permission: "pipelines.change",
  alwaysApproval: true, alwaysReason: true, maxItems: 1,
  describe: (i) => `Deploy ${i.solution} ${i.version} to ${i.target || i.stage} (${i.stage})`
};

/** The writer: asks the pipeline to deploy the run. */
export function deployWriter(hub: ConnectorHub, env: Environment): Writer<DeployItem> {
  return async (i, _signal, ticket) => {
    if (!GUID.test(i.runId)) throw new HttpError(400, "That isn't a stage run id.");
    await hub.writer(ticket, DATAVERSE, dataverseBase(env.address)).send("POST", "DeployPackageAsync", { StageRunId: i.runId });
    return { after: { deploymentStarted: i.runId } };
  };
}

const readerFor = async (hub: ConnectorHub, env: Environment) => dataverseReader(env.address, { ...hub.use(DATAVERSE), headers: { prefer: 'odata.include-annotations="*",odata.maxpagesize=500' } });

async function deployableRun(hub: ConnectorHub, env: Environment, runId: string): Promise<DeployItem> {
  const r = await readPipelines(await readerFor(hub, env));
  const run = r.runs.find((x) => x.id === runId);
  if (!run) throw new HttpError(404, "That run wasn't found in this environment's pipelines.");
  if (!run.deployable) throw new HttpError(400, `That run is "${run.status}"; only runs Microsoft has validated can be deployed.`);
  return { runId: run.id, solution: run.solution, version: run.version, stage: run.stage, target: run.target };
}

/** The module's route handlers. */
export const PIPELINES_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/pipelines/list": async (c) => {
    const env = await c.environment(c.query.get("environment"));
    if (env.kind !== "dataverse") throw new HttpError(400, "Pipelines live in a Dataverse environment (the pipelines host).");
    const dv = await readerFor(await c.systems(), env);
    const r = await readPipelines(dv).catch((e: Error) => {
      if (/deploymentpipeline|Resource not found|0x80060888/i.test(e.message)) return { pipelines: [], runs: [], notHost: true };
      throw e;
    });
    return { environment: { id: env.id, name: env.name }, runDays: RUN_DAYS, ...r, canChange: can(c.ctx, c.access, "pipelines.change") };
  },
  "POST /api/pipelines/deploy": async (c) => {
    const b = (c.body ?? {}) as Record<string, unknown>;
    const env = await c.environment(typeof b.environment === "string" ? b.environment : null);
    if (env.kind !== "dataverse") throw new HttpError(400, "Pipelines live in a Dataverse environment.");
    const runId = typeof b.run === "string" && GUID.test(b.run) ? b.run : "";
    if (!runId) throw new HttpError(400, "Choose a run to deploy.");
    const hub = await c.systems();
    const item = await deployableRun(hub, env, runId);
    const reason = typeof b.reason === "string" && b.reason.trim() ? { reason: b.reason.trim().slice(0, 500) } : {};
    return c.change(DEPLOY_CHANGE, { environmentId: env.id, items: [item], ...reason }, deployWriter(hub, env));
  }
};

/** Carries out an approved deployment once, checking the run is still waiting to be deployed. */
export const PIPELINES_RUNNER: ChangeRunner = async (call, kindId, raw) => {
  if (kindId !== DEPLOY_CHANGE.id) throw new HttpError(400, `Unknown pipelines change "${kindId}".`);
  const i = (raw[0] ?? {}) as Partial<DeployItem>;
  if (raw.length !== 1 || typeof i.runId !== "string" || !GUID.test(i.runId)) throw new HttpError(400, "The stored request isn't valid.");
  const hub = await call.systems();
  const item = await deployableRun(hub, call.environment, i.runId);
  return { kind: DEPLOY_CHANGE as ChangeKind<unknown>, items: [item], writer: deployWriter(hub, call.environment) as Writer<unknown> };
};
