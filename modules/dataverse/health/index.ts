import { randomUUID } from "node:crypto";
import { dataverseReader, DATAVERSE } from "../../../connectors/dataverse/index.js";
import { effectivePlan } from "../../../platform/entitlements/entitlements.js";
import { defaultModel, scoreChecks } from "../../../platform/health/score.js";
import { HttpError, type RouteCall, type RouteHandler } from "../../../platform/http/server.js";
import { RunLimiter } from "../../../platform/jobs/runlimit.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";
import { can } from "../../../platform/identity/permissions.js";
import { deprecated, inspect, type Finding } from "./deprecated.js";

const feature = "health-check";
/** Dataverse health is available on both plans. Run and Stop only affect console jobs. */
export const HEALTH_MANIFEST: ModuleManifest = {
  id: "health", name: "Dataverse health check", version: "1.0.0", dependsOn: [],
  permissions: [
    { id: "health.read", name: "Read health", description: "Read saved health checks." },
    { id: "health.run", name: "Run health", description: "Run or stop a health check." }
  ],
  features: [{ id: feature, name: "Health check", plan: "essentials", useCases: ["health", "healthtrend"] }],
  routes: [
    { method: "GET", path: "/api/health/history", permission: "health.read", feature },
    { method: "POST", path: "/api/health/run", permission: "health.run", changesClientSystem: false, feature },
    { method: "POST", path: "/api/health/stop", permission: "health.run", changesClientSystem: false, feature }
  ],
  pages: [{ route: "#/health", title: "Health check", group: "Dataverse & Power Platform", permission: "health.read", feature }],
  jobs: [], reports: [], mcpTools: [], useCases: ["health", "healthtrend"]
};

interface Run {
  id: string;
  at: string;
  product: "dataverse";
  checkId: string;
  version: number;
  incomplete: boolean;
  findings: Finding[];
  model: typeof defaultModel;
  coverage: ReturnType<typeof scoreChecks>;
}

const limiter = new RunLimiter();
const active = new Map<string, { id: string; stop: boolean; done: number }>();

async function scope(c: RouteCall) {
  const env = await c.environment(c.query.get("environment"));
  if (env.kind !== "dataverse" || !c.ctx.clientId) throw new HttpError(400, "Choose a Dataverse environment.");
  const collection = `client/${c.ctx.clientId}/health/dataverse/${env.id}`;
  const key = JSON.stringify([c.ctx.orgId, collection]);
  const history = async () => (await c.store.listRecords<Run>(collection, 30)).map((r) => r.data);
  return { env, collection, key, history };
}

/** Read history and run one job per environment, stopping between reads. */
export const HEALTH_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/health/history": async (c) => {
    const { key, history } = await scope(c);
    const runs = await history();
    return { runs, active: active.get(key), steps: deprecated.probes.length, canRun: can(c.ctx, c.access, "health.run") };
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
    limiter.take(c.ctx.orgId, c.ctx.principal.id, false);
    const job = { id: randomUUID(), stop: false, done: 0 };
    active.set(key, job);
    try {
      const previous = (await history()).filter((r) => !r.incomplete);
      const reader = dataverseReader(env.address, (await c.systems()).use(DATAVERSE));
      const findings: Finding[] = [];
      for (const probe of deprecated.probes) {
        if (job.stop) break;
        const f = await inspect(reader, probe);
        const old = previous.flatMap((r) => r.findings).find((x) => x.id === f.id && x.rating !== "not-run");
        if (f.rating === "amber") f.change = old?.rating === "amber" ? "Still open" : "New";
        if (f.rating === "green" && old?.rating === "amber") f.change = "Fixed";
        findings.push(f);
        job.done++;
      }
      // Pack 3 combines two legacy checks into one existing check. Power Pages has nine Pro-only checks.
      const total = effectivePlan(c.entitled.org) === "professional" ? 67 : 58;
      const rating = job.stop || findings.some((f) => f.rating === "not-run") ? "not-run"
        : findings.some((f) => f.rating === "amber") ? "amber" : "green";
      const run: Run = {
        id: job.id, at: new Date().toISOString(), product: "dataverse", checkId: deprecated.id,
        version: deprecated.version, incomplete: job.stop, model: defaultModel, findings,
        coverage: scoreChecks([{ id: deprecated.id, area: deprecated.area, rating }], total)
      };
      // Reverse time keys keep the most recent records first on every storage backend.
      await c.store.putRecord(collection, `${9999999999999 - Date.parse(run.at)}-${run.id}`, run);
      return run;
    } finally {
      active.delete(key);
    }
  }
};
