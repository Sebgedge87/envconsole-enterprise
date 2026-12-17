/**
 * Role access report: for each security role, every table it can reach with the level for each of
 * the eight actions, a sentence saying what that allows in plain words, and the role's other
 * privileges. Built from the role builder's catalogue (reads only) and rendered as HTML or Excel.
 */
import { buildXlsx, type XCell } from "../../../platform/documents/xlsx.js";
import { ACTIONS, ACTION_LABEL, HIGH_RISK_MISC, specFromRole, type Action, type Catalogue, type Level, type RoleRecord } from "../roles/builder.js";

type Reader = Parameters<typeof specFromRole>[0];

/** What each level reaches, in plain words. */
export const LEVEL_MEANING: Record<Exclude<Level, "None">, string> = {
  Organisation: "every record in the organisation",
  "Parent: child business units": "records in their business unit and the business units below it",
  "Business unit": "records in their business unit",
  User: "records they own, or that are shared with them or their team"
};

/** Each action as a verb. */
const VERB: Record<Action, string> = {
  Create: "create",
  Read: "see",
  Write: "change",
  Delete: "delete",
  Append: "link to other records",
  AppendTo: "have other records linked to",
  Assign: "reassign",
  Share: "share"
};

/** What each action lets people do, for the key. */
export const ACTION_MEANING: Record<Action, string> = {
  Create: "Make new records.",
  Read: "Open and see records.",
  Write: "Change records.",
  Delete: "Delete records.",
  Append: "Link a record to another, for example set a lookup on it.",
  AppendTo: "Let other records be linked to this one, for example choose it in another record's lookup.",
  Assign: "Give records to another owner.",
  Share: "Share records with other people or teams."
};

const ORDER: Level[] = ["Organisation", "Parent: child business units", "Business unit", "User"];
const SCOPE: Record<Exclude<Level, "None">, string> = {
  Organisation: "every record",
  "Parent: child business units": "records in their business unit and the ones below it",
  "Business unit": "records in their business unit",
  User: "their own records and ones shared with them"
};

/** An action the table has no privilege for (for example Share on a table the organisation owns). */
export const NA = "n/a";
/** A level, or n/a where the table has no such privilege. */
export type Cell = Level | typeof NA;

/** Joins words as "a, b and c". */
function list(words: string[], and = "and"): string {
  return words.length < 2 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} ${and} ${words[words.length - 1]}`;
}

/**
 * What a table's levels allow, in plain words, widest reach first, e.g. "Can see every record. Can
 * create and change records in their business unit. Can't delete, reassign or share." Pure.
 */
export function describeAccess(levels: Partial<Record<Action, Cell>>): string {
  const exists = ACTIONS.filter((a) => levels[a] !== NA);
  const held = exists.filter((a) => (levels[a] ?? "None") !== "None");
  if (!held.length) return "No access.";
  if (held.length === exists.length && held.every((a) => levels[a] === "Organisation")) return "Full access to every record.";
  const parts: string[] = [];
  for (const level of ORDER) {
    const verbs = ACTIONS.filter((a) => levels[a] === level).map((a) => VERB[a]);
    if (verbs.length) parts.push(`Can ${list(verbs)} ${SCOPE[level as Exclude<Level, "None">]}.`);
  }
  const missing = exists.filter((a) => (levels[a] ?? "None") === "None").map((a) => VERB[a]);
  if (missing.length) parts.push(`Can't ${list(missing, "or")}.`);
  return parts.join(" ");
}

/** A privilege name such as prvExportToExcel as words: "Export to Excel". Pure. */
export function privilegeWords(name: string): string {
  const words = name.replace(/^prv/i, "").replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z]{1,40})([A-Z][a-z])/g, "$1 $2").trim();
  return words ? words[0]!.toUpperCase() + words.slice(1).replace(/ (To|Of|On|For|And|In|By|A|The) /g, (m) => m.toLowerCase()) : name;
}

