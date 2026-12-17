/**
 * Guarded Dataverse changes started from Health: environment-wide auditing, table and column
 * auditing, and removing unmanaged layers. Every write goes through the change route and the
 * connector's ticketed writer, with an audit entry per item and a runner for approved requests.
 */
import { DATAVERSE, dataverseBase, dataverseReader } from "../../../connectors/dataverse/index.js";
import type { ChangeKind, Writer } from "../../../platform/changes/changes.js";
import type { ChangeRunner } from "../../../platform/changes/runners.js";
import { assertGuid } from "../../../platform/connect/contract.js";
import type { ConnectorHub } from "../../../platform/connect/hub.js";
import type { Environment } from "../../../platform/directory/directory.js";
import { HttpError } from "../../../platform/http/server.js";

const LOGICAL = /^[a-z0-9_]{1,128}$/;
const TYPE_NAME = /^\w{1,100}$/;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Environment-wide auditing switches to update. */
export interface SystemAuditChange {
  auditEnabled?: boolean;
  userAccessAudit?: boolean;
}

/** One table or column auditing switch to update. */
export interface TableAuditChange {
  table: string;
  column?: string;
  on: boolean;
}

/** One unmanaged layer to remove from a component. */
export interface LayerRemoveItem {
  id: string;
  typeName: string;
  name: string;
}

/** Change kind for environment-wide auditing (whole-environment setting: always needs approval). */
export const SYSTEM_AUDIT_CHANGE: ChangeKind<SystemAuditChange> = {
  id: "health.audit.system",
  name: "Change environment auditing",
  risk: "medium",
  permission: "health.change",
  alwaysReason: true,
  alwaysApproval: true,
  describe: (item) => {
    const parts: string[] = [];
    if (item.auditEnabled !== undefined) parts.push(`Environment auditing ${item.auditEnabled ? "On" : "Off"}`);
    if (item.userAccessAudit !== undefined) parts.push(`Sign-in auditing ${item.userAccessAudit ? "On" : "Off"}`);
    return parts.join(", ") || "System auditing";
  }
};

/** Change kind for turning auditing on or off for tables and columns. */
export const TABLE_AUDIT_CHANGE: ChangeKind<TableAuditChange> = {
  id: "health.audit.targets",
  name: "Change table and column auditing",
  risk: "medium",
  permission: "health.change",
  alwaysReason: true,
  describe: (item) => `${item.column ? (String(item.table) + "." + item.column) : item.table} → ${item.on ? "On" : "Off"}`
};

/** Change kind for removing unmanaged layers (RemoveActiveCustomizations). */
export const LAYER_REMOVE_CHANGE: ChangeKind<LayerRemoveItem> = {
  id: "health.layers.remove",
  name: "Remove unmanaged layers",
  risk: "medium",
  permission: "health.change",
  alwaysReason: true,
  describe: (item) => `${item.name} (${item.typeName}, ${item.id})`
};

/** Validates a system auditing change payload. */
export function parseSystemAudit(input: unknown): SystemAuditChange {
  const b = (input ?? {}) as Record<string, unknown>;
  const out: SystemAuditChange = {};
  if (b.auditEnabled !== undefined) {
    if (typeof b.auditEnabled !== "boolean") throw new HttpError(400, "Environment auditing must be true or false.");
    out.auditEnabled = b.auditEnabled;
  }
  if (b.userAccessAudit !== undefined) {
    if (typeof b.userAccessAudit !== "boolean") throw new HttpError(400, "Sign-in auditing must be true or false.");
    out.userAccessAudit = b.userAccessAudit;
  }
  if (out.auditEnabled === undefined && out.userAccessAudit === undefined)
    throw new HttpError(400, "Choose at least one auditing setting to change.");
  return out;
}

