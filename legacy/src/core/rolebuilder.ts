import { assertGuid, type DataverseClient } from "./dataverse.js";
import { buildXlsx, readXlsx, ref, type XCell, type XSheet } from "./xlsx.js";

/**
 * Role builder: security roles described as a file (an Excel workbook for people, JSON for
 * automation), compared with an environment, and built there by the console rather than by hand in
 * the Dataverse role editor.
 *
 * - A role is a list of tables, each with a level for each of the eight actions (Create, Read, Write,
 *   Delete, Append, Append To, Assign, Share), plus "miscellaneous" privileges that aren't about one
 *   table (Export to Excel, Bulk delete…).
 * - Start points: an existing role (for example Basic User), every custom table (for a role that only
 *   covers them), or nothing; more tables can be added.
 * - planRoles compares the roles with an environment (reads only); applyRoles creates and updates them
 *   (core/rolechanges.ts has the writes, the snapshot and undo).
 *
 * Where it's used: the Role builder page (public/pages/rolebuilder.js) through
 * server/routes/rolebuilder.ts, and `pcx roles`.
 */

/** The eight actions a role grants on a table, in the order the role editor shows them. */
export const ACTIONS = ["Create", "Read", "Write", "Delete", "Append", "AppendTo", "Assign", "Share"] as const;
export type Action = (typeof ACTIONS)[number];
/** How each action is headed in the workbook and on the page. */
export const ACTION_LABEL: Record<Action, string> = { Create: "Create", Read: "Read", Write: "Write", Delete: "Delete", Append: "Append", AppendTo: "Append To", Assign: "Assign", Share: "Share" };

/** Access levels, from none to the whole organisation. */
export const LEVELS = ["None", "User", "Business unit", "Parent: child business units", "Organisation"] as const;
export type Level = (typeof LEVELS)[number];
/** Dataverse's name for each level (a privilege's "depth"). */
export const LEVEL_DEPTH: Record<Exclude<Level, "None">, Depth> = { User: "Basic", "Business unit": "Local", "Parent: child business units": "Deep", Organisation: "Global" };
export type Depth = "Basic" | "Local" | "Deep" | "Global";
const DEPTH_LEVEL: Record<Depth, Level> = { Basic: "User", Local: "Business unit", Deep: "Parent: child business units", Global: "Organisation" };
const DEPTH_BY_NUMBER: Depth[] = ["Basic", "Local", "Deep", "Global"];
/** Written in a cell for an action the table doesn't have (for example Assign on a table the organisation owns). */
export const NOT_APPLICABLE = "n/a";

/** Roles the builder never changes: they must keep full access. */
export const PROTECTED_ROLES = ["System Administrator", "System Customizer"];
/** Miscellaneous privileges worth a second look when given. */
export const HIGH_RISK_MISC: Record<string, string> = {
  prvbulkdelete: "Bulk delete removes many records at once.",
  prvactonbehalfofanotheruser: "Act on behalf of another user lets this role's people make changes as someone else.",
  prvexporttoexcel: "Export to Excel lets people take data out in bulk.",
  prvreadauditsummary: "Reading the audit history shows what everyone changed."
};

/** One table in a role: the level for each action (an action left out is left as it is). */
export interface TableRow {
  /** Logical name, e.g. account. */
  table: string;
  levels: Partial<Record<Action, Level>>;
}

/** One miscellaneous privilege in a role, by its name (e.g. prvExportToExcel). */
export interface MiscRow {
  privilege: string;
  level: Level;
}

/** A role as the workbook describes it. */
export interface RoleSpec {
  name: string;
  description?: string;
  /** Update an existing role, create a new one, or leave it (in the file for reference only). */
  action: "Update" | "Create" | "Leave";
  /** "listed": only what's in the file changes. "exact": privileges not in the file are removed. */
  mode: "listed" | "exact";
  tables: TableRow[];
  misc: MiscRow[];
}

/** One privilege the environment has: which table and action it's for (if any) and the levels it allows. */
export interface PrivilegeInfo {
  id: string;
  name: string;
  table?: string;
  action?: Action;
  /** The levels this privilege can be given at (from the table's or privilege's CanBe… flags). */
  levels: Level[];
}

