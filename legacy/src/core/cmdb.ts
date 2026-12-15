import type { DataverseClient } from "./dataverse.js";
import type { EnvConfig } from "./config.js";
import { newestFirstId, type Store } from "./store.js";
import { isMicrosoftPublisher, listSolutions } from "./solutions.js";
import { LOOKUP, listSolutionComponentsDetailed, type Component } from "./compare.js";
import { readCustomModel } from "./drift.js";
import { fetchRunData } from "./runs.js";
import { listProblemJobs } from "./jobs.js";
import { fv, mapLimit } from "./util.js";
import { tablesWorkbook, type CsvTable } from "./sheetexport.js";
import { zipStore } from "./docx.js";

/**
 * Configuration discovery (the discovery inventory of a configuration management database, CMDB).
 *
 * A discovery snapshot records what an environment holds: its solutions, which components belong to
 * which solution (membership, not dependency), each component's type and name, who last changed it
 * and when, the custom data model, and how often each component failed (flow runs, plug-in errors,
 * failed system jobs). Snapshots are kept by the console (never written to Dataverse), compared with
 * each other to report changes over a day, week or month, and checked against an approved list of
 * solutions and publishers, and against an approved snapshot (the expected configuration).
 * Discovery evidence is not an approved baseline until someone approves it.
 *
 * Reads only, in the environment discovered.
 */

/** One solution in the environment. */
export interface InvSolution {
  id: string;
  uniqueName: string;
  name: string;
  version: string;
  managed: boolean;
  /** Publisher unique name and display name. */
  publisher: string;
  publisherName: string;
  /** Shipped by Microsoft (always approved). */
  microsoft: boolean;
  installedOn?: string;
  modifiedOn?: string;
  modifiedBy?: string;
}

/** One component and the solutions it belongs to. */
export interface InvComponent {
  /** Type number and component ID: stable in one environment. */
  key: string;
  id: string;
  type: number;
  typeName: string;
  name: string;
  uniqueName?: string;
  /** The table it belongs to (columns, forms, views…). */
  table?: string;
  /** Unique names of the solutions it's in ("Active" for changes made directly in the environment). */
  solutions: string[];
  modifiedOn?: string;
  modifiedBy?: string;
}

/** Failures of one component in the period a snapshot covers. */
export interface Incident {
  /** The component's key, when it could be matched to one. */
  key?: string;
  kind: "flow" | "plugin" | "job";
  name: string;
  failures: number;
  lastError?: string;
  lastAt?: string;
}

/** What one discovery run found. */
export interface DiscoverySnapshot {
  id: string;
  capturedAt: string;
  env: { name: string; url: string; managed: boolean };
  /** Failures are counted from here to capturedAt. */
  since: string;
  solutions: InvSolution[];
  components: InvComponent[];
  dataModel?: { tables: { table: string; name: string }[]; columns: { table: string; column: string; type: string }[] };
  incidents: Incident[];
  /** Parts that couldn't be read (the rest of the snapshot is still kept). */
  errors: Record<string, string>;
}

/** The approved list for an environment: solutions and publishers allowed there, and the expected configuration. */
export interface ApprovedList {
  /** Solution unique names. */
  solutions: string[];
  /** Publisher unique names: any solution from these is approved (for example your own). */
  publishers: string[];
  /** The snapshot approved as the expected (default) configuration. */
  baselineId?: string;
  approvedAt?: string;
  approvedBy?: string;
}

/** One change between two snapshots. */
export interface ConfigChange {
  /** The snapshot in which the change was first seen. */
  observed: string;
  area: "Solution" | "Component" | "Data model";
  change: "Added" | "Removed" | "Changed";
  type: string;
  name: string;
  detail: string;
  solutions?: string;
  modifiedBy?: string;
  modifiedOn?: string;
}

/** Something that needs attention: not on the approved list, or different from the expected configuration. */
export interface Flag {
  severity: "Red" | "Amber";
  rule: string;
  type: string;
  name: string;
  detail: string;
  modifiedBy?: string;
  modifiedOn?: string;
}

