/**
 * Free up storage: the clean-ups the Capacity page suggests, carried out through the change route.
 *
 * - Audit logs before a date (the DeleteAuditData action).
 * - Finished system jobs, email attachments and plug-in trace logs before a date (one Dataverse
 *   bulk delete job each, which Dataverse runs in the background).
 *
 * The page first shows, for each, how many records are older than the date and the expected saving
 * (that share of the table's measured size, where Microsoft has measured it). Deleting is high risk:
 * a reason and approval every time, and the date must be at least 30 days ago.
 */
import { POWER_AUTOMATE, adminReader } from "../../../connectors/power-automate/index.js";
import { DATAVERSE, dataverseBase, dataverseReader } from "../../../connectors/dataverse/index.js";
import type { ChangeKind, Writer } from "../../../platform/changes/changes.js";
import type { ChangeRunner } from "../../../platform/changes/runners.js";
import type { Reader } from "../../../platform/connect/contract.js";
import type { ConnectorHub } from "../../../platform/connect/hub.js";
import type { Environment } from "../../../platform/directory/directory.js";
import { HttpError, type RouteCall, type RouteHandler } from "../../../platform/http/server.js";
import { can } from "../../../platform/identity/permissions.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";
import { powerPlatformId, recordCounts } from "../capacity/counts.js";

const F = "storage-cleanup";
/** The youngest date anything can be deleted before, in days. */
export const MIN_AGE_DAYS = 30;
/** Most records an aggregate count reads; above it the page says "over". */
export const COUNT_LIMIT = 50000;

/** What can be cleaned up. */
export type CleanupTarget = "audit" | "jobs" | "attachments" | "traces";

/** Each clean-up: the table it empties and the records it picks. */
export const CLEANUPS: Record<CleanupTarget, { name: string; table: string; storage: "log" | "database" | "file"; conditions: string; what: string }> = {
  audit: { name: "Audit logs", table: "audit", storage: "log", conditions: "", what: "Every audit log entry made before the date. You can't get them back, so export what auditors need first." },
  jobs: { name: "Finished system jobs", table: "asyncoperation", storage: "database", conditions: '<condition attribute="statecode" operator="eq" value="3"/>', what: "System jobs that succeeded, failed or were cancelled before the date. Waiting and running jobs are kept." },
  attachments: { name: "Email attachments", table: "activitymimeattachment", storage: "file", conditions: '<condition attribute="objecttypecode" operator="eq" value="4202"/>', what: "Attachments on emails created before the date. The emails themselves are kept." },
  traces: { name: "Plug-in trace logs", table: "plugintracelog", storage: "database", conditions: "", what: "Plug-in trace logs written before the date." }
};
const TARGETS = Object.keys(CLEANUPS) as CleanupTarget[];

/** The module's manifest. */
export const STORAGE_MANIFEST: ModuleManifest = {
  id: "storage",
  version: "1.0.0",
  name: "Free up storage",
  dependsOn: [],
  permissions: [
    { id: "storage.read", name: "See what a clean-up would free", description: "Count the old audit logs, system jobs, attachments and trace logs, and the expected saving. Reads only." },
    { id: "storage.change", name: "Delete old records to free storage", description: "Delete audit logs, finished system jobs, email attachments and plug-in trace logs before a date, through the change route. Always needs a reason and approval." }
  ],
  features: [{ id: F, name: "Free up storage", plan: "professional", useCases: ["storagecleanup"] }],
  routes: [
    { method: "GET", path: "/api/storage/cleanup", permission: "storage.read", feature: F },
    { method: "POST", path: "/api/storage/cleanup", permission: "storage.change", feature: F, changesClientSystem: true }
  ],
  pages: [{ route: "#/storage", title: "Free up storage", group: "Tenant", permission: "storage.read", feature: F }],
  jobs: [],
  reports: [],
  mcpTools: [],
  useCases: ["storagecleanup"]
};

/** One clean-up to carry out. */
export interface CleanupItem { target: CleanupTarget; before: string; records: number | null }

/** Deleting old records to free storage. */
export const CLEANUP_CHANGE: ChangeKind<CleanupItem> = {
  id: "storage.delete", name: "Delete old records to free storage", risk: "high", permission: "storage.change",
  alwaysApproval: true, alwaysReason: true, maxItems: TARGETS.length,
  describe: (i) => `${CLEANUPS[i.target].name} before ${i.before}${i.records === null ? "" : ` (${i.records.toLocaleString("en-GB")} records)`}`
};

