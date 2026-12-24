import { updates } from "./updates.js";
import { roadmap } from "./roadmap.js";
/**
 * Support view (function 11): the discovery inventory of one Dataverse environment.
 *
 * A discovery snapshot records what an environment holds: its solutions, which components came in
 * which solution, who last changed each one, the custom data model, and how often each component
 * failed (flow runs, plug-in errors, failed system jobs). The page shows what needs attention (not on
 * the approved list, or different from the expected configuration), what changed since the snapshot
 * before, and which components keep failing. Day, week, month and custom reports download as Excel
 * or a zip with the same data as JSON.
 *
 * With each snapshot the data model of the environment's apps is kept too (model.ts): tables by app,
 * record counts, relationships and solution versions, what changed, and the model for the Data Model
 * Explorer. The report gains it as sheets and, in the zip, as the Explorer's JSON.
 *
 * The logic is the original console's legacy/src/core/cmdb.ts, unchanged, through the bridge. Read
 * only towards the client: discovery reads the environment with GET and keeps the snapshot in the
 * console's own storage. The approved list is the console's own setting, kept for client admins.
 */
import {
  buildDiscoveryReport, compareDiscoveries, discover, discoveryTables, flagsFor, getApproved, getDiscovery,
  isApproved, listDiscoveries, saveDiscovery, setApproved, type ApprovedList, type ConfigChange, type DiscoveryReport, type DiscoverySnapshot, type Period
} from "../../../legacy/src/core/cmdb.js";
import { tablesWorkbook, type CsvTable } from "../../../legacy/src/core/sheetexport.js";
import { zipStore } from "../../../legacy/src/core/docx.js";
import { explorerJson, type AppModel } from "../datamodel/explorer.js";
import { keepModel, modelHandlers, reportModels } from "./model.js";
import type { Store as LegacyStore } from "../../../legacy/src/core/store.js";
import { sinceDate, untilDate } from "../../../legacy/src/core/util.js";
import { legacyClient, legacyEnv, legacyStore } from "../../../platform/legacy/bridge.js";
import { writeAudit } from "../../../platform/audit/audit.js";
import type { RouteCall, RouteHandler } from "../../../platform/http/server.js";
import { HttpError } from "../../../platform/http/server.js";
import { can } from "../../../platform/identity/permissions.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";
import type { JobWork } from "../../../platform/jobs/schedules.js";
import { DATAVERSE } from "../../../connectors/dataverse/index.js";
import type { ConnectorHub } from "../../../platform/connect/hub.js";
import type { Environment } from "../../../platform/directory/directory.js";
import type { OrgStore } from "../../../platform/storage/store.js";

const F = "supportview";
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const PERIODS = new Set(["day", "week", "month", "custom"]);

/** The Support view module's manifest. */
export const SUPPORTVIEW_MANIFEST: ModuleManifest = {
  id: "supportview",
  version: "1.0.0",
  name: "Support view",
  dependsOn: [],
  permissions: [
    { id: "supportview.read", name: "See the support view", description: "See what an environment holds, what changed, what isn't approved and what keeps failing, and download the reports." },
    { id: "supportview.run", name: "Run discovery", description: "Take a discovery snapshot of an environment now. Reads the environment only." }
  ],
  features: [{ id: F, name: "Support view", plan: "essentials", useCases: ["discovery","digest","messagecenter","releasewave"] }],
  routes: [
    ...["digest","wave","roadmap"].map(op=>({method:"GET" as const,path:"/api/supportview/updates/"+op,permission:"supportview.read",feature:F})),
    { method: "POST", path: "/api/supportview/updates/collect", permission: "supportview.run", feature: F, changesClientSystem: false },
    { method: "POST", path: "/api/supportview/updates/messages", permission: "supportview.run", feature: F, changesClientSystem: false },
    { method: "POST", path: "/api/supportview/updates/plans", permission: "supportview.run", feature: F, changesClientSystem: false },
    { method: "GET", path: "/api/supportview/state", permission: "supportview.read", feature: F },
    { method: "POST", path: "/api/supportview/discover", permission: "supportview.run", feature: F, changesClientSystem: false },
    { method: "PUT", path: "/api/supportview/approved", permission: "client.manage", feature: F, changesClientSystem: false },
    { method: "GET", path: "/api/supportview/report", permission: "supportview.read", feature: F },
    { method: "GET", path: "/api/supportview/model", permission: "supportview.read", feature: F },
    { method: "GET", path: "/api/supportview/model/download", permission: "supportview.read", feature: F },
    { method: "PUT", path: "/api/supportview/model-scope", permission: "client.manage", feature: F, changesClientSystem: false }
  ],
  pages: [
    {route:"#/digest",title:"Weekly digest",group:"Health & monitoring",permission:"supportview.read",feature:F},
    {route:"#/releasewave",title:"Release wave impact",group:"Change & release",permission:"supportview.read",feature:F},
    {route:"#/roadmap",title:"Roadmap",group:"Change & release",permission:"supportview.read",feature:F},
    { route: "#/supportview", title: "Support view", group: "Health & monitoring", permission: "supportview.read", feature: F }],
  jobs: [{ id: "supportview.daily", schedule: "daily", name: "Support view: daily discovery", description: "Takes a discovery snapshot of each Dataverse environment: solutions, components, who changed them, the data model of its apps (tables, relationships, record counts and solution versions) and failures over the last day. Reads only.", permission: "supportview.read", feature: F }],
  reports: [
    {id:"supportview.digest",name:"Weekly digest",audience:"both",formats:["docx"],feature:F,page:"#/digest",description:"Select a saved week and audience."},
    {id:"supportview.wave",name:"Release wave impact",audience:"internal",formats:["docx","xlsx"],feature:F,page:"#/releasewave",description:"Match release plans against a saved discovery snapshot."},
    { id: "supportview.report", name: "Configuration discovery", audience: "internal", formats: ["xlsx", "zip"], feature: F,
    description: "What changed in an environment's configuration over a period, against the approved baseline. Needs discovery snapshots.",
    page: "#/supportview", route: "/api/supportview/report", ask: { environment: "env", period: "period" }, run: { route: "/api/supportview/discover", environments: "each" } }],
  mcpTools: [],
  useCases: ["discovery","digest","messagecenter","releasewave"]
};

