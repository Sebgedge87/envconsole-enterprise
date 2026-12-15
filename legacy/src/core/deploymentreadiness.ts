import type { DataverseClient } from "./dataverse.js";
import { listConnectionRefs, listEnvVars } from "./configdata.js";
import { listUnmanagedLayers, type PermittedLayer } from "./unmanagedlayers.js";
import { listSolutions } from "./solutions.js";
import { sourceReadiness } from "./sourcereadiness.js";

/**
 * One finding returned by the deployment preflight.
 *
 * - blocked: address before deploying (for example an unbound connection reference)
 * - warning: requires review (for example unmanaged customisations)
 * - info: explanatory evidence, not a deployment blocker
 */
export type ReadinessSeverity = "blocked" | "warning" | "info";
export interface ReadinessFinding {
  severity: ReadinessSeverity;
  /** source: findings from comparing with a solution in a source environment (sourcereadiness.ts). */
  category: "connections" | "variables" | "layers" | "solutions" | "inspection" | "source";
  name: string;
  detail: string;
}

/** JSON contract returned to the API/UI; independent of the deployment host. */
export interface ReadinessReport {
  environment: string;
  url: string;
  checkedAt: string;
  status: "blocked" | "warnings" | "ready";
  findings: ReadinessFinding[];
  /** The source environment and solution compared with, when one was given. */
  source?: { environment: string; solution: string };
  counts: { blocked: number; warnings: number; info: number };
}

/**
 * Examine common deployment prerequisites WITHOUT changing the environment.
 *
 * Called by: GET /api/deployment/readiness in src/server/index.ts.
 * Uses: configdata.ts for variables/connections; unmanagedlayers.ts for active
 * customisations; solutions.ts for installed solution inventory.
 *
 * This is a preflight, not a replacement for Microsoft's solution import dependency
 * validation. Partial read failures become explicit warning findings so an
 * incomplete inspection is never reported as fully ready.
 *
 * @param client Authenticated Dataverse client for the target environment.
 * @param permitted Explicitly approved unmanaged-layer exceptions.
 * @param compare Optional: a solution in a source environment to compare with this one (its version,
 *   the solutions it needs, its new variables and connection references). See sourcereadiness.ts.
 * @returns A stable status, summary counts and actionable findings for a UI or CLI.
 */
export async function deploymentReadiness(client: DataverseClient, permitted: PermittedLayer[] = [], compare?: { source: DataverseClient; solution: string }): Promise<ReadinessReport> {
  const result = await Promise.allSettled([
    listConnectionRefs(client),
    listEnvVars(client),
    listUnmanagedLayers(client, permitted),
    listSolutions(client)
  ] as const);
  const findings: ReadinessFinding[] = [];
  const categories: ReadinessFinding["category"][] = ["connections", "variables", "layers", "solutions"];
  result.forEach((r, index) => {
    if (r.status === "rejected") {
      findings.push({ severity: "warning", category: "inspection", name: categories[index]!, detail: `Could not inspect ${categories[index]}: ${(r.reason as Error).message}` });
    }
  });
  const [connections, variables, layers, solutions] = result;
  if (connections.status === "fulfilled") for (const c of connections.value) {
    if (!c.connected) findings.push({ severity: "blocked", category: "connections", name: c.logicalName, detail: "Connection reference has no connection in this environment." });
  }
  if (variables.status === "fulfilled") for (const v of variables.value) {
    if (v.missing) findings.push({ severity: "warning", category: "variables", name: v.schemaName, detail: "Environment variable has no effective value." });
  }
  if (layers.status === "fulfilled") for (const l of layers.value.layers) {
    if (!l.permitted) findings.push({ severity: "warning", category: "layers", name: l.displayName ?? l.name, detail: `Unmanaged layer on ${l.typeLabel}; check whether it will override the deployment.` });
  }
  if (solutions.status === "fulfilled") {
    const unmanaged = solutions.value.filter((s) => !s.isManaged);
    if (client.env.managed) for (const s of unmanaged) {
      findings.push({ severity: "warning", category: "solutions", name: s.uniqueName, detail: "Unmanaged solution installed in a managed environment." });
    }
  }
  if (compare) {
    try {
      findings.push(...(await sourceReadiness(client, compare.source, compare.solution)));
    } catch (e) {
      findings.push({ severity: "warning", category: "inspection", name: "source", detail: `Could not compare with ${compare.solution} in ${compare.source.env.label ?? compare.source.env.name}: ${(e as Error).message}` });
    }
  }
  const blocked = findings.filter((f) => f.severity === "blocked").length;
  const warnings = findings.filter((f) => f.severity === "warning").length;
  return {
    environment: client.env.label ?? client.env.name,
    url: client.env.url,
    checkedAt: new Date().toISOString(),
    status: blocked ? "blocked" : warnings ? "warnings" : "ready",
    findings,
    source: compare ? { environment: compare.source.env.label ?? compare.source.env.name, solution: compare.solution } : undefined,
    counts: { blocked, warnings, info: findings.filter((f) => f.severity === "info").length }
  };
}
