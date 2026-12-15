/**
 * Record investigation: everything that ran against one record. Cloud flow runs (from Power Automate's
 * run history, matched on the record), plug-in trace logs and system jobs, and the steps of any one run.
 * Ported from the original's recordruns.ts and runs.ts. Read live with GET requests only; nothing about
 * the record is kept (the audit log notes that someone looked, and at which record id).
 */
import { recordRuns, runSteps } from "../../../legacy/src/core/recordruns.js";
import { recordPluginLogs } from "../../../legacy/src/core/runs.js";
import { DATAVERSE } from "../../../connectors/dataverse/index.js";
import { POWER_AUTOMATE } from "../../../connectors/power-automate/index.js";
import { writeAudit } from "../../../platform/audit/audit.js";
import { HttpError, type RouteCall, type RouteHandler } from "../../../platform/http/server.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";
import { legacyClient } from "../../../platform/legacy/bridge.js";

const F = "record-investigation";
const GUID = /^\{?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}?$/i;

export const INVESTIGATE_MANIFEST: ModuleManifest = {
  id: "investigate",
  version: "1.0.0",
  name: "Record investigation",
  dependsOn: [],
  permissions: [{ id: "investigate.read", name: "Investigate a record", description: "See the flow runs, plug-in logs and system jobs for one record. Reads only; nothing about the record is kept." }],
  features: [{ id: F, name: "Record investigation", plan: "professional", useCases: ["support", "runs"] }],
  routes: [
    { method: "POST", path: "/api/investigate/record", permission: "investigate.read", feature: F, changesClientSystem: false },
    { method: "GET", path: "/api/investigate/steps", permission: "investigate.read", feature: F }
  ],
  pages: [{ route: "#/investigate", title: "Record investigation", group: "Apps & automation", permission: "investigate.read", feature: F }],
  jobs: [],
  reports: [],
  mcpTools: [],
  useCases: ["support", "runs"]
};

async function envOf(c: RouteCall, id: unknown) {
  if (!c.ctx.clientId) throw new HttpError(400, "Choose a client first.");
  const env = (await c.directory.environments(c.ctx.clientId)).find((e) => e.id === id && e.kind === "dataverse");
  if (!env) throw new HttpError(404, "Choose a Dataverse environment.");
  return env;
}
const plain = (e: unknown) => (e as Error).message.split("\n")[0]!.slice(0, 400);

/** The module's route handlers. */
export const INVESTIGATE_HANDLERS: Record<string, RouteHandler> = {
  "POST /api/investigate/record": async (c) => {
    const b = (c.body ?? {}) as { environment?: unknown; recordId?: unknown; table?: unknown; days?: unknown };
    const env = await envOf(c, b.environment);
    const recordId = typeof b.recordId === "string" ? b.recordId.trim() : "";
    if (!GUID.test(recordId)) throw new HttpError(400, "Paste the record's id: the GUID after ?id= in its address.");
    const table = typeof b.table === "string" && b.table.trim() ? b.table.trim().toLowerCase() : undefined;
    if (table && !/^[a-z0-9_]{1,128}$/.test(table)) throw new HttpError(400, "The table is its logical name, such as account.");
    const days = typeof b.days === "number" && b.days >= 1 && b.days <= 28 ? Math.round(b.days) : 7;
    const since = new Date(Date.now() - days * 86_400_000);
    const hub = await c.systems();
    const dv = legacyClient(env, { hub, connector: DATAVERSE });
    const pa = hub.use(POWER_AUTOMATE);
    const [flows, plugins] = await Promise.all([
      recordRuns(dv, recordId, { ...(table ? { table } : {}), since, tokens: pa.tokens, ...(pa.fetch ? { fetchImpl: pa.fetch as never } : {}), maxRunsPerFlow: 300 }).catch((e) => ({ error: plain(e) })),
      recordPluginLogs(dv, recordId, since, { ...(table ? { table } : {}), max: 200 }).catch((e) => ({ error: plain(e) }))
    ]);
    await writeAudit(c.store, c.ctx, { what: "investigate.record", clientId: c.ctx.clientId, result: "ok", detail: { environment: env.id, recordId, days } });
    return { environment: env.name, recordId, days, flows, plugins };
  },
  "GET /api/investigate/steps": async (c) => {
    const env = await envOf(c, c.query.get("environment"));
    const hub = await c.systems();
    const pa = hub.use(POWER_AUTOMATE);
    try {
      return { steps: await runSteps(legacyClient(env, { hub, connector: DATAVERSE }), c.query.get("flowId") ?? "", c.query.get("runId") ?? "", { tokens: pa.tokens, ...(pa.fetch ? { fetchImpl: pa.fetch as never } : {}) }) };
    } catch (e) { throw new HttpError(400, plain(e)); }
  }
};