async function dataverse(c: RouteCall, id: unknown) {
  const e = await c.environment(typeof id === "string" ? id : null);
  if (e.kind !== "dataverse") throw new HttpError(400, `${e.name} isn't a Dataverse environment.`);
  return e;
}

/** One solution as the page lists it for the approved list. */
export interface SolutionRow { uniqueName: string; name: string; version: string; managed: boolean; publisher: string; publisherName: string; approved: boolean; modifiedBy?: string; modifiedOn?: string }

/** What the page shows for a snapshot: counts, what needs attention, changes since the one before, and the solutions that aren't Microsoft's. */
export async function snapshotSummary(store: LegacyStore, s: DiscoverySnapshot, previous: DiscoverySnapshot | undefined, approved: ApprovedList) {
  const expected = approved.baselineId ? await getDiscovery(store, s.env.url, approved.baselineId) : undefined;
  return {
    id: s.id, capturedAt: s.capturedAt, since: s.since, errors: s.errors,
    counts: { solutions: s.solutions.length, components: s.components.length, tables: s.dataModel?.tables.length ?? 0, failures: s.incidents.reduce((t, i) => t + i.failures, 0) },
    flags: flagsFor(s, approved, expected),
    changes: previous ? compareDiscoveries(previous, s) : [],
    previousAt: previous?.capturedAt,
    expectedAt: expected?.capturedAt,
    incidents: s.incidents.slice(0, 50),
    solutions: s.solutions.filter((x) => !x.microsoft).map((x): SolutionRow => ({
      uniqueName: x.uniqueName, name: x.name, version: x.version, managed: x.managed, publisher: x.publisher, publisherName: x.publisherName,
      approved: isApproved(x, approved), modifiedBy: x.modifiedBy, modifiedOn: x.modifiedOn
    }))
  };
}

/** The environment's approved list, its snapshots, the latest one's summary and the month's incident patterns. */
export async function readState(c: RouteCall) {
  const e = await dataverse(c, c.query.get("env"));
  const store = legacyStore(c.store, c.ctx);
  const url = legacyEnv(e).url;
  const snaps = await listDiscoveries(store, url, 60);
  const approved = await getApproved(store, url);
  const latest = snaps[0] ? await snapshotSummary(store, snaps[0], snaps[1], approved) : null;
  let patterns: unknown[] = [];
  if (snaps.length) {
    const expected = approved.baselineId ? await getDiscovery(store, url, approved.baselineId) : undefined;
    try { patterns = buildDiscoveryReport(await listDiscoveries(store, url, 400), "month", approved, expected).patterns; } catch { patterns = []; }
  }
  return {
    id: e.id, name: e.name, approved, latest, patterns,
    canApprove: can(c.ctx, c.access, "client.manage"),
    snapshots: snaps.map((s) => ({ id: s.id, capturedAt: s.capturedAt, solutions: s.solutions.length, components: s.components.length, failures: s.incidents.reduce((t, i) => t + i.failures, 0) }))
  };
}

