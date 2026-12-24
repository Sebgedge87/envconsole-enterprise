/**
 * Duplicate accounts and contacts: active records that share a name, an email address or a phone
 * number, grouped so each group can be opened in Linked records (and later merged through the change
 * route). Reads only, with GET: names, email addresses and phone numbers of active records, nothing else.
 */
import type { Reader } from "../../../platform/connect/contract.js";
import type { Environment } from "../../../platform/directory/directory.js";
import { tablesWorkbook } from "../../../platform/documents/tableexport.js";

/** Records read per table: enough for most clients; the answer says when there were more. */
export const MAX_READ = 20_000;
/** Groups returned per table, largest first. */
const MAX_GROUPS = 500;

/** How the two tables are read. */
export const DUP_TABLES = {
  account: { set: "accounts", id: "accountid", name: "name", email: ["emailaddress1"], phone: ["telephone1"] },
  contact: { set: "contacts", id: "contactid", name: "fullname", email: ["emailaddress1", "emailaddress2"], phone: ["telephone1", "mobilephone"] }
} as const;
export type DupTable = keyof typeof DUP_TABLES;

/** What matched. */
export type MatchKind = "name" | "email" | "phone";

/** One record in a group. */
export interface DupRecord { id: string; name: string; email?: string; phone?: string; modified?: string; url: string }
/** Records that share one value. */
export interface DupGroup { table: DupTable; match: MatchKind; value: string; records: DupRecord[] }
/** The answer for one environment and table. */
export interface DupAnswer {
  environment: { id: string; name: string };
  table: DupTable;
  read: number;
  /** More active records than MAX_READ: only the most recently changed were compared. */
  partial: boolean;
  groups: DupGroup[];
}

// Company endings that don't tell two companies apart.
const SUFFIX = /\b(ltd|limited|plc|llp|llc|inc|incorporated|co|company|corp|corporation|gmbh|bv|sa|the)\b/g;

/** A name as compared: lower case, no punctuation or company endings, single spaces. Empty when too short to compare. Pure. */
export function nameKey(s: string, table: DupTable): string {
  let k = s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/&/g, " and ").replace(/[^a-z0-9 ]+/g, " ");
  if (table === "account") k = k.replace(SUFFIX, " ");
  k = k.replace(/\s+/g, " ").trim();
  return k.length >= 3 ? k : "";
}

/** An email address as compared, or empty. Pure. */
export function emailKey(s: string): string {
  const k = s.trim().toLowerCase();
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(k) ? k : "";
}

/** A phone number as compared: its last ten digits (so +44 and 0 forms match), or empty under seven digits. Pure. */
export function phoneKey(s: string): string {
  const d = s.replace(/\D+/g, "");
  return d.length >= 7 ? d.slice(-10) : "";
}

type Row = Record<string, unknown>;

/** Groups rows that share a key. A group of the same records already found by a stronger match is left out. Pure. */
export function findDuplicates(rows: Row[], table: DupTable, url: (id: string) => string): DupGroup[] {
  const T = DUP_TABLES[table];
  const rec = (r: Row): DupRecord => {
    const email = T.email.map((f) => r[f]).find(Boolean), phone = T.phone.map((f) => r[f]).find(Boolean);
    return { id: String(r[T.id]), name: String(r[T.name] || "(no name)"), ...(email ? { email: String(email) } : {}), ...(phone ? { phone: String(phone) } : {}), ...(r.modifiedon ? { modified: String(r.modifiedon) } : {}), url: url(String(r[T.id])) };
  };
  const keys: [MatchKind, (r: Row) => string[]][] = [
    ["email", (r) => T.email.map((f) => emailKey(String(r[f] ?? ""))).filter(Boolean)],
    ["phone", (r) => T.phone.map((f) => phoneKey(String(r[f] ?? ""))).filter(Boolean)],
    ["name", (r) => [nameKey(String(r[T.name] ?? ""), table)].filter(Boolean)]
  ];
  const seen = new Set<string>();
  const groups: DupGroup[] = [];
  for (const [match, keyOf] of keys) {
    const by = new Map<string, Row[]>();
    for (const r of rows) for (const k of new Set(keyOf(r))) { const list = by.get(k) ?? []; list.push(r); by.set(k, list); }
    for (const [value, list] of by) {
      if (list.length < 2) continue;
      const ids = list.map((r) => String(r[T.id])).sort().join(",");
      if (seen.has(ids)) continue;
      seen.add(ids);
      groups.push({ table, match, value, records: list.map(rec) });
    }
  }
  const strength: Record<MatchKind, number> = { email: 0, phone: 1, name: 2 };
  return groups.sort((a, b) => b.records.length - a.records.length || strength[a.match] - strength[b.match] || a.value.localeCompare(b.value)).slice(0, MAX_GROUPS);
}

/** Reads the active records of one table and finds the duplicates. */
export async function readDuplicates(dv: Reader, e: Environment, table: DupTable, url: (id: string) => string): Promise<DupAnswer> {
  const T = DUP_TABLES[table];
  const select = [T.id, T.name, ...T.email, ...T.phone, "modifiedon"].join(",");
  const rows = await dv.all<Row>(`${T.set}?$select=${select}&$filter=statecode eq 0&$orderby=modifiedon desc`, MAX_READ + 1);
  return { environment: { id: e.id, name: e.name }, table, read: Math.min(rows.length, MAX_READ), partial: rows.length > MAX_READ, groups: findDuplicates(rows.slice(0, MAX_READ), table, url) };
}

/** The duplicates as a workbook: one row per record, grouped. */
export function duplicatesWorkbook(a: DupAnswer, brand?: string): Buffer {
  const how: Record<MatchKind, string> = { email: "Same email", phone: "Same phone", name: "Same name" };
  return tablesWorkbook(`Duplicate ${a.table}s`, [{
    sheet: "Duplicates", title: `Duplicate ${a.table}s in ${a.environment.name}${a.partial ? ` (the ${a.read.toLocaleString("en-GB")} most recently changed)` : ""}`,
    columns: ["Group", "Match", "Value", "Name", "Email", "Phone", "Last changed", "Id"],
    rows: a.groups.flatMap((g, i) => g.records.map((r) => [i + 1, how[g.match], g.value, r.name, r.email ?? "", r.phone ?? "", r.modified?.slice(0, 10) ?? "", r.id]))
  }], brand);
}