/** The date as YYYY-MM-DD, at least MIN_AGE_DAYS ago; throws otherwise. */
export function checkBefore(raw: unknown, now = new Date()): string {
  const s = typeof raw === "string" ? raw : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s + "T00:00:00Z"))) throw new HttpError(400, "Choose a date (YYYY-MM-DD).");
  if (Date.parse(s + "T00:00:00Z") > now.getTime() - MIN_AGE_DAYS * 86400000) throw new HttpError(400, `Choose a date at least ${MIN_AGE_DAYS} days ago.`);
  return s;
}

/** The FetchXML that counts a clean-up's records before the date. Pure. */
export function countFetch(target: CleanupTarget, before: string): string {
  const c = CLEANUPS[target];
  const id = target === "audit" ? "auditid" : `${c.table}id`;
  return `<fetch aggregate="true"><entity name="${c.table}"><attribute name="${id}" alias="n" aggregate="count"/><filter type="and"><condition attribute="createdon" operator="lt" value="${before}"/>${c.conditions}</filter></entity></fetch>`;
}

async function countOlder(dv: Reader, target: CleanupTarget, before: string): Promise<{ records: number | null; over?: boolean }> {
  const set = target === "audit" ? "audits" : `${CLEANUPS[target].table}s`;
  try {
    const r = await dv.get<{ value?: { n?: number }[] }>(`${set}?fetchXml=${encodeURIComponent(countFetch(target, before))}`);
    const n = r.value?.[0]?.n;
    return { records: typeof n === "number" ? n : null };
  } catch (e) {
    // Dataverse refuses aggregates over 50,000 records.
    if (/AggregateQueryRecordLimit|50000|50,000/i.test((e as Error).message)) return { records: null, over: true };
    return { records: null };
  }
}

/** One row of the preview. */
export interface CleanupPreview {
  target: CleanupTarget; name: string; what: string; storage: "log" | "database" | "file";
  older: number | null; over: boolean; total: number | null; tableMb: number | null; savingMb: number | null;
}

/** Expected saving: the share of the table's measured size that the older records make up. Pure. */
export function expectedSaving(older: number | null, total: number | null, tableMb: number | null): number | null {
  if (older === null || !total || tableMb === null) return null;
  return Math.round(Math.min(1, older / total) * tableMb * 10) / 10;
}

async function tableSizes(hub: ConnectorHub, ppId: string | undefined): Promise<Map<string, { database: number; file: number; log: number }>> {
  const out = new Map<string, { database: number; file: number; log: number }>();
  if (!ppId) return out;
  const r = await adminReader(hub.use(POWER_AUTOMATE)).get<{ value?: { tableName?: string; logicalName?: string; databaseSizeInMb?: number; fileSizeInMb?: number; logSizeInMb?: number }[] }>(`environments/${encodeURIComponent(ppId)}/storage/tables?api-version=2021-04-01`).catch(() => undefined);
  for (const t of r?.value ?? []) {
    const name = (t.logicalName ?? t.tableName ?? "").trim().toLowerCase().replace(/base$/, "");
    if (name) out.set(name, { database: t.databaseSizeInMb ?? 0, file: t.fileSizeInMb ?? 0, log: t.logSizeInMb ?? 0 });
  }
  return out;
}

async function dataverseEnv(c: RouteCall, id: unknown): Promise<Environment> {
  const e = await c.environment(typeof id === "string" ? id : null);
  if (e.kind !== "dataverse") throw new HttpError(400, "Free up storage is for Dataverse environments.");
  return e;
}

/** What each clean-up would remove before the date, and the expected saving. Reads only. */
export async function readCleanup(c: RouteCall, env: Environment, before: string): Promise<CleanupPreview[]> {
  const hub = await c.systems();
  const dv = dataverseReader(env.address, hub.use(DATAVERSE));
  const ppId = await powerPlatformId(dv).catch(() => undefined);
  const [sizes, totals] = await Promise.all([tableSizes(hub, ppId), recordCounts(dv, TARGETS.map((t) => CLEANUPS[t].table))]);
  return Promise.all(TARGETS.map(async (target) => {
    const cl = CLEANUPS[target];
    const { records, over } = await countOlder(dv, target, before);
    const size = sizes.get(cl.table);
    const tableMb = size ? size[cl.storage] : null;
    const total = totals.get(cl.table) ?? null;
    return { target, name: cl.name, what: cl.what, storage: cl.storage, older: records, over: !!over, total, tableMb, savingMb: expectedSaving(records, total, tableMb) };
  }));
}

