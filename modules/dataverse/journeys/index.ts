/**
 * Customer Insights – Journeys monitoring: for each Dataverse environment with Customer Insights –
 * Journeys (real-time marketing) installed, the state of journeys, emails, text and push messages,
 * segments, triggers, compliance profiles, consent and sending domains, with what needs attention.
 *
 * Table names differ between versions, so the check reads the table list first and only reads the
 * tables that are there; a missing table is noted, never an error. Reads only (GET requests).
 */
import { DATAVERSE, dataverseReader } from "../../../connectors/dataverse/index.js";
import type { Alert } from "../../../legacy/src/core/alerts.js";
import { can } from "../../../platform/identity/permissions.js";
import { writeAudit } from "../../../platform/audit/audit.js";
import type { Reader } from "../../../platform/connect/contract.js";
import type { ConnectorHub } from "../../../platform/connect/hub.js";
import type { Environment } from "../../../platform/directory/directory.js";
import { HttpError, type RouteHandler } from "../../../platform/http/server.js";
import type { JobWork } from "../../../platform/jobs/schedules.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";
import type { TileWork } from "../../../platform/kernel/tiles.js";
import type { OrgStore } from "../../../platform/storage/store.js";
import { tablesWorkbook } from "../../../platform/documents/tableexport.js";
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";


const F = "journeys";

/** The Customer Insights – Journeys module's manifest. */
export const JOURNEYS_MANIFEST: ModuleManifest = {
  id: "journeys",
  version: "1.0.0",
  name: "Customer Insights – Journeys",
  dependsOn: [],
  permissions: [
    { id: "journeys.read", name: "See Customer Insights – Journeys", description: "See journeys, messages, segments, consent and sending domains, and what needs attention." },
    { id: "journeys.run", name: "Check Customer Insights – Journeys", description: "Check every environment now. Reads only." }
  ],
  features: [{ id: F, name: "Customer Insights – Journeys", plan: "essentials", useCases: ["monitoring"] }],
  routes: [
    { method: "GET", path: "/api/journeys/latest", permission: "journeys.read", feature: F },
    { method: "GET", path: "/api/journeys/workbook", permission: "journeys.read", feature: F },
    { method: "POST", path: "/api/journeys/check", permission: "journeys.run", feature: F, changesClientSystem: false }
  ],
  pages: [{ route: "#/journeys", title: "Customer Insights – Journeys", group: "Apps & automation", permission: "journeys.read", feature: F }],
  jobs: [{ id: "journeys.daily", schedule: "daily", name: "Customer Insights – Journeys: daily check", description: "Checks journeys, messages, segments, consent and sending domains in every environment and keeps the result. Reads only.", permission: "journeys.read", feature: F }],
  tiles: [{ id: "status", name: "Customer Insights – Journeys", route: "#/journeys", permission: "journeys.read", feature: F }],
  reports: [{ id: "journeys.workbook", name: "Customer Insights – Journeys", audience: "both", formats: ["xlsx"], feature: F, description: "Journeys, segments, consent and sending problems per environment, from the latest check.", page: "#/journeys", route: "/api/journeys/workbook", run: { route: "/api/journeys/check" } }],
  mcpTools: [],
  useCases: ["monitoring"]
};

