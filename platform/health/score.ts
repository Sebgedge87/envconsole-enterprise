/** Pack 3 weights. Each run keeps its own copy of the model. */
export const defaultModel = {
  weights: { security: 25, processes: 20, configuration: 15, integrations: 15, design: 10,
    storage: 10, portals: 10, scripts: 5, microsoft: 10 },
  red: 15, amber: 5, securityCap: 69
};

export interface CheckResult {
  id: string;
  area: keyof typeof defaultModel.weights;
  rating: "red" | "amber" | "green" | "info" | "not-run";
}

/** Score one platform. A skipped check has no weight and never improves coverage. */
export function scoreChecks(results: CheckResult[], total: number, model: ScoreModel = defaultModel) {
  if (!Number.isInteger(total) || total < results.length || new Set(results.map((r) => r.id)).size !== results.length)
    throw new Error("Check the catalogue size and check IDs.");
  const areas = new Map<CheckResult["area"], number>();
  let ran = 0;
  let cap = 100;
  for (const { id, area, rating } of results) {
    if (rating === "not-run") continue;
    ran++;
    if (rating === "info") continue;
    const override = model.checks?.[id];
    if (override?.off || !model.weights[area]) continue;
    if (rating === "red" && area === "security") cap = model.securityCap ?? 100;
    const cost = rating === "green" ? 0 : override?.[rating] ?? model[rating];
    areas.set(area, Math.max(0, (areas.get(area) ?? 100) - cost));
  }
  let sum = 0, weight = 0;
  for (const [area, points] of areas) {
    sum += points * model.weights[area];
    weight += model.weights[area];
  }
  const score = weight && ran * 2 >= total ? Math.min(cap, Math.round(sum / weight)) : null;
  return { ran, total, score };
}

export interface CheckCost { red?: number; amber?: number; off?: boolean }
export type ScoreModel = Omit<typeof defaultModel, "securityCap"> & {
  securityCap: number | null;
  checks?: Record<string, CheckCost>;
};

/** Validate the original console's 0–100 settings against Enterprise catalogue IDs. */
export function parseModel(input: unknown, ids: Set<string>): ScoreModel {
  function record(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected score settings.");
    return value as Record<string, unknown>;
  }
  function points(value: unknown): number {
    if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 100)
      throw new Error("Enter whole numbers from 0 to 100.");
    return value;
  }
  const m = record(input);
  const weights = { ...defaultModel.weights };
  const supplied = record(m.weights);
  for (const key of Object.keys(weights) as CheckResult["area"][]) weights[key] = points(supplied[key]);
  if (!Object.values(weights).some(Boolean)) throw new Error("Give at least one area a weight above zero.");
  const checks: Record<string, CheckCost> = {};
  for (const [id, value] of Object.entries(record(m.checks === undefined ? {} : m.checks))) {
    if (!ids.has(id)) throw new Error("Unknown health check.");
    const c = record(value);
    const item: CheckCost = {};
    if (c.red !== undefined) item.red = points(c.red);
    if (c.amber !== undefined) item.amber = points(c.amber);
    if (c.off !== undefined && typeof c.off !== "boolean") throw new Error("Invalid check switch.");
    if (c.off) item.off = true;
    if (Object.keys(item).length) checks[id] = item;
  }
  return { weights, red: points(m.red), amber: points(m.amber), securityCap: m.securityCap === null ? null : points(m.securityCap), checks };
}