/** A component's failures across the snapshots in a period. */
export interface IncidentPattern {
  name: string;
  kind: Incident["kind"];
  failures: number;
  /** In how many snapshots (days, for daily runs) it failed, of how many. */
  daysFailing: number;
  of: number;
  pattern: string;
  lastError?: string;
  lastAt?: string;
}

export type Period = "day" | "week" | "month" | "custom";
const PERIOD_MS: Record<Exclude<Period, "custom">, number> = { day: 86_400_000, week: 7 * 86_400_000, month: 30 * 86_400_000 };

// ------------------------------------------------------------------ discovery

/** Who last changed one batch of components of one type, from their table's modifiedby. */
async function whoAndWhenBatch(client: DataverseClient, l: (typeof LOOKUP)[number], part: InvComponent[]): Promise<void> {
  const filter = part.map((c) => `${l.id} eq ${c.id}`).join(" or ");
  const rows = await client
    .getAll<Record<string, unknown>>(`${l.set}?$select=${l.id},modifiedon,_modifiedby_value&$filter=${filter}`)
    .catch(() => [] as Record<string, unknown>[]);
  const at = new Map(rows.map((r) => [String(r[l.id]).toLowerCase(), r]));
  for (const c of part) {
    const r = at.get(c.id);
    if (!r) continue;
    c.modifiedOn = r.modifiedon ? String(r.modifiedon) : undefined;
    c.modifiedBy = fv(r, "_modifiedby_value");
  }
}

/** Who last changed each component (where its table records it), looked up in batches. Best effort. */
async function whoAndWhen(client: DataverseClient, comps: InvComponent[]): Promise<void> {
  const byType = new Map<number, InvComponent[]>();
  for (const c of comps) if (LOOKUP[c.type]) byType.set(c.type, [...(byType.get(c.type) ?? []), c]);
  for (const [type, list] of byType) {
    for (let i = 0; i < list.length; i += 40) await whoAndWhenBatch(client, LOOKUP[type]!, list.slice(i, i + 40));
  }
}

/** Failures per component since `since`: flow runs, plug-in errors and failed system jobs, matched to components where possible. */
async function readIncidents(client: DataverseClient, since: Date, comps: InvComponent[], errors: Record<string, string>): Promise<Incident[]> {
  const out = new Map<string, Incident>();
  const add = (k: string, i: Omit<Incident, "failures">, at?: string, err?: string) => {
    const x = out.get(k) ?? { ...i, failures: 0 };
    x.failures++;
    if (at && (!x.lastAt || at > x.lastAt)) { x.lastAt = at; x.lastError = err?.split("\n")[0]?.slice(0, 300); }
    out.set(k, x);
  };
  const pluginType = new Map(comps.filter((c) => c.type === 90).map((c) => [(c.uniqueName ?? c.name).toLowerCase(), c.key]));
  const workflowByName = new Map(comps.filter((c) => c.type === 29).map((c) => [c.name.toLowerCase(), c.key]));
  try {
    const data = await fetchRunData(client, since, { maxFlows: 5000, maxLogs: 3000 });
    for (const r of data.flows.runs.filter((x) => x.status === "failed")) {
      const key = r.flowId ? `29:${r.flowId}` : undefined;
      add(key ?? `flow:${r.flowName}`, { key, kind: "flow", name: r.flowName }, r.start, r.errorMessage ?? r.errorCode);
    }
    for (const l of data.plugins.logs.filter((x) => x.failed)) {
      const key = pluginType.get(l.typeName.toLowerCase());
      add(key ?? `plugin:${l.typeName}`, { key, kind: "plugin", name: l.typeName }, l.at, l.exception);
    }
    if (data.flows.error) errors.flowRuns = data.flows.error;
    if (data.plugins.error) errors.pluginLogs = data.plugins.error;
  } catch (e) {
    errors.runs = (e as Error).message.split("\n")[0]!;
  }
  try {
    for (const j of (await listProblemJobs(client, since)).filter((x) => x.problem === "failed")) {
      const key = j.stepId ? `92:${j.stepId}` : workflowByName.get(j.name.toLowerCase());
      add(key ?? `job:${j.name}`, { key, kind: "job", name: j.name || j.type }, j.created, j.message);
    }
  } catch (e) {
    errors.jobs = (e as Error).message.split("\n")[0]!;
  }
  return [...out.values()].sort((a, b) => b.failures - a.failures || a.name.localeCompare(b.name));
}

