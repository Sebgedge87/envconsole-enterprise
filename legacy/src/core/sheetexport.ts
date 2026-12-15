import { buildXlsx, col, type XCell, type XSheet } from "./xlsx.js";

/**
 * Every table the console downloads goes out as an Excel workbook in the console's colours: a navy
 * title, a magenta subtitle with when it was made, a navy header row with white text, a filter on the
 * header, the header kept in view, Red / Amber / Green cells coloured, numbers as numbers and dates as
 * dates. Each export still builds its rows as CSV text (one place per export, also used by the CLI);
 * this turns that text into the workbook.
 */

export const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** Reads CSV text (quoted cells, doubled quotes, CRLF or LF, an optional byte-order mark) into rows. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const s = text.replace(/^﻿/, "");
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (s[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && s[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

/** Ratings and status words that get the matching colour (cells are matched whole, ignoring case). */
const RAG: Record<string, "red" | "amber" | "green" | "info"> = {
  red: "red", amber: "amber", green: "green",
  failed: "red", error: "red", "not permitted": "amber",
  "waiting (suspended)": "amber", "waiting to start over 1 hour": "amber", "running over 2 hours": "amber", "waiting to start": "info",
  succeeded: "green", passed: "green", permitted: "green"
};
const ISO = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;
// Whole numbers and decimals; not IDs or codes with a leading zero, and not longer than Excel keeps exactly.
const NUMBER = /^-?(0|[1-9]\d{0,14})(\.\d+)?$/;

/** An Excel date serial for an ISO date or time, in this machine's time zone (where the console runs). */
function excelDate(iso: string): number {
  const d = new Date(iso.length === 10 ? `${iso}T00:00:00` : iso);
  const local = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds());
  return (local - Date.UTC(1899, 11, 30)) / 86_400_000;
}

/** One CSV value as a styled workbook cell. */
function toCell(raw: string): XCell {
  // The CSV writers put ' before = + - @ so Excel doesn't run it as a formula; a workbook cell is
  // always text, so the ' isn't needed.
  const v = /^'[=+\-@]/.test(raw) ? raw.slice(1) : raw;
  // A web address opens from the cell; the address is shown as it is.
  if (/^https:\/\/[^\s"]+$/.test(v) && v.length < 250) return { f: `HYPERLINK("${v}","${v}")`, v, s: "link" };
  const rag = RAG[v.toLowerCase()];
  if (rag) return { v, s: rag };
  if (NUMBER.test(v)) return { v: Number(v), s: "text" };
  if (ISO.test(v) && !Number.isNaN(Date.parse(v))) return { v: excelDate(v), s: v.length === 10 ? "date" : "dateTime" };
  return v.length > 60 ? { v, s: "wrap" } : v;
}

/** A sheet name Excel accepts: up to 31 characters, none of \ / ? * [ ] : */
const sheetName = (t: string) => t.replace(/[\\/?*[\]:]/g, " ").slice(0, 31).trim() || "Sheet1";

/** One table to put in a workbook: its CSV text (first row the header), a title and an optional subtitle. */
export interface CsvTable {
  csv: string;
  title: string;
  subtitle?: string;
}

/** A branded sheet from CSV text: the title and when it was made above the table, the first CSV row as the header. Column widths follow the content. */
function tableSheet(t: CsvTable, used: Set<string>): XSheet {
  const [head = [], ...body] = parseCsv(t.csv).filter((r) => r.some((c) => c !== ""));
  const made = `Env Console · ${new Date().toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}`;
  const rows: XCell[][] = [
    [{ v: t.title, s: "title" }],
    [{ v: t.subtitle ? `${t.subtitle} · ${made}` : made, s: "subtitle" }],
    [],
    head.map((h) => ({ v: h, s: "head" })),
    ...body.map((r) => r.map(toCell))
  ];
  const cols = Math.max(head.length, ...body.map((r) => r.length), 1);
  const widths = Array.from({ length: cols }, (_, i) => {
    const longest = Math.max((head[i] ?? "").length, ...body.slice(0, 2000).map((r) => (r[i] ?? "").length));
    return Math.min(60, Math.max(10, longest + 2));
  });
  let name = sheetName(t.title);
  for (let k = 2; used.has(name.toLowerCase()); k++) name = `${sheetName(t.title).slice(0, 27)} (${k})`;
  used.add(name.toLowerCase());
  return { name, rows, widths, freezeRow: 5, filter: `A4:${col(cols - 1)}${Math.max(rows.length, 5)}`, tab: "0A4873" };
}

/** A branded workbook with one sheet per table (see the file comment for the look). */
export function tablesWorkbook(tables: CsvTable[], title: string): Buffer {
  const used = new Set<string>();
  return buildXlsx(tables.map((t) => tableSheet(t, used)), { title });
}

/** A branded workbook of one table, from its CSV text. */
export function csvWorkbook(csv: string, title: string, subtitle?: string): Buffer {
  return tablesWorkbook([{ csv, title, subtitle }], title);
}

/** A download's file name with .csv swapped for .xlsx. */
export const xlsxName = (name: string) => name.replace(/\.csv$/i, "") + ".xlsx";
