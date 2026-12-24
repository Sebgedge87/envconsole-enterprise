/**
 * Quotas & limits: every limit the console can see for a client in one list, with how much is used,
 * the limit and the share used (amber from 80%, red from 95%), and a trend from the daily check.
 *
 * Sources: Power Platform tenant capacity (Dataverse database, file and log, and any other capacity the
 * tenant has, such as Power Automate process licences), Microsoft 365 licences bought and assigned,
 * Business Central storage (with the add-on), Customer Insights – Journeys quotas (from its last check)
 * and the "too many requests" answers the console itself got in the last 7 days. Reads only.
 */
import { BUSINESS_CENTRAL } from "../../../connectors/business-central/index.js";
import { GRAPH, graphReader } from "../../../connectors/graph/index.js";
import { POWER_AUTOMATE, powerPlatformReader } from "../../../connectors/power-automate/index.js";
import type { Alert } from "../../../legacy/src/core/alerts.js";
import { bcReader } from "../../../legacy/src/core/bcread.js";
import { bcStorage } from "../../../legacy/src/core/businesscentral.js";
import { writeAudit } from "../../../platform/audit/audit.js";
import { ConnectorError } from "../../../platform/connect/contract.js";
import type { ConnectorHub } from "../../../platform/connect/hub.js";
import { readCalls } from "../../../platform/connect/meter.js";
import type { Environment } from "../../../platform/directory/directory.js";
import { can } from "../../../platform/identity/permissions.js";
import { HttpError, type RouteHandler } from "../../../platform/http/server.js";
import type { JobWork } from "../../../platform/jobs/schedules.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";
import type { TileWork } from "../../../platform/kernel/tiles.js";
import type { OrgStore } from "../../../platform/storage/store.js";
import type { JourneysCheck } from "../journeys/index.js";
import { tablesWorkbook } from "../../../platform/documents/tableexport.js";
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";


const F = "quotas";

/** The Quotas & limits module's manifest. */
export const QUOTAS_MANIFEST: ModuleManifest = {
  id: "quotas",
  version: "1.0.0",
  name: "Quotas & limits",
  dependsOn: [],
  permissions: [
    { id: "quotas.read", name: "See quotas and limits", description: "See storage, capacity, licences, Business Central storage, marketing quotas and throttling against their limits." },
    { id: "quotas.run", name: "Check quotas and limits", description: "Check every limit now. Reads only." }
  ],
  features: [{ id: F, name: "Quotas & limits", plan: "essentials", useCases: ["capacity", "monitoring"] }],
  routes: [
    { method: "GET", path: "/api/quotas/latest", permission: "quotas.read", feature: F },
    { method: "GET", path: "/api/quotas/workbook", permission: "quotas.read", feature: F },
    { method: "POST", path: "/api/quotas/check", permission: "quotas.run", feature: F, changesClientSystem: false }
  ],
  pages: [{ route: "#/quotas", title: "Quotas & limits", group: "Health & monitoring", permission: "quotas.read", feature: F }],
  jobs: [{ id: "quotas.daily", schedule: "daily", name: "Quotas & limits: daily check", description: "Reads every limit, keeps the result for the trend and passes anything over 80% to Alerts. Reads only.", permission: "quotas.read", feature: F }],
  tiles: [{ id: "worst", name: "Quotas & limits", route: "#/quotas", permission: "quotas.read", feature: F }],
  reports: [{ id: "quotas.workbook", name: "Quotas & limits", audience: "both", formats: ["xlsx"], feature: F, description: "Every limit the client is near: storage, capacity, licences, Business Central, Journeys and throttling, from the latest check.", page: "#/quotas", route: "/api/quotas/workbook", run: { route: "/api/quotas/check" } }],
  mcpTools: [],
  useCases: ["capacity", "monitoring"]
};

/** One limit. */
export interface Quota {
  /** Stable, for the trend: e.g. "capacity:database". */
  id: string;
  area: "Dataverse storage" | "Power Platform capacity" | "Licences" | "Business Central" | "Customer Insights – Journeys" | "Throttling";
  name: string;
  used: number;
  /** None for counts with no limit (throttling). */
  limit?: number;
  unit: string;
  /** Share used, 0–100+, when there's a limit. */
  pct?: number;
  level: "red" | "amber" | "ok";
  /** Where to look, a console page. */
  route: string;
  note?: string;
}

/** The kept result of the last check. */
export interface QuotasCheck {
  at: string;
  quotas: Quota[];
  /** Sources that couldn't be read. */
  errors: { source: string; error: string }[];
}