/**
 * Reads one environment's configuration as a discovery snapshot: solutions (with who changed them),
 * the components in every solution that isn't Microsoft's (and, in managed environments, the Active
 * solution: changes made directly), who last changed each component, the custom data model, and
 * failures per component since `days` ago. Reads only. A part that can't be read is noted in `errors`.
 */
export async function discover(client: DataverseClient, env: EnvConfig, o: { now?: Date; days?: number } = {}): Promise<DiscoverySnapshot> {
  const now = o.now ?? new Date();
  const since = new Date(now.getTime() - (o.days ?? 1) * 86_400_000);
  const errors: Record<string, string> = {};
  const sols = await listSolutions(client);
  const meta = await client
    .getAll<Record<string, unknown>>("solutions?$select=solutionid,modifiedon,_modifiedby_value&$filter=isvisible eq true")
    .catch(() => [] as Record<string, unknown>[]);
  const metaById = new Map(meta.map((r) => [String(r.solutionid).toLowerCase(), r]));
  const solutions: InvSolution[] = sols.map((s) => {
    const m = metaById.get(s.id.toLowerCase());
    return {
      id: s.id.toLowerCase(), uniqueName: s.uniqueName, name: s.friendlyName, version: s.version, managed: s.isManaged,
      publisher: s.publisher.uniqueName, publisherName: s.publisher.friendlyName, microsoft: isMicrosoftPublisher(s.publisher),
      installedOn: s.installedOn, modifiedOn: m?.modifiedon ? String(m.modifiedon) : undefined, modifiedBy: m ? fv(m, "_modifiedby_value") : undefined
    };
  });
  // Membership: every solution that isn't Microsoft's, and in managed environments the Active solution.
  const scope: { id: string; uniqueName: string }[] = solutions.filter((s) => !s.microsoft);
  if (env.managed) {
    const active = await client.get<{ value: { solutionid: string }[] }>("solutions?$select=solutionid&$filter=uniquename eq 'Active'").catch(() => ({ value: [] }));
    if (active.value[0]) scope.push({ id: active.value[0].solutionid.toLowerCase(), uniqueName: "Active" });
  }
  const byKey = new Map<string, InvComponent>();
  await mapLimit(scope, 4, async (s) => {
    let comps: Component[] = [];
    try {
      comps = (await listSolutionComponentsDetailed(client, s.id)).components;
    } catch (e) {
      errors[`solution ${s.uniqueName}`] = (e as Error).message.split("\n")[0]!;
    }
    for (const c of comps) {
      const key = `${c.type}:${c.objectId}`;
      const x = byKey.get(key) ?? { key, id: c.objectId, type: c.type, typeName: c.typeName, name: c.name, uniqueName: c.uniqueName, table: c.parent, solutions: [] };
      if (!x.solutions.includes(s.uniqueName)) x.solutions.push(s.uniqueName);
      byKey.set(key, x);
    }
  });
  const components = [...byKey.values()].sort((a, b) => a.typeName.localeCompare(b.typeName) || a.name.localeCompare(b.name));
  components.forEach((c) => c.solutions.sort((a, b) => a.localeCompare(b)));
  await whoAndWhen(client, components);
  let dataModel: DiscoverySnapshot["dataModel"];
  try {
    const m = await readCustomModel(client);
    dataModel = { tables: m.tables, columns: m.columns.map((c) => ({ table: c.table, column: c.column, type: c.type })) };
  } catch (e) {
    errors.dataModel = (e as Error).message.split("\n")[0]!;
  }
  const incidents = await readIncidents(client, since, components, errors);
  return {
    id: newestFirstId(now), capturedAt: now.toISOString(), env: { name: env.label || env.name, url: env.url, managed: env.managed },
    since: since.toISOString(), solutions, components, dataModel, incidents, errors
  };
}