const criteria = (target: CleanupTarget, before: string) => {
  const conditions: Record<string, unknown>[] = [{ AttributeName: "createdon", Operator: "LessThan", Values: [{ Value: `${before}T00:00:00Z`, Type: "System.DateTime" }] }];
  if (target === "jobs") conditions.push({ AttributeName: "statecode", Operator: "Equal", Values: [{ Value: "3", Type: "System.Int32" }] });
  if (target === "attachments") conditions.push({ AttributeName: "objecttypecode", Operator: "Equal", Values: [{ Value: "email", Type: "System.String" }] });
  return { FilterOperator: "And", Conditions: conditions };
};

/** The writer: DeleteAuditData for audit logs, a bulk delete job for the rest. */
export function cleanupWriter(hub: ConnectorHub, env: Environment): Writer<CleanupItem> {
  return async (i, _signal, ticket) => {
    const w = hub.writer(ticket, DATAVERSE, dataverseBase(env.address));
    if (i.target === "audit") {
      await w.send("POST", "DeleteAuditData", { EndDate: `${i.before}T00:00:00Z` });
      return { after: { deleted: "audit logs", before: i.before } };
    }
    const r = await w.send<{ JobId?: string }>("POST", "BulkDelete", {
      QuerySet: [{ "@odata.type": "Microsoft.Dynamics.CRM.QueryExpression", EntityName: CLEANUPS[i.target].table, ColumnSet: { AllColumns: false }, Criteria: criteria(i.target, i.before) }],
      JobName: `Admin Console: ${CLEANUPS[i.target].name} before ${i.before}`,
      SendEmailNotification: false, ToRecipients: [], CCRecipients: [], RecurrencePattern: "", StartDateTime: new Date().toISOString()
    });
    return { after: { bulkDeleteJob: r?.JobId ?? "started", before: i.before } };
  };
}

/** Counts each item's records on the server: the number on the approval never comes from the browser. */
async function counted(hub: ConnectorHub, env: Environment, items: CleanupItem[]): Promise<CleanupItem[]> {
  const dv = dataverseReader(env.address, hub.use(DATAVERSE));
  return Promise.all(items.map(async (i) => ({ ...i, records: (await countOlder(dv, i.target, i.before)).records })));
}

function parseItems(raw: unknown, before: string): CleanupItem[] {
  if (!Array.isArray(raw) || !raw.length) throw new HttpError(400, "Choose at least one thing to clean up.");
  const seen = new Set<CleanupTarget>();
  return raw.map((x) => {
    const o = (x ?? {}) as Record<string, unknown>;
    const target = o.target as CleanupTarget;
    if (!TARGETS.includes(target) || seen.has(target)) throw new HttpError(400, "Unknown or repeated clean-up.");
    seen.add(target);
    return { target, before, records: null };
  });
}

/** The module's route handlers. */
export const STORAGE_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/storage/cleanup": async (c) => {
    const env = await dataverseEnv(c, c.query.get("environment"));
    const before = checkBefore(c.query.get("before"));
    return { environment: { id: env.id, name: env.name, production: env.production }, before, minAgeDays: MIN_AGE_DAYS, cleanups: await readCleanup(c, env, before), canChange: can(c.ctx, c.access, "storage.change") };
  },
  "POST /api/storage/cleanup": async (c) => {
    const b = (c.body ?? {}) as Record<string, unknown>;
    const env = await dataverseEnv(c, b.environment);
    const before = checkBefore(b.before);
    const hub = await c.systems();
    const items = await counted(hub, env, parseItems(b.items, before));
    const reason = typeof b.reason === "string" && b.reason.trim() ? { reason: b.reason.trim().slice(0, 500) } : {};
    return c.change(CLEANUP_CHANGE, { environmentId: env.id, items, ...reason }, cleanupWriter(hub, env));
  }
};

/** Carries out an approved clean-up once, as asked, checking the date again. */
export const STORAGE_RUNNER: ChangeRunner = async (call, kindId, raw) => {
  if (kindId !== CLEANUP_CHANGE.id) throw new HttpError(400, `Unknown storage change "${kindId}".`);
  const first = (raw[0] ?? {}) as { before?: unknown };
  const before = checkBefore(first.before);
  const hub = await call.systems();
  return { kind: CLEANUP_CHANGE as ChangeKind<unknown>, items: await counted(hub, call.environment, parseItems(raw, before)), writer: cleanupWriter(hub, call.environment) as Writer<unknown> };
};
