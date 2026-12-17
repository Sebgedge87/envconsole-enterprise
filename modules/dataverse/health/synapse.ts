/**
 * Azure Synapse Link for Dataverse and Fabric data export status (gap H).
 * Read-only: uses GET requests to Dataverse Synapse Link status tables, and
 * publishes failure and stale-sync alerts to the shared client alerts store.
 */
import type { Reader } from "../../../platform/connect/contract.js";
import type { OrgStore } from "../../../platform/storage/store.js";
import { result, source, unavailable } from "./source.js";

/** Stale threshold: active synced tables with no sync for more than 24 hours. */
const STALE_MS = 24 * 60 * 60 * 1000;

const PROFILE_STATES: Record<number, string> = {
  0: "Inactive",
  1: "Active",
  2: "Error",
  3: "Deleted",
  4: "Aborting",
  5: "Aborted",
  6: "Suspended",
  7: "Suspending",
  8: "Deactivated"
};

const PROFILE_TYPES: Record<number, string> = {
  0: "Synapse Link",
  1: "Event Analytics"
};

const DEST_SYNC_STATES: Record<number, string> = {
  0: "None",
  1: "Not completed",
  2: "Completed"
};

const ENTITY_SYNC_STATES: Record<number, string> = {
  0: "None",
  1: "Not started",
  2: "In progress",
  4: "Completed",
  8: "Completed with failures",
  16: "Requested initial data",
  32: "Paused",
  64: "Post-processing"
};

const METADATA_STATES: Record<number, string> = {
  0: "None",
  1: "Not created",
  2: "Creating metadata",
  4: "Creating relationships",
  8: "Created",
  16: "Failure"
};

const TABLE_CREATION_STATES: Record<number, string> = {
  0: "Not started",
  1: "In progress",
  2: "Completed",
  3: "Failed"
};

const EXTERNAL_TABLE_STATES: Record<number, string> = {
  0: "Not created",
  1: "Created",
  2: "Failed",
  3: "Deleted",
  4: "In progress"
};

export type SynapseHealth = "healthy" | "warning" | "failed" | "inactive";

export interface SynapseProfileRow {
  id: string;
  name: string;
  uniqueName: string;
  type: string;
  state: string;
  destinationSync: string;
  active: boolean;
  health: SynapseHealth;
  updatedAt: string | null;
}

export interface SynapseTableRow {
  id: string;
  table: string;
  profile: string;
  source: "synapse" | "external";
  syncState: string;
  metadataState: string;
  lastSyncedAt: string | null;
  crmRecords: number | null;
  lakeRecords: number | null;
  health: SynapseHealth;
  issue: string;
}

export interface SynapseSummary {
  profiles: number;
  activeProfiles: number;
  failedProfiles: number;
  suspendedProfiles: number;
  tables: number;
  failedTables: number;
  staleTables: number;
  pausedTables: number;
  lastSyncAt: string | null;
}

export interface SynapseSnapshot {
  environment: string;
  checkedAt: string;
  profiles: SynapseProfileRow[];
  tables: SynapseTableRow[];
  summary: SynapseSummary;
  sources: { profiles: boolean; entityStates: boolean; externalTables: boolean };
  notes: string[];
}

export interface SynapseExternalAlert {
  id: string;
  env: string;
  severity: "critical" | "warning";
  category: string;
  title: string;
  detail: string;
  at: string;
}

interface RawProfile {
  synapselinkprofileid?: string;
  name?: string;
  uniquename?: string;
  profilestate?: number;
  profiletype?: number;
  destinationsyncstate?: number;
  activationtime?: string;
  profileupdatedtime?: string;
  modifiedon?: string;
  statecode?: number;
}

interface RawEntityState {
  synapselinkprofileentitystateid?: string;
  entityname?: string;
  name?: string;
  _profile_value?: string;
  syncstate?: number;
  initialsyncstate?: number;
  metadatastate?: number;
  synapsetablecreationstate?: number;
  lastsynceddatatime?: string;
  lastsyncedmetadatatime?: string;
  crmrecordcount?: number;
  lakerecordcount?: number;
  statecode?: number;
}

interface RawExternalTable {
  synapselinkexternaltablestateid?: string;
  entityname?: string;
  name?: string;
  synapseworkspacename?: string;
  synapsedatabasename?: string;
  tablestate?: number;
  lastsyncstate?: number;
  lakehouseshortcutstate?: number;
  lastsynchronizedon?: string;
  recordcount?: number;
  sourcerecordcount?: number;
  statecode?: number;
}

