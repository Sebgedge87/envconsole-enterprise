/**
 * Support view's data model: with every discovery snapshot, the model of the environment's apps
 * (apps → tables, relationships, record counts, solution versions and app use; see
 * ../datamodel/explorer.ts) is kept beside the legacy snapshot, keyed by the snapshot's ID. Each kept
 * model is a version: the page shows what changed against the snapshot before or any other, and each
 * downloads for the Data Model Explorer, as Excel or as Mermaid.
 *
 * Kept models hold the key columns only (custom ones, lookups, the primary name and required ones)
 * so a daily snapshot stays small; the Data model page reads every column on demand.
 *
 * Reads only towards the client: the model is read with GET and kept in the console's own storage.
 * The apps to model are the console's own setting, kept for client admins.
 */
import { dataverseReader, DATAVERSE } from "../../../connectors/dataverse/index.js";
import type { ConfigChange } from "../../../legacy/src/core/cmdb.js";
import { writeAudit } from "../../../platform/audit/audit.js";
import type { ConnectorHub } from "../../../platform/connect/hub.js";
import type { Environment } from "../../../platform/directory/directory.js";
import type { RouteCall, RouteHandler } from "../../../platform/http/server.js";
import { HttpError } from "../../../platform/http/server.js";
import { can } from "../../../platform/identity/permissions.js";
import type { OrgStore } from "../../../platform/storage/store.js";
import { appModelChanges, explorerJson, modelMermaid, modelWorkbook, readAppModel, type AppModel } from "../datamodel/explorer.js";

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const SNAP_ID = /^[A-Za-z0-9._-]{1,120}$/;

/** Where an environment's kept models are, one per discovery snapshot. */
const modelCollection = (e: Pick<Environment, "clientId" | "id">) => `client/${e.clientId}/supportview-model/${e.id}`;
/** Where the apps to model are kept for each environment. */
const scopeCollection = (e: Pick<Environment, "clientId">) => `client/${e.clientId}/supportview-model-scope`;

/** The apps Support view models in an environment: unique names, or undefined for every app. */
export async function modelScope(store: OrgStore, e: Environment): Promise<string[] | undefined> {
  return (await store.getRecord<{ apps?: string[] }>(scopeCollection(e), e.id))?.apps;
}

/**
 * Reads the environment's app model and keeps it with the snapshot `snapshotId`. Reads only. Returns
 * the model, or the reason it couldn't be read (discovery itself still succeeds).
 */
export async function keepModel(hub: ConnectorHub, store: OrgStore, e: Environment, snapshotId: string, now = new Date()): Promise<{ model?: AppModel; error?: string }> {
  try {
    const apps = await modelScope(store, e);
    const model = await readAppModel(dataverseReader(e.address, hub.use(DATAVERSE)), e, store, { ...(apps ? { apps } : {}), columns: "key" }, now);
    await store.putRecord(modelCollection(e), snapshotId, model);
    return { model };
  } catch (err) {
    return { error: (err as Error).message.split("\n")[0]! };
  }
}

/** The kept models' snapshot IDs and dates, newest first (snapshot IDs sort newest first). */
export async function keptModels(store: OrgStore, e: Environment, limit = 400): Promise<{ id: string; capturedAt: string }[]> {
  return (await store.listRecords<AppModel>(modelCollection(e), limit)).map((r) => ({ id: r.id, capturedAt: r.data.capturedAt }));
}

/** One kept model, or undefined. */
export function getModel(store: OrgStore, e: Environment, id: string): Promise<AppModel | undefined> {
  if (!SNAP_ID.test(id)) throw new HttpError(400, "That isn't a snapshot ID.");
  return store.getRecord<AppModel>(modelCollection(e), id);
}

/** A model as the page lists it: apps, and tables without their columns. Pure. */
export function modelView(m: AppModel) {
  return {
    capturedAt: m.capturedAt, usePeriod: m.usePeriod, errors: m.errors,
    apps: m.apps.filter((a) => a.chosen).map((a) => ({ uniqueName: a.uniqueName, name: a.name, tables: a.tables.length, users: a.users, views: a.views })),
    allApps: m.apps.map((a) => ({ uniqueName: a.uniqueName, name: a.name, managed: a.managed })),
    tables: m.tables.map((t) => ({ logicalName: t.logicalName, displayName: t.displayName, custom: t.custom, records: t.records, apps: t.apps, solutions: t.solutions, columns: t.columns.length })),
    relationships: m.relationships.filter((r) => r.withinList).length,
    solutions: m.solutions
  };
}

