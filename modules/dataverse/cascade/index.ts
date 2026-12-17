/**
 * Delete & update check (function 5): before a bulk delete, owner change, share or re-parent, what
 * else it would delete, clear, block or set off, table by table, worked out from the relationships'
 * cascade rules, a few levels deep, optionally counting the records each step would touch; and the
 * plug-in steps, cloud flows and classic workflows that would run.
 *
 * The logic is the original console's legacy/src/core/cascade.ts, unchanged, through the bridge.
 * Reads only: definitions, counts (FetchXML aggregates) and steps are read with GET. The check route is
 * POST because the record scope (FetchXML or IDs) goes in the body; nothing is ever changed.
 */
import { cascadeReport, type CascadeAction, type CascadeNode, type CascadeOptions, type CascadeReport } from "../../../legacy/src/core/cascade.js";
import { legacyClient } from "../../../platform/legacy/bridge.js";
import { buildXlsx, type XCell } from "../../../platform/documents/xlsx.js";
import type { RouteCall, RouteHandler } from "../../../platform/http/server.js";
import { HttpError } from "../../../platform/http/server.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";
import { DATAVERSE } from "../../../connectors/dataverse/index.js";

const F = "cascade";
const ACTIONS = new Set<CascadeAction>(["delete", "assign", "share", "reparent"]);
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
/** Messages from the original that are the person's mistake, so answered with 400. */
const BAD_INPUT = /^(Not a table name|There's no table|The FetchXML|Up to 250|Paste at least|Not a record ID)/;

/** The Delete & update check module's manifest. */
export const CASCADE_MANIFEST: ModuleManifest = {
  id: "cascade",
  version: "1.0.0",
  name: "Delete & update check",
  dependsOn: [],
  permissions: [{ id: "cascade.read", name: "Run the delete & update check", description: "See what a bulk delete, owner change, share or re-parent would also do. Reads only." }],
  features: [{ id: F, name: "Delete & update check", plan: "essentials", useCases: ["cascade"] }],
  routes: [
    { method: "GET", path: "/api/cascade/tables", permission: "cascade.read", feature: F },
    { method: "POST", path: "/api/cascade/check", permission: "cascade.read", feature: F, changesClientSystem: false },
    { method: "POST", path: "/api/cascade/xlsx", permission: "cascade.read", feature: F, changesClientSystem: false }
  ],
  pages: [{ route: "#/cascade", title: "Delete & update check", group: "Data", permission: "cascade.read", feature: F }],
  jobs: [],
  reports: [{ id: "cascade.workbook", name: "Delete & update check", audience: "internal", formats: ["xlsx"], feature: F,
    description: "What a delete, reassign or share of one table's record would reach. Run the check on its page first.",
    page: "#/cascade" }],
  mcpTools: [],
  useCases: ["cascade"]
};

async function client(c: RouteCall, id: unknown) {
  const e = await c.environment(typeof id === "string" ? id : null);
  if (e.kind !== "dataverse") throw new HttpError(400, `${e.name} isn't a Dataverse environment.`);
  return legacyClient(e, { hub: await c.systems(), connector: DATAVERSE });
}

/** The environment's tables (not intersect tables), for the picker. */
export async function cascadeTables(c: RouteCall): Promise<{ tables: { name: string; label: string }[] }> {
  const dv = await client(c, c.query.get("env"));
  const r = await dv.get<{ value: { LogicalName: string; DisplayName?: { UserLocalizedLabel?: { Label?: string } }; IsIntersect?: boolean }[] }>("EntityDefinitions?$select=LogicalName,DisplayName,IsIntersect");
  return { tables: r.value.filter((t) => !t.IsIntersect).map((t) => ({ name: t.LogicalName, label: t.DisplayName?.UserLocalizedLabel?.Label || t.LogicalName })).sort((a, b) => a.label.localeCompare(b.label)) };
}

/** The scope in the body, checked: none (rules only), every row, a FetchXML query or record IDs. */
function scopeOf(raw: unknown): CascadeOptions["scope"] {
  const sc = (raw ?? { kind: "none" }) as Record<string, unknown>;
  if (sc.kind === "fetchxml") return { kind: "fetchxml", fetchXml: String(sc.fetchXml ?? "").slice(0, 200_000) };
  if (sc.kind === "ids") return { kind: "ids", ids: (Array.isArray(sc.ids) ? sc.ids.map(String) : String(sc.ids ?? "").split(/[\s,;]+/)).filter(Boolean) };
  if (sc.kind === "all") return { kind: "all" };
  return { kind: "none" };
}

/** Runs the check for the environment, table, action, depth and scope in the body. */
export async function runCascade(c: RouteCall): Promise<CascadeReport> {
  const b = (c.body ?? {}) as { environment?: unknown; table?: unknown; action?: unknown; depth?: unknown; scope?: unknown };
  const action = String(b.action ?? "delete") as CascadeAction;
  if (!ACTIONS.has(action)) throw new HttpError(400, "The action must be delete, assign, share or reparent.");
  const depth = Number(b.depth ?? 3);
  if (!Number.isInteger(depth) || depth < 1 || depth > 5) throw new HttpError(400, "Follow from 1 to 5 levels.");
  const dv = await client(c, b.environment);
  try {
    return await cascadeReport(dv, String(b.table ?? ""), { action, depth, scope: scopeOf(b.scope) });
  } catch (err) {
    if (BAD_INPUT.test((err as Error).message)) throw new HttpError(400, (err as Error).message);
    throw err;
  }
}

const EFFECT_WORDS: Record<string, string> = { deleted: "Deleted too", cleared: "Lookup cleared", blocks: "Blocks the delete", follows: "Changes too", "follows-active": "Active ones change too", "follows-owned": "Same owner's change too" };

/** A check the page already has, as a workbook: the chain of related tables, what else runs, and notes. Reads nothing. */
export function cascadeWorkbook(r: CascadeReport): Buffer {
  const H = (t: string): XCell => ({ v: t, s: "head" });
  const str = (v: unknown, max = 500) => String(v ?? "").slice(0, max);
  const chain: XCell[][] = [["Level", "Table", "Logical name", "Relationship", "Lookup", "What happens", "Records"].map(H)];
  let rows = 0;
  const walk = (n: CascadeNode, level: number) => {
    for (const c of Array.isArray(n?.children) ? n.children : []) {
      if (++rows > 5000 || level > 6) return;
      let count;
      if (typeof c.count === "number") count = `${c.countAtLeast ? "50,000+" : c.count}`;
      else count = "";
      const sValue = () => {
        if (c.effect === "deleted" || c.effect === "blocks") return "red";
        if (c.effect === "cleared") return "amber";
        return "text";
      };
      chain.push([level, str(c.displayName), str(c.table), str(c.relationship), str(c.lookup), { v: EFFECT_WORDS[str(c.effect)] ?? str(c.effect), s: sValue() }, count]);
      walk(c, level + 1);
    }
  };
  walk(r.root, 1);
  const runs: XCell[][] = [["Table", "Kind", "Name", "When", "Microsoft"].map(H), ...(Array.isArray(r.triggers) ? r.triggers.slice(0, 2000) : []).map((t) => [str(t.table), str(t.kind), str(t.name), str(t.detail), t.microsoft ? "Yes" : "No"] as XCell[])];
  const title = `If you ${str(r.action, 20)} ${str(r.root?.displayName, 200)} records in ${str(r.env, 200)}`;
  const summary: XCell[][] = [
    [{ v: "Delete & update check", s: "title" }],
    [{ v: `${title}. Reads only.`, s: "muted" }],
    [],
    ["", "Count"].map(H),
    ["Also deleted", Number(r.summary?.deleted) || 0],
    ["Lookups cleared", Number(r.summary?.cleared) || 0],
    ["Blocking", Number(r.summary?.blocks) || 0],
    ["Also change", Number(r.summary?.follows) || 0],
    ["Tables affected", Number(r.summary?.tables) || 0],
    [],
    [H("Links removed (many-to-many)")], ...(Array.isArray(r.manyToMany) ? r.manyToMany.slice(0, 500) : []).map((m) => [str(m)] as XCell[]),
    [],
    [H("Before you run your job")], ...(Array.isArray(r.notes) ? r.notes.slice(0, 50) : []).map((n) => [{ v: str(n, 1000), s: "wrap" }] as XCell[])
  ];
  return buildXlsx([
    { name: "Summary", rows: summary, widths: [90, 12] },
    { name: "Related tables", rows: chain, widths: [8, 28, 28, 40, 28, 24, 12], freezeRow: 2 },
    { name: "What else runs", rows: runs, widths: [24, 18, 50, 40, 12], freezeRow: 2 }
  ], { title: "Delete & update check" });
}

/** The Delete & update check module's route handlers. */
export const CASCADE_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/cascade/tables": (c) => cascadeTables(c),
  "POST /api/cascade/check": (c) => runCascade(c),
  "POST /api/cascade/xlsx": async (c) => {
    const r = (c.body as { report?: CascadeReport } | undefined)?.report;
    if (!r || typeof r !== "object" || !r.root || typeof r.table !== "string") throw new HttpError(400, "Send the check to save.");
    const name = `cascade-${r.table.replace(/\W+/g, "")}-${String(r.action).replace(/[^a-z]+/g, "")}.xlsx`;
    return { file: cascadeWorkbook(r), type: XLSX, name };
  }
};