/** What the check looks at, and the tables each part may be in (first one present is used). */
export const PARTS = [
  { id: "journey", label: "Journeys", tables: ["msdynmkt_journey"], extra: /^msdynmkt_\w*(start|end)\w*(date|time)\w*$/ },
  { id: "email", label: "Emails", tables: ["msdynmkt_email"] },
  { id: "text", label: "Text messages", tables: ["msdynmkt_sms", "msdynmkt_textmessage"] },
  { id: "push", label: "Push notifications", tables: ["msdynmkt_pushnotification"] },
  { id: "segment", label: "Segments", tables: ["msdynmkt_segment"] },
  { id: "trigger", label: "Triggers", tables: ["msdynmkt_trigger", "msdynmkt_customertrigger"] },
  { id: "compliance", label: "Compliance profiles", tables: ["msdynmkt_compliancesettings3", "msdynmkt_compliancesettings2", "msdynmkt_compliancesettings"] },
  { id: "consent", label: "Consent records", tables: ["msdynmkt_contactpointconsent4", "msdynmkt_contactpointconsent3", "msdynmkt_contactpointconsent2"], countOnly: true },
  { id: "domain", label: "Sending domains", tables: ["msdynmkt_domainauthentication", "msdyn_domainauthentication", "msdyncrm_domainauthentication"] },
  { id: "quota", label: "Quotas", tables: [] as string[], match: /^msdynmkt_\w*quota\w*$/, extra: /(used|usage|consumed|limit|max|quota)/ }
] as const;

/** One part's id. */
export type PartId = (typeof PARTS)[number]["id"];

/** One row read from a journeys table. */
export interface JourneyRow {
  id: string;
  name: string;
  /** The status label, e.g. Live, Draft, Stopped, Error. */
  status: string;
  modified?: string;
  start?: string;
  end?: string;
  /** Quotas only: how much is used, and the limit. */
  used?: number;
  limit?: number;
}

/** One part as read in one environment. */
export interface PartResult {
  id: PartId;
  label: string;
  table?: string;
  /** Not in this environment (none of its tables is there). */
  missing?: boolean;
  error?: string;
  total: number;
  /** More rows than were read (500). */
  truncated?: boolean;
  byStatus: Record<string, number>;
  rows: JourneyRow[];
}

/** Something that needs attention. */
export interface JourneyFinding {
  level: "red" | "amber";
  part: PartId;
  name: string;
  message: string;
}

/** One environment's result. */
export interface EnvJourneys {
  envId: string;
  env: string;
  /** Customer Insights – Journeys is installed (its journey table is there). */
  installed: boolean;
  error?: string;
  parts: PartResult[];
  findings: JourneyFinding[];
}

/** The kept result of the last check. */
export interface JourneysCheck {
  at: string;
  environments: EnvJourneys[];
}

const MAX = 500;
const FV = "@OData.Community.Display.V1.FormattedValue";
const DAY = 86_400_000;
const ERROR = /error|fail/i;

interface TableDef { LogicalName: string; EntitySetName?: string; PrimaryIdAttribute?: string; PrimaryNameAttribute?: string }

/** Which table holds each part, from the environment's table list. */
export function pickTables(tables: TableDef[]): Map<PartId, TableDef> {
  const byName = new Map(tables.map((t) => [t.LogicalName.toLowerCase(), t]));
  const out = new Map<PartId, TableDef>();
  for (const p of PARTS) {
    const named = p.tables.map((t) => byName.get(t)).find(Boolean);
    const matched = "match" in p ? tables.find((t) => p.match.test(t.LogicalName.toLowerCase())) : undefined;
    const t = named ?? matched;
    if (t?.EntitySetName && t.PrimaryIdAttribute) out.set(p.id, t);
  }
  return out;
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);

/** Turns a raw row into a JourneyRow, using the extra columns read for its part. */
export function toRow(r: Record<string, unknown>, t: TableDef, extras: string[]): JourneyRow {
  const pick = (re: RegExp) => extras.find((x) => re.test(x));
  const startCol = pick(/start/), endCol = pick(/end/);
  const usedCol = pick(/used|usage|consumed/), limitCol = extras.find((x) => /limit|max|quota/.test(x) && x !== usedCol);
  const row: JourneyRow = {
    id: String(r[t.PrimaryIdAttribute!] ?? ""),
    name: str(r[t.PrimaryNameAttribute ?? ""]) ?? "(no name)",
    status: str(r[`statuscode${FV}`]) ?? str(r[`statecode${FV}`]) ?? "Unknown"
  };
  const modified = str(r.modifiedon), start = startCol && str(r[startCol]), end = endCol && str(r[endCol]);
  const used = usedCol && num(r[usedCol]), limit = limitCol && num(r[limitCol]);
  if (modified) row.modified = modified;
  if (start) row.start = start;
  if (end) row.end = end;
  if (used !== undefined && used !== "") row.used = used;
  if (limit !== undefined && limit !== "") row.limit = limit;
  return row;
}