/** Takes a discovery snapshot of the environment in the body now (failures over the last 1–30 days). */
export async function discoverNow(c: RouteCall) {
  const b = (c.body ?? {}) as { environment?: unknown; days?: unknown };
  const days = b.days === undefined ? 1 : Number(b.days);
  if (!Number.isInteger(days) || days < 1 || days > 30) throw new HttpError(400, "Days must be a whole number from 1 to 30.");
  const e = await dataverse(c, b.environment);
  const hub = await c.systems();
  const store = legacyStore(c.store, c.ctx);
  const snap = await discover(legacyClient(e, { hub, connector: DATAVERSE }), legacyEnv(e), { days });
  await saveWithModel(hub, c.store, store, e, snap);
  await writeAudit(c.store, c.ctx, { what: "supportview.discovered", clientId: c.ctx.clientId, environment: e.id, result: "ok", detail: { solutions: snap.solutions.length, components: snap.components.length, failures: snap.incidents.length } });
  const [, previous] = await listDiscoveries(store, snap.env.url, 2);
  return snapshotSummary(store, snap, previous, await getApproved(store, snap.env.url));
}

/** Saves a snapshot with its data model. A model that can't be read is noted in the snapshot's errors. */
async function saveWithModel(hub: ConnectorHub, orgStore: OrgStore, store: LegacyStore, e: Environment, snap: DiscoverySnapshot): Promise<void> {
  const m = await keepModel(hub, orgStore, e, snap.id, new Date(snap.capturedAt));
  if (m.error) snap.errors.appModel = m.error;
  await saveDiscovery(store, snap);
}

/** Saves the environment's approved list: solutions, publishers and the expected configuration ("latest", an ID, or "" for none). */
export async function saveApproved(c: RouteCall): Promise<ApprovedList> {
  const e = await dataverse(c, c.query.get("env"));
  const store = legacyStore(c.store, c.ctx);
  const url = legacyEnv(e).url;
  const b = (c.body ?? {}) as { solutions?: unknown; publishers?: unknown; baselineId?: unknown };
  const strings = (v: unknown, what: string) => {
    if (!Array.isArray(v) || v.some((x) => typeof x !== "string") || v.length > 500) throw new HttpError(400, `${what} must be a list of names.`);
    return v as string[];
  };
  let baselineId: string | undefined;
  if (b.baselineId === undefined) baselineId = (await getApproved(store, url)).baselineId;
  else if (typeof b.baselineId === "string") baselineId = b.baselineId || undefined;
  else baselineId = undefined;
  if (baselineId === "latest") baselineId = (await listDiscoveries(store, url, 1))[0]?.id;
  if (baselineId && !(await getDiscovery(store, url, baselineId))) throw new HttpError(400, "That snapshot isn't kept for this environment.");
  let saved: ApprovedList;
  try {
    saved = await setApproved(store, url, { solutions: strings(b.solutions ?? [], "Solutions"), publishers: strings(b.publishers ?? [], "Publishers"), baselineId }, c.ctx.principal.name ?? c.ctx.principal.id);
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(400, (err as Error).message);
  }
  await writeAudit(c.store, c.ctx, { what: "supportview.approved", clientId: c.ctx.clientId, environment: e.id, result: "ok", detail: { solutions: saved.solutions.length, publishers: saved.publishers.length, expected: saved.baselineId ?? null } });
  return saved;
}

/** A day, week, month or custom report as Excel or a zip. */
export async function report(c: RouteCall): Promise<{ file: Buffer; type: string; name: string }> {
  const e = await dataverse(c, c.query.get("env"));
  const period = c.query.get("period") ?? "";
  if (!PERIODS.has(period)) throw new HttpError(400, "The period must be day, week, month or custom.");
  let range: { since: Date; until: Date } | undefined;
  if (period === "custom") {
    try {
      const spec = c.query.get("range") ?? "";
      const until = untilDate(spec);
      if (!until) throw new Error("Choose a start and end date.");
      range = { since: sinceDate(spec), until };
    } catch (err) {
      throw new HttpError(400, (err as Error).message);
    }
  }
  const store = legacyStore(c.store, c.ctx);
  const url = legacyEnv(e).url;
  const approved = await getApproved(store, url);
  const expected = approved.baselineId ? await getDiscovery(store, url, approved.baselineId) : undefined;
  const snaps = await listDiscoveries(store, url, 400);
  if (!snaps.length) throw new HttpError(404, "There are no discovery snapshots for this environment yet: run discovery first.");
  let r;
  try { r = buildDiscoveryReport(snaps, period as Period, approved, expected, range); } catch (err) { throw new HttpError(404, (err as Error).message); }
  const base = `configuration-${e.id.replace(/[^A-Za-z0-9_-]+/g, "-")}-${period === "custom" ? r.from.slice(0, 10) + "-to" : period}-${r.to.slice(0, 10)}`;
  const models = await reportModels(c.store, e, r.from, r.to);
  const workbook = tablesWorkbook([...discoveryTables(r, expected), ...modelTables(r, models.latest, models.changes)], `Configuration discovery: ${r.env}`);
  if (c.query.get("format") === "zip") return { file: reportZip(r, workbook, models.latest, models.changes), type: "application/zip", name: `${base}.zip` };
  return { file: workbook, type: XLSX, name: `${base}.xlsx` };
}