/** A table the environment has, with its privileges by action. */
export interface TableInfo {
  table: string;
  name: string;
  custom: boolean;
  privileges: Partial<Record<Action, PrivilegeInfo>>;
}

/** What an environment has: its tables and privileges, and its root business unit. */
export interface Catalogue {
  tables: Map<string, TableInfo>;
  /** Every privilege, by ID (lower case). */
  byId: Map<string, PrivilegeInfo>;
  /** Every privilege, by name (lower case). */
  byName: Map<string, PrivilegeInfo>;
  rootBusinessUnit: string;
}

type Row = Record<string, unknown>;

/** A Dataverse "CanBe…" set as the levels it allows. */
function allowedLevels(r: Row, prefix: "CanBe" | "canbe"): Level[] {
  const flags: [string, Level][] = [["Basic", "User"], ["Local", "Business unit"], ["Deep", "Parent: child business units"], ["Global", "Organisation"]];
  const key = (s: string) => (prefix === "CanBe" ? `CanBe${s}` : `canbe${s.toLowerCase()}`);
  return ["None", ...flags.filter(([s]) => r[key(s)] === true).map(([, level]) => level)];
}

/** A privilege type from the Web API (a name, or a number) as an action, if it's one of the eight. */
function actionOf(type: unknown): Action | undefined {
  const byNumber: Record<number, Action> = { 1: "Create", 2: "Read", 3: "Write", 4: "Delete", 5: "Assign", 6: "Share", 7: "Append", 8: "AppendTo" };
  if (typeof type === "number") return byNumber[type];
  return ACTIONS.find((a) => a === type);
}

/** A table's display name from EntityDefinitions. */
function displayName(r: Row): string {
  const d = r.DisplayName as { UserLocalizedLabel?: { Label?: string } } | undefined;
  return d?.UserLocalizedLabel?.Label || String(r.LogicalName);
}

/**
 * Reads an environment's tables with their privileges, every other privilege, and the root business
 * unit. Reads only.
 *
 * Called by: the role builder routes and `pcx roles`.
 */
export async function readCatalogue(client: DataverseClient): Promise<Catalogue> {
  const [entities, privileges, units] = await Promise.all([
    client.get<{ value: Row[] }>("EntityDefinitions?$select=LogicalName,DisplayName,IsCustomEntity,IsIntersect,IsPrivate,Privileges"),
    client.getAll<Row>("privileges?$select=privilegeid,name,canbebasic,canbelocal,canbedeep,canbeglobal"),
    client.get<{ value: Row[] }>("businessunits?$select=businessunitid&$filter=_parentbusinessunitid_value eq null")
  ]);
  const tables = new Map<string, TableInfo>();
  const byId = new Map<string, PrivilegeInfo>();
  for (const e of entities.value) {
    if (e.IsIntersect === true || e.IsPrivate === true) continue;
    const list = (e.Privileges as Row[] | undefined) ?? [];
    if (!list.length) continue;
    const t: TableInfo = { table: String(e.LogicalName), name: displayName(e), custom: e.IsCustomEntity === true, privileges: {} };
    for (const p of list) {
      const action = actionOf(p.PrivilegeType);
      if (!action) continue;
      const info: PrivilegeInfo = { id: String(p.PrivilegeId).toLowerCase(), name: String(p.Name), table: t.table, action, levels: allowedLevels(p, "CanBe") };
      t.privileges[action] = info;
      byId.set(info.id, info);
    }
    tables.set(t.table, t);
  }
  for (const p of privileges) {
    const id = String(p.privilegeid).toLowerCase();
    if (!byId.has(id)) byId.set(id, { id, name: String(p.name), levels: allowedLevels(p, "canbe") });
  }
  const root = String(units.value[0]?.businessunitid ?? "");
  return { tables, byId, byName: new Map([...byId.values()].map((p) => [p.name.toLowerCase(), p])), rootBusinessUnit: root };
}

/** A role in the root business unit (where roles are defined; each business unit has a copy). */
export interface RoleRecord {
  id: string;
  name: string;
  managed: boolean;
}