/** One table a role can reach. */
export interface AccessTable {
  table: string;
  name: string;
  custom: boolean;
  levels: Record<Action, Cell>;
  allows: string;
}

/** One role's access. */
export interface AccessRole {
  name: string;
  managed: boolean;
  tables: AccessTable[];
  other: { privilege: string; name: string; level: Level; note?: string }[];
}

/** The whole report for one environment. */
export interface AccessReport {
  environment: string;
  at: string;
  roles: AccessRole[];
}

/** Reads each role's privileges and turns them into tables and sentences. Reads only. */
export async function accessReport(dv: Reader, cat: Catalogue, roles: RoleRecord[], environment: string): Promise<AccessReport> {
  const out: AccessRole[] = [];
  for (const role of roles) {
    const spec = await specFromRole(dv, cat, role);
    const tables = spec.tables
      .map((t) => {
        const info = cat.tables.get(t.table);
        const levels = Object.fromEntries(ACTIONS.map((a) => [a, info && !info.privileges[a] ? NA : t.levels[a] ?? "None"])) as Record<Action, Cell>;
        return { table: t.table, name: info?.name ?? t.table, custom: info?.custom ?? false, levels, allows: describeAccess(levels) };
      })
      .filter((t) => ACTIONS.some((a) => t.levels[a] !== "None" && t.levels[a] !== NA));
    const other = spec.misc
      .filter((m) => m.level !== "None")
      .map((m) => ({ privilege: m.privilege, name: privilegeWords(m.privilege), level: m.level, ...(HIGH_RISK_MISC[m.privilege.toLowerCase()] ? { note: HIGH_RISK_MISC[m.privilege.toLowerCase()] } : {}) }));
    out.push({ name: role.name, managed: role.managed, tables, other });
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  return { environment, at: new Date().toISOString(), roles: out };
}

const SHORT: Record<Cell, string> = { [NA]: "n/a", None: "—", User: "User", "Business unit": "BU", "Parent: child business units": "Parent", Organisation: "Org" };
const CLS: Record<Cell, string> = { [NA]: "na", None: "l0", User: "l1", "Business unit": "l2", "Parent: child business units": "l3", Organisation: "l4" };
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const slug = (s: string, i: number) => `r${i}-${s.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40)}`;

/** The report as one self-contained HTML page (no scripts, no outside files). Pure. */
export function accessHtml(r: AccessReport, opts: { client?: string; preparedBy?: string } = {}): string {
  const when = r.at.slice(0, 16).replace("T", " ");
  const key = ORDER.map((l) => `<li><span class="lv ${CLS[l]}">${SHORT[l]}</span> ${esc(LEVEL_MEANING[l as Exclude<Level, "None">].replace(/^./, (c) => c.toUpperCase()))}.</li>`).join("") + `<li><span class="lv l0">—</span> No access.</li><li><span class="lv na">n/a</span> The table has no such privilege.</li>`;
  const actions = ACTIONS.map((a) => `<li><b>${ACTION_LABEL[a]}</b>: ${esc(ACTION_MEANING[a])}</li>`).join("");
  const roles = r.roles.map((x, i) => {
    const rows = x.tables.map((t) => `<tr><th scope="row">${esc(t.name)}<div class="muted mono">${esc(t.table)}${t.custom ? " · custom" : ""}</div></th>${ACTIONS.map((a) => "<td><span class=\"lv " + CLS[t.levels[a]] + "\" title=\"" + esc(t.levels[a]) + "\">" + SHORT[t.levels[a]] + "</span></td>").join("")}<td class="allows">${esc(t.allows)}</td></tr>`).join("");
    const other = x.other.length
      ? `<h3>Other privileges</h3><table class="other"><thead><tr><th>Privilege</th><th>Level</th><th>Note</th></tr></thead><tbody>${x.other.map((o) => "<tr><td>" + esc(o.name) + "<div class=\"muted mono\">" + esc(o.privilege) + "</div></td><td><span class=\"lv " + CLS[o.level] + "\">" + SHORT[o.level] + "</span></td><td>" + (o.note ? ("<span class=\"warn\">" + esc(o.note) + "</span>") : "") + "</td></tr>").join("")}</tbody></table>`
      : "";
    const hi = x.other.filter((o) => o.note).length;
    const textPart = () => {
      if (x.other.length) return " · " + x.other.length + " other privilege" + (x.other.length === 1 ? "" : "s");
      return "";
    };
    const textPart2 = () => {
      if (x.tables.length) return String(x.tables.length) + " table" + (x.tables.length === 1 ? "" : "s");
      return "no tables";
    };
    return `<details class="role" id="${slug(x.name, i)}"><summary><span class="name">${esc(x.name)}</span>${x.managed ? ' <span class="chip">Managed</span>' : ""}
<span class="muted">${textPart2()}${textPart()}${hi ? (" · <span class=\"warn\">" + hi + " high-risk</span>") : ""}</span></summary>
<div class="body">
${x.tables.length ? ("<div class=\"scroll\"><table class=\"grid\"><thead><tr><th>Table</th>" + ACTIONS.map((a) => "<th>" + ACTION_LABEL[a] + "</th>").join("") + "<th>What it allows</th></tr></thead><tbody>" + rows + "</tbody></table></div>") : ""}
${other}</div></details>`;
  }).join("\n");
  return `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Role access · ${esc(r.environment)}</title>
<style>
:root{--ink:#1b1f24;--muted:#5b6470;--line:#d9dee4;--bg:#fff;--head:#f3f5f7;--l0:#eceff2;--l1:#dbeafe;--l2:#bfdbfe;--l3:#60a5fa;--l4:#1d4ed8;--warn:#9a3412}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 "Segoe UI",system-ui,sans-serif;padding:32px max(4vw,16px)}
h1{font-size:30px;margin:0 0 4px}h2{font-size:22px;margin:40px 0 4px;padding-top:12px;border-top:2px solid var(--ink)}h3{font-size:16px;margin:20px 0 6px}
.muted{color:var(--muted);font-size:13px}.mono{font-family:Consolas,monospace}.chip{font-size:12px;border:1px solid var(--line);border-radius:10px;padding:1px 8px;font-weight:400;vertical-align:middle}
.key{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:8px 32px;margin:20px 0;padding:16px;background:var(--head);border-radius:6px}.key ul{margin:0;padding-left:0;list-style:none}.key li{margin:4px 0;font-size:13px}
.scroll{overflow-x:auto}
details.role{border:1px solid var(--line);border-radius:6px;margin:8px 0}details.role>summary{cursor:pointer;padding:10px 14px;display:flex;flex-wrap:wrap;gap:4px 12px;align-items:baseline}
details.role>summary .name{font-size:17px;font-weight:600}details.role[open]>summary{border-bottom:1px solid var(--line);background:var(--head)}details.role .body{padding:4px 14px 14px}
table{border-collapse:collapse;width:100%}th,td{border-bottom:1px solid var(--line);padding:6px 8px;text-align:left;vertical-align:top}thead th{background:var(--head);font-size:13px;white-space:nowrap;position:sticky;top:0}
.grid td{text-align:center;white-space:nowrap}.grid td.allows{text-align:left;white-space:normal;min-width:260px}.grid tbody th{font-weight:600;min-width:160px}
.lv{display:inline-block;min-width:46px;padding:1px 6px;border-radius:4px;font-size:12px;text-align:center;background:var(--l0)}.na{background:none;color:var(--muted)}.l1{background:var(--l1)}.l2{background:var(--l2)}.l3{background:var(--l3);color:#fff}.l4{background:var(--l4);color:#fff}
.warn{color:var(--warn)}
@media print{body{padding:0}details.role[open]{break-before:page}thead th{position:static}}
</style></head><body>
<h1>Role access${opts.client ? (" · " + esc(opts.client)) : ""}</h1>
<p class="muted">Environment ${esc(r.environment)} · ${r.roles.length} role${r.roles.length === 1 ? "" : "s"} · read ${esc(when)} UTC${opts.preparedBy ? (" · prepared by " + esc(opts.preparedBy)) : ""}</p>
<div class="key"><div><h3>Levels</h3><ul>${key}</ul></div><div><h3>Actions</h3><ul>${actions}</ul></div></div>
<h2>Roles</h2><p class="muted">Click a role to see its tables. To print every role, open each one first.</p>
${roles}
</body></html>`;
}

/** The report as a workbook: a summary, every role and table on one filterable sheet, and other privileges. Pure. */
export function accessWorkbook(r: AccessReport): Buffer {
  const H = (t: string): XCell => ({ v: t, s: "head" });
  const lvl = (l: Cell): XCell => {
    const sValue = () => {
      if (l === "Organisation") return "amber";
      if (l === "None" || l === NA) return "muted";
      return "text";
    };
    return ({ v: l, s: sValue() });
  };
  const when = r.at.slice(0, 16).replace("T", " ");
  const tableRows = r.roles.flatMap((x) => x.tables.map((t): XCell[] => [x.name, t.name, t.table, t.custom ? "Yes" : "No", ...ACTIONS.map((a) => lvl(t.levels[a])), { v: t.allows, s: "wrap" }]));
  const otherRows = r.roles.flatMap((x) => x.other.map((o): XCell[] => [x.name, o.name, o.privilege, lvl(o.level), o.note ? { v: o.note, s: "red" } : ""]));
  return buildXlsx([
    {
      name: "Summary",
      rows: [
        [{ v: "Role access", s: "title" }],
        [{ v: `Environment ${r.environment}, read ${when} UTC.`, s: "muted" }],
        [],
        ["Role", "Managed", "Tables reached", "Tables at organisation level for any action", "Tables they can delete from", "Other privileges", "High-risk privileges"].map(H),
        ...r.roles.map((x): XCell[] => [
          x.name,
          x.managed ? "Yes" : "No",
          { v: x.tables.length, s: "num" },
          { v: x.tables.filter((t) => ACTIONS.some((a) => t.levels[a] === "Organisation")).length, s: "num" },
          { v: x.tables.filter((t) => t.levels.Delete !== "None").length, s: "num" },
          { v: x.other.length, s: "num" },
          x.other.filter((o) => o.note).map((o) => o.name).join(", ")
        ])
      ],
      widths: [40, 10, 14, 22, 18, 16, 50],
      freezeRow: 4
    },
    {
      name: "Table access",
      rows: [["Role", "Table", "Logical name", "Custom", ...ACTIONS.map((a) => ACTION_LABEL[a]), "What it allows"].map(H), ...tableRows],
      widths: [32, 28, 24, 8, 13, 13, 13, 13, 13, 13, 13, 13, 80],
      freezeRow: 2,
      ...(tableRows.length ? { filter: `A1:M${tableRows.length + 1}` } : {})
    },
    {
      name: "Other privileges",
      rows: [["Role", "Privilege", "Name", "Level", "Note"].map(H), ...otherRows],
      widths: [32, 36, 36, 16, 60],
      freezeRow: 2,
      ...(otherRows.length ? { filter: `A1:E${otherRows.length + 1}` } : {})
    },
    {
      name: "Key",
      rows: [
        ["Level", "Reaches"].map(H),
        ...ORDER.map((l): XCell[] => [l, LEVEL_MEANING[l as Exclude<Level, "None">]]),
        ["None", "No access."],
        [NA, "The table has no such privilege, for example Share on a table the organisation owns."],
        [],
        ["Action", "Lets people"].map(H),
        ...ACTIONS.map((a): XCell[] => [ACTION_LABEL[a], ACTION_MEANING[a]])
      ],
      widths: [30, 90]
    }
  ], { title: `Role access ${r.environment}` });
}