// ------------------------------------------------------------------ keeping snapshots and the approved list

const snapCollection = (url: string) => `cmdb:${new URL(url).origin.toLowerCase()}`;
const approvedKey = (url: string) => `cmdb-approved:${new URL(url).origin.toLowerCase()}`;

/** Keeps a snapshot with the environment's others. */
export async function saveDiscovery(store: Store, s: DiscoverySnapshot): Promise<void> {
  await store.putRecord(snapCollection(s.env.url), s.id, s);
}

/** An environment's snapshots, newest first. */
export async function listDiscoveries(store: Store, url: string, limit = 400): Promise<DiscoverySnapshot[]> {
  return (await store.listRecords<DiscoverySnapshot>(snapCollection(url), limit)).map((r) => r.data);
}

/** One snapshot by ID. */
export async function getDiscovery(store: Store, url: string, id: string): Promise<DiscoverySnapshot | undefined> {
  return store.getRecord<DiscoverySnapshot>(snapCollection(url), id);
}

/** The environment's approved list (empty until set). */
export async function getApproved(store: Store, url: string): Promise<ApprovedList> {
  const raw = await store.getState(approvedKey(url));
  if (!raw) return { solutions: [], publishers: [] };
  try {
    return JSON.parse(raw) as ApprovedList;
  } catch {
    return { solutions: [], publishers: [] };
  }
}

/** Saves the approved list: names are trimmed, de-duplicated and checked. */
export async function setApproved(store: Store, url: string, list: ApprovedList, by?: string, now = new Date()): Promise<ApprovedList> {
  const clean = (xs: unknown) => [...new Set((Array.isArray(xs) ? xs : []).map((x) => String(x).trim()).filter((x) => /^[A-Za-z0-9_.-]{1,100}$/.test(x)))].sort((a, b) => a.localeCompare(b));
  const out: ApprovedList = { solutions: clean(list.solutions), publishers: clean(list.publishers), approvedAt: now.toISOString(), approvedBy: by };
  if (list.baselineId) {
    if (!(await getDiscovery(store, url, list.baselineId))) throw new Error("That snapshot wasn't found");
    out.baselineId = list.baselineId;
  }
  await store.putState(approvedKey(url), JSON.stringify(out));
  return out;
}

// ------------------------------------------------------------------ comparing

const compText = (c: InvComponent) => [c.table, c.solutions.join(", ")].filter(Boolean).join(" · ");

/** Solutions added, removed, upgraded or switched between managed and unmanaged. */
function solutionChanges(before: DiscoverySnapshot, after: DiscoverySnapshot, observed: string): ConfigChange[] {
  const out: ConfigChange[] = [];
  const sb = new Map(before.solutions.map((s) => [s.uniqueName, s]));
  const sa = new Set(after.solutions.map((s) => s.uniqueName));
  const kind = (managed: boolean) => (managed ? "managed" : "unmanaged");
  for (const s of after.solutions) {
    const b = sb.get(s.uniqueName);
    const base = { observed, area: "Solution" as const, type: s.managed ? "Managed solution" : "Unmanaged solution", name: s.uniqueName, solutions: s.publisherName, modifiedBy: s.modifiedBy, modifiedOn: s.modifiedOn };
    if (!b) out.push({ ...base, change: "Added", detail: `${s.name} ${s.version}, from ${s.publisherName}` });
    else if (b.version !== s.version || b.managed !== s.managed) out.push({ ...base, change: "Changed", detail: `${b.version} ${kind(b.managed)} → ${s.version} ${kind(s.managed)}` });
  }
  for (const s of before.solutions) if (!sa.has(s.uniqueName)) out.push({ observed, area: "Solution", change: "Removed", type: "Solution", name: s.uniqueName, detail: `${s.name} ${s.version}`, solutions: s.publisherName });
  return out;
}