/** One day's shares, for the trend. */
interface Day { date: string; pct: Record<string, number> }

/** The level for a share used: amber from 80%, red from 95%. */
export function levelOf(pct: number | undefined): Quota["level"] {
  if (pct === undefined) return "ok";
  if (pct >= 95) return "red";
  if (pct >= 80) return "amber";
  return "ok";
}

/** A limit with its share and level worked out. */
export function quota(q: Omit<Quota, "pct" | "level"> & { level?: Quota["level"] }): Quota {
  const pct = q.limit && q.limit > 0 ? Math.round((q.used / q.limit) * 1000) / 10 : undefined;
  return { ...q, ...(pct === undefined ? {} : { pct }), level: q.level ?? levelOf(pct) };
}

const why = (e: unknown) => String((e as Error)?.message ?? e).split("\n")[0]!;
const UNIT: Record<string, [string, number]> = { mb: ["GB", 1 / 1024], gb: ["GB", 1], kb: ["GB", 1 / 1048576], tb: ["GB", 1024] };
const round = (n: number) => Math.round(n * 10) / 10;

interface CapacityEntry { capacityType?: string; capacityUnits?: string; totalCapacity?: number; consumption?: { actual?: number; rated?: number } }

/** Power Platform tenant capacity rows as limits. Storage in GB; anything else in its own unit. */
export function capacityQuotas(rows: CapacityEntry[]): Quota[] {
  return rows.flatMap((r) => {
    const type = String(r.capacityType ?? "");
    const used = r.consumption?.actual ?? r.consumption?.rated;
    if (!type || typeof r.totalCapacity !== "number" || typeof used !== "number") return [];
    const storage = ["database", "file", "log"].includes(type.toLowerCase());
    const [unit, scale] = UNIT[(r.capacityUnits ?? "").toLowerCase()] ?? ["units", 1];
    return [quota({
      id: `capacity:${type.toLowerCase()}`,
      area: storage ? "Dataverse storage" : "Power Platform capacity",
      name: storage ? `${type} storage` : type.replace(/([a-z])([A-Z])/g, "$1 $2"),
      used: round(used * scale),
      limit: round(r.totalCapacity * scale),
      unit,
      route: "#/capacity"
    })];
  });
}

/** A licence limit: red when more are assigned than bought, amber when none are spare (all assigned is normal, not a warning sign by itself). */
function licence(q: Omit<Quota, "pct" | "level">): Quota {
  const base = quota(q);
  if (q.used > q.limit!) return { ...base, level: "red", note: `${q.used - q.limit!} more assigned than bought.` };
  if (q.used === q.limit) return { ...base, level: "amber", note: "None spare: the next person can't be given one." };
  return { ...base, level: q.used / q.limit! >= 0.95 ? "amber" : "ok" };
}

/** Licences bought (with at least one) against assigned. */
export function licenceQuotas(skus: Record<string, unknown>[]): Quota[] {
  return skus
    .filter((s) => (s.appliesTo ?? "User") === "User" && Number((s.prepaidUnits as { enabled?: number } | undefined)?.enabled ?? 0) > 0)
    .map((s) => licence({
      id: `licence:${String(s.skuPartNumber)}`,
      area: "Licences",
      name: String(s.skuPartNumber ?? "").replace(/_/g, " "),
      used: Number(s.consumedUnits ?? 0),
      limit: Number((s.prepaidUnits as { enabled?: number }).enabled),
      unit: "licences",
      route: "#/licences"
    }));
}

/** Customer Insights – Journeys quota rows from its last check. */
export function journeyQuotas(check: JourneysCheck | undefined): Quota[] {
  return (check?.environments ?? []).flatMap((e) => (e.parts.find((p) => p.id === "quota")?.rows ?? [])
    .filter((r) => r.used !== undefined && r.limit)
    .map((r) => quota({ id: `cij:${e.envId}:${r.name}`, area: "Customer Insights – Journeys", name: `${e.env}: ${r.name}`, used: r.used!, limit: r.limit!, unit: "", route: "#/journeys", note: `From the check on ${check!.at.slice(0, 10)}.` })));
}