/** The models for a report: the latest one up to `to`, and the last one before `from` (or the oldest in the period), with the changes between. */
export async function reportModels(store: OrgStore, e: Environment, from: string, to: string): Promise<{ latest?: AppModel; changes: ConfigChange[] }> {
  const kept = (await keptModels(store, e)).filter((m) => m.capturedAt <= to);
  const latest = kept[0] ? await getModel(store, e, kept[0].id) : undefined;
  if (!latest) return { changes: [] };
  const before = kept.find((m) => m.capturedAt <= from) ?? kept.at(-1);
  const earlier = before && before.id !== kept[0]!.id ? await getModel(store, e, before.id) : undefined;
  return { latest, changes: earlier ? appModelChanges(earlier, latest) : [] };
}

async function dataverse(c: RouteCall, id: unknown): Promise<Environment> {
  const e = await c.environment(typeof id === "string" ? id : null);
  if (e.kind !== "dataverse") throw new HttpError(400, `${e.name} isn't a Dataverse environment.`);
  return e;
}

/** Support view's data model routes. */
export const modelHandlers: Record<string, RouteHandler> = {
  /** A kept model (the newest unless `id`), with the changes against the one before it or `against`. */
  "GET /api/supportview/model": async (c) => {
    const e = await dataverse(c, c.query.get("env"));
    const kept = await keptModels(c.store, e);
    const scope = await modelScope(c.store, e);
    const base = { snapshots: kept, scope: scope ?? null, canEdit: can(c.ctx, c.access, "client.manage") };
    if (!kept.length) return { ...base, model: null, changes: [], against: null };
    const id = c.query.get("id") ?? kept[0]!.id;
    const m = await getModel(c.store, e, id);
    if (!m) throw new HttpError(404, "There's no data model kept with that snapshot.");
    const againstId = c.query.get("against") ?? kept[kept.findIndex((k) => k.id === id) + 1]?.id;
    const before = againstId ? await getModel(c.store, e, againstId) : undefined;
    if (againstId && !before) throw new HttpError(404, "There's no data model kept with the snapshot to compare with.");
    return { ...base, id, model: modelView(m), changes: before ? appModelChanges(before, m) : [], against: before ? { id: againstId, capturedAt: before.capturedAt } : null };
  },
  /** A kept model as Data Model Explorer JSON, Excel or Mermaid. */
  "GET /api/supportview/model/download": async (c) => {
    const e = await dataverse(c, c.query.get("env"));
    const id = c.query.get("id") ?? "";
    const m = await getModel(c.store, e, id);
    if (!m) throw new HttpError(404, "There's no data model kept with that snapshot.");
    const name = `data-model-${e.id.replace(/[^A-Za-z0-9_-]+/g, "-")}-${m.capturedAt.slice(0, 10)}`;
    const format = c.query.get("format") ?? "explorer";
    if (format === "explorer") return { file: Buffer.from(JSON.stringify(explorerJson(m), null, 2)), type: "application/json; charset=utf-8", name: `${name}.json` };
    if (format === "xlsx") return { file: modelWorkbook(m), type: XLSX, name: `${name}.xlsx` };
    if (format === "mermaid") return { file: modelMermaid(m), type: "text/plain; charset=utf-8", name: `${name}.mmd` };
    throw new HttpError(400, "The format must be explorer, xlsx or mermaid.");
  },
  /** Saves the apps to model with each snapshot: unique names, or null for every app. A console setting. */
  "PUT /api/supportview/model-scope": async (c) => {
    const e = await dataverse(c, c.query.get("env"));
    const b = (c.body ?? {}) as { apps?: unknown };
    let apps: string[] | undefined;
    if (b.apps === null || b.apps === undefined) apps = undefined;
    else if (Array.isArray(b.apps) && b.apps.length <= 200 && b.apps.every((x) => typeof x === "string" && /^[A-Za-z0-9_]{1,100}$/.test(x))) apps = [...new Set(b.apps as string[])];
    else throw new HttpError(400, "Apps must be a list of app unique names, or null for every app.");
    await c.store.putRecord(scopeCollection(e), e.id, apps ? { apps } : {});
    await writeAudit(c.store, c.ctx, { what: "supportview.modelscope", clientId: c.ctx.clientId, environment: e.id, result: "ok", detail: { apps: apps ?? "every app" } });
    return { apps: apps ?? null };
  }
};