/** A CSV cell, quoted, with a leading = + - @ made harmless (as the legacy report does). */
const cell = (v: unknown) => {
  const t = String(v ?? "");
  return `"${(/^[=+\-@]/.test(t) ? "'" + t : t).replace(/"/g, '""')}"`;
};
const csv = (rows: unknown[][]) => rows.map((x) => x.map(cell).join(",")).join("\r\n");

/** The report's data model sheets: tables by app with counts and solutions, and what changed in the period. Pure. */
export function modelTables(r: DiscoveryReport, m: AppModel | undefined, changes: ConfigChange[]): CsvTable[] {
  if (!m) return [];
  const sub = `${r.env} · model of ${m.capturedAt.slice(0, 10)}`;
  return [
    { title: "Data model (apps)", subtitle: sub, csv: csv([["Table", "Logical name", "Custom", "Records", "Apps", "Solutions", "Columns kept"],
      ...m.tables.map((t) => [t.displayName, t.logicalName, t.custom ? "Yes" : "No", t.records ?? "", t.apps.join(", "), t.solutions.join(", "), t.columns.length])]) },
    { title: "Data model changes", subtitle: sub, csv: csv([["First seen", "Change", "Type", "Name", "Detail"], ...changes.map((x) => [x.observed, x.change, x.type, x.name, x.detail])]) }
  ];
}

/** The report zip: the legacy pack's files, with the workbook that has the data model, and the model for the Data Model Explorer. */
function reportZip(r: DiscoveryReport, workbook: Buffer, m: AppModel | undefined, changes: ConfigChange[]): Buffer {
  const readme = [
    `Configuration discovery for ${r.env}, ${r.period === "custom" ? `from ${r.from}` : r.period} to ${r.to}.`,
    "report.xlsx: summary, needs attention, changes, incident patterns, solutions, components, data model, and the data model of the apps with its changes.",
    "inventory.json: the latest discovery snapshot (solutions, components and their solutions, data model, failures).",
    "changes.json, needs-attention.json, incident-patterns.json: the same as the workbook's sheets.",
    ...(m ? ["data-model-explorer.json: the apps' data model to import into the Data Model Explorer.", "data-model-changes.json: what changed in the apps' data model over the period."] : ["There is no data model of the apps for this period yet: it is kept with discovery snapshots from now on."]),
    "Discovery evidence is not an approved configuration baseline. Solution membership is not technical dependency."
  ].join("\r\n");
  return zipStore([
    ["report.xlsx", workbook],
    ["inventory.json", JSON.stringify(r.latest, null, 2)],
    ["changes.json", JSON.stringify(r.changes, null, 2)],
    ["needs-attention.json", JSON.stringify(r.flags, null, 2)],
    ["incident-patterns.json", JSON.stringify(r.patterns, null, 2)],
    ...(m ? [["data-model-explorer.json", JSON.stringify(explorerJson(m), null, 2)], ["data-model-changes.json", JSON.stringify(changes, null, 2)]] as [string, string][] : []),
    ["README.txt", readme]
  ]);
}

/** The daily job: a discovery snapshot of each Dataverse environment. One failing doesn't stop the others. */
export const SUPPORTVIEW_JOBS: Record<string, JobWork> = {
  "supportview.daily": async ({ ctx, store, environments, systems }) => {
    const envs = environments.filter((e) => e.kind === "dataverse");
    if (!envs.length) return "No Dataverse environments.";
    const hub = await systems();
    const lines: string[] = [];
    const failed: string[] = [];
    for (const e of envs) {
      try {
        const snap = await discover(legacyClient(e, { hub, connector: DATAVERSE }), legacyEnv(e), { days: 1 });
        await saveWithModel(hub, store, legacyStore(store, ctx), e, snap);
        lines.push(`${e.name}: ${snap.components.length} components, ${snap.incidents.reduce((t, i) => t + i.failures, 0)} failures`);
      } catch (err) {
        failed.push(`${e.name}: ${(err as Error).message.split("\n")[0]}`);
      }
    }
    if (!lines.length) throw new Error(failed.join("; "));
    return [...lines, ...failed.map((f) => `couldn't read ${f}`)].join("; ");
  }
};

/** The Support view module's route handlers. */
export const SUPPORTVIEW_HANDLERS: Record<string, RouteHandler> = {
  ...updates,
  ...roadmap,
  ...modelHandlers,
  "GET /api/supportview/state": (c) => readState(c),
  "POST /api/supportview/discover": (c) => discoverNow(c),
  "PUT /api/supportview/approved": (c) => saveApproved(c),
  "GET /api/supportview/report": (c) => report(c)
};
