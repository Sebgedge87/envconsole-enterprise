import type { DataverseClient } from "./dataverse.js";
import { listComponents, type ComponentKind } from "./components.js";
import { listSolutions } from "./solutions.js";
import type { Store } from "./store.js";

/** A read-only inventory of operational state, never a backup of business data. */
/** Immutable result of one successful environment inventory read (UTC timestamps). */
export interface EnvironmentSnapshot {
  id: string;
  capturedAt: string;
  environmentUrl: string;
  environmentName: string;
  solutions: { name: string; version: string; managed: boolean }[];
  components: { key: string; name: string; kind: ComponentKind; enabled: boolean }[];
}
export type DriftKind = "added" | "removed" | "changed";
/** One changed inventory entry, with explicit before/after values for display. */
export interface DriftItem {
  category: "solution" | "component";
  key: string;
  name: string;
  kind: DriftKind;
  before?: string;
  after?: string;
}

const kinds: ComponentKind[] = ["flow", "workflow", "rule", "plugin"];
/** How many captures are kept per environment (the newest first): about a month of daily monitor runs. */
export const SNAPSHOTS_KEPT = 30;

/** One capture in the configuration timeline: what was there, and what changed since the capture before. */
export interface TimelinePoint {
  capturedAt: string;
  solutions: { total: number; managed: number; unmanaged: number };
  /** Custom components by kind, and how many are switched off. */
  components: Record<ComponentKind, { total: number; off: number }>;
  /** Changes since the previous capture (empty for the first). */
  changes: DriftItem[];
  /** The changes counted: added, removed and changed. */
  changeCounts: Record<DriftKind, number>;
}
const keyOf = (url: string) => `baseline:${new URL(url).origin.toLowerCase()}`;

/**
 * Capture installed solutions and custom component states from one environment.
 *
 * Called by: POST /api/baselines/capture in server/index.ts.
 * Reads: solutions.ts and components.ts through the supplied Dataverse client.
 * Writes: none. The route saves a successful result via SnapshotRepository.
 *
 * @param client Authenticated, environment-specific Dataverse connection.
 * @param now Clock injected for repeatable tests; serialised as a UTC ISO string.
 * @returns Complete operational inventory; never a database or solution backup.
 * @throws If any inventory read fails; callers must not persist a partial capture.
 */