/** "Too many requests" answers in the last days, by host, as counts (amber when there were any). */
export function throttleQuotas(days: { functions: Record<string, { throttled?: Record<string, number> }> }[]): Quota[] {
  const byHost: Record<string, number> = {};
  for (const d of days) for (const f of Object.values(d.functions)) for (const [h, n] of Object.entries(f.throttled ?? {})) byHost[h] = (byHost[h] ?? 0) + n;
  return Object.entries(byHost).map(([host, n]) => quota({ id: `throttle:${host}`, area: "Throttling", name: host, used: n, unit: "throttled calls", route: "#/functions", level: n ? "amber" : "ok", note: "Microsoft asked the console to slow down. The console waits and tries again, so checks are slower, not wrong." }));
}

const key = (clientId: string, what: string) => `client/${clientId}/quotas/${what}`;
const TONE = { red: "bad", amber: "warn", ok: "good" } as const;

/** Reads every limit (GET requests only), keeps the result and the day's shares, and passes anything over 80% to Alerts. */
export async function checkQuotas(hub: ConnectorHub, store: OrgStore, clientId: string, envs: Environment[], addOns: string[] | undefined, now = new Date()): Promise<QuotasCheck> {
  const errors: QuotasCheck["errors"] = [];
  const quotas: Quota[] = [];
  const attempt = async (source: string, work: () => Promise<Quota[]>) => {
    try { quotas.push(...(await work())); } catch (e) { errors.push({ source, error: why(e) }); }
  };
  await attempt("Power Platform capacity", async () => capacityQuotas((await powerPlatformReader(hub.use(POWER_AUTOMATE)).get<{ tenantCapacities?: CapacityEntry[] }>("licensing/tenantCapacity?api-version=2024-10-01")).tenantCapacities ?? []));
  await attempt("Licences", async () => licenceQuotas(await graphReader(hub.use(GRAPH)).all<Record<string, unknown>>("subscribedSkus?$select=skuPartNumber,prepaidUnits,consumedUnits,appliesTo")));
  // Jobs don't know the add-ons (undefined): they try, and a refusal for want of the add-on is not an error.
  if (addOns ? addOns.includes("business-central") : envs.some((e) => e.kind === "business-central")) {
    await attempt("Business Central storage", async () => {
      let bc;
      try { bc = hub.use(BUSINESS_CENTRAL); } catch (e) { if (!addOns && e instanceof ConnectorError && e.kind === "refused") return []; throw e; }
      const s = await bcStorage(bcReader(bc.tokens, bc.fetch));
      if (s.errors.length && !Object.keys(s.usedKb).length) throw new Error(s.errors.join("; "));
      const used = Object.values(s.usedKb).reduce((a, b) => a + b, 0);
      return [quota({ id: "bc:storage", area: "Business Central", name: "Database storage, all environments", used: round(used / 1048576), ...(s.capacityKb ? { limit: round(s.capacityKb / 1048576) } : {}), unit: "GB", route: "#/bc" })];
    });
  }
  const cij = await store.getState(`client/${clientId}/journeys/latest`);
  quotas.push(...journeyQuotas(cij ? (JSON.parse(cij) as JourneysCheck) : undefined));
  quotas.push(...throttleQuotas(await readCalls(store, clientId, 7, now)));
  const order = { red: 0, amber: 1, ok: 2 };
  quotas.sort((a, b) => order[a.level] - order[b.level] || (b.pct ?? -1) - (a.pct ?? -1));
  const check: QuotasCheck = { at: now.toISOString(), quotas, errors };
  await store.putState(key(clientId, "latest"), JSON.stringify(check));
  const date = now.toISOString().slice(0, 10);
  await store.putRecord(key(clientId, "history"), date, { date, pct: Object.fromEntries(quotas.filter((q) => q.pct !== undefined).map((q) => [q.id, q.pct!])) } satisfies Day);
  await store.putRecord(`client/${clientId}/alerts/external`, "quotas", toAlerts(check));
  return check;
}

/** Limits over 80% as alerts for the Alerts centre. */
export function toAlerts(c: QuotasCheck): Alert[] {
  return c.quotas.filter((q) => q.level !== "ok" && q.area !== "Throttling").map((q) => ({
    id: `quotas|${q.id}|${q.level}`,
    env: "Tenant",
    severity: q.level === "red" ? "critical" : "warning",
    kind: "configuration",
    title: `${q.name}: ${q.pct}% used`,
    detail: `${q.used.toLocaleString("en-GB")} of ${q.limit!.toLocaleString("en-GB")} ${q.unit}`.trim() + ".",
    route: "#/quotas"
  }));
}

async function latest(store: OrgStore, clientId: string): Promise<QuotasCheck | undefined> {
  const v = await store.getState(key(clientId, "latest"));
  return v ? (JSON.parse(v) as QuotasCheck) : undefined;
}

