import { existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { pcxRoot } from "./clients.js";
import type { TokenSource } from "./auth.js";
import type { EnvConfig } from "./config.js";
import type { DataverseClient } from "./dataverse.js";
import { compareVersions, listSolutions } from "./solutions.js";
import { listConnectionRefs, listEnvVars } from "./configdata.js";
import { odataString } from "./dataverse.js";
import { changeState, checkPolicy, requireReason } from "./components.js";
import { PolicyError } from "./errors.js";
import { requireAccess } from "./access.js";
import { setAudit } from "./audit.js";
import { setEnvVarValue } from "./configdata.js";
import { appendAction } from "./actionLog.js";
import { FileStore, type Store } from "./store.js";
import { readSecure, writeSecure } from "./secure.js";

/**
 * Environment build checklists: a list of things that should be in place in an environment,
 * checked automatically where the console can see them (Dataverse, Azure, Entra) and confirmed
 * by hand where it can't (SSIS, on-premises servers, DNS…). Everything here only reads.
 */

// ------------------------------------------------------------------ checklist file format

export type CheckSpec =
  | { type: "manual" }
  | { type: "setting"; field: string; equals?: unknown; notEmpty?: boolean }
  | { type: "solution"; uniqueName: string; minVersion?: string; managed?: boolean }
  | { type: "envvar"; schemaName: string; equals?: string }
  | { type: "connref"; logicalName?: string }
  | { type: "role"; name: string }
  | { type: "team"; name: string; entraGroup?: boolean; roles?: string[] }
  | { type: "appuser"; applicationId: string; roles?: string[] }
  | { type: "user"; domainName: string; roles?: string[] }
  | { type: "flow"; name: string; on?: boolean }
  | { type: "workflow"; name: string; on?: boolean }
  | { type: "step"; name: string; on?: boolean }
  | { type: "tableaudit"; table: string; on?: boolean }
  | { type: "query"; path: string; min?: number; max?: number }
  | { type: "azure"; subscriptionId: string; resourceGroup: string; resourceType?: string; name?: string; apiVersion?: string; expect?: Record<string, unknown> }
  | { type: "entraapp"; appId: string };

export interface ChecklistItem {
  id: string;
  title: string;
  /** How to do it or how to confirm it (shown to whoever works through the list). */
  guidance?: string;
  /** Only for these environments (short names); all when left out. */
  only?: string[];
  check: CheckSpec;
}

export interface Checklist {
  id: string;
  name: string;
  description?: string;
  version?: string;
  /** Values for {placeholders} in checks: "*" for every environment, or per short name. */
  values?: Record<string, Record<string, string>>;
  sections: { title: string; items: ChecklistItem[] }[];
  /** Where it was loaded from. */
  file?: string;
}

const TYPES = new Set(["manual", "setting", "solution", "envvar", "connref", "role", "team", "appuser", "user", "flow", "workflow", "step", "tableaudit", "query", "azure", "entraapp"]);
const ID_RE = /^[A-Za-z0-9_.-]{1,80}$/;

/** A checklist file that isn't valid, or a bad answer, with a message saying what's wrong and where. */
export class ChecklistError extends Error {}

/** Checks a checklist (from a JSON or CSV file) has a name, sections and items with known check types and unique IDs, and returns it tidied. Throws a ChecklistError otherwise. */
export function validateChecklist(input: unknown, file?: string): Checklist {
  const c = input as Partial<Checklist>;
  const where = file ? ` in ${basename(file)}` : "";
  if (!c || typeof c !== "object") throw new ChecklistError(`A checklist must be a JSON object${where}`);
  if (typeof c.name !== "string" || !c.name.trim()) throw new ChecklistError(`The checklist needs a "name"${where}`);
  const id = typeof c.id === "string" && ID_RE.test(c.id) ? c.id : (file ? basename(file, ".json") : c.name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  if (!Array.isArray(c.sections) || !c.sections.length) throw new ChecklistError(`The checklist needs "sections"${where}`);
  const seen = new Set<string>();
  for (const [si, s] of c.sections.entries()) {
    if (!s || typeof s.title !== "string" || !Array.isArray(s.items)) throw new ChecklistError(`sections[${si}] needs a "title" and "items"${where}`);
    for (const [ii, it] of s.items.entries()) {
      const at = `sections[${si}].items[${ii}]${where}`;
      if (!it || typeof it.id !== "string" || !ID_RE.test(it.id)) throw new ChecklistError(`${at} needs an "id" (letters, digits, - _ .)`);
      if (seen.has(it.id)) throw new ChecklistError(`Duplicate item id "${it.id}"${where}`);
      seen.add(it.id);
      if (typeof it.title !== "string" || !it.title.trim()) throw new ChecklistError(`${at} needs a "title"`);
      if (!it.check || !TYPES.has((it.check as { type: string }).type)) throw new ChecklistError(`${at} has an unknown check type "${(it.check as { type?: string })?.type}". Use one of: ${[...TYPES].join(", ")}`);
    }
  }
  return { ...(c as Checklist), id, file };
}

/** The checklist that ships with the console. */
export const TEMPLATE_DIR = fileURLToPath(new URL("../../../../legacy/docs/checklists/", import.meta.url));
/** Checklist templates are shared by every client (see clients.ts). */
export const checklistDir = () => process.env.PCX_CHECKLIST_DIR || join(pcxRoot(), "checklists");

// ------------------------------------------------------------------ reading checklist files (JSON or CSV)

/** Splits CSV text into rows (quoted fields, commas, new lines inside quotes, "" escapes). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const src = text.replace(/^\uFEFF/, "");
  // Excel uses ";" instead of "," in some regions: go by the header row.
  const header = src.split(/\r?\n/, 1)[0] ?? "";
  const delim = header.includes(";") && !header.includes(",") ? ";" : ",";
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delim) { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((c) => c.trim())) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim())) rows.push(row);
  return rows;
}

const HEADERS: Record<string, string[]> = {
  section: ["section", "area", "category", "group", "stage"],
  id: ["id", "ref", "reference", "key"],
  title: ["title", "item", "check", "task", "description", "name", "step"],
  guidance: ["guidance", "notes", "how", "how to check", "details", "instructions"],
  only: ["only", "environments", "envs", "applies to"],
  check: ["check json", "automatic check", "check definition", "json"]
};

/**
 * Turns a spreadsheet saved as CSV into a checklist. One row per item. Columns (any order, any case):
 * Section, Title (or Item/Task), and optionally ID, Guidance (or Notes), Only (e.g. "UAT; PROD"),
 * and "Check JSON" with an automatic check such as {"type":"setting","field":"isauditenabled","equals":true}.
 * Rows without a check become manual items.
 */
export function checklistFromCsv(text: string, fileName = "checklist.csv"): Checklist {
  const rows = parseCsv(text);
  if (rows.length < 2) throw new ChecklistError("The CSV needs a header row and at least one item.");
  const head = rows[0]!.map((h) => h.trim().toLowerCase());
  const col = (key: string) => head.findIndex((h) => HEADERS[key]!.includes(h));
  const cTitle = col("title");
  if (cTitle < 0) throw new ChecklistError(`The CSV needs a "Title" (or "Item") column. Found: ${rows[0]!.join(", ")}`);
  const cSection = col("section"), cId = col("id"), cGuide = col("guidance"), cOnly = col("only"), cCheck = col("check");
  const sections = new Map<string, ChecklistItem[]>();
  const used = new Set<string>();
  for (const [r, cells] of rows.slice(1).entries()) {
    const title = (cells[cTitle] ?? "").trim();
    if (!title) continue;
    const section = (cSection >= 0 ? cells[cSection]?.trim() : "") || "Checklist";
    let id = (cId >= 0 ? cells[cId]?.trim() : "") || title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || `item-${r + 1}`;
    id = id.replace(/[^A-Za-z0-9_.-]/g, "-");
    let k = 2;
    while (used.has(id)) id = `${id.replace(/-\d+$/, "")}-${k++}`;
    used.add(id);
    let check: CheckSpec = { type: "manual" };
    const raw = cCheck >= 0 ? cells[cCheck]?.trim() : "";
    if (raw) {
      try {
        check = JSON.parse(raw) as CheckSpec;
      } catch {
        throw new ChecklistError(`Row ${r + 2}: the check isn't valid JSON: ${raw.slice(0, 80)}`);
      }
    }
    const only = cOnly >= 0 ? (cells[cOnly] ?? "").split(/[;,|]/).map((x) => x.trim()).filter(Boolean) : [];
    const item: ChecklistItem = { id, title, check };
    const guidance = cGuide >= 0 ? cells[cGuide]?.trim() : "";
    if (guidance) item.guidance = guidance;
    if (only.length) item.only = only;
    if (!sections.has(section)) sections.set(section, []);
    sections.get(section)!.push(item);
  }
  const name = basename(fileName).replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ").trim() || "Imported checklist";
  return validateChecklist({ name, sections: [...sections.entries()].map(([title, items]) => ({ title, items })) }, fileName.replace(/\.csv$/i, ".json"));
}

/** Reads a checklist file: JSON, or CSV exported from a spreadsheet. */
export function readChecklistFile(file: string): Checklist {
  const text = readSecure(file);
  const c = file.toLowerCase().endsWith(".csv") ? checklistFromCsv(text, file) : validateChecklist(JSON.parse(text), file);
  return { ...c, file };
}

const isList = (f: string) => /\.(json|csv)$/i.test(f);

/**
 * Every checklist: the shipped templates, your folder (~/.pcx/checklists), then any folders or files
 * you pointed the console at (later ones win on the same id).
 */
export function listChecklists(extraPaths: string[] = []): { lists: Checklist[]; errors: string[] } {
  const lists = new Map<string, Checklist>();
  const errors: string[] = [];
  const files: string[] = [];
  for (const p of [TEMPLATE_DIR, checklistDir(), ...extraPaths]) {
    try {
      if (!existsSync(p)) {
        if (extraPaths.includes(p)) errors.push(`${p}: not found (check the path, or that the drive or synced folder is available)`);
        continue;
      }
      if (statSync(p).isDirectory()) files.push(...readdirSync(p).filter(isList).map((f) => join(p, f)));
      else if (isList(p)) files.push(p);
    } catch (e) {
      errors.push(`${p}: ${(e as Error).message}`);
    }
  }
  for (const f of files) {
    try {
      const c = readChecklistFile(f);
      lists.set(c.id, c);
    } catch (e) {
      errors.push(`${basename(f)}: ${(e as Error).message}`);
    }
  }
  return { lists: [...lists.values()].sort((a, b) => a.name.localeCompare(b.name)), errors };
}

/** Loads a checklist by its ID (from the checklist folders) or from a file path. */
export function loadChecklist(idOrFile: string, extraPaths: string[] = []): Checklist {
  if (isList(idOrFile) && existsSync(idOrFile)) return readChecklistFile(idOrFile);
  const all = listChecklists(extraPaths).lists;
  const found = all.find((c) => c.id === idOrFile);
  if (!found) throw new ChecklistError(`No checklist "${idOrFile}". Available: ${all.map((c) => c.id).join(", ") || "none"}`);
  return found;
}

/** Saves an uploaded checklist (JSON or CSV text) into your folder as JSON. */
export function importChecklist(content: string, fileName: string, opts: { replace?: boolean } = {}): { checklist: Checklist; file: string; replaced: boolean } {
  if (content.length > 2_000_000) throw new ChecklistError("That file is too big for a checklist (2 MB at most).");
  let parsed: Checklist;
  try {
    parsed = fileName.toLowerCase().endsWith(".csv") ? checklistFromCsv(content, fileName) : validateChecklist(JSON.parse(content), fileName);
  } catch (e) {
    if (e instanceof ChecklistError) throw e;
    throw new ChecklistError(`That isn't a valid checklist file: ${(e as Error).message}`);
  }
  const dir = checklistDir();
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${parsed.id}.json`);
  const replaced = existsSync(file);
  if (replaced && !opts.replace) throw new ChecklistError(`A checklist with the id "${parsed.id}" already exists. Replace it?`);
  const { file: _f, ...rest } = parsed;
  writeSecure(file, JSON.stringify(rest, null, 2) + "\n");
  return { checklist: { ...parsed, file }, file, replaced };
}

/** A checklist as JSON text, for downloading and editing. */
export function checklistJson(c: Checklist): string {
  const { file: _f, ...rest } = c;
  return JSON.stringify(rest, null, 2) + "\n";
}

/** Copies a checklist into your folder under a new id, ready to edit for a client. */
export function copyChecklist(from: Checklist, id: string, name?: string): string {
  if (!ID_RE.test(id)) throw new ChecklistError("The new id can use letters, digits, - _ and .");
  const dir = checklistDir();
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${id}.json`);
  if (existsSync(file)) throw new ChecklistError(`${file} already exists`);
  const { file: _f, ...rest } = from;
  writeSecure(file, JSON.stringify({ ...rest, id, name: name ?? `${from.name} (copy)` }, null, 2) + "\n");
  return file;
}

// ------------------------------------------------------------------ manual answers

export type ManualStatus = "done" | "na" | "pending";
export interface ManualAnswer {
  status: ManualStatus;
  note?: string;
  by?: string;
  at: string;
}

/**
 * Answers are kept in the console's store (files on your machine, Azure Table Storage on the hosted
 * site), one record per item, for one checklist version in one environment. The environment is known
 * by its address, which belongs to one tenant, so two clients' "UAT" never share answers; a new version
 * of a checklist starts with fresh answers.
 */
const answersOf = (list: Pick<Checklist, "id" | "version">, env: Pick<EnvConfig, "url">) =>
  `checklist|${list.id}@${list.version || "1"}|${new URL(env.url).hostname.toLowerCase()}`;

/** The manual answers (done, not applicable, to do) for one checklist version in one environment, by item ID, from the console's store. */
export async function loadAnswers(store: Store, list: Pick<Checklist, "id" | "version">, env: Pick<EnvConfig, "url">): Promise<Record<string, ManualAnswer>> {
  const rows = await store.listRecords<ManualAnswer>(answersOf(list, env), 5000);
  return Object.fromEntries(rows.map((r) => [r.id, r.data]));
}

/** Saves one manual answer (status, note, who, when) for an item in one environment, in the console's store. Returns what was saved. */
export async function saveAnswer(store: Store, list: Pick<Checklist, "id" | "version">, env: Pick<EnvConfig, "url">, item: string, answer: Omit<ManualAnswer, "at">): Promise<ManualAnswer> {
  if (!ID_RE.test(item)) throw new ChecklistError("Bad item id");
  if (!["done", "na", "pending"].includes(answer.status)) throw new ChecklistError("status must be done, na or pending");
  const a: ManualAnswer = { status: answer.status, note: answer.note?.slice(0, 1000) || undefined, by: answer.by, at: new Date().toISOString() };
  await store.putRecord(answersOf(list, env), item, a);
  return a;
}

// ------------------------------------------------------------------ running

export type ItemStatus = "pass" | "fail" | "manual" | "done" | "na" | "skipped";

export interface ItemResult {
  id: string;
  section: string;
  title: string;
  type: CheckSpec["type"];
  status: ItemStatus;
  /** What was found. */
  detail: string;
  guidance?: string;
  answer?: ManualAnswer;
  /** For a failed item the console can put right: what Fix would do. */
  fix?: string;
}

export interface ChecklistRun {
  checklist: string;
  checklistName: string;
  env: string;
  label: string;
  url: string;
  ranAt: string;
  items: ItemResult[];
  totals: Record<ItemStatus, number>;
}

/** Azure Resource Manager and Microsoft Graph, read through the same sign-in. */
export const ARM = "https://management.azure.com";
/** Microsoft Graph's address, for the checklist's Entra checks (read-only). */
export const GRAPH = "https://graph.microsoft.com";

type FetchLike = (url: string, init: { method: string; headers: Record<string, string> }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

export interface RunOptions {
  /** Token source that can also give Azure (management.azure.com) and Graph tokens; local mode only. */
  cloudTokens?: TokenSource;
  fetchImpl?: FetchLike;
  now?: Date;
  /** Where manual answers are kept (files in the client's folder unless given). */
  store?: Store;
}

class Skip extends Error {}

/** Fills {placeholders} from the checklist's values ("*" then the environment's own). */
function fill<T>(spec: T, values: Record<string, string>): T {
  const missing = new Set<string>();
  const text = JSON.stringify(spec).replace(/\{([A-Za-z0-9_.]+)\}/g, (m, k: string) => {
    if (values[k] !== undefined && values[k] !== "") return values[k]!.replace(/["\\]/g, "");
    missing.add(k);
    return m;
  });
  if (missing.size) throw new Skip(`Needs a value for ${[...missing].map((k) => `{${k}}`).join(", ")} for this environment (add it under "values" in the checklist).`);
  return JSON.parse(text) as T;
}

const lower = (s?: string | null) => (s ?? "").toLowerCase();
const safeName = (s: string) => {
  if (!s || s.length > 200) throw new Skip("Missing or too long a name");
  return odataString(s);
};

async function cloudGet(base: string, path: string, opts: RunOptions): Promise<{ status: number; body: unknown }> {
  if (!opts.cloudTokens) throw new Skip(base === ARM ? "Azure checks need the console running on your machine, signed in with an account that can read the subscription." : "Entra checks need the console running on your machine.");
  const url = new URL(path, base);
  if (url.origin !== base) throw new Skip("Refusing a link outside Azure");
  let token: string;
  try {
    token = await opts.cloudTokens.token(`${base}/`);
  } catch (e) {
    throw new Skip(`Couldn't get an ${base === ARM ? "Azure" : "Entra"} token: ${(e as Error).message.split("\n")[0]}`);
  }
  const res = await (opts.fetchImpl ?? (globalThis.fetch as unknown as FetchLike))(url.toString(), { method: "GET", headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } });
  const text = await res.text();
  let body: unknown = undefined;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    body = text;
  }
  if (res.status === 401 || res.status === 403) throw new Skip(`No access (${res.status}). The account needs Reader on the ${base === ARM ? "subscription or resource group" : "directory"}.`);
  return { status: res.status, body };
}

const getPath = (o: unknown, path: string): unknown => path.split(".").reduce<unknown>((x, k) => (x && typeof x === "object" ? (x as Record<string, unknown>)[k] : undefined), o);
const segment = (s: string, what: string) => {
  if (!/^[A-Za-z0-9._()-]{1,90}$/.test(s)) throw new Skip(`Not a valid ${what}: ${s}`);
  return s;
};

async function runCheck(client: DataverseClient, spec: CheckSpec, opts: RunOptions): Promise<{ ok: boolean; detail: string; canFix?: boolean }> {
  switch (spec.type) {
    case "setting": {
      if (!/^[a-z0-9_]+$/.test(spec.field)) throw new Skip(`Not a valid organisation setting: ${spec.field}`);
      const r = await client.get<{ value: Record<string, unknown>[] }>(`organizations?$select=${spec.field}`);
      const v = r.value[0]?.[spec.field];
      const shown = r.value[0]?.[`${spec.field}@OData.Community.Display.V1.FormattedValue`] ?? v;
      if (spec.notEmpty) return { ok: v !== null && v !== undefined && v !== "", detail: `${spec.field} is ${JSON.stringify(shown)}` };
      return { ok: JSON.stringify(v) === JSON.stringify(spec.equals), detail: `${spec.field} is ${JSON.stringify(shown)} (expected ${JSON.stringify(spec.equals)})`, canFix: spec.equals !== undefined };
    }
    case "solution": {
      const s = (await listSolutions(client)).find((x) => lower(x.uniqueName) === lower(spec.uniqueName));
      if (!s) return { ok: false, detail: `${spec.uniqueName} is not installed` };
      const problems: string[] = [];
      if (spec.minVersion && compareVersions(s.version, spec.minVersion) < 0) problems.push(`version ${s.version} is below ${spec.minVersion}`);
      if (spec.managed !== undefined && s.isManaged !== spec.managed) problems.push(s.isManaged ? "it is managed" : "it is unmanaged");
      return { ok: !problems.length, detail: `${s.friendlyName} ${s.version} (${s.isManaged ? "managed" : "unmanaged"})${problems.length ? `: ${problems.join("; ")}` : ""}` };
    }
    case "envvar": {
      const v = (await listEnvVars(client)).find((x) => lower(x.schemaName) === lower(spec.schemaName));
      if (!v) return { ok: false, detail: `${spec.schemaName} doesn't exist` };
      if (v.secret) return { ok: true, detail: `${spec.schemaName} is a Key Vault secret (value not read)` };
      if (spec.equals !== undefined) return { ok: v.effective === spec.equals, detail: `${spec.schemaName} = ${JSON.stringify(v.effective ?? "")}${v.effective === spec.equals ? "" : ` (expected ${JSON.stringify(spec.equals)})`}`, canFix: true };
      return { ok: !v.missing, detail: v.missing ? `${spec.schemaName} has no value` : `${spec.schemaName} = ${JSON.stringify(v.effective)}` };
    }
    case "connref": {
      const refs = await listConnectionRefs(client);
      if (spec.logicalName) {
        const r = refs.find((x) => lower(x.logicalName) === lower(spec.logicalName));
        if (!r) return { ok: false, detail: `${spec.logicalName} doesn't exist` };
        return { ok: r.connected, detail: `${r.displayName} is ${r.connected ? "connected" : "not connected"}` };
      }
      const open = refs.filter((r) => !r.connected);
      return { ok: !open.length, detail: open.length ? `Not connected: ${open.map((r) => r.displayName).join(", ")}` : `All ${refs.length} connection references are connected` };
    }
    case "role": {
      const r = await client.get<{ value: { name: string }[] }>(`roles?$select=name&$filter=name eq ${safeName(spec.name)} and _parentroleid_value eq null`);
      return { ok: r.value.length > 0, detail: r.value.length ? `Role ${spec.name} exists` : `Role ${spec.name} doesn't exist` };
    }
    case "team": {
      const r = await client.get<{ value: { name: string; teamtype?: number; teamroles_association?: { name: string }[] }[] }>(
        `teams?$select=name,teamtype&$expand=teamroles_association($select=name)&$filter=name eq ${safeName(spec.name)}`
      );
      const t = r.value[0];
      if (!t) return { ok: false, detail: `Team ${spec.name} doesn't exist` };
      const problems: string[] = [];
      if (spec.entraGroup && t.teamtype !== 2 && t.teamtype !== 3) problems.push("it isn't linked to an Entra group");
      const has = new Set((t.teamroles_association ?? []).map((x) => lower(x.name)));
      const missing = (spec.roles ?? []).filter((x) => !has.has(lower(x)));
      if (missing.length) problems.push(`missing roles: ${missing.join(", ")}`);
      return { ok: !problems.length, detail: `Team ${t.name}${problems.length ? `: ${problems.join("; ")}` : " is set up"}`, canFix: missing.length > 0 && problems.length === 1 };
    }
    case "appuser":
    case "user": {
      const filter = spec.type === "appuser" ? `applicationid eq ${segment(spec.applicationId, "application ID")}` : `domainname eq ${safeName(spec.domainName)}`;
      const r = await client.get<{ value: { fullname?: string; isdisabled?: boolean; systemuserroles_association?: { name: string }[] }[] }>(
        `systemusers?$select=fullname,isdisabled&$expand=systemuserroles_association($select=name)&$filter=${filter}`
      );
      const u = r.value[0];
      const who = spec.type === "appuser" ? `Application user ${spec.applicationId}` : spec.domainName;
      if (!u) return { ok: false, detail: `${who} doesn't exist in this environment` };
      const problems: string[] = [];
      if (u.isdisabled) problems.push("disabled");
      const has = new Set((u.systemuserroles_association ?? []).map((x) => lower(x.name)));
      const missing = (spec.roles ?? []).filter((x) => !has.has(lower(x)));
      if (missing.length) problems.push(`missing roles: ${missing.join(", ")}`);
      return { canFix: !u.isdisabled && missing.length > 0, ok: !problems.length, detail: `${u.fullname ?? who}${problems.length ? `: ${problems.join("; ")}` : ` has ${[...has].length ? (u.systemuserroles_association ?? []).map((x) => x.name).join(", ") : "no roles"}`}` };
    }
    case "flow":
    case "workflow": {
      const cat = spec.type === "flow" ? " and category eq 5" : "";
      const r = await client.get<{ value: { name: string; statecode: number }[] }>(`workflows?$select=name,statecode&$filter=name eq ${safeName(spec.name)} and type eq 1${cat}`);
      const w = r.value[0];
      if (!w) return { ok: false, detail: `${spec.name} doesn't exist` };
      const on = w.statecode === 1;
      const want = spec.on ?? true;
      return { ok: on === want, detail: `${w.name} is ${on ? "on" : "off"}`, canFix: true };
    }
    case "step": {
      const r = await client.get<{ value: { name: string; statecode: number }[] }>(`sdkmessageprocessingsteps?$select=name,statecode&$filter=name eq ${safeName(spec.name)}`);
      const s = r.value[0];
      if (!s) return { ok: false, detail: `Step ${spec.name} isn't registered` };
      const on = s.statecode === 0;
      return { ok: on === (spec.on ?? true), detail: `${s.name} is ${on ? "on" : "off"}`, canFix: true };
    }
    case "tableaudit": {
      if (!/^[a-z0-9_]+$/.test(spec.table)) throw new Skip(`Not a valid table: ${spec.table}`);
      const t = await client.get<{ IsAuditEnabled?: { Value?: boolean } }>(`EntityDefinitions(LogicalName='${spec.table}')?$select=IsAuditEnabled`);
      const on = t.IsAuditEnabled?.Value === true;
      return { ok: on === (spec.on ?? true), detail: `Auditing on ${spec.table} is ${on ? "on" : "off"}`, canFix: true };
    }
    case "query": {
      const rows = await client.getAll<unknown>(spec.path, 5000);
      const min = spec.min ?? 1;
      const ok = rows.length >= min && (spec.max === undefined || rows.length <= spec.max);
      return { ok, detail: `${rows.length} matching record${rows.length === 1 ? "" : "s"} (expected ${spec.max !== undefined ? `${min} to ${spec.max}` : `at least ${min}`})` };
    }
    case "azure": {
      const sub = segment(spec.subscriptionId, "subscription ID");
      const rg = segment(spec.resourceGroup, "resource group");
      if (!spec.resourceType || !spec.name) {
        const r = await cloudGet(ARM, `/subscriptions/${sub}/resourcegroups/${rg}?api-version=2021-04-01`, opts);
        return { ok: r.status === 200, detail: r.status === 200 ? `Resource group ${rg} exists` : `Resource group ${rg} not found` };
      }
      const type = spec.resourceType.split("/").map((p) => segment(p, "resource type")).join("/");
      const name = segment(spec.name, "resource name");
      if (spec.apiVersion && spec.expect) {
        const r = await cloudGet(ARM, `/subscriptions/${sub}/resourceGroups/${rg}/providers/${type}/${name}?api-version=${encodeURIComponent(spec.apiVersion)}`, opts);
        if (r.status !== 200) return { ok: false, detail: `${type} ${name} not found in ${rg}` };
        const wrong = Object.entries(spec.expect).filter(([k, v]) => JSON.stringify(getPath(r.body, k)) !== JSON.stringify(v));
        return { ok: !wrong.length, detail: wrong.length ? `${name}: ${wrong.map(([k, v]) => `${k} is ${JSON.stringify(getPath(r.body, k))} (expected ${JSON.stringify(v)})`).join("; ")}` : `${name} exists and is set up as expected` };
      }
      const r = await cloudGet(ARM, `/subscriptions/${sub}/resourceGroups/${rg}/resources?$filter=${encodeURIComponent(`resourceType eq '${type}' and name eq '${name}'`)}&api-version=2021-04-01`, opts);
      const found = r.status === 200 && Array.isArray((r.body as { value?: unknown[] })?.value) && (r.body as { value: unknown[] }).value.length > 0;
      return { ok: found, detail: found ? `${type} ${name} exists in ${rg}` : r.status === 404 ? `Resource group ${rg} not found` : `${type} ${name} not found in ${rg}` };
    }
    case "entraapp": {
      const id = segment(spec.appId, "application ID");
      const r = await cloudGet(GRAPH, `/v1.0/servicePrincipals?$filter=${encodeURIComponent(`appId eq '${id}'`)}&$select=displayName,accountEnabled`, opts);
      const sp = (r.body as { value?: { displayName?: string; accountEnabled?: boolean }[] })?.value?.[0];
      if (!sp) return { ok: false, detail: `No enterprise application with app ID ${id} in the tenant` };
      return { ok: sp.accountEnabled !== false, detail: `${sp.displayName ?? id}${sp.accountEnabled === false ? " is disabled" : " exists"}` };
    }
    default:
      throw new Skip("Unknown check type");
  }
}

/** Runs a checklist against one environment: each automatic check reads Dataverse (or Azure/Entra on your machine), each manual item shows its saved answer. Reads only. Returns every item with its status. */
export async function runChecklist(client: DataverseClient, env: EnvConfig, list: Checklist, opts: RunOptions = {}): Promise<ChecklistRun> {
  const values = { "env.name": env.name, "env.url": env.url, ...(list.values?.["*"] ?? {}), ...(list.values?.[env.name] ?? {}), ...(list.values?.[env.name.toUpperCase()] ?? {}) };
  const answers = await loadAnswers(opts.store ?? new FileStore(), list, env);
  const items: ItemResult[] = [];
  for (const section of list.sections) {
    for (const item of section.items) {
      if (item.only && !item.only.some((o) => o.toUpperCase() === env.name.toUpperCase())) continue;
      const base = { id: item.id, section: section.title, title: item.title, type: item.check.type, guidance: item.guidance };
      if (item.check.type === "manual") {
        const a = answers[item.id];
        items.push({ ...base, status: a?.status === "done" ? "done" : a?.status === "na" ? "na" : "manual", detail: a?.note ?? (a ? "" : "To confirm by hand"), answer: a });
        continue;
      }
      try {
        const r = await runCheck(client, fill(item.check, values), opts);
        const filled = fill(item.check, values);
        items.push({ ...base, status: r.ok ? "pass" : "fail", detail: r.detail, ...(!r.ok && r.canFix ? { fix: describeFix(filled) } : {}) });
      } catch (e) {
        const msg = (e as Error).message.split("\n")[0]!;
        items.push({ ...base, status: "skipped", detail: e instanceof Skip ? msg : `Couldn't check: ${msg}` });
      }
    }
  }
  const totals = { pass: 0, fail: 0, manual: 0, done: 0, na: 0, skipped: 0 } as Record<ItemStatus, number>;
  for (const i of items) totals[i.status]++;
  return { checklist: list.id, checklistName: list.name, env: env.name, label: env.label ?? env.name, url: env.url, ranAt: (opts.now ?? new Date()).toISOString(), items, totals };
}

// ------------------------------------------------------------------ fixing what's wrong

/** What Fix will do for a failed item, in words (shown before anything changes). */
export function describeFix(spec: CheckSpec): string {
  switch (spec.type) {
    case "setting":
      return `Set the organisation setting ${spec.field} to ${JSON.stringify(spec.equals)}`;
    case "tableaudit":
      return `Turn auditing ${spec.on === false ? "off" : "on"} for the ${spec.table} table (and publish it)`;
    case "envvar":
      return `Set ${spec.schemaName} to ${JSON.stringify(spec.equals)}`;
    case "flow":
    case "workflow":
      return `Turn ${spec.on === false ? "off" : "on"} ${spec.name}`;
    case "step":
      return `Turn ${spec.on === false ? "off" : "on"} the plugin step ${spec.name}`;
    case "appuser":
      return `Give application user ${spec.applicationId} the missing roles (${(spec.roles ?? []).join(", ")})`;
    case "user":
      return `Give ${spec.domainName} the missing roles (${(spec.roles ?? []).join(", ")})`;
    case "team":
      return `Give team ${spec.name} the missing roles (${(spec.roles ?? []).join(", ")})`;
    default:
      return "";
  }
}

export interface FixOptions extends RunOptions {
  reason?: string;
  actor?: string;
  source: "cli" | "dashboard";
}

/** Gives a user or team the named roles it lacks (each role is looked up in the principal's business unit). */
async function assignRoles(client: DataverseClient, kind: "systemusers" | "teams", id: string, businessUnitId: string, have: Set<string>, want: string[], opts: FixOptions): Promise<string[]> {
  const added: string[] = [];
  for (const name of want.filter((r) => !have.has(r.toLowerCase()))) {
    const r = await client.get<{ value: { roleid: string }[] }>(`roles?$select=roleid&$filter=name eq ${safeName(name)} and _businessunitid_value eq ${segment(businessUnitId, "business unit")}`);
    const role = r.value[0];
    if (!role) throw new Error(`There's no role called ${name} in this environment`);
    const nav = kind === "systemusers" ? "systemuserroles_association" : "teamroles_association";
    let ok = true;
    let error: string | undefined;
    try {
      await client.request("POST", `${kind}(${id})/${nav}/$ref`, { "@odata.id": `${client.env.url}/api/data/v9.2/roles(${role.roleid})` });
      added.push(name);
    } catch (e) {
      ok = false;
      error = (e as Error).message;
    }
    appendAction({ at: new Date().toISOString(), env: client.env.name, action: `assign role ${name}`, kind: kind === "teams" ? "team" : "user", id, name, reason: opts.reason?.trim() || undefined, actor: opts.actor, source: opts.source, ok, error });
    if (!ok) throw new Error(error);
  }
  return added;
}

async function applyFix(client: DataverseClient, spec: CheckSpec, opts: FixOptions): Promise<void> {
  const by = { reason: opts.reason, actor: opts.actor, source: opts.source };
  switch (spec.type) {
    case "setting": {
      if (!/^[a-z0-9_]+$/.test(spec.field)) throw new Error(`Not a valid organisation setting: ${spec.field}`);
      requireReason("change an organisation setting", opts.reason);
      await requireAccess(client, "admin", "change organisation settings");
      const org = await client.get<{ value: { organizationid: string; [k: string]: unknown }[] }>(`organizations?$select=organizationid,${spec.field}`);
      const o = org.value[0];
      if (!o) throw new Error("Could not read the organization record");
      let ok = true;
      let error: string | undefined;
      try {
        await client.update("organizations", o.organizationid, { [spec.field]: spec.equals });
      } catch (e) {
        ok = false;
        error = (e as Error).message;
      }
      appendAction({ at: new Date().toISOString(), env: client.env.name, action: `setting ${spec.field}: ${JSON.stringify(o[spec.field])} → ${JSON.stringify(spec.equals)}`, kind: "setting", id: o.organizationid, name: spec.field, reason: opts.reason?.trim() || undefined, actor: opts.actor, source: opts.source, ok, error });
      if (!ok) throw new Error(error);
      return;
    }
    case "tableaudit": {
      const r = await setAudit(client, [{ table: spec.table, on: spec.on ?? true }], opts.reason, opts.actor, opts.source);
      if (!r[0]?.ok) throw new Error(r[0]?.error ?? "Auditing couldn't be changed");
      return;
    }
    case "envvar":
      if (spec.equals === undefined) throw new Error("No value to set");
      await setEnvVarValue(client, spec.schemaName, spec.equals, by);
      return;
    case "flow":
    case "workflow":
    case "step": {
      const isStep = spec.type === "step";
      const r = isStep
        ? await client.get<{ value: { sdkmessageprocessingstepid: string; name: string }[] }>(`sdkmessageprocessingsteps?$select=sdkmessageprocessingstepid,name&$filter=name eq ${safeName(spec.name)}`)
        : await client.get<{ value: { workflowid: string; name: string }[] }>(`workflows?$select=workflowid,name&$filter=name eq ${safeName(spec.name)} and type eq 1${spec.type === "flow" ? " and category eq 5" : ""}`);
      const row = r.value[0] as { sdkmessageprocessingstepid?: string; workflowid?: string; name: string } | undefined;
      if (!row) throw new Error(`${spec.name} doesn't exist`);
      const res = await changeState(client, { kind: isStep ? "plugin" : "flow", items: [{ id: (row.sdkmessageprocessingstepid ?? row.workflowid)!, name: row.name }], on: spec.on ?? true, ...by });
      if (!res[0]?.ok) throw new Error(res[0]?.error ?? "It couldn't be switched");
      return;
    }
    case "appuser":
    case "user":
    case "team": {
      requireReason("give security roles", opts.reason);
      await requireAccess(client, "admin", "assign security roles");
      if (spec.type === "team") {
        const r = await client.get<{ value: { teamid: string; _businessunitid_value: string; teamroles_association?: { name: string }[] }[] }>(
          `teams?$select=teamid,_businessunitid_value&$expand=teamroles_association($select=name)&$filter=name eq ${safeName(spec.name)}`
        );
        const t = r.value[0];
        if (!t) throw new Error(`Team ${spec.name} doesn't exist`);
        await assignRoles(client, "teams", t.teamid, t._businessunitid_value, new Set((t.teamroles_association ?? []).map((x) => x.name.toLowerCase())), spec.roles ?? [], opts);
        return;
      }
      const filter = spec.type === "appuser" ? `applicationid eq ${segment(spec.applicationId, "application ID")}` : `domainname eq ${safeName(spec.domainName)}`;
      const r = await client.get<{ value: { systemuserid: string; _businessunitid_value: string; systemuserroles_association?: { name: string }[] }[] }>(
        `systemusers?$select=systemuserid,_businessunitid_value&$expand=systemuserroles_association($select=name)&$filter=${filter}`
      );
      const u = r.value[0];
      if (!u) throw new Error("That user doesn't exist in this environment");
      await assignRoles(client, "systemusers", u.systemuserid, u._businessunitid_value, new Set((u.systemuserroles_association ?? []).map((x) => x.name.toLowerCase())), spec.roles ?? [], opts);
      return;
    }
    default:
      throw new Error("This item can't be fixed automatically");
  }
}

export interface FixResult {
  id: string;
  title: string;
  ok: boolean;
  error?: string;
  /** The item after re-checking it. */
  after?: ItemResult;
}

/**
 * Puts right the failed items asked for, one at a time, then checks each again. Each change goes
 * through the usual guardrails: read-only mode, the user's roles, a reason in managed environments,
 * and the activity log.
 */
export async function fixChecklistItems(client: DataverseClient, env: EnvConfig, list: Checklist, ids: string[], opts: FixOptions): Promise<FixResult[]> {
  checkPolicy(env, opts.reason);
  const values = { "env.name": env.name, "env.url": env.url, ...(list.values?.["*"] ?? {}), ...(list.values?.[env.name] ?? {}), ...(list.values?.[env.name.toUpperCase()] ?? {}) };
  const all = list.sections.flatMap((s) => s.items.map((i) => ({ item: i, section: s.title })));
  const out: FixResult[] = [];
  for (const id of ids) {
    const found = all.find((x) => x.item.id === id);
    if (!found) {
      out.push({ id, title: id, ok: false, error: "No such item in this checklist" });
      continue;
    }
    const { item, section } = found;
    try {
      const spec = fill(item.check, values);
      const before = await runCheck(client, spec, opts);
      if (before.ok) {
        out.push({ id, title: item.title, ok: true, after: { id, section, title: item.title, type: item.check.type, status: "pass", detail: before.detail, guidance: item.guidance } });
        continue;
      }
      if (!before.canFix) throw new Error("This item can't be fixed automatically; follow the guidance");
      await applyFix(client, spec, opts);
      const after = await runCheck(client, spec, opts);
      out.push({ id, title: item.title, ok: after.ok, error: after.ok ? undefined : `Changed, but the check still fails: ${after.detail}`, after: { id, section, title: item.title, type: item.check.type, status: after.ok ? "pass" : "fail", detail: after.detail, guidance: item.guidance, ...(!after.ok && after.canFix ? { fix: describeFix(spec) } : {}) } });
    } catch (e) {
      if (e instanceof PolicyError) throw e;
      out.push({ id, title: item.title, ok: false, error: (e as Error).message.split("\n")[0] });
    }
  }
  return out;
}

// ------------------------------------------------------------------ report

export const STATUS_LABEL: Record<ItemStatus, string> = { pass: "Passed", fail: "Failed", manual: "To confirm", done: "Done", na: "N/A", skipped: "Skipped" };
const esc = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** The checklist results as a branded HTML report (prints to PDF): a summary per environment, then every item with its status and detail. */
export function renderChecklistHtml(runs: ChecklistRun[], opts: { client?: string; logoDataUri?: string; preparedBy?: string } = {}): string {
  const first = runs[0];
  const date = new Date(first?.ranAt ?? Date.now()).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
  const pct = (r: ChecklistRun) => {
    const counted = r.items.length - r.totals.na;
    return counted ? Math.round(((r.totals.pass + r.totals.done) / counted) * 100) : 100;
  };
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(opts.client ? `${opts.client} — ` : "")}${esc(first?.checklistName ?? "Build checklist")} ${esc(date)}</title>
<style>
body{margin:0;color:#22384E;font:14px/1.55 Aptos,"Segoe UI",system-ui,sans-serif}main{max-width:1040px;margin:0 auto;padding:40px 32px 64px}
h1,h2,h3{color:#0A4873;margin:0}h1{font-size:30px}h2{font-size:21px;margin:36px 0 10px;padding-top:18px;border-top:2px solid #DCE3EA}h3{font-size:16px;margin:22px 0 8px}
.eyebrow{font-size:12px;font-weight:600;letter-spacing:.12em;text-transform:uppercase;color:#BB1C73;margin-bottom:6px}.muted{color:#5B7086}.small{font-size:12px}
.cover{display:flex;justify-content:space-between;gap:24px}.cover img{height:44px}
table{width:100%;border-collapse:collapse;font-size:13px}th,td{padding:7px 10px;border-bottom:1px solid #DCE3EA;text-align:left;vertical-align:top}thead th{background:#F1F4F7;color:#0A4873}
.st{display:inline-block;min-width:76px;text-align:center;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:700}
.pass,.done{background:#16794C;color:#fff}.fail{background:#C62828;color:#fff}.manual{background:#F2A900;color:#2E2100}.na,.skipped{background:#F1F4F7;color:#5B7086;border:1px solid #DCE3EA}
.bar{height:10px;border-radius:5px;background:#F1F4F7;overflow:hidden;margin:6px 0}.bar i{display:block;height:10px;background:#16794C}
@media print{main{padding:0}h2{break-before:page;border-top:0}tr{break-inside:avoid}}
</style></head><body><main>
<div class="cover"><div><div class="eyebrow">Environment build checklist</div><h1>${esc(opts.client || first?.checklistName || "Build checklist")}</h1>
<p class="muted">${esc(first?.checklistName ?? "")} · ${esc(date)}${opts.preparedBy ? ` · prepared by ${esc(opts.preparedBy)}` : ""}</p></div>
${opts.logoDataUri ? `<img src="${esc(opts.logoDataUri)}" alt="${esc(opts.preparedBy ?? "")}">` : ""}</div>
<table><thead><tr><th>Environment</th><th>Complete</th><th>Passed</th><th>Failed</th><th>To confirm</th><th>Done by hand</th><th>Skipped</th><th>N/A</th></tr></thead><tbody>
${runs.map((r) => `<tr><th>${esc(r.label)}</th><td>${pct(r)}%<div class="bar"><i style="width:${pct(r)}%"></i></div></td><td>${r.totals.pass}</td><td>${r.totals.fail}</td><td>${r.totals.manual}</td><td>${r.totals.done}</td><td>${r.totals.skipped}</td><td>${r.totals.na}</td></tr>`).join("")}
</tbody></table>
${runs
  .map((r) => {
    const sections = [...new Set(r.items.map((i) => i.section))];
    return `<h2>${esc(r.label)}</h2><p class="muted">${esc(r.url)} · checked ${esc(new Date(r.ranAt).toUTCString())}</p>${sections
      .map(
        (s) => `<h3>${esc(s)}</h3><table><thead><tr><th style="width:110px">Status</th><th>Item</th><th>Found / note</th></tr></thead><tbody>${r.items
          .filter((i) => i.section === s)
          .map((i) => `<tr><td><span class="st ${i.status}">${STATUS_LABEL[i.status]}</span></td><td><strong>${esc(i.title)}</strong>${i.guidance ? `<div class="muted small">${esc(i.guidance)}</div>` : ""}</td><td>${esc(i.detail)}${i.answer?.by ? `<div class="muted small">${esc(i.answer.by)}, ${esc(i.answer.at.slice(0, 10))}</div>` : ""}</td></tr>`)
          .join("")}</tbody></table>`
      )
      .join("")}`;
  })
  .join("")}
<p class="muted small" style="margin-top:32px">Automatic items were checked through the Dataverse, Azure Resource Manager and Microsoft Graph APIs with a read-only sign-in; nothing was changed. Items marked "To confirm" can't be checked automatically (for example SSIS packages or on-premises servers) and are confirmed by hand. Skipped items couldn't be reached with the access available, or need a value for this environment.</p>
</main></body></html>`;
}

/** The checklist results as CSV, one row per item per environment, for Excel. */
export function renderChecklistCsv(runs: ChecklistRun[]): string {
  const q = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  return [
    ["environment", "section", "item", "title", "type", "status", "detail", "confirmed_by", "confirmed_at"].join(","),
    ...runs.flatMap((r) => r.items.map((i) => [r.label, i.section, i.id, i.title, i.type, STATUS_LABEL[i.status], i.detail, i.answer?.by, i.answer?.at].map(q).join(",")))
  ].join("\r\n") + "\r\n";
}
