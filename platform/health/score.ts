/** Pack 3 weights. Each run keeps its own copy of the model. */
export const defaultModel = {
  weights: { security: 25, processes: 20, configuration: 15, integrations: 15, design: 10,
    storage: 10, portals: 10, scripts: 5, microsoft: 10 },
  red: 15, amber: 5, securityCap: 69
};

export type HealthModel = typeof defaultModel & { overrides?: Record<string, { red: number; amber: number }> };

export interface CheckResult {
  id: string;
  area: keyof typeof defaultModel.weights;
  rating: "red" | "amber" | "green" | "not-run";
}

/** Score one platform. A skipped check has no weight and never improves coverage. */
export function scoreChecks(results: CheckResult[], total: number, model: HealthModel = defaultModel) {
  if (!Number.isInteger(total) || total < results.length || new Set(results.map((r) => r.id)).size !== results.length)
    throw new Error("Check the catalogue size and check IDs.");
  const areas = new Map<CheckResult["area"], number>();
  let ran = 0;
  let cap = 100;
  for (const { id, area, rating } of results) {
    if (rating === "not-run") continue;
    ran++;
    if (rating === "red" && area === "security") cap = model.securityCap;
    const cost = rating === "green" ? 0 : (model.overrides?.[id] ?? model)[rating];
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