/** The roles defined in the root business unit, by name (lower case). Reads only. */
export async function rootRoles(client: DataverseClient): Promise<Map<string, RoleRecord>> {
  const rows = await client.getAll<Row>("roles?$select=roleid,name,ismanaged&$filter=_parentroleid_value eq null");
  return new Map(rows.map((r) => [String(r.name).toLowerCase(), { id: String(r.roleid).toLowerCase(), name: String(r.name), managed: r.ismanaged === true }]));
}

/** A role's privileges as privilege ID (lower case) → depth. Reads only. */
export async function currentPrivileges(client: DataverseClient, roleId: string): Promise<Map<string, Depth>> {
  assertGuid(roleId);
  const r = await client.get<{ RolePrivileges: { PrivilegeId: string; Depth: string | number }[] }>(`RetrieveRolePrivilegesRole(RoleId=${roleId})`);
  const out = new Map<string, Depth>();
  for (const p of r.RolePrivileges) {
    const depth = typeof p.Depth === "number" ? DEPTH_BY_NUMBER[p.Depth] : (p.Depth as Depth);
    if (depth) out.set(p.PrivilegeId.toLowerCase(), depth);
  }
  return out;
}

/** The level a depth stands for. */
export const levelOf = (d: Depth | undefined): Level => (d ? DEPTH_LEVEL[d] : "None");

/** Tables sorted by display name, for the workbook and the page. */
const byTableName = (cat: Catalogue) => (a: TableRow, b: TableRow) => (cat.tables.get(a.table)?.name ?? a.table).localeCompare(cat.tables.get(b.table)?.name ?? b.table);

/**
 * A role as it is in the environment, as a spec: every table it has any privilege on, and its
 * miscellaneous privileges. Reads only.
 *
 * Called by: the "start from a role" option and export.
 */
export async function specFromRole(client: DataverseClient, cat: Catalogue, role: RoleRecord): Promise<RoleSpec> {
  const held = await currentPrivileges(client, role.id);
  const rows = new Map<string, TableRow>();
  const misc: MiscRow[] = [];
  for (const [id, depth] of held) {
    const p = cat.byId.get(id);
    if (!p) continue;
    if (p.table && p.action) {
      const row = rows.get(p.table) ?? { table: p.table, levels: {} };
      row.levels[p.action] = levelOf(depth);
      rows.set(p.table, row);
    } else misc.push({ privilege: p.name, level: levelOf(depth) });
  }
  // Every action shown for each table, None where the role doesn't have it.
  for (const row of rows.values()) for (const a of ACTIONS) row.levels[a] ??= "None";
  const tables = [...rows.values()];
  tables.sort(byTableName(cat));
  misc.sort((a, b) => a.privilege.localeCompare(b.privilege));
  return { name: role.name, action: "Update", mode: "listed", tables, misc };
}

/** Every action at None for a table. */
const noneLevels = (): Partial<Record<Action, Level>> => Object.fromEntries(ACTIONS.map((a) => [a, "None"]));

/**
 * A new role covering every custom table, each action at None, ready to fill in. Pure.
 *
 * Called by: the "custom tables only" start point.
 */
export function customTablesSpec(cat: Catalogue, name: string): RoleSpec {
  const tables = [...cat.tables.values()].filter((t) => t.custom).map((t) => ({ table: t.table, levels: noneLevels() }));
  tables.sort(byTableName(cat));
  return { name, action: "Create", mode: "listed", tables, misc: [] };
}

/**
 * The spec with more tables in it, each given the default level per action (where the table allows
 * it; None otherwise). Tables already in the spec are left as they are. Pure.
 *
 * Called by: the table picker.
 */
export function addTables(spec: RoleSpec, cat: Catalogue, tables: string[], defaults: Partial<Record<Action, Level>>): RoleSpec {
  const have = new Set(spec.tables.map((t) => t.table));
  const added = tables
    .filter((t) => !have.has(t) && cat.tables.has(t))
    .map((t) => {
      const info = cat.tables.get(t)!;
      const levels = noneLevels();
      for (const a of ACTIONS) {
        const want = defaults[a] ?? "None";
        if (info.privileges[a]?.levels.includes(want)) levels[a] = want;
      }
      return { table: t, levels };
    });
  const all = [...spec.tables, ...added];
  all.sort(byTableName(cat));
  return { ...spec, tables: all };
}

// ------------------------------------------------------------------ the workbook