/** Validates one or more table/column auditing changes. */
export function parseAuditTargets(input: unknown): TableAuditChange[] {
  if (!Array.isArray(input) || !input.length) throw new HttpError(400, "Choose at least one table or column to change.");
  return input.map((raw) => {
    const o = (raw ?? {}) as Record<string, unknown>;
    if (typeof o.table !== "string" || !LOGICAL.test(o.table)) throw new HttpError(400, "Choose a valid table logical name.");
    if (o.column !== undefined && (typeof o.column !== "string" || !LOGICAL.test(o.column)))
      throw new HttpError(400, "Choose a valid column logical name.");
    if (typeof o.on !== "boolean") throw new HttpError(400, "Auditing state must be true or false.");
    return { table: o.table, ...(o.column ? { column: o.column } : {}), on: o.on };
  });
}

/** Validates one or more unmanaged layer removal targets. */
export function parseLayerRemovals(input: unknown): LayerRemoveItem[] {
  if (!Array.isArray(input) || !input.length) throw new HttpError(400, "Choose at least one unmanaged layer to remove.");
  return input.map((raw) => {
    const o = (raw ?? {}) as Record<string, unknown>;
    if (typeof o.id !== "string" || !GUID.test(o.id)) throw new HttpError(400, "Each layer needs a valid component ID.");
    if (typeof o.typeName !== "string" || !TYPE_NAME.test(o.typeName)) throw new HttpError(400, "Each layer needs a valid component type.");
    const name = typeof o.name === "string" && o.name.trim() ? o.name.trim().slice(0, 200) : o.id;
    return { id: o.id, typeName: o.typeName, name };
  });
}

/** Strips OData bookkeeping while keeping @odata.type for Dataverse metadata PUTs. */
function metadataForPut(def: Record<string, unknown>, on: boolean): Record<string, unknown> {
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(def)) if (!k.startsWith("@odata.") || k === "@odata.type") copy[k] = v;
  copy.IsAuditEnabled = { ...((def.IsAuditEnabled as Record<string, unknown> | undefined) ?? {}), Value: on };
  return copy;
}

/** Creates the ticketed writer for environment-wide auditing changes. */
export function systemAuditWriter(hub: ConnectorHub, env: Environment): Writer<SystemAuditChange> {
  return async (item, _signal, ticket) => {
    const dv = dataverseReader(env.address, hub.use(DATAVERSE));
    const orgs = await dv.get<{ value: Record<string, unknown>[] }>("organizations?$select=organizationid,isauditenabled,isuseraccessauditenabled");
    const org = orgs.value[0];
    if (!org?.organizationid) throw new HttpError(502, "Could not read the organization record.");
    const orgId = assertGuid(String(org.organizationid));
    const body: Record<string, unknown> = {};
    const before: Record<string, unknown> = {};
    const after: Record<string, unknown> = {};
    if (item.auditEnabled !== undefined) {
      body.isauditenabled = item.auditEnabled;
      before.auditEnabled = org.isauditenabled === true;
      after.auditEnabled = item.auditEnabled;
    }
    if (item.userAccessAudit !== undefined) {
      body.isuseraccessauditenabled = item.userAccessAudit;
      before.userAccessAudit = org.isuseraccessauditenabled === true;
      after.userAccessAudit = item.userAccessAudit;
    }
    await hub.writer(ticket, DATAVERSE, dataverseBase(env.address)).send("PATCH", `organizations(${orgId})`, body);
    return { before, after };
  };
}

/** Creates the ticketed writer for table and column auditing changes (updates metadata and publishes the table). */
export function tableAuditWriter(hub: ConnectorHub, env: Environment): Writer<TableAuditChange> {
  return async (item, _signal, ticket) => {
    const dv = dataverseReader(env.address, hub.use(DATAVERSE));
    const path = item.column
      ? `EntityDefinitions(LogicalName='${item.table}')/Attributes(LogicalName='${item.column}')`
      : `EntityDefinitions(LogicalName='${item.table}')`;
    const def = await dv.get<Record<string, unknown>>(path);
    const prev = ((def.IsAuditEnabled as { Value?: boolean } | undefined)?.Value) === true;
    const w = hub.writer(ticket, DATAVERSE, dataverseBase(env.address));
    await w.send("PUT", path, metadataForPut(def, item.on), { "MSCRM.MergeLabels": "true" });
    await w.send("POST", "PublishXml", { ParameterXml: `<importexportxml><entities><entity>${item.table}</entity></entities></importexportxml>` });
    return { before: { auditEnabled: prev }, after: { auditEnabled: item.on } };
  };
}

