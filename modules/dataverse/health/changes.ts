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
const TYPE_NAME = /^[A-Za-z0-9_]{1,100}$/;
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
  describe: (item) => `${item.column ? `${item.table}.${item.column}` : item.table} → ${item.on ? "On" : "Off"}`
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
  throw new HttpError(400, `Unknown health change kind "${kindId}".`);
};
