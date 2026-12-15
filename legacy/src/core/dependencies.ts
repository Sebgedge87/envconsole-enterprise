import { assertGuid, odataString, type DataverseClient } from "./dataverse.js";
import { findSolution, listSolutionComponentsDetailed, resolveNames, typeName, type Component } from "./compare.js";
import { mapLimit } from "./util.js";
import { isMicrosoftPublisher, listSolutions } from "./solutions.js";

/**
 * Dependency impact: what a solution needs from outside itself (which must already be in an
 * environment before the solution is imported there), what would stop it being removed, and, for one
 * component, what uses it and what it uses.
 *
 * Reads only, with Dataverse's dependency functions (RetrieveRequiredComponents,
 * RetrieveDependentComponents, RetrieveDependenciesForUninstall); nothing is changed.
 * Where it's used: GET /api/dependencies* (src/server/index.ts), the Dependency impact page
 * (public/dependencies.js), `pcx dependencies` (src/cli/reviews.ts).
 */

/** One component in a dependency, with its name and the solution it came from. */
export interface DependencyComponent {
  objectId: string;
  type: number;
  typeName: string;
  name: string;
  /** The table (or other parent) it belongs to, for columns, forms, views and so on. */
  parent?: string;
  /** The solution that first brought it into the environment (its "base" solution). */
  solution?: string;
}

/** One dependency: `dependent` uses (needs) `required`. */
export interface DependencyLink {
  dependent: DependencyComponent;
  required: DependencyComponent;
}

/** Everything the Dependency impact page shows for one solution. */
export interface SolutionDependencyReport {
  solution: { uniqueName: string; id: string; version: string; managed: boolean };
  /** The solution's components (to choose one and see what uses it). */
  components: { objectId: string; type: number; typeName: string; name: string; parent?: string }[];
  /** How many of the solution's components were checked (up to MAX_COMPONENTS). */
  checked: number;
  total: number;
  /**
   * What the solution's components need from other solutions: these must be in an environment before
   * this solution can be imported there. Grouped by the solution they come from.
   */
  needs: { solution: string; links: DependencyLink[]; /** Published by Microsoft (a Dynamics 365 app or platform feature). */ microsoft: boolean; /** Its display name. */ name?: string }[];
  /** Components outside the solution that use something in it: they stop the solution being removed. */
  blocksRemoval: DependencyLink[];
  /** Why the removal check couldn't run, if it couldn't. */
  removalError?: string;
}

/** The most components of one solution checked for what they need (one request each, six at a time). */
export const MAX_COMPONENTS = 2000;
/** Solutions every environment has: needing something from these is never a problem. */
const PLATFORM_SOLUTIONS = new Set(["system", "active", "basic", "default"]);

interface RawDependency {
  dependentcomponentobjectid: string;
  dependentcomponenttype: number;
  _dependentcomponentbasesolutionid_value?: string;
  dependentcomponentbasesolutionid?: string;
  requiredcomponentobjectid: string;
  requiredcomponenttype: number;
  _requiredcomponentbasesolutionid_value?: string;
  requiredcomponentbasesolutionid?: string;
}

/** The base solution ID on either side of a dependency row (Dataverse returns it under either name). */
const baseOf = (r: RawDependency, side: "dependent" | "required") =>
  ((side === "dependent" ? r._dependentcomponentbasesolutionid_value ?? r.dependentcomponentbasesolutionid : r._requiredcomponentbasesolutionid_value ?? r.requiredcomponentbasesolutionid) ?? "").toLowerCase();

/**
 * Turns dependency rows into named links: looks up each component's name (once per component) and
 * each base solution's display name. Reads only.
 *
 * Called by: every function below that returns dependencies.
 */
async function nameLinks(client: DataverseClient, rows: RawDependency[]): Promise<DependencyLink[]> {
  const comps = new Map<string, Component>();
  const comp = (id: string, type: number) => {
    const key = `${type}:${id.toLowerCase()}`;
    if (!comps.has(key)) comps.set(key, { objectId: id.toLowerCase(), type, typeName: typeName(type), name: id });
    return comps.get(key)!;
  };
  for (const r of rows) {
    comp(r.dependentcomponentobjectid, r.dependentcomponenttype);
    comp(r.requiredcomponentobjectid, r.requiredcomponenttype);
  }
  await resolveNames(client, [...comps.values()]);
  const solutionIds = [...new Set(rows.flatMap((r) => [baseOf(r, "dependent"), baseOf(r, "required")]).filter((id) => /^[0-9a-f-]{36}$/.test(id)))];
  const solutionNames = new Map<string, string>();
  for (let i = 0; i < solutionIds.length; i += 20) {
    const part = solutionIds.slice(i, i + 20);
    const r = await client
      .get<{ value: { solutionid: string; friendlyname?: string; uniquename: string }[] }>(`solutions?$select=solutionid,friendlyname,uniquename&$filter=${part.map((id) => `solutionid eq ${id}`).join(" or ")}`)
      .catch(() => ({ value: [] }));
    for (const s of r.value) solutionNames.set(s.solutionid.toLowerCase(), s.uniquename);
  }
  const named = (id: string, type: number, base: string): DependencyComponent => {
    const c = comps.get(`${type}:${id.toLowerCase()}`)!;
    return { objectId: c.objectId, type, typeName: c.typeName, name: c.name, parent: c.parent, solution: solutionNames.get(base) };
  };
  return rows.map((r) => ({
    dependent: named(r.dependentcomponentobjectid, r.dependentcomponenttype, baseOf(r, "dependent")),
    required: named(r.requiredcomponentobjectid, r.requiredcomponenttype, baseOf(r, "required"))
  }));
}

