import type { UnmanagedLayer } from "./unmanagedlayers.js";
import { buildXlsx, type XCell } from "./xlsx.js";

/** The unmanaged layers found, as a workbook: one row per layer, permitted ones marked, with a summary by environment. */
export function layersWorkbook(results: Record<string, { layers: UnmanagedLayer[]; note?: string }>, errors: Record<string, string> = {}): Buffer {
  const H = (t: string): XCell => ({ v: t, s: "head" });
  const envs = Object.keys(results);
  const rows: XCell[][] = [
    [{ v: "Unmanaged layers", s: "title" }],
    [{ v: `Components changed directly on top of a managed solution, in ${envs.join(", ")}. Read ${new Date().toLocaleString("en-GB")}.`, s: "muted" }],
    [],
    ["Environment", "Type", "Name", "Display name", "Table", "From managed solutions", "Permitted", "Permitted by", "Component ID", "Action", "Notes"].map(H),
    ...envs.flatMap((env) =>
      results[env]!.layers.map((l) => [
        env, l.typeLabel, { v: l.name, s: "bold" }, l.displayName ?? "", l.table ?? "", { v: (l.solutions ?? []).join(", "), s: "wrap" },
        l.permitted ? { v: "Permitted", s: "green" } : { v: "Not permitted", s: "amber" }, { v: l.permitted ? `${l.permitted.rule}${l.permitted.note ? ` (${l.permitted.note})` : ""}` : "", s: "wrap" },
        { v: l.id, s: "muted" }, { v: l.permitted ? "Keep" : "", s: "input" }, { v: "", s: "input" }
      ] as XCell[])
    )
  ];
  const last = rows.length;
  const summary: XCell[][] = [
    [{ v: "Summary", s: "title" }],
    [],
    ["Environment", "Unmanaged layers", "Permitted", "To review", "Notes"].map(H),
    ...envs.map((env) => {
      const l = results[env]!.layers;
      const p = l.filter((x) => x.permitted).length;
      return [env, l.length, p, l.length - p, { v: results[env]!.note ?? "", s: "wrap" }] as XCell[];
    }),
    ...Object.entries(errors).map(([env, e]) => [env, { v: "couldn't read", s: "red" }, "", "", { v: e, s: "wrap" }] as XCell[])
  ];
  return buildXlsx(
    [
      { name: "Summary", rows: summary, widths: [22, 16, 12, 12, 80] },
      { name: "Unmanaged layers", rows, widths: [16, 20, 34, 30, 18, 30, 14, 30, 38, 12, 30], freezeRow: 5, filter: `A4:K${Math.max(last, 5)}`, lists: [{ range: `J5:J${last + 50}`, values: ["Keep", "Remove", "Move to source control", "Investigate"] }] }
    ],
    { title: "Unmanaged layers" }
  );
}