const ROLES_SHEET = "Roles";
const MISC_HEADING = "Miscellaneous privileges";
const TABLE_HEADER = ["Table", "Logical name", "Custom", ...ACTIONS.map((a) => ACTION_LABEL[a])];

/** A sheet name for a role: at most 31 characters, without the characters Excel refuses, unique. */
function sheetName(role: string, used: Set<string>): string {
  const base = role.replace(/[[\]:*?/\\]/g, " ").trim().slice(0, 28) || "Role";
  let name = base;
  let n = 2;
  while (used.has(name.toLowerCase())) name = base.slice(0, 26) + " " + String(n++);
  used.add(name.toLowerCase());
  return name;
}

/** One role's sheet: tables × actions, then the miscellaneous privileges. */
function roleSheet(spec: RoleSpec, cat: Catalogue, name: string): XSheet {
  const rows: XCell[][] = [
    [{ v: spec.name, s: "title" }],
    [{ v: "Choose a level in each cell. Add a row for another table (its logical name is enough). n/a: the table doesn't have that action.", s: "note" }],
    TABLE_HEADER.map((v) => ({ v, s: "head" as const }))
  ];
  for (const t of spec.tables) {
    const info = cat.tables.get(t.table);
    const cells = ACTIONS.map((a): XCell => (info && !info.privileges[a] ? { v: NOT_APPLICABLE, s: "muted" } : { v: t.levels[a] ?? "None", s: "input" }));
    rows.push([info?.name ?? t.table, t.table, info?.custom ? "Yes" : "No", ...cells]);
  }
  const lastTableRow = rows.length;
  rows.push([], [{ v: MISC_HEADING, s: "subtitle" }], [{ v: "Privilege", s: "head" }, { v: "Name", s: "head" }, { v: "", s: "head" }, { v: "Level", s: "head" }]);
  const miscStart = rows.length;
  for (const m of spec.misc) rows.push([m.privilege.replace(/^prv/, ""), m.privilege, "", { v: m.level, s: "input" }]);
  // Room to add more miscellaneous privileges by name.
  const miscEnd = rows.length + 20;
  const levelList = [...LEVELS];
  return {
    name,
    rows,
    widths: [34, 30, 9, 12, 12, 12, 12, 12, 12, 12, 12],
    freezeRow: 4,
    filter: `A3:${ref(TABLE_HEADER.length - 1, Math.max(lastTableRow - 1, 3))}`,
    lists: [
      { range: `D4:K${lastTableRow + 200}`, values: [...levelList, NOT_APPLICABLE] },
      { range: `D${miscStart + 1}:D${miscEnd}`, values: levelList }
    ]
  };
}

/** The Roles sheet: one row per role, with what to do with it and where its sheet is. */
function rolesSheet(specs: RoleSpec[], sheets: string[]): XSheet {
  const rows: XCell[][] = [
    [{ v: "Roles", s: "title" }],
    [{ v: "Action: Update changes an existing role, Create makes a new one, Leave ignores it. Mode: Only listed tables changes just what's in the role's sheet; Exact also removes privileges that aren't in it.", s: "note" }],
    ["Role", "Description", "Action", "Mode", "Sheet"].map((v) => ({ v, s: "head" as const })),
    ...specs.map((s, i): XCell[] => [s.name, s.description ?? "", { v: s.action, s: "input" }, { v: s.mode === "exact" ? "Exact" : "Only listed tables", s: "input" }, sheets[i]])
  ];
  return { name: ROLES_SHEET, rows, widths: [34, 40, 12, 20, 30], freezeRow: 4, lists: [{ range: "C4:C200", values: ["Update", "Create", "Leave"] }, { range: "D4:D200", values: ["Only listed tables", "Exact"] }] };
}