/** How one component changed between snapshots, or "" if it didn't. */
function componentDiff(b: InvComponent, c: InvComponent): string {
  const what: string[] = [];
  const list = (x: InvComponent) => x.solutions.join(", ") || "none";
  if (b.solutions.join("|") !== c.solutions.join("|")) what.push(`solutions ${list(b)} → ${list(c)}`);
  if (c.modifiedOn && b.modifiedOn !== c.modifiedOn) what.push("edited");
  return what.join("; ");
}

/** Components added, removed, moved between solutions or edited. */
function componentChanges(before: DiscoverySnapshot, after: DiscoverySnapshot, observed: string): ConfigChange[] {
  const out: ConfigChange[] = [];
  const cb = new Map(before.components.map((c) => [c.key, c]));
  const ca = new Set(after.components.map((c) => c.key));
  for (const c of after.components) {
    const b = cb.get(c.key);
    const base = { observed, area: "Component" as const, type: c.typeName, name: c.name, solutions: c.solutions.join(", "), modifiedBy: c.modifiedBy, modifiedOn: c.modifiedOn };
    const detail = b ? componentDiff(b, c) : compText(c);
    if (detail) out.push({ ...base, change: b ? "Changed" : "Added", detail });
  }
  for (const c of before.components) if (!ca.has(c.key)) out.push({ observed, area: "Component", change: "Removed", type: c.typeName, name: c.name, detail: compText(c), solutions: c.solutions.join(", ") });
  return out;
}

/** Tables and columns added or removed, and columns whose type changed. */
function dataModelChanges(before: DiscoverySnapshot, after: DiscoverySnapshot, observed: string): ConfigChange[] {
  if (!before.dataModel || !after.dataModel) return [];
  const out: ConfigChange[] = [];
  const dm = (change: ConfigChange["change"], type: string, name: string, detail: string): ConfigChange => ({ observed, area: "Data model", change, type, name, detail });
  const tb = new Set(before.dataModel.tables.map((t) => t.table));
  const ta = new Set(after.dataModel.tables.map((t) => t.table));
  for (const t of after.dataModel.tables) if (!tb.has(t.table)) out.push(dm("Added", "Table", t.table, t.name));
  for (const t of before.dataModel.tables) if (!ta.has(t.table)) out.push(dm("Removed", "Table", t.table, t.name));
  const col = (x: { table: string; column: string }) => `${x.table}.${x.column}`;
  const kb = new Map(before.dataModel.columns.map((x) => [col(x), x]));
  const ka = new Map(after.dataModel.columns.map((x) => [col(x), x]));
  for (const [k, x] of ka) {
    const b = kb.get(k);
    if (!b) out.push(dm("Added", "Column", k, x.type));
    else if (b.type !== x.type) out.push(dm("Changed", "Column", k, `${b.type} → ${x.type}`));
  }
  for (const [k, x] of kb) if (!ka.has(k)) out.push(dm("Removed", "Column", k, x.type));
  return out;
}

/** What changed from one snapshot to the next. Pure. */
export function compareDiscoveries(before: DiscoverySnapshot, after: DiscoverySnapshot): ConfigChange[] {
  const observed = after.capturedAt;
  return [...solutionChanges(before, after, observed), ...componentChanges(before, after, observed), ...dataModelChanges(before, after, observed)];
}

/** Whether a solution is approved: Microsoft's always are; otherwise by name or publisher. */
export function isApproved(s: Pick<InvSolution, "uniqueName" | "publisher" | "microsoft">, a: ApprovedList): boolean {
  return s.microsoft || a.solutions.includes(s.uniqueName) || a.publishers.includes(s.publisher);
}

/**
 * What needs attention in a snapshot: solutions not on the approved list (something added that isn't
 * from an approved partner), changes made directly in a managed environment, and differences from the
 * expected configuration (the approved snapshot). Pure. Empty until an approved list is set.
 */
