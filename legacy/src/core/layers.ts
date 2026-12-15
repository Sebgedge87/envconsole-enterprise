import type { EnvConfig } from "./config.js";

/**
 * Changes to these kinds of item change a solution component (a flow, a plug-in step, a table's or
 * column's settings, an environment variable's value). In a managed environment the component usually
 * comes from a managed solution, so the change sits on top of it as an unmanaged layer: later imports
 * of that solution don't replace it until the layer is removed.
 */
const LAYER_KINDS = new Set(["flow", "workflow", "rule", "plugin", "table", "column", "envvar"]);

/** Checklist fixes that change a solution component. */
export const LAYER_FIX_TYPES = new Set(["tableaudit", "envvar", "flow", "workflow", "step"]);

/** Whether a change of this kind adds an unmanaged layer: true for solution components changed in a managed environment. */
export function addsLayer(env: EnvConfig, kind: string): boolean {
  return !!env.managed && LAYER_KINDS.has(kind);
}