/** The Instructions sheet. */
function instructionsSheet(env: string): XSheet {
  const lines = [
    "How to use this workbook",
    `Exported from ${env} on ${new Date().toISOString().slice(0, 10)}.`,
    "1. On the Roles sheet, set each role's Action (Update, Create or Leave) and Mode.",
    "2. On each role's sheet, choose a level for each action: None, User, Business unit, Parent: child business units or Organisation.",
    "3. To add a table, add a row with its logical name in column B (the display name is optional).",
    "4. To add a miscellaneous privilege, add a row under Miscellaneous privileges with its name (for example prvExportToExcel) in column B and a level in column D.",
    "5. To add a role, copy a role's sheet, rename it, and add a row on the Roles sheet with Action Create and the sheet's name.",
    "6. Import the workbook on the Role builder page (or pcx roles plan): nothing changes until you've seen the plan and chosen Apply.",
    "Levels: User = the person's own records; Business unit = their business unit's; Parent: child business units = their business unit and those below it; Organisation = everyone's."
  ];
  return { name: "Instructions", rows: lines.map((v, i) => [{ v, s: i === 0 ? "title" : "wrap" }]), widths: [120] };
}

/**
 * The roles as an Excel workbook: Instructions, Roles, then one sheet per role. Pure.
 *
 * Called by: export (route and `pcx roles export`).
 */
export function rolesWorkbook(specs: RoleSpec[], cat: Catalogue, env: string): Buffer {
  const used = new Set([ROLES_SHEET.toLowerCase(), "instructions"]);
  const names = specs.map((s) => sheetName(s.name, used));
  return buildXlsx([instructionsSheet(env), rolesSheet(specs, names), ...specs.map((s, i) => roleSheet(s, cat, names[i]!))], { title: "Security roles", author: "Env Console" });
}

/** A problem found in a file or a plan; `role` is empty for the whole file. */
export interface Problem {
  role: string;
  message: string;
}

/** A level as written in a cell (any case; a few short forms), or undefined if it isn't one. */
export function parseLevel(text: string): Level | "n/a" | undefined {
  const t = text.trim().toLowerCase();
  if (t === "" || t === "none" || t === "-") return "None";
  if (t === NOT_APPLICABLE) return "n/a";
  const short: Record<string, Level> = { user: "User", basic: "User", bu: "Business unit", "business unit": "Business unit", local: "Business unit", "parent: child business units": "Parent: child business units", "parent: child bu": "Parent: child business units", deep: "Parent: child business units", parent: "Parent: child business units", organisation: "Organisation", organization: "Organisation", org: "Organisation", global: "Organisation" };
  return short[t];
}

/** A role's sheet back to its tables and miscellaneous privileges. */
function readRoleSheet(rows: string[][], role: string, problems: Problem[]): { tables: TableRow[]; misc: MiscRow[] } {
  const header = rows.findIndex((r) => r[0] === "Table" && r[1] === "Logical name");
  if (header < 0) {
    problems.push({ role, message: "The sheet has no Table / Logical name header row." });
    return { tables: [], misc: [] };
  }
  const tables: TableRow[] = [];
  const misc: MiscRow[] = [];
  let inMisc = false;
  for (let r = header + 1; r < rows.length; r++) {
    const row = rows[r] ?? [];
    if (row[0] === MISC_HEADING) {
      inMisc = true;
      continue;
    }
    const name = (row[1] ?? "").trim();
    if (!name || name === "Name") continue;
    if (inMisc) readMiscRow(row, name, role, misc, problems);
    else tables.push(readTableRow(row, name.toLowerCase(), role, problems));
  }
  return { tables, misc };
}

/** One table row: a level per action (cells left as n/a are skipped). */
function readTableRow(row: string[], table: string, role: string, problems: Problem[]): TableRow {
  const levels: Partial<Record<Action, Level>> = {};
  ACTIONS.forEach((a, i) => {
    const text = row[3 + i] ?? "";
    const level = parseLevel(text);
    if (level === undefined) problems.push({ role, message: `${table}, ${ACTION_LABEL[a]}: "${text}" isn't a level.` });
    else if (level !== "n/a") levels[a] = level;
  });
  return { table, levels };
}

/** One miscellaneous privilege row: its name and level. */
function readMiscRow(row: string[], privilege: string, role: string, misc: MiscRow[], problems: Problem[]): void {
  const level = parseLevel(row[3] ?? "");
  if (level === undefined || level === "n/a") problems.push({ role, message: `${privilege}: "${row[3] ?? ""}" isn't a level.` });
  else misc.push({ privilege, level });
}