/** The last 30 days' shares by limit id, oldest first. */
async function trend(store: OrgStore, clientId: string): Promise<Record<string, { date: string; pct: number }[]>> {
  const days = (await store.listRecords<Day>(key(clientId, "history"), 400)).map((r) => r.data).sort((a, b) => a.date.localeCompare(b.date)).slice(-30);
  const out: Record<string, { date: string; pct: number }[]> = {};
  for (const d of days) for (const [id, pct] of Object.entries(d.pct)) (out[id] ??= []).push({ date: d.date, pct });
  return out;
}

/** The daily check. */
export const QUOTAS_JOBS: Record<string, JobWork> = {
  "quotas.daily": async ({ ctx, store, environments, systems, now }) => {
    if (!ctx.clientId) return "No client.";
    const c = await checkQuotas(await systems(), store, ctx.clientId, environments, undefined, now);
    const over = c.quotas.filter((q) => q.level !== "ok").length;
    return [`${c.quotas.length} limits`, `${over} over 80%`, ...c.errors.map((e) => `couldn't read ${e.source}`)].join("; ");
  }
};

/** The overview tile: the fullest limit. */
export const QUOTAS_TILES: Record<string, TileWork> = {
  worst: async ({ ctx, store }) => {
    const c = await latest(store, ctx.clientId);
    if (!c?.quotas.length) return undefined;
    const top = c.quotas.filter((q) => q.pct !== undefined).sort((a, b) => b.pct! - a.pct!)[0];
    const red = c.quotas.filter((q) => q.level === "red").length, amber = c.quotas.filter((q) => q.level === "amber").length;
    let tone: "bad" | "warn" | "good" = "good";
    if (red) tone = "bad";
    else if (amber) tone = "warn";
    return {
      value: top ? `${Math.round(top.pct!)}%` : "—",
      sub: top ? `Fullest: ${top.name}. ${red} red, ${amber} amber.` : "No limits with a size.",
      tone,
      parts: c.quotas.filter((q) => q.pct !== undefined).slice(0, 6).map((q) => ({ name: q.name, v: Math.round(q.pct!), tone: TONE[q.level] })),
      partsLabel: "Share used"
    };
  }
};

/** The last quotas check as a workbook: every limit, then what couldn't be read. */
export function quotasWorkbook(c: QuotasCheck, brand?: string): Buffer {
  const level = { red: "Over or nearly", amber: "Getting close", ok: "Fine" };
  return tablesWorkbook("Quotas & limits", [
    { sheet: "Limits", title: `Quotas & limits, checked ${c.at.slice(0, 10)}`, columns: ["Area", "Limit", "Used", "Allowed", "Unit", "Share used %", "Level", "Note"],
      rows: c.quotas.map((q) => [q.area, q.name, q.used, q.limit ?? null, q.unit, q.pct === undefined ? null : Math.round(q.pct), level[q.level], q.note ?? ""]) },
    { sheet: "Not read", title: "Sources that couldn't be read", columns: ["Source", "Reason"], rows: c.errors.map((e) => [e.source, e.error]) }
  ], brand);
}

/** The module's route handlers. */
export const QUOTAS_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/quotas/workbook": async (c) => {
    if (!c.ctx.clientId) throw new HttpError(400, "Choose a client first.");
    const check = await latest(c.store, c.ctx.clientId);
    if (!check) throw new HttpError(404, "There's no quotas check yet. Run one on Quotas & limits.");
    return { file: quotasWorkbook(check, (await c.directory.branding()).textColour?.replace("#", "")), type: XLSX, name: "quotas-and-limits.xlsx" };
  },
  "GET /api/quotas/latest": async (c) => {
    if (!c.ctx.clientId) throw new HttpError(400, "Choose a client first.");
    return { check: (await latest(c.store, c.ctx.clientId)) ?? null, trend: await trend(c.store, c.ctx.clientId), canCheck: can(c.ctx, c.access, "quotas.run") };
  },
  "POST /api/quotas/check": async (c) => {
    if (!c.ctx.clientId) throw new HttpError(400, "Choose a client first.");
    const check = await checkQuotas(await c.systems(), c.store, c.ctx.clientId, await c.directory.environments(c.ctx.clientId), (await c.directory.entitlement(c.ctx.clientId)).addOns);
    await writeAudit(c.store, c.ctx, { what: "quotas.check", clientId: c.ctx.clientId, result: "ok", detail: { limits: check.quotas.length } });
    return { check, trend: await trend(c.store, c.ctx.clientId), canCheck: true };
  }
};