export async function captureSnapshot(client: DataverseClient, now = new Date()): Promise<EnvironmentSnapshot> {
  // Do not persist a partially fetched inventory as a valid baseline.
  const [solutions, ...groups] = await Promise.all([
    listSolutions(client),
    ...kinds.map((kind) => listComponents(client, kind))
  ]);
  return {
    id: now.toISOString(),
    capturedAt: now.toISOString(),
    environmentUrl: client.env.url,
    environmentName: client.env.label ?? client.env.name,
    solutions: solutions.map((s) => ({ name: s.uniqueName, version: s.version, managed: s.isManaged }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    components: groups.flat().filter((c) => c.custom)
      .map((c) => ({ key: `${c.kind}:${c.id.toLowerCase()}`, name: c.name, kind: c.kind, enabled: c.on }))
      .sort((a, b) => a.key.localeCompare(b.key))
  };
}

function solutionValue(item: EnvironmentSnapshot["solutions"][number]): string {
  return `${item.version} (${item.managed ? "managed" : "unmanaged"})`;
}
function componentValue(item: EnvironmentSnapshot["components"][number]): string {
  return item.enabled ? "enabled" : "disabled";
}

/**
 * Compare two captured states for the SAME environment.
 *
 * Called by: SnapshotRepository.save/latest and their API routes.
 * Side effects: none. Matches solutions by unique name and components by kind+GUID.
 * Deliberately does not detect changes within flow definitions, forms or plugin code.
 *
 * @throws If snapshots belong to different environment origins.
 */
export function compareSnapshots(before: EnvironmentSnapshot, after: EnvironmentSnapshot): DriftItem[] {
  if (new URL(before.environmentUrl).origin.toLowerCase() !== new URL(after.environmentUrl).origin.toLowerCase()) {
    throw new Error("Cannot compare snapshots from different environments");
  }
  const changes: DriftItem[] = [];
  function compare<T>(category: DriftItem["category"], a: T[], b: T[], key: (x: T) => string, name: (x: T) => string, value: (x: T) => string): void {
    const old = new Map(a.map((x) => [key(x), x]));
    const current = new Map(b.map((x) => [key(x), x]));
    for (const k of new Set([...old.keys(), ...current.keys()])) {
      const o = old.get(k), n = current.get(k);
      const previous = o ? value(o) : undefined;
      const next = n ? value(n) : undefined;
      if (previous === next) continue;
      changes.push({ category, key: k, name: name(n ?? o!), kind: !o ? "added" : !n ? "removed" : "changed", before: previous, after: next });
    }
  }
  compare("solution", before.solutions, after.solutions, (s) => s.name.toLowerCase(), (s) => s.name, solutionValue);
  compare("component", before.components, after.components, (c) => c.key, (c) => c.name, componentValue);
  return changes.sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
}

/**
 * Persist recent operational snapshots behind the Store abstraction.
 *
 * Called by: /api/baselines/capture and /api/baselines/latest.
 * Storage: Store.getState/mutateState under baseline:<Dataverse origin>.
 * Side effects: writes only local/Azure storage, never Dataverse.
 * Concurrency: Store.mutateState uses Azure ETag compare-and-swap.
 */
export class SnapshotRepository {
  constructor(private readonly store: Pick<Store, "getState" | "mutateState">) {}
  /** Read the saved captures (newest first, up to SNAPSHOTS_KEPT) from storage; throws on corrupted data. */
  async history(url: string): Promise<EnvironmentSnapshot[]> {
    const saved = await this.store.getState(keyOf(url));
    if (!saved) return [];
    const parsed: unknown = JSON.parse(saved);
    if (!Array.isArray(parsed)) throw new Error("Invalid environment baseline history");
    return parsed as EnvironmentSnapshot[];
  }
  /**
   * Save a complete capture, using compare-and-swap to protect against
   * simultaneous captures from multiple hosted instances.
   * The updater may be retried; it performs no external side effects.
   */
  async save(snapshot: EnvironmentSnapshot): Promise<{ snapshot: EnvironmentSnapshot; previous?: EnvironmentSnapshot; changes: DriftItem[] }> {
    let previous: EnvironmentSnapshot | undefined;
    let changes: DriftItem[] = [];
    await this.store.mutateState(keyOf(snapshot.environmentUrl), (current) => {
      const parsed: unknown = current ? JSON.parse(current) : [];
      if (!Array.isArray(parsed)) throw new Error("Invalid environment baseline history");
      const history = parsed as EnvironmentSnapshot[];
      previous = history[0];
      changes = previous ? compareSnapshots(previous, snapshot) : [];
      return JSON.stringify([snapshot, ...history].slice(0, SNAPSHOTS_KEPT));
    });
    return { snapshot, previous, changes };
  }
  /** Read the two newest captures and compute drift without changing state. */
  async latest(url: string): Promise<{ current?: EnvironmentSnapshot; previous?: EnvironmentSnapshot; changes: DriftItem[] }> {
    const [current, previous] = await this.history(url);
    return { current, previous, changes: current && previous ? compareSnapshots(previous, current) : [] };
  }
}

/**
 * The configuration timeline: each saved capture (oldest first) with its counts, and what changed since
 * the one before. Pure.
 *
 * Called by: GET /api/baselines/timeline (server/routes/operations.ts) and the tests.
 * @param history Captures of one environment, newest first (as SnapshotRepository.history returns them).
 */
export function snapshotTimeline(history: EnvironmentSnapshot[]): TimelinePoint[] {
  const oldestFirst = [...history].sort((a, b) => a.capturedAt.localeCompare(b.capturedAt));
  return oldestFirst.map((s, i) => {
    const changes = i ? compareSnapshots(oldestFirst[i - 1]!, s) : [];
    const components = Object.fromEntries(kinds.map((k) => {
      const of = s.components.filter((c) => c.kind === k);
      return [k, { total: of.length, off: of.filter((c) => !c.enabled).length }];
    })) as TimelinePoint["components"];
    const managed = s.solutions.filter((x) => x.managed).length;
    return {
      capturedAt: s.capturedAt,
      solutions: { total: s.solutions.length, managed, unmanaged: s.solutions.length - managed },
      components,
      changes,
      changeCounts: { added: changes.filter((c) => c.kind === "added").length, removed: changes.filter((c) => c.kind === "removed").length, changed: changes.filter((c) => c.kind === "changed").length }
    };
  });
}