/** Calls one of Dataverse's dependency functions for one component and returns its rows. Reads only. */
async function dependencyRows(client: DataverseClient, fn: "RetrieveRequiredComponents" | "RetrieveDependentComponents", objectId: string, type: number): Promise<RawDependency[]> {
  assertGuid(objectId);
  if (!Number.isInteger(type) || type < 1) throw new Error("Component type must be a positive whole number");
  const r = await client.get<{ value?: RawDependency[] }>(`${fn}(ObjectId=@id,ComponentType=@type)?@id=${objectId}&@type=${type}`);
  return r.value ?? [];
}

/**
 * For one component: what uses it (would break if it were removed or changed) and what it uses.
 * Reads only.
 *
 * Called by: GET /api/dependencies/component.
 */
export async function componentDependencies(client: DataverseClient, objectId: string, type: number): Promise<{ usedBy: DependencyLink[]; uses: DependencyLink[] }> {
  const [dependents, required] = await Promise.all([dependencyRows(client, "RetrieveDependentComponents", objectId, type), dependencyRows(client, "RetrieveRequiredComponents", objectId, type)]);
  const [usedBy, uses] = await Promise.all([nameLinks(client, dependents), nameLinks(client, required)]);
  return { usedBy, uses };
}

/**
 * A solution's dependency impact: what it needs from other solutions (checked component by component,
 * up to MAX_COMPONENTS) and what outside it would stop it being removed. Reads only.
 *
 * Called by: GET /api/dependencies and `pcx dependencies`.
 * @throws Error when the solution isn't in the environment.
 */
export async function solutionDependencies(client: DataverseClient, uniqueName: string): Promise<SolutionDependencyReport> {
  const info = await findSolution(client, uniqueName);
  if (!info) throw new Error(`There's no solution called ${uniqueName} in this environment`);
  const { components } = await listSolutionComponentsDetailed(client, info.id);
  const checked = components.slice(0, MAX_COMPONENTS);
  const inSolution = new Set(components.map((c) => c.objectId));
  const required = (await mapLimit(checked, 6, (c) => dependencyRows(client, "RetrieveRequiredComponents", c.objectId, c.type).catch(() => [] as RawDependency[]))).flat();
  // Only what comes from outside the solution, and not from the platform every environment has.
  const outside = required.filter((r) => !inSolution.has(r.requiredcomponentobjectid.toLowerCase()) && baseOf(r, "required") !== info.id.toLowerCase());
  const needLinks = (await nameLinks(client, outside)).filter((l) => !PLATFORM_SOLUTIONS.has((l.required.solution ?? "").toLowerCase()));
  const groups = new Map<string, DependencyLink[]>();
  for (const l of needLinks) {
    const key = l.required.solution ?? "(solution not known)";
    groups.set(key, [...(groups.get(key) ?? []), l]);
  }
  const report: SolutionDependencyReport = {
    solution: { uniqueName, id: info.id, version: info.version, managed: info.isManaged },
    components: components.map((c) => ({ objectId: c.objectId, type: c.type, typeName: c.typeName, name: c.name, parent: c.parent })).sort((a, b) => a.typeName.localeCompare(b.typeName) || a.name.localeCompare(b.name)),
    checked: checked.length,
    total: components.length,
    needs: [],
    blocksRemoval: []
  };
  // Which needed solutions are Microsoft's: yours come first, in detail; Microsoft's are apps the target needs.
  const installed = await listSolutions(client).catch(() => []);
  const byName = new Map(installed.map((s) => [s.uniqueName, s]));
  report.needs = [...groups.entries()]
    .map(([solution, links]) => {
      const s = byName.get(solution);
      return { solution, links, microsoft: s ? isMicrosoftPublisher(s.publisher) : /^(msdyn|msdynce|Microsoft|Dynamics|mscrm|msft|Base)/i.test(solution), name: s?.friendlyName };
    })
    .sort((a, b) => Number(a.microsoft) - Number(b.microsoft) || a.solution.localeCompare(b.solution));
  try {
    const r = await client.get<{ value?: RawDependency[] }>(`RetrieveDependenciesForUninstall(SolutionUniqueName=@name)?@name=${encodeURIComponent(odataString(uniqueName))}`);
    report.blocksRemoval = (await nameLinks(client, (r.value ?? []).filter((d) => !inSolution.has(d.dependentcomponentobjectid.toLowerCase()))));
  } catch (e) {
    report.removalError = (e as Error).message.split("\n")[0];
  }
  return report;
}