/** Creates the ticketed writer for removing an unmanaged layer via RemoveActiveCustomizations. */
export function layerRemoveWriter(hub: ConnectorHub, env: Environment): Writer<LayerRemoveItem> {
  return async (item, _signal, ticket) => {
    await hub.writer(ticket, DATAVERSE, dataverseBase(env.address)).send("POST", "RemoveActiveCustomizations", {
      SolutionComponentName: item.typeName,
      ComponentId: assertGuid(item.id)
    });
    return { before: { unmanagedLayer: true, typeName: item.typeName }, after: { unmanagedLayer: false } };
  };
}

/** One failed checklist item to fix automatically through the change route. */
export interface ChecklistFixItem {
  checklistId: string;
  itemId: string;
  title: string;
  fix: string;
  spec:
    | { type: "setting"; field: string; equals: unknown }
    | { type: "tableaudit"; table: string; on: boolean }
    | { type: "flow" | "workflow" | "step"; name: string; on: boolean };
}

/** Change kind for applying automatic checklist fixes (always requires approval because items can change organisation settings). */
export const CHECKLIST_FIX_CHANGE: ChangeKind<ChecklistFixItem> = {
  id: "health.checklist.fix",
  name: "Apply build checklist fix",
  risk: "medium",
  permission: "health.change",
  alwaysReason: true,
  alwaysApproval: true,
  describe: (item) => `${item.title} (${item.fix})`
};

/** Validates stored or requested checklist fix items. */
export function parseChecklistFixes(input: unknown): ChecklistFixItem[] {
  if (!Array.isArray(input) || !input.length) throw new HttpError(400, "Choose at least one checklist fix to apply.");
  return input.map((raw) => {
    const o = (raw ?? {}) as Record<string, unknown>;
    if (typeof o.checklistId !== "string" || !o.checklistId.trim()) throw new HttpError(400, "Missing checklist id.");
    if (typeof o.itemId !== "string" || !o.itemId.trim()) throw new HttpError(400, "Missing checklist item id.");
    const title = typeof o.title === "string" && o.title.trim() ? o.title.trim().slice(0, 200) : o.itemId;
    const fix = typeof o.fix === "string" && o.fix.trim() ? o.fix.trim().slice(0, 200) : "Apply fix";
    const s = (o.spec ?? {}) as Record<string, unknown>;
    if (s.type === "setting") {
      if (typeof s.field !== "string" || !LOGICAL.test(s.field) || s.equals === undefined)
        throw new HttpError(400, "Invalid organisation setting fix.");
      return { checklistId: o.checklistId, itemId: o.itemId, title, fix, spec: { type: "setting", field: s.field, equals: s.equals } };
    }
    if (s.type === "tableaudit") {
      if (typeof s.table !== "string" || !LOGICAL.test(s.table) || typeof s.on !== "boolean")
        throw new HttpError(400, "Invalid table auditing fix.");
      return { checklistId: o.checklistId, itemId: o.itemId, title, fix, spec: { type: "tableaudit", table: s.table, on: s.on } };
    }
    if (s.type === "flow" || s.type === "workflow" || s.type === "step") {
      if (typeof s.name !== "string" || !s.name.trim() || typeof s.on !== "boolean")
        throw new HttpError(400, "Invalid component state fix.");
      return { checklistId: o.checklistId, itemId: o.itemId, title, fix, spec: { type: s.type, name: s.name.trim(), on: s.on } };
    }
    throw new HttpError(400, "That checklist item cannot be fixed automatically.");
  });
}