/** The Roles sheet's rows as role name, description, action, mode and sheet name. */
function readRolesSheet(rows: string[][], problems: Problem[]): { name: string; description: string; action: RoleSpec["action"]; mode: RoleSpec["mode"]; sheet: string }[] {
  const header = rows.findIndex((r) => r[0] === "Role" && r[2] === "Action");
  if (header < 0) {
    problems.push({ role: "", message: "The Roles sheet has no Role / Action header row." });
    return [];
  }
  const out = [];
  for (const row of rows.slice(header + 1)) {
    const name = (row[0] ?? "").trim();
    if (!name) continue;
    const action = ["Update", "Create", "Leave"].find((a) => a.toLowerCase() === (row[2] ?? "").trim().toLowerCase()) as RoleSpec["action"] | undefined;
    if (!action) problems.push({ role: name, message: `Action "${row[2] ?? ""}" should be Update, Create or Leave.` });
    const mode = (row[3] ?? "").trim().toLowerCase() === "exact" ? "exact" : "listed";
    out.push({ name, description: (row[1] ?? "").trim(), action: action ?? "Leave", mode, sheet: (row[4] ?? "").trim() || name } as const);
  }
  return out;
}

/**
 * The roles in a workbook made by rolesWorkbook (and edited in Excel), with any problems reading it.
 * Pure.
 *
 * Called by: import (route and `pcx roles plan|apply`).
 */
export function readRolesWorkbook(file: Buffer): { specs: RoleSpec[]; problems: Problem[] } {
  const sheets = readXlsx(file);
  const problems: Problem[] = [];
  const roles = sheets.find((s) => s.name.toLowerCase() === ROLES_SHEET.toLowerCase());
  if (!roles) return { specs: [], problems: [{ role: "", message: "There's no Roles sheet: export a role from the Role builder to get the layout." }] };
  const specs: RoleSpec[] = [];
  for (const r of readRolesSheet(roles.rows, problems)) {
    const sheet = sheets.find((s) => s.name.toLowerCase() === r.sheet.toLowerCase());
    if (!sheet) {
      problems.push({ role: r.name, message: `There's no sheet called "${r.sheet}".` });
      continue;
    }
    const { tables, misc } = readRoleSheet(sheet.rows, r.name, problems);
    specs.push({ name: r.name, description: r.description || undefined, action: r.action, mode: r.mode, tables, misc });
  }
  return { specs, problems };
}

/**
 * A spec from untrusted JSON (the page or a JSON file), checked for shape. Pure.
 * @throws Error naming what's wrong.
 */
export function specFromJson(v: unknown): RoleSpec {
  const o = (v ?? {}) as Record<string, unknown>;
  const name = typeof o.name === "string" ? o.name.trim() : "";
  if (!name || name.length > 100) throw new Error("Each role needs a name (at most 100 characters)");
  const action = ["Update", "Create", "Leave"].includes(String(o.action)) ? (o.action as RoleSpec["action"]) : "Update";
  const tables = (Array.isArray(o.tables) ? o.tables : []).slice(0, 2000).map((t: Record<string, unknown>) => {
    const levels: Partial<Record<Action, Level>> = {};
    const given = (t?.levels ?? {}) as Record<string, unknown>;
    for (const a of ACTIONS) if (LEVELS.includes(given[a] as Level)) levels[a] = given[a] as Level;
    return { table: String(t?.table ?? "").toLowerCase().slice(0, 100), levels };
  });
  const misc = (Array.isArray(o.misc) ? o.misc : []).slice(0, 1000).filter((m: Record<string, unknown>) => LEVELS.includes(m?.level as Level)).map((m: Record<string, unknown>) => ({ privilege: String(m.privilege ?? "").slice(0, 100), level: m.level as Level }));
  return { name, description: typeof o.description === "string" ? o.description.slice(0, 2000) : undefined, action, mode: o.mode === "exact" ? "exact" : "listed", tables, misc };
}

// ------------------------------------------------------------------ the plan

/** One privilege that would change. */
export interface PrivilegeChange {
  privilegeId: string;
  privilege: string;
  table?: string;
  action?: Action;
  from: Level;
  to: Level;
}

