import type { Finding } from "./deprecated.js";
import { catalogue } from "./catalogue.js";

interface Review {
  id: string;
  at: string;
  subset?: boolean;
  incomplete: boolean;
  coverage: { score: number | null; ran: number; total: number };
  findings: Pick<Finding, "id" | "title" | "rating">[];
  checks?: { id: string; version: number }[];
}
const rank = { green: 0, amber: 1, red: 2 };
const areas = new Map(catalogue.map((c) => [c.id, c.area]));

/** Compare saved full reviews newest first. Keep the original scores and omit unreadable results from changes. */
export function healthTrend(runs: Review[]) {
  const reviews = runs.filter((r) => !r.incomplete && !r.subset && r.coverage.ran > 0);
  const points = reviews.map((r) => {
    const byArea = new Map<string, number>();
    let red = 0, amber = 0;
    for (const f of r.findings) {
      if (f.rating === "not-run") continue;
      const area = areas.get(f.id) ?? "configuration";
      if (f.rating === "red") red++;
      if (f.rating === "amber") amber++;
      byArea.set(area, Math.max(byArea.get(area) ?? 0, rank[f.rating]));
    }
    return { id: r.id, at: r.at, ...r.coverage, red, amber, areas: Object.fromEntries(byArea) };
  });
  const [latest, previous] = reviews;
  const changes: { id: string; title: string; from?: Finding["rating"]; to: Finding["rating"]; change: string }[] = [];
  if (latest && previous) {
    const before = new Map(previous.findings.map((f) => [f.id, f.rating]));
    for (const f of latest.findings) {
      if (f.rating === "not-run") continue;
      const was = before.get(f.id);
      const from = was === "not-run" ? undefined : was;
      if (from === f.rating || (!from && f.rating === "green")) continue;
      let change;
      if (!from) change = "Not checked before";
      else if (rank[f.rating] > rank[from]) change = "Worse";
      else change = "Better";
      changes.push({ id: f.id, title: f.title, from, to: f.rating, change });
    }
    changes.sort((a, b) => rank[b.to as keyof typeof rank] - rank[a.to as keyof typeof rank]);
  }
  return { points, changes };
}