const isStale = (iso: string | null, nowMs: number): boolean => {
  if (!iso) return false;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) && nowMs - parsed > STALE_MS;
};

const latestIso = (values: (string | null)[]): string | null => {
  let best: string | null = null;
  let bestMs = -Infinity;
  for (const v of values) {
    if (!v) continue;
    const ms = Date.parse(v);
    if (Number.isFinite(ms) && ms > bestMs) {
      bestMs = ms;
      best = v;
    }
  }
  return best;
};

const profileHealth = (state?: number, statecode?: number): SynapseHealth => {
  if (state === 2 || state === 4 || state === 5) return "failed";
  if (state === 6 || state === 7) return "warning";
  if (statecode === 1 || state === 0 || state === 3 || state === 8) return "inactive";
  return "healthy";
};

/** Read one Dataverse table's rows; null when the table cannot be read. */
async function readRows<T>(reader: Reader, path: string): Promise<T[] | null> {
  try {
    const res = await reader.get<{ value?: T[] }>(path);
    return res.value ?? [];
  } catch {
    return null;
  }
}

/** A health verdict built from a list of failure and warning checks. */
function verdict(inactive: boolean, failures: [boolean, string][], warnings: [boolean, string][]): { health: SynapseHealth; issue: string } {
  if (inactive) return { health: "inactive", issue: "" };
  const failed = failures.filter(([hit]) => hit).map(([, text]) => text);
  if (failed.length) return { health: "failed", issue: failed.join("; ") };
  const warned = warnings.filter(([hit]) => hit).map(([, text]) => text);
  return { health: warned.length ? "warning" : "healthy", issue: warned.join("; ") };
}

/** Turn a raw Synapse Link profile into a display row. */
function profileRow(p: RawProfile, i: number): SynapseProfileRow {
  const id = p.synapselinkprofileid ?? "profile-" + (i + 1);
  const health = profileHealth(p.profilestate, p.statecode);
  return {
    id,
    name: p.name ?? p.uniquename ?? id,
    uniqueName: p.uniquename ?? "",
    type: PROFILE_TYPES[p.profiletype ?? -1] ?? "Synapse Link",
    state: PROFILE_STATES[p.profilestate ?? -1] ?? (p.statecode === 1 ? "Inactive" : "Active"),
    destinationSync: DEST_SYNC_STATES[p.destinationsyncstate ?? -1] ?? "Unknown",
    active: health !== "inactive",
    health,
    updatedAt: p.profileupdatedtime ?? p.modifiedon ?? p.activationtime ?? null
  };
}

const countOrNull = (n: unknown): number | null => typeof n === "number" ? n : null;

/** Turn a raw Synapse Link table state into a display row with its health. */
function entityRow(e: RawEntityState, i: number, profileNames: Map<string, string>, nowMs: number): SynapseTableRow {
  const metaLabel = METADATA_STATES[e.metadatastate ?? -1] ?? "Unknown";
  const createLabel = TABLE_CREATION_STATES[e.synapsetablecreationstate ?? -1];
  const lastSyncedAt = e.lastsynceddatatime ?? e.lastsyncedmetadatatime ?? null;
  const inProgress = e.syncstate === 2 || e.syncstate === 16 || e.syncstate === 64 || e.syncstate === 1;
  const v = verdict(e.statecode === 1, [
    [e.syncstate === 8 || e.initialsyncstate === 8, "Sync completed with failures"],
    [e.metadatastate === 16, "Metadata creation failed"],
    [e.synapsetablecreationstate === 3, "Synapse table creation failed"],
  ], [
    [e.syncstate === 32 || e.initialsyncstate === 32, "Sync paused"],
    [!inProgress && isStale(lastSyncedAt, nowMs), "No synchronisation in over 24 hours"],
  ]);
  return {
    id: e.synapselinkprofileentitystateid ?? "entity-" + (i + 1),
    table: e.entityname ?? e.name ?? "table-" + (i + 1),
    profile: profileNames.get((e._profile_value ?? "").toLowerCase()) ?? (e._profile_value || "Synapse Link"),
    source: "synapse",
    syncState: ENTITY_SYNC_STATES[e.syncstate ?? -1] ?? "Unknown",
    metadataState: createLabel && e.synapsetablecreationstate === 3 ? metaLabel + " · Table: " + createLabel : metaLabel,
    lastSyncedAt,
    crmRecords: countOrNull(e.crmrecordcount),
    lakeRecords: countOrNull(e.lakerecordcount),
    ...v
  };
}