/** What applying one role would do. */
export interface RolePlan {
  role: string;
  description?: string;
  /** The existing role's ID, when there is one. */
  roleId?: string;
  create: boolean;
  managed: boolean;
  mode: RoleSpec["mode"];
  changes: PrivilegeChange[];
  /** The privileges the role would have afterwards (privilege ID → depth). */
  after: Record<string, Depth>;
  /** These stop the role being applied. */
  problems: string[];
  /** Worth reading, but don't stop it. */
  warnings: string[];
}

/** What a spec asks for: privilege ID → the privilege and its level (None to remove). */
type Wanted = Map<string, { info: PrivilegeInfo; level: Level }>;

/** Adds one privilege at a level to `out`, or a problem if the privilege can't have that level. */
function want(out: Wanted, problems: string[], info: PrivilegeInfo, level: Level, where: string): void {
  if (info.levels.includes(level)) {
    out.set(info.id, { info, level });
    return;
  }
  const can = info.levels.filter((l) => l !== "None").join(", ") || "none";
  problems.push(`${where} can't be given at ${level}: it can be ${can}.`);
}

/** One table row's privileges, with problems for an unknown table or a missing action. */
function wantTable(out: Wanted, problems: string[], row: TableRow, cat: Catalogue): void {
  const t = cat.tables.get(row.table);
  if (!t) {
    problems.push(`There's no table "${row.table}" in this environment.`);
    return;
  }
  for (const a of ACTIONS) {
    const level = row.levels[a];
    const info = t.privileges[a];
    if (level === undefined) continue;
    if (info) want(out, problems, info, level, `${t.name}, ${ACTION_LABEL[a]}`);
    else if (level !== "None") problems.push(`${t.name} has no ${ACTION_LABEL[a]} privilege.`);
  }
}

/** The privileges a spec asks for, with problems for anything unknown or not allowed. */
function wanted(spec: RoleSpec, cat: Catalogue, problems: string[]): Wanted {
  const out: Wanted = new Map();
  for (const row of spec.tables) wantTable(out, problems, row, cat);
  for (const m of spec.misc) {
    const info = cat.byName.get(m.privilege.toLowerCase());
    if (info) want(out, problems, info, m.level, m.privilege);
    else problems.push(`There's no privilege "${m.privilege}" in this environment.`);
  }
  return out;
}

/** The privileges afterwards: the current ones with the spec's levels applied (and, in exact mode, nothing else). */
function privilegesAfter(spec: RoleSpec, current: Map<string, Depth>, want: Map<string, { level: Level }>): Map<string, Depth> {
  const after = new Map(spec.mode === "exact" ? [] : current);
  for (const [id, w] of want) {
    if (w.level === "None") after.delete(id);
    else after.set(id, LEVEL_DEPTH[w.level]);
  }
  return after;
}

/** Each privilege whose level differs between before and after. */
function differences(current: Map<string, Depth>, after: Map<string, Depth>, cat: Catalogue): PrivilegeChange[] {
  const ids = new Set([...current.keys(), ...after.keys()]);
  const changes: PrivilegeChange[] = [];
  for (const id of ids) {
    const from = levelOf(current.get(id));
    const to = levelOf(after.get(id));
    if (from === to) continue;
    const info = cat.byId.get(id);
    changes.push({ privilegeId: id, privilege: info?.name ?? id, table: info?.table, action: info?.action, from, to });
  }
  // Tables first (by name, then action in the editor's order), then miscellaneous privileges by name.
  const tableName = (c: PrivilegeChange) => cat.tables.get(c.table ?? "")?.name ?? "";
  const actionIndex = (c: PrivilegeChange) => (c.action ? ACTIONS.indexOf(c.action) : 0);
  return changes.sort((a, b) => Number(!a.table) - Number(!b.table) || tableName(a).localeCompare(tableName(b)) || actionIndex(a) - actionIndex(b) || a.privilege.localeCompare(b.privilege));
}