/** What needs attention in one environment's parts. Pure: the same parts and time give the same findings. */
export function evaluate(parts: PartResult[], now = new Date()): JourneyFinding[] {
  const out: JourneyFinding[] = [];
  const add = (level: JourneyFinding["level"], part: PartId, name: string, message: string) => out.push({ level, part, name, message });
  for (const p of parts) {
    if (p.missing || p.error) continue;
    if (p.id === "compliance" && p.total === 0) add("amber", p.id, "Compliance profiles", "No compliance profile: messages can't be sent until one is set up.");
    for (const r of p.rows) {
      if (ERROR.test(r.status)) { add("red", p.id, r.name, `Status is ${r.status}. Open it in Customer Insights – Journeys to see why.`); continue; }
      if (p.id === "journey") journeyFinding(r, now, (level, message) => add(level, p.id, r.name, message));
      if (p.id === "domain" && /not|unverified|pending|progress/i.test(r.status)) add("amber", p.id, r.name, `Domain authentication: ${r.status}. Emails from this domain may go to junk.`);
      if (p.id === "quota" && r.used !== undefined && r.limit) {
        const pct = Math.round((r.used / r.limit) * 100);
        if (pct >= 95) add("red", p.id, r.name, `${pct}% used (${r.used.toLocaleString("en-GB")} of ${r.limit.toLocaleString("en-GB")}).`);
        else if (pct >= 80) add("amber", p.id, r.name, `${pct}% used (${r.used.toLocaleString("en-GB")} of ${r.limit.toLocaleString("en-GB")}).`);
      }
    }
  }
  return out.sort((a, b) => (a.level === b.level ? a.name.localeCompare(b.name) : a.level === "red" ? -1 : 1));
}

function journeyFinding(r: JourneyRow, now: Date, add: (level: JourneyFinding["level"], message: string) => void): void {
  const live = /live|running|published|active/i.test(r.status);
  const end = r.end ? Date.parse(r.end) : NaN;
  if (live && Number.isFinite(end)) {
    const days = Math.ceil((end - now.getTime()) / DAY);
    if (days < 0) add("amber", "End date has passed but the journey is still live.");
    else if (days <= 7) add("amber", `Ends in ${days} day${days === 1 ? "" : "s"}.`);
  }
  const modified = r.modified ? Date.parse(r.modified) : NaN;
  if (/stop|paus|suspend/i.test(r.status) && Number.isFinite(modified) && now.getTime() - modified <= 14 * DAY) add("amber", `${r.status} in the last 14 days.`);
}