/** Turn a raw external table state (Synapse workspace or Fabric shortcut) into a display row with its health. */
function externalRow(x: RawExternalTable, i: number, nowMs: number): SynapseTableRow {
  const lastSyncedAt = x.lastsynchronizedon ?? null;
  const v = verdict(x.statecode === 1 || x.tablestate === 3, [
    [x.tablestate === 2, "External table creation failed"],
    [x.lastsyncstate === 2, "External table synchronisation failed"],
    [x.lakehouseshortcutstate === 2, "Lakehouse shortcut creation failed"],
  ], [
    [x.lastsyncstate !== 4 && x.lastsyncstate !== 0 && isStale(lastSyncedAt, nowMs), "No synchronisation in over 24 hours"],
  ]);
  return {
    id: x.synapselinkexternaltablestateid ?? "ext-" + (i + 1),
    table: x.entityname ?? x.name ?? "external-" + (i + 1),
    profile: [x.synapseworkspacename, x.synapsedatabasename].filter(Boolean).join(" / ") || "External table",
    source: "external",
    syncState: EXTERNAL_TABLE_STATES[x.lastsyncstate ?? -1] ?? "Unknown",
    metadataState: EXTERNAL_TABLE_STATES[x.tablestate ?? -1] ?? "Unknown",
    lastSyncedAt,
    crmRecords: countOrNull(x.sourcerecordcount),
    lakeRecords: countOrNull(x.recordcount),
    ...v
  };
}

/** Read Azure Synapse Link and Fabric data export profiles and table sync states (GET only). */
export async function readSynapseSnapshot(
  reader: Reader,
  environment = "Environment",
  now: Date = new Date()
): Promise<SynapseSnapshot> {
  const nowMs = now.getTime();
  const notes: string[] = [];
  const rawProfiles = await readRows<RawProfile>(reader,
    "synapselinkprofiles?$select=synapselinkprofileid,name,uniquename,profilestate,profiletype,destinationsyncstate,activationtime,profileupdatedtime,modifiedon,statecode&$top=100");
  if (!rawProfiles) notes.push("Synapse Link profiles table (synapselinkprofiles) could not be read in this environment.");
  const rawEntities = await readRows<RawEntityState>(reader,
    "synapselinkprofileentitystates?$select=synapselinkprofileentitystateid,entityname,name,_profile_value,syncstate,initialsyncstate,metadatastate,synapsetablecreationstate,lastsynceddatatime,lastsyncedmetadatatime,crmrecordcount,lakerecordcount,statecode&$top=500");
  if (!rawEntities && rawProfiles) notes.push("Synapse Link table state rows (synapselinkprofileentitystates) could not be read.");
  // External table states are optional (only populated for Synapse workspace / Fabric shortcuts).
  const rawExternal = await readRows<RawExternalTable>(reader,
    "synapselinkexternaltablestates?$select=synapselinkexternaltablestateid,entityname,name,synapseworkspacename,synapsedatabasename,tablestate,lastsyncstate,lakehouseshortcutstate,lastsynchronizedon,recordcount,sourcerecordcount,statecode&$top=500");

  const profiles = (rawProfiles ?? []).map(profileRow);
  const profileNames = new Map(profiles.map(p => [p.id.toLowerCase(), p.name]));
  const tables: SynapseTableRow[] = [
    ...(rawEntities ?? []).map((e, i) => entityRow(e, i, profileNames, nowMs)),
    ...(rawExternal ?? []).map((x, i) => externalRow(x, i, nowMs)),
  ];

  return {
    environment,
    checkedAt: now.toISOString(),
    profiles,
    tables,
    summary: {
      profiles: profiles.length,
      activeProfiles: profiles.filter((p) => p.active).length,
      failedProfiles: profiles.filter((p) => p.health === "failed").length,
      suspendedProfiles: profiles.filter((p) => p.health === "warning").length,
      tables: tables.length,
      failedTables: tables.filter((t) => t.health === "failed").length,
      staleTables: tables.filter((t) => t.issue.includes("24 hours")).length,
      pausedTables: tables.filter((t) => t.issue.includes("paused")).length,
      lastSyncAt: latestIso(tables.map((t) => t.lastSyncedAt))
    },
    sources: { profiles: rawProfiles !== null, entityStates: rawEntities !== null, externalTables: rawExternal !== null },
    notes
  };
}