/** Warnings about the role afterwards: actions without Read, and risky grants being added or raised. */
function warningsFor(after: Map<string, Depth>, changes: PrivilegeChange[], cat: Catalogue): string[] {
  const warnings: string[] = [];
  const level = (t: TableInfo, a: Action) => levelOf(after.get(t.privileges[a]?.id ?? ""));
  for (const t of cat.tables.values()) {
    if (level(t, "Read") !== "None") continue;
    const without = ACTIONS.filter((a) => a !== "Read" && level(t, a) !== "None");
    if (without.length) warnings.push(`${t.name}: ${without.map((a) => ACTION_LABEL[a]).join(", ")} without Read, so people can't open the records.`);
  }
  for (const c of changes) {
    if (LEVELS.indexOf(c.to) <= LEVELS.indexOf(c.from)) continue;
    const risk = HIGH_RISK_MISC[c.privilege.toLowerCase()];
    if (risk) warnings.push(`${c.privilege}: ${risk}`);
    const wide = c.to === "Organisation" && (c.action === "Delete" || c.action === "Assign" || c.action === "Share");
    if (wide) warnings.push(`${cat.tables.get(c.table ?? "")?.name ?? c.table}: ${ACTION_LABEL[c.action!]} at Organisation level lets people do it to everyone's records.`);
  }
  return warnings;
}

/** Problems with the role itself: protected, missing, or already there. */
function roleProblems(spec: RoleSpec, existing: RoleRecord | undefined): string[] {
  if (PROTECTED_ROLES.some((p) => p.toLowerCase() === spec.name.toLowerCase())) return [`${spec.name} isn't changed by the role builder: it must keep full access.`];
  if (spec.action === "Update" && !existing) return [`There's no role called "${spec.name}": set its Action to Create to make it.`];
  if (spec.action === "Create" && existing) return [`There's already a role called "${spec.name}": set its Action to Update, or give the new role another name.`];
  return [];
}

/** Options for planRoles. */
export interface PlanOptions {
  /** The environment's catalogue, when it's already been read. */
  catalogue?: Catalogue;
  /**
   * Break-glass: managed roles that may be changed this time, each typed exactly as the role's name.
   * Without it, managed roles are locked.
   */
  allowManaged?: string[];
}

/**
 * Managed roles (from Microsoft's or another publisher's managed solution) are locked: changing one
 * adds an unmanaged layer over the solution's version. They can be changed in an emergency
 * (break-glass) when the person turns that on and types the role's exact name.
 */
function managedRole(name: string, allowed: string[], problems: string[], warnings: string[]): void {
  if (allowed.includes(name)) {
    warnings.unshift(`Break-glass: ${name} comes from a managed solution, so this change adds an unmanaged layer on top of it. Afterwards, move the fix into the solution and remove the layer (the role's Solution layers › Remove active customizations).`);
    return;
  }
  problems.push(`${name} comes from a managed solution, so it's locked. To change it in an emergency, turn on "Allow changes to managed roles" and type the role's name; otherwise make a separate role that people get alongside it.`);
}

/** The plan for one role. Reads only. */
async function planOne(client: DataverseClient, spec: RoleSpec, existing: RoleRecord | undefined, catalogue: Catalogue, allowManaged: string[]): Promise<RolePlan> {
  const problems = roleProblems(spec, existing);
  const current = existing && !problems.length ? await currentPrivileges(client, existing.id) : new Map<string, Depth>();
  const want = wanted(spec, catalogue, problems);
  const after = privilegesAfter(spec, current, want);
  const changes = differences(current, after, catalogue);
  const warnings = warningsFor(after, changes, catalogue);
  if (existing?.managed && changes.length) managedRole(spec.name, allowManaged, problems, warnings);
  return { role: spec.name, description: spec.description, roleId: existing?.id, create: !existing, managed: existing?.managed ?? false, mode: spec.mode, changes, after: Object.fromEntries(after), problems, warnings };
}

/**
 * What applying the roles would do in this environment, role by role: whether it's created, each
 * privilege added, removed or changed, and any problems (which stop it) or warnings. Reads only.
 *
 * Called by: the role builder routes (import, plan, apply) and `pcx roles plan|apply`.
 */
export async function planRoles(client: DataverseClient, specs: RoleSpec[], o: PlanOptions = {}): Promise<{ plans: RolePlan[]; catalogue: Catalogue }> {
  const catalogue = o.catalogue ?? (await readCatalogue(client));
  const roles = await rootRoles(client);
  const plans: RolePlan[] = [];
  for (const spec of specs.filter((s) => s.action !== "Leave")) plans.push(await planOne(client, spec, roles.get(spec.name.toLowerCase()), catalogue, o.allowManaged ?? []));
  return { plans, catalogue };
}