export function flagsFor(s: DiscoverySnapshot, a: ApprovedList, expected?: DiscoverySnapshot): Flag[] {
  if (!a.solutions.length && !a.publishers.length && !expected) return [];
  const out: Flag[] = s.solutions.filter((y) => !isApproved(y, a)).map((x) => ({
    severity: "Red" as const, rule: "Not on the approved list", type: "Solution", name: x.uniqueName, detail: `${x.name} ${x.version} from ${x.publisherName} (${x.publisher})`, modifiedBy: x.modifiedBy, modifiedOn: x.modifiedOn
  }));
  if (s.env.managed) out.push(...directFlags(s));
  if (expected) out.push(...expectedFlags(s, expected));
  return out;
}

/** Components in the Active (unmanaged) layer of a managed environment: made or changed directly. */
function directFlags(s: DiscoverySnapshot): Flag[] {
  return s.components.filter((y) => y.solutions.includes("Active")).map((c) => ({
    severity: "Amber" as const, rule: c.solutions.length === 1 ? "Added directly, not through a solution" : "Changed directly on top of a solution", type: c.typeName, name: c.name, detail: compText(c), modifiedBy: c.modifiedBy, modifiedOn: c.modifiedOn
  }));
}

/** Differences from the expected configuration: solutions missing or at another version, components added or missing. */
function expectedFlags(s: DiscoverySnapshot, expected: DiscoverySnapshot): Flag[] {
  const out: Flag[] = [];
  const now = new Map(s.solutions.map((x) => [x.uniqueName, x]));
  for (const e of expected.solutions.filter((y) => !y.microsoft)) {
    const x = now.get(e.uniqueName);
    if (!x) out.push({ severity: "Red", rule: "Expected solution missing", type: "Solution", name: e.uniqueName, detail: `Expected ${e.version}` });
    else if (x.version !== e.version) out.push({ severity: "Amber", rule: "Version differs from expected", type: "Solution", name: x.uniqueName, detail: `Expected ${e.version}, found ${x.version}`, modifiedBy: x.modifiedBy, modifiedOn: x.modifiedOn });
  }
  const exp = new Set(expected.components.map((c) => c.key));
  const have = new Set(s.components.map((c) => c.key));
  for (const c of s.components.filter((y) => !exp.has(y.key) && !y.solutions.includes("Active"))) {
    out.push({ severity: "Amber", rule: "Not in the expected configuration", type: c.typeName, name: c.name, detail: compText(c), modifiedBy: c.modifiedBy, modifiedOn: c.modifiedOn });
  }
  for (const c of expected.components.filter((y) => !have.has(y.key))) {
    out.push({ severity: "Amber", rule: "Missing from the expected configuration", type: c.typeName, name: c.name, detail: compText(c) });
  }
  return out;
}

/** "Every run", "Recurring", "Twice" or "Once". */
function patternName(p: IncidentPattern): string {
  if (p.of > 1 && p.daysFailing === p.of) return "Every run";
  if (p.daysFailing >= 3) return "Recurring";
  return p.daysFailing === 2 ? "Twice" : "Once";
}

/** Failures per component across snapshots (newest first): how often, and whether it's a pattern. Pure. */
export function incidentPatterns(snaps: DiscoverySnapshot[]): IncidentPattern[] {
  const m = new Map<string, IncidentPattern>();
  for (const s of snaps) {
    for (const i of s.incidents) {
      const k = i.key ?? `${i.kind}:${i.name}`;
      const p = m.get(k) ?? { name: i.name, kind: i.kind, failures: 0, daysFailing: 0, of: snaps.length, pattern: "" };
      p.failures += i.failures;
      p.daysFailing++;
      if (i.lastAt && (!p.lastAt || i.lastAt > p.lastAt)) { p.lastAt = i.lastAt; p.lastError = i.lastError; }
      m.set(k, p);
    }
  }
  for (const p of m.values()) p.pattern = patternName(p);
  return [...m.values()].sort((a, b) => b.daysFailing - a.daysFailing || b.failures - a.failures || a.name.localeCompare(b.name));
}