/** Build shared Alerts centre entries for failed, paused or stale Synapse Link profiles and tables. */
export function synapseAlerts(envId: string, envName: string, snap: SynapseSnapshot): SynapseExternalAlert[] {
  const out: SynapseExternalAlert[] = [];
  for (const p of snap.profiles) {
    if (p.health === "failed") {
      out.push({
        id: `synapse:profile:${envId}:${p.id}`,
        env: envName,
        severity: "critical",
        category: "Dataverse · Synapse Link",
        title: `Synapse Link profile "${p.name}" is in ${p.state} state`,
        detail: `Profile type: ${p.type}. Destination sync: ${p.destinationSync}.`,
        at: snap.checkedAt
      });
    } else if (p.health === "warning") {
      out.push({
        id: `synapse:profile:${envId}:${p.id}`,
        env: envName,
        severity: "warning",
        category: "Dataverse · Synapse Link",
        title: `Synapse Link profile "${p.name}" is ${p.state.toLowerCase()}`,
        detail: `Profile type: ${p.type}. Resume or review the link in Power Apps.`,
        at: snap.checkedAt
      });
    }
  }
  for (const t of snap.tables) {
    if (t.health !== "failed" && t.health !== "warning") continue;
    out.push({
      id: `synapse:table:${envId}:${t.id}`,
      env: envName,
      severity: t.health === "failed" ? "critical" : "warning",
      category: "Dataverse · Synapse Link",
      title: `${t.table} (${t.profile}): ${t.issue || t.syncState}`,
      detail: t.lastSyncedAt ? `Last synchronised: ${t.lastSyncedAt.slice(0, 19).replace("T", " ")} UTC.` : "No successful synchronisation timestamp recorded.",
      at: snap.checkedAt
    });
  }
  return out.slice(0, 50);
}

/** Persist Synapse Link alerts into the client's shared external alerts store (no cross-module import). */
export async function publishSynapseAlerts(
  store: OrgStore | undefined,
  clientId: string | undefined,
  envId: string | undefined,
  envName: string,
  snap: SynapseSnapshot
): Promise<void> {
  if (!store || !clientId || !envId) return;
  if (!snap.sources.profiles && !snap.sources.entityStates && !snap.sources.externalTables) return;
  await store.putRecord(`client/${clientId}/alerts/external`, `synapse-link-${envId}`, synapseAlerts(envId, envName, snap));
}

const synapseCheck = source(["integrations.synapse-link-and-data-export"], "Synapse Link and data export", async (reader, _selected, context) => {
  const snap = await readSynapseSnapshot(reader, context.env?.name);
  if (!snap.sources.profiles && !snap.sources.entityStates && !snap.sources.externalTables) {
    return [unavailable("Synapse Link tables could not be read in this environment. Check read access to Synapse Link profile tables.")];
  }
  await publishSynapseAlerts(context.store, context.clientId, context.env?.id, snap.environment, snap);
  const { profiles, activeProfiles, failedProfiles, suspendedProfiles, tables, failedTables, staleTables, pausedTables, lastSyncAt } = snap.summary;
  if (profiles === 0 && tables === 0) {
    return [result("No Azure Synapse Link or Fabric data export profiles are configured in this environment.", "", false, false)];
  }
  const parts = [
    `${activeProfiles} active profile${activeProfiles === 1 ? "" : "s"} (${profiles} total) covering ${tables} table${tables === 1 ? "" : "s"}`,
    ...(failedProfiles ? [`${failedProfiles} failed profile${failedProfiles === 1 ? "" : "s"}`] : []),
    ...(failedTables ? [`${failedTables} failed table${failedTables === 1 ? "" : "s"}`] : []),
    ...(suspendedProfiles ? [`${suspendedProfiles} suspended profile${suspendedProfiles === 1 ? "" : "s"}`] : []),
    ...(pausedTables ? [`${pausedTables} paused table${pausedTables === 1 ? "" : "s"}`] : []),
    ...(staleTables ? [`${staleTables} stale over 24 hours`] : []),
    ...(lastSyncAt ? [`last sync ${lastSyncAt.slice(0, 16).replace("T", " ")} UTC`] : [])
  ];
  const red = failedProfiles > 0 || failedTables > 0;
  const amber = red || suspendedProfiles > 0 || pausedTables > 0 || staleTables > 0;
  return [result(
    parts.join(", ") + ".",
    "Inspect the Synapse Link tab to review failed or stale tables and check Azure Storage or Fabric workspace permissions.",
    amber,
    red
  )];
});

/** Health check sources for Azure Synapse Link and data export status (gap H). */
export const synapseSources = [synapseCheck];
