/**
 * The executive dashboard: every client the person can see, side by side, from kept readings only (the same
 * tiles as each client's Overview, read with that client's permissions and plan). Nothing is read from
 * client systems. Also gives the same figures as an Excel workbook.
 */
import { buildXlsx, col, type Style, type XCell } from "../documents/xlsx.js";
import type { Directory } from "../directory/directory.js";
import { can, type AccessModel } from "../identity/permissions.js";
import type { ModuleRegistry } from "../kernel/registry.js";
import { readTiles, type TileAnswer, type TileWork } from "../kernel/tiles.js";
import type { OrgStore } from "../storage/store.js";
import type { TenantContext } from "../tenancy/context.js";

/** One client's kept figures. */
export interface ExecutiveRow {
  id: string;
  name: string;
  isTest: boolean;
  tiles: Pick<TileAnswer, "id" | "name" | "route" | "value" | "sub" | "tone" | "trend" | "empty">[];
}

/** The kept tile figures for each visible client the person may read. */
export async function executive(base: TenantContext, clients: { id: string; name: string; isTest: boolean }[], directory: Directory, store: OrgStore, access: AccessModel, registry: ModuleRegistry, works: Record<string, TileWork>): Promise<ExecutiveRow[]> {
  const org = await directory.plan();
  const out: ExecutiveRow[] = [];
  for (const c of clients) {
    if (!can(base, access, "client.read", c.id)) continue;
    const tiles = await readTiles(registry, works, { ...base, clientId: c.id }, access, { org, client: await directory.entitlement(c.id) }, store, await directory.environments(c.id));
    out.push({ ...c, tiles: tiles.map(({ id, name, route, value, sub, tone, trend, empty }) => ({ id, name, route, ...(value !== undefined ? { value } : {}), ...(sub ? { sub } : {}), ...(tone ? { tone } : {}), ...(trend ? { trend: trend.slice(-12) } : {}), ...(empty ? { empty } : {}) })) });
  }
  return out;
}

/** The cell style for a tile's tone. */
const TONE_STYLE: Record<string, Style | undefined> = { bad: "red", warn: "amber", good: "green" };

/** The executive figures as a workbook: one row per client, one column per tile, with a chart of the first number. */

export function executiveWorkbook(rows: ExecutiveRow[], brand?: string): Buffer {
  const names = [...new Map(rows.flatMap((r) => r.tiles.map((t) => [t.id, t.name] as const))).entries()];
  const header: XCell[] = ["Client", ...names.map(([, n]) => n)].map((v) => ({ v, s: "head" }));
  const body: XCell[][] = rows.map((r) => [r.name + (r.isTest ? " (test)" : ""), ...names.map(([id]) => {
    const t = r.tiles.find((x) => x.id === id);
    if (!t || t.empty || t.value === undefined) return { v: "" };
    const s = TONE_STYLE[t.tone ?? ""];
    return s ? { v: t.value, s } : { v: t.value };
  })]);
  const notes: XCell[][] = rows.map((r) => [r.name, ...names.map(([id]) => r.tiles.find((x) => x.id === id)?.sub ?? "")]);
  const numeric = names.findIndex(([id]) => rows.some((r) => typeof r.tiles.find((t) => t.id === id)?.value === "number"));
  const end = rows.length + 1;
  return buildXlsx([
    {
      name: "Clients", rows: [header, ...body], widths: [28, ...names.map(() => 18)], freezeRow: 2, tab: brand,
      ...(numeric >= 0 && rows.length ? { chart: { title: names[numeric]![1], direction: "bar" as const, categories: `Clients!$A$2:$A$${end}`, series: [{ name: names[numeric]![1], values: `Clients!$${col(numeric + 1)}$2:$${col(numeric + 1)}$${end}`, ...(brand ? { color: brand } : {}) }], fromCol: names.length + 2, fromRow: 1, toCol: names.length + 10, toRow: 18 } } : {})
    },
    { name: "Details", rows: [header, ...notes], widths: [28, ...names.map(() => 40)], freezeRow: 2 }
  ], { title: "Executive dashboard", ...(brand ? { brand } : {}) });
}