// ------------------------------------------------------------------ reports

/** What a report covers: the snapshots in the period (newest first), the changes between them, flags and incident patterns. */
export interface DiscoveryReport {
  env: string;
  period: Period;
  from: string;
  to: string;
  snapshots: number;
  latest: DiscoverySnapshot;
  changes: ConfigChange[];
  flags: Flag[];
  patterns: IncidentPattern[];
  approved: ApprovedList;
}

/**
 * The report for a day, week or month: changes between each snapshot in the period and the one before
 * (so each change has the date it was first seen), what needs attention in the latest, and failures
 * per component across the period. Pure. `snaps` newest first.
 */
export function buildDiscoveryReport(snaps: DiscoverySnapshot[], period: Period, approved: ApprovedList, expected?: DiscoverySnapshot, range?: { since: Date; until: Date }): DiscoveryReport {
  if (period === "custom" && !range) throw new Error("A custom period needs a start and end date.");
  const kept = range ? snaps.filter((s) => Date.parse(s.capturedAt) < range.until.getTime()) : snaps;
  const latest = kept[0];
  if (!latest) throw new Error(range ? "There are no discovery snapshots before the end of that range." : "There are no discovery snapshots for this environment yet: run discovery first.");
  const start = range ? range.since.getTime() : Date.parse(latest.capturedAt) - PERIOD_MS[period as Exclude<Period, "custom">];
  const inPeriod = kept.filter((s) => Date.parse(s.capturedAt) > start);
  if (!inPeriod.length) throw new Error("There are no discovery snapshots in that range.");
  // The snapshot just before the period, so the first day's changes are reported too.
  const before = kept.find((s) => Date.parse(s.capturedAt) <= start);
  const chain = before ? [...inPeriod, before] : inPeriod;
  const changes: ConfigChange[] = [];
  for (let i = chain.length - 1; i > 0; i--) changes.push(...compareDiscoveries(chain[i]!, chain[i - 1]!));
  return {
    env: latest.env.name, period, from: (before ?? inPeriod.at(-1)!).capturedAt, to: latest.capturedAt, snapshots: inPeriod.length,
    latest, changes: changes.reverse(), flags: flagsFor(latest, approved, expected), patterns: incidentPatterns(inPeriod), approved
  };
}

/** A CSV cell, quoted, with a leading = + - @ made harmless. */
const cell = (v: unknown) => {
  const s = String(v ?? "");
  const safe = /^[=+\-@]/.test(s) ? "'" + s : s;
  return `"${safe.replace(/"/g, '""')}"`;
};
const csv = (rows: unknown[][]) => rows.map((r) => r.map(cell).join(",")).join("\r\n");

