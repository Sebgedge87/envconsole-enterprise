/**
 * Any table on a page as an Excel workbook: the rows exactly as shown (filtered and sorted), sent by
 * the page as JSON and built with the console's own xlsx writer. Nothing is read from or written to
 * a client system; the page already holds the rows.
 */
import { HttpError } from "../http/server.js";
import { buildXlsx, type XCell } from "./xlsx.js";

/** The most rows and columns one export may hold. */
export const EXPORT_LIMITS = { rows: 100_000, columns: 80, cell: 32_000 };

/** What a page sends. */
export interface TableExport { title: string; columns: string[]; rows: (string | number | null)[][] }

/** Checks an export request and returns it, or throws a 400 with the reason. Pure. */
export function readTableExport(body: unknown): TableExport {
  let b = body;
  if (Buffer.isBuffer(b)) {
    try { b = JSON.parse(b.toString("utf8")); } catch { throw new HttpError(400, "The table to export isn't valid JSON."); }
  }
  const t = (b ?? {}) as Partial<TableExport>;
  const title = typeof t.title === "string" ? t.title.trim().slice(0, 120) : "";
  if (!title) throw new HttpError(400, "Give the table a title.");
  if (!Array.isArray(t.columns) || !t.columns.length || t.columns.length > EXPORT_LIMITS.columns || !t.columns.every((c) => typeof c === "string")) throw new HttpError(400, `Columns must be a list of 1 to ${EXPORT_LIMITS.columns} names.`);
  if (!Array.isArray(t.rows) || t.rows.length > EXPORT_LIMITS.rows) throw new HttpError(400, `Rows must be a list of at most ${EXPORT_LIMITS.rows.toLocaleString("en-GB")}.`);
  const width = t.columns.length;
  const rows = t.rows.map((r) => {
    if (!Array.isArray(r) || r.length > width) throw new HttpError(400, "Each row must be a list no longer than the columns.");
    return r.map((v) => {
      if (v === null || v === undefined) return null;
      if (typeof v === "number") return Number.isFinite(v) ? v : null;
      if (typeof v === "boolean") return v ? "Yes" : "No";
      return String(v).slice(0, EXPORT_LIMITS.cell);
    });
  });
  return { title, columns: t.columns.map((c) => c.slice(0, 200)), rows };
}

/** A safe sheet name and file name from a table's title. Pure. */
export function exportNames(title: string): { sheet: string; file: string } {
  const sheet = title.replace(/[\\/?*[\]:]/g, " ").replace(/\s+/g, " ").trim().slice(0, 31) || "Table";
  const file = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "table";
  return { sheet, file: `${file}.xlsx` };
}

/** Text starting with = + - @ is written as text, so Excel never runs it as a formula. */
const cell = (v: string | number | null): XCell => (typeof v === "string" && /^[=+\-@]/.test(v) ? { v: `'${v}`, s: "text" } : v);

/** One sheet of a table: a title row, the headings, then the rows, with the heading frozen and a filter on. */
function tableSheet(t: TableExport, name?: string) {
  const last = colName(t.columns.length - 1);
  return {
    name: name ?? exportNames(t.title).sheet,
    rows: [[{ v: t.title, s: "title" as const }], t.columns.map((c) => ({ v: c, s: "head" as const })), ...t.rows.map((r) => r.map(cell))],
    freezeRow: 3,
    filter: `A2:${last}${Math.max(t.rows.length, 1) + 2}`,
    widths: t.columns.map((c, i) => Math.min(60, Math.max(10, c.length + 2, ...t.rows.slice(0, 200).map((r) => String(r[i] ?? "").length + 1))))
  };
}

/** The workbook for one table. */
export function tableWorkbook(t: TableExport, brand?: string): Buffer {
  return buildXlsx([tableSheet(t)], { title: t.title, ...(brand ? { brand } : {}) });
}

/** A workbook of several tables, one sheet each (sheet names made unique). Used by pages whose kept result is a few plain tables. */
export function tablesWorkbook(title: string, tables: (TableExport & { sheet: string })[], brand?: string): Buffer {
  const used = new Set<string>();
  const sheets = tables.map((t) => {
    let name = exportNames(t.sheet).sheet;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${exportNames(t.sheet).sheet.slice(0, 27)} (${n})`;
    used.add(name.toLowerCase());
    return tableSheet(t, name);
  });
  return buildXlsx(sheets, { title, ...(brand ? { brand } : {}) });
}

function colName(i: number): string {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}
