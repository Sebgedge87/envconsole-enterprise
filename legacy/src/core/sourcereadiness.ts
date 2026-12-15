import type { DataverseClient } from "./dataverse.js";
import type { ReadinessFinding } from "./deploymentreadiness.js";
import { compareVersions, listSolutions, type Solution } from "./solutions.js";
import { listConnectionRefs, listEnvVars } from "./configdata.js";
import { listSolutionComponentsDetailed } from "./compare.js";
import { solutionDependencies } from "./dependencies.js";

/**
 * Readiness against a source solution: before importing a solution from one environment (the source,
 * usually Dev or UAT) into another (the target), checks the target for what would make the import fail
 * or behave differently:
 *
 * - the solution's version (already there, newer, or unmanaged where a managed import would fail);
 * - the other solutions it needs (missing, or an older version than in the source);
 * - its environment variables and connection references (new ones need a value or a connection).
 *
 * Reads only, in both environments. Findings use the deployment readiness format (category "source"),
 * so the Deployment readiness page, `pcx readiness` and the monitor show them with the rest.
 * Called by: deploymentReadiness (when a source and solution are given).
 */

/** Findings are "source" category readiness findings. */
const finding = (severity: ReadinessFinding["severity"], name: string, detail: string): ReadinessFinding => ({ severity, category: "source", name, detail });

/**
 * Compares a solution in the source environment with the target, and returns the readiness findings.
 * A part that can't be read becomes a warning saying so (never a silent pass). Reads only.
 *
 * Called by: deploymentReadiness in deploymentreadiness.ts.
 * @param solution The solution's unique name (the same in both environments).
 */
export async function sourceReadiness(target: DataverseClient, source: DataverseClient, solution: string): Promise<ReadinessFinding[]> {
  const out: ReadinessFinding[] = [];
  const sourceName = source.env.label ?? source.env.name;
  const [srcSolutions, tgtSolutions] = await Promise.all([listSolutions(source), listSolutions(target)]);
  const src = srcSolutions.find((s) => s.uniqueName.toLowerCase() === solution.toLowerCase());
  if (!src) return [finding("blocked", solution, `There's no solution called ${solution} in ${sourceName}, so there's nothing to compare.`)];
  const tgt = tgtSolutions.find((s) => s.uniqueName.toLowerCase() === solution.toLowerCase());
  out.push(...versionFindings(src, tgt, target.env.managed, sourceName));

  // The other solutions it needs: each must be in the target, at least at the source's version.
  try {
    const deps = await solutionDependencies(source, src.uniqueName);
    for (const group of deps.needs) {
      const needed = srcSolutions.find((s) => s.uniqueName === group.solution);
      const there = tgtSolutions.find((s) => s.uniqueName === group.solution);
      const what = `${group.links.length} component(s), for example ${group.links[0]!.required.typeName.toLowerCase()} ${group.links[0]!.required.name}`;
      if (!there) out.push(finding("blocked", group.solution, `${solution} needs ${what} from ${group.solution}, which isn't installed here. Import ${group.solution} first.`));
      else if (needed && compareVersions(there.version, needed.version) < 0)
        out.push(finding("warning", group.solution, `${solution} needs ${what} from ${group.solution}. It's ${there.version} here but ${needed.version} in ${sourceName}: if the needed parts are new, import the newer ${group.solution} first.`));
    }
    if (deps.checked < deps.total) out.push(finding("info", solution, `Only the first ${deps.checked} of ${deps.total} components were checked for what they need.`));
  } catch (e) {
    out.push(finding("warning", solution, `What ${solution} needs from other solutions couldn't be checked: ${(e as Error).message.split("\n")[0]}`));
  }

  // Its environment variables and connection references, compared with the target's.
  try {
    const { components } = await listSolutionComponentsDetailed(source, src.id);
    const varNames = new Set(components.filter((c) => c.type === 380).map((c) => (c.uniqueName ?? "").toLowerCase()).filter(Boolean));
    const refNames = new Set(components.filter((c) => c.kind === "table:connectionreference").map((c) => (c.uniqueName ?? "").toLowerCase()).filter(Boolean));
    const [srcVars, tgtVars, tgtRefs] = await Promise.all([varNames.size ? listEnvVars(source) : [], varNames.size ? listEnvVars(target) : [], refNames.size ? listConnectionRefs(target) : []]);
    for (const v of srcVars.filter((x) => varNames.has(x.schemaName.toLowerCase()))) {
      const here = tgtVars.find((x) => x.schemaName.toLowerCase() === v.schemaName.toLowerCase());
      if (!here && !v.defaultValue) out.push(finding("warning", v.schemaName, "A new environment variable with no default value: give it a value when importing (or in a deployment settings file), or flows and apps that use it will fail."));
      else if (!here) out.push(finding("info", v.schemaName, `A new environment variable; it'll use its default value (${v.secret ? "a secret" : JSON.stringify(v.defaultValue!.slice(0, 80))}) unless one is set when importing.`));
    }
    for (const name of refNames) {
      const here = tgtRefs.find((r) => r.logicalName.toLowerCase() === name);
      if (!here) out.push(finding("warning", name, "A new connection reference: choose a connection for it when importing (or in a deployment settings file), or the flows that use it will be turned off."));
    }
  } catch (e) {
    out.push(finding("warning", solution, `${solution}'s environment variables and connection references couldn't be compared: ${(e as Error).message.split("\n")[0]}`));
  }
  return out;
}

/**
 * Findings about the solution's own version: the target already has it at the same or a newer
 * version, has it unmanaged (a managed import fails), or the source copy is unmanaged. Pure.
 */
export function versionFindings(src: Solution, tgt: Solution | undefined, targetManaged: boolean, sourceName: string): ReadinessFinding[] {
  const out: ReadinessFinding[] = [];
  if (!src.isManaged && targetManaged)
    out.push(finding("info", src.uniqueName, `It's unmanaged in ${sourceName}: export it as managed to import here, since this is a managed (test or production) environment.`));
  if (!tgt) {
    out.push(finding("info", src.uniqueName, `Not installed here yet: ${src.version} from ${sourceName} will be a new install.`));
    return out;
  }
  if (!tgt.isManaged && (src.isManaged || targetManaged))
    out.push(finding("blocked", src.uniqueName, "It's installed here unmanaged, so importing it as managed will fail. Remove the unmanaged copy first (its components stay), or keep this environment unmanaged."));
  const order = compareVersions(src.version, tgt.version);
  if (order === 0) out.push(finding("warning", src.uniqueName, `The same version (${tgt.version}) is already installed here. Increase the version in ${sourceName} before exporting, or the import may be skipped.`));
  else if (order < 0) out.push(finding("warning", src.uniqueName, `A newer version (${tgt.version}) is installed here than in ${sourceName} (${src.version}). Importing would be a downgrade, which a managed import refuses.`));
  else out.push(finding("info", src.uniqueName, `An upgrade from ${tgt.version} to ${src.version}.`));
  return out;
}