const escape = (s: string) => s.replace(/'/g, "''");

async function readPart(dv: Reader, p: (typeof PARTS)[number], t: TableDef): Promise<PartResult> {
  const base: PartResult = { id: p.id, label: p.label, table: t.LogicalName, total: 0, byStatus: {}, rows: [] };
  try {
    if ("countOnly" in p) {
      const r = await dv.get<{ "@odata.count"?: number }>(`${t.EntitySetName}?$select=${t.PrimaryIdAttribute}&$count=true&$top=1`);
      return { ...base, total: r["@odata.count"] ?? 0 };
    }
    let extras: string[] = [];
    if ("extra" in p) {
      const attrs = await dv.all<{ LogicalName: string; AttributeType?: string }>(`EntityDefinitions(LogicalName='${escape(t.LogicalName)}')/Attributes?$select=LogicalName,AttributeType`);
      extras = attrs.map((a) => a.LogicalName).filter((n) => p.extra.test(n) && n !== t.PrimaryNameAttribute && n !== t.PrimaryIdAttribute).slice(0, 6);
    }
    const cols = [t.PrimaryIdAttribute!, ...(t.PrimaryNameAttribute ? [t.PrimaryNameAttribute] : []), "statecode", "statuscode", "modifiedon", ...extras];
    const raw = await dv.all<Record<string, unknown>>(`${t.EntitySetName}?$select=${[...new Set(cols)].join(",")}&$orderby=modifiedon desc`, MAX + 1);
    const rows = raw.slice(0, MAX).map((r) => toRow(r, t, extras));
    const byStatus: Record<string, number> = {};
    for (const r of rows) byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
    return { ...base, total: rows.length, byStatus, rows, ...(raw.length > MAX ? { truncated: true } : {}) };
  } catch (e) {
    return { ...base, error: String((e as Error).message ?? e).split("\n")[0]! };
  }
}

/** Checks one environment (GET requests only). */
export async function checkEnvironment(dv: Reader, env: Environment, now = new Date()): Promise<EnvJourneys> {
  const head = { envId: env.id, env: env.name };
  let tables: TableDef[];
  try {
    tables = await dv.all<TableDef>("EntityDefinitions?$select=LogicalName,EntitySetName,PrimaryIdAttribute,PrimaryNameAttribute");
  } catch (e) {
    return { ...head, installed: false, error: String((e as Error).message ?? e).split("\n")[0]!, parts: [], findings: [] };
  }
  const found = pickTables(tables);
  if (!found.has("journey")) return { ...head, installed: false, parts: [], findings: [] };
  const parts = await Promise.all(PARTS.map((p) => {
    const t = found.get(p.id);
    return t ? readPart(dv, p, t) : Promise.resolve<PartResult>({ id: p.id, label: p.label, missing: true, total: 0, byStatus: {}, rows: [] });
  }));
  return { ...head, installed: true, parts, findings: evaluate(parts, now) };
}

const key = (clientId: string) => `client/${clientId}/journeys/latest`;

/** The findings as alerts for the Alerts centre. */
export function toAlerts(e: EnvJourneys): Alert[] {
  return e.findings.map((f) => ({
    id: `journeys|${e.envId}|${f.part}|${f.name}|${f.message}`.slice(0, 300),
    env: e.env,
    severity: f.level === "red" ? "critical" : "warning",
    kind: "configuration",
    title: `Customer Insights – Journeys: ${f.name}`,
    detail: f.message,
    route: "#/journeys"
  }));
}

/** Checks every Dataverse environment, keeps the result and passes findings to the Alerts centre. */
export async function checkAll(hub: ConnectorHub, store: OrgStore, clientId: string, envs: Environment[], now = new Date()): Promise<JourneysCheck> {
  const dv = envs.filter((e) => e.kind === "dataverse");
  const environments = await Promise.all(dv.map((e) => checkEnvironment(dataverseReader(e.address, hub.use(DATAVERSE)), e, now)));
  const check: JourneysCheck = { at: now.toISOString(), environments };
  await store.putState(key(clientId), JSON.stringify(check));
  for (const e of environments) await store.putRecord(`client/${clientId}/alerts/external`, `journeys-${e.envId}`, toAlerts(e));
  return check;
}

async function latest(store: OrgStore, clientId: string): Promise<JourneysCheck | undefined> {
  const v = await store.getState(key(clientId));
  return v ? (JSON.parse(v) as JourneysCheck) : undefined;
}

/** The daily check. */
export const JOURNEYS_JOBS: Record<string, JobWork> = {
  "journeys.daily": async ({ ctx, store, environments, systems, now }) => {
    if (!ctx.clientId) return "No client.";
    if (!environments.some((e) => e.kind === "dataverse")) return "No Dataverse environments.";
    const c = await checkAll(await systems(), store, ctx.clientId, environments, now);
    const on = c.environments.filter((e) => e.installed);
    if (!on.length) return "Customer Insights – Journeys isn't installed in any environment.";
    const n = on.reduce((s, e) => s + e.findings.length, 0);
    return `${on.length} environment${on.length === 1 ? "" : "s"}; ${n} finding${n === 1 ? "" : "s"}`;
  }
};

/** The overview tile: findings, worst first. */
export const JOURNEYS_TILES: Record<string, TileWork> = {
  status: async ({ ctx, store }) => {
    const c = await latest(store, ctx.clientId);
    const on = c?.environments.filter((e) => e.installed) ?? [];
    if (!on.length) return undefined;
    const all = on.flatMap((e) => e.findings);
    const red = all.filter((f) => f.level === "red").length, amber = all.length - red;
    const live = on.reduce((s, e) => s + (e.parts.find((p) => p.id === "journey")?.rows.filter((r) => /live|running|published|active/i.test(r.status)).length ?? 0), 0);
    let tone: "bad" | "warn" | "good" = "good";
    if (red) tone = "bad";
    else if (amber) tone = "warn";
    return {
      value: all.length,
      sub: all.length ? [red && `${red} red`, amber && `${amber} amber`].filter(Boolean).join(", ") : `${live} live journey${live === 1 ? "" : "s"}, nothing needs attention`,
      tone,
      parts: on.map((e) => ({ name: e.env, v: e.findings.length, tone: e.findings.some((f) => f.level === "red") ? ("bad" as const) : ("warn" as const) })),
      partsLabel: "Journeys findings by environment"
    };
  }
};

/** The last Journeys check as a workbook: findings, then each environment's parts. */
export function journeysWorkbook(c: JourneysCheck, brand?: string): Buffer {
  const level = { red: "Needs action", amber: "Worth a look" };
  return tablesWorkbook("Customer Insights – Journeys", [
    { sheet: "Findings", title: `Customer Insights – Journeys, checked ${c.at.slice(0, 10)}`, columns: ["Environment", "Level", "Area", "Finding"],
      rows: c.environments.flatMap((e) => e.findings.map((f) => [e.env, level[f.level], f.name, f.message])) },
    { sheet: "Environments", title: "Environments checked", columns: ["Environment", "Installed", "Areas read", "Findings", "Couldn't read"],
      rows: c.environments.map((e) => [e.env, e.installed ? "Yes" : "No", e.parts.length, e.findings.length, e.error ?? ""]) }
  ], brand);
}

/** The module's route handlers. */
export const JOURNEYS_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/journeys/workbook": async (c) => {
    if (!c.ctx.clientId) throw new HttpError(400, "Choose a client first.");
    const check = await latest(c.store, c.ctx.clientId);
    if (!check) throw new HttpError(404, "There's no Customer Insights – Journeys check yet. Run one on its page.");
    return { file: journeysWorkbook(check, (await c.directory.branding()).textColour?.replace("#", "")), type: XLSX, name: "customer-insights-journeys.xlsx" };
  },
  "GET /api/journeys/latest": async (c) => {
    if (!c.ctx.clientId) throw new HttpError(400, "Choose a client first.");
    return { check: (await latest(c.store, c.ctx.clientId)) ?? null, canCheck: can(c.ctx, c.access, "journeys.run") };
  },
  "POST /api/journeys/check": async (c) => {
    if (!c.ctx.clientId) throw new HttpError(400, "Choose a client first.");
    const check = await checkAll(await c.systems(), c.store, c.ctx.clientId, await c.directory.environments(c.ctx.clientId));
    await writeAudit(c.store, c.ctx, { what: "journeys.check", clientId: c.ctx.clientId, result: "ok", detail: { environments: check.environments.filter((e) => e.installed).length } });
    return { check };
  }
};