/** The report as tables for Excel: summary, needs attention, changes, incident patterns, solutions, components and data model. */
export function discoveryTables(r: DiscoveryReport, expected?: DiscoverySnapshot): CsvTable[] {
  const s = r.latest;
  const sub = `${r.env} · ${r.period === "custom" ? `${r.from.slice(0, 10)} to ${r.to.slice(0, 10)}` : `last ${r.period}`}`;
  const expVer = new Map((expected?.solutions ?? []).map((x) => [x.uniqueName, x.version]));
  const approvedSol = new Set(s.solutions.filter((x) => isApproved(x, r.approved)).map((x) => x.uniqueName));
  return [
    { title: "Summary", subtitle: sub, csv: csv([
      ["Item", "Value"],
      ["Environment", r.env], ["Managed environment", s.env.managed ? "Yes" : "No"], ["Period", r.period], ["From", r.from], ["To", r.to], ["Snapshots in period", r.snapshots],
      ["Solutions", s.solutions.length], ["Components (in your solutions)", s.components.length], ["Changes", r.changes.length],
      ["Needs attention", r.flags.length], ["Components with failures", r.patterns.length],
      ["Approved list", r.approved.solutions.length || r.approved.publishers.length ? `${r.approved.solutions.length} solutions, ${r.approved.publishers.length} publishers` : "Not set"],
      ["Expected configuration", expected ? expected.capturedAt : "Not set"],
      ...Object.entries(s.errors).map(([k, v]) => [`Couldn't read: ${k}`, v])
    ]) },
    { title: "Needs attention", subtitle: sub, csv: csv([["Severity", "Rule", "Type", "Name", "Detail", "Modified by", "Modified on"], ...r.flags.map((f) => [f.severity, f.rule, f.type, f.name, f.detail, f.modifiedBy, f.modifiedOn])]) },
    { title: "Changes", subtitle: sub, csv: csv([["First seen", "Area", "Change", "Type", "Name", "Solutions or publisher", "Detail", "Modified by", "Modified on"], ...r.changes.map((c) => [c.observed, c.area, c.change, c.type, c.name, c.solutions, c.detail, c.modifiedBy, c.modifiedOn])]) },
    { title: "Incident patterns", subtitle: sub, csv: csv([["Component", "Kind", "Failures", "Runs with failures", "Of runs", "Pattern", "Last error", "Last failed"], ...r.patterns.map((p) => [p.name, p.kind, p.failures, p.daysFailing, p.of, p.pattern, p.lastError, p.lastAt])]) },
    { title: "Solutions", subtitle: sub, csv: csv([["Solution", "Unique name", "Publisher", "Version", "Expected version", "Managed", "Approved", "Installed", "Modified by", "Modified on"],
      ...s.solutions.map((x) => [x.name, x.uniqueName, x.publisherName, x.version, expVer.get(x.uniqueName) ?? "", x.managed ? "Yes" : "No", isApproved(x, r.approved) ? "Approved" : "Not approved", x.installedOn, x.modifiedBy, x.modifiedOn])]) },
    { title: "Components", subtitle: `${sub} · membership is not dependency`, csv: csv([["Type", "Name", "Unique name", "Table", "Solutions", "In an approved solution", "Modified by", "Modified on", "Component ID"],
      ...s.components.map((c) => [c.typeName, c.name, c.uniqueName, c.table, c.solutions.join(", "), c.solutions.some((x) => approvedSol.has(x)) ? "Yes" : "No", c.modifiedBy, c.modifiedOn, c.id])]) },
    { title: "Data model", subtitle: sub, csv: csv([["Table", "Column", "Type"], ...(s.dataModel?.tables ?? []).map((t) => [t.table, "", `Table: ${t.name}`]), ...(s.dataModel?.columns ?? []).map((c) => [c.table, c.column, c.type])]) }
  ];
}

/** The report as a branded Excel workbook. */
export function discoveryWorkbook(r: DiscoveryReport, expected?: DiscoverySnapshot): Buffer {
  return tablesWorkbook(discoveryTables(r, expected), `Configuration discovery: ${r.env}`);
}

/** The report pack: the workbook, the latest inventory and the changes as JSON, and a note on what's in it. */
export function discoveryZip(r: DiscoveryReport, expected?: DiscoverySnapshot): Buffer {
  const readme = [
    `Configuration discovery for ${r.env}, ${r.period === "custom" ? `from ${r.from}` : r.period} to ${r.to}.`,
    "report.xlsx: summary, needs attention, changes, incident patterns, solutions, components and data model.",
    "inventory.json: the latest discovery snapshot (solutions, components and their solutions, data model, failures).",
    "changes.json, needs-attention.json, incident-patterns.json: the same as the workbook's sheets.",
    "Discovery evidence is not an approved configuration baseline. Solution membership is not technical dependency."
  ].join("\r\n");
  return zipStore([
    ["report.xlsx", discoveryWorkbook(r, expected)],
    ["inventory.json", JSON.stringify(r.latest, null, 2)],
    ["changes.json", JSON.stringify(r.changes, null, 2)],
    ["needs-attention.json", JSON.stringify(r.flags, null, 2)],
    ["incident-patterns.json", JSON.stringify(r.patterns, null, 2)],
    ["README.txt", readme]
  ]);
}