/** Creates the ticketed writer for approved automatic checklist fixes. */
export function checklistFixWriter(hub: ConnectorHub, env: Environment): Writer<ChecklistFixItem> {
  const auditWrite = tableAuditWriter(hub, env);
  return async (item, signal, ticket) => {
    const dv = dataverseReader(env.address, hub.use(DATAVERSE));
    const w = hub.writer(ticket, DATAVERSE, dataverseBase(env.address));
    const { spec } = item;
    if (spec.type === "setting") {
      const orgs = await dv.get<{ value: Record<string, unknown>[] }>(`organizations?$select=organizationid,${spec.field}`);
      const org = orgs.value[0];
      if (!org?.organizationid) throw new HttpError(502, "Could not read the organization record.");
      const orgId = assertGuid(String(org.organizationid));
      await w.send("PATCH", `organizations(${orgId})`, { [spec.field]: spec.equals });
      return { before: { [spec.field]: org[spec.field] }, after: { [spec.field]: spec.equals } };
    }
    if (spec.type === "tableaudit") {
      return auditWrite({ table: spec.table, on: spec.on }, signal, ticket);
    }
    const safeName = `'${spec.name.replace(/'/g, "''")}'`;
    if (spec.type === "step") {
      const r = await dv.get<{ value: { sdkmessageprocessingstepid: string; statecode: number }[] }>(`sdkmessageprocessingsteps?$select=sdkmessageprocessingstepid,statecode&$filter=name eq ${safeName}`);
      const row = r.value[0];
      if (!row) throw new HttpError(404, `Plug-in step "${spec.name}" was not found.`);
      await w.send("PATCH", `sdkmessageprocessingsteps(${assertGuid(row.sdkmessageprocessingstepid)})`, spec.on ? { statecode: 0, statuscode: 1 } : { statecode: 1, statuscode: 2 });
      return { before: { on: row.statecode === 0 }, after: { on: spec.on } };
    }
    const r = await dv.get<{ value: { workflowid: string; statecode: number }[] }>(
      `workflows?$select=workflowid,statecode&$filter=name eq ${safeName} and type eq 1${spec.type === "flow" ? " and category eq 5" : ""}`
    );
    const row = r.value[0];
    if (!row) throw new HttpError(404, `"${spec.name}" was not found.`);
    await w.send("PATCH", `workflows(${assertGuid(row.workflowid)})`, spec.on ? { statecode: 1, statuscode: 2 } : { statecode: 0, statuscode: 1 });
    return { before: { on: row.statecode === 1 }, after: { on: spec.on } };
  };
}

/** Replays approved health changes once, using the stored items. */
export const HEALTH_RUNNER: ChangeRunner = async (call, kindId, rawItems) => {
  const hub = await call.systems();
  if (kindId === SYSTEM_AUDIT_CHANGE.id) {
    const items = rawItems.map(parseSystemAudit);
    return {
      kind: SYSTEM_AUDIT_CHANGE as ChangeKind<unknown>,
      items: items as unknown[],
      writer: systemAuditWriter(hub, call.environment) as Writer<unknown>
    };
  }
  if (kindId === TABLE_AUDIT_CHANGE.id) {
    const items = parseAuditTargets(rawItems);
    return {
      kind: TABLE_AUDIT_CHANGE as ChangeKind<unknown>,
      items: items as unknown[],
      writer: tableAuditWriter(hub, call.environment) as Writer<unknown>
    };
  }
  if (kindId === LAYER_REMOVE_CHANGE.id) {
    const items = parseLayerRemovals(rawItems);
    return {
      kind: LAYER_REMOVE_CHANGE as ChangeKind<unknown>,
      items: items as unknown[],
      writer: layerRemoveWriter(hub, call.environment) as Writer<unknown>
    };
  }
  if (kindId === CHECKLIST_FIX_CHANGE.id) {
    const items = parseChecklistFixes(rawItems);
    return {
      kind: CHECKLIST_FIX_CHANGE as ChangeKind<unknown>,
      items: items as unknown[],
      writer: checklistFixWriter(hub, call.environment) as Writer<unknown>
    };
  }
  throw new HttpError(400, `Unknown health change kind "${kindId}".`);
};
