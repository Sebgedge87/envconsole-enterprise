/**
 * Expiring & broken (function 21), Dataverse & Power Platform part: trial environments ending and
 * connections that have stopped working, each with its owner, what stops if nothing is done (the
 * cloud flows and connection references that use it) and where to fix it. Reads only.
 *
 * Everything is read with GET: the Power Platform admin API (environments), the Power Apps admin API
 * (connections) and Dataverse (flows and connection references). The latest check is kept in the
 * console's own storage, with an audit entry. A daily job checks again and works out which reminders
 * are due (60, 30, 14, 7 and 1 days before, and once past); the Alerts area posts them.
 * App registration secrets move to the Tenant area, and Key Vault and Azure alerts to the Azure area.
 */
import { trimChar } from "../../../platform/kernel/text.js";
import { REMINDER_DAYS, reminderStep, SOON_DAYS } from "../../../legacy/src/core/expiring.js";
import { DATAVERSE, dataverseReader } from "../../../connectors/dataverse/index.js";
import { adminReader, connectionsReader, POWER_AUTOMATE } from "../../../connectors/power-automate/index.js";
import { writeAudit } from "../../../platform/audit/audit.js";
import { can } from "../../../platform/identity/permissions.js";
import type { Reader } from "../../../platform/connect/contract.js";
import type { ConnectorHub } from "../../../platform/connect/hub.js";
import type { Environment } from "../../../platform/directory/directory.js";
import { buildXlsx, type XCell } from "../../../platform/documents/xlsx.js";
import type { RouteHandler } from "../../../platform/http/server.js";
import { HttpError } from "../../../platform/http/server.js";
import type { JobWork } from "../../../platform/jobs/schedules.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";
import type { TileWork } from "../../../platform/kernel/tiles.js";
import type { OrgStore } from "../../../platform/storage/store.js";
import { powerPlatformId } from "../capacity/index.js";
import { toConnection, type PowerConnection } from "../handover/index.js";
import { flowEntries } from "../variables/index.js";

const F = "expiring";
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const DAY = 86_400_000;

/** The module's manifest. */
export const EXPIRING_MANIFEST: ModuleManifest = {
  id: "expiring",
  version: "1.0.0",
  name: "Expiring & broken",
  dependsOn: [],
  permissions: [
    { id: "expiring.read", name: "See what's expiring", description: "See trial environments ending and connections that have stopped working." },
    { id: "expiring.run", name: "Check what's expiring", description: "Check again now. Reads only; the result is kept in the console." }
  ],
  features: [{ id: F, name: "Expiring & broken", plan: "essentials", useCases: ["expiring"] }],
  routes: [
    { method: "GET", path: "/api/expiring/report", permission: "expiring.read", feature: F },
    { method: "POST", path: "/api/expiring/check", permission: "expiring.run", feature: F, changesClientSystem: false },
    { method: "GET", path: "/api/expiring/workbook", permission: "expiring.read", feature: F }
  ],
  pages: [{ route: "#/expiring", title: "Expiring & broken", group: "Health & monitoring", permission: "expiring.read", feature: F }],
  tiles: [{ id: "due", name: "Expiring & broken", route: "#/expiring", permission: "expiring.read", feature: F }],
  jobs: [{ id: "expiring.daily", schedule: "daily", name: "Expiring & broken: daily check", description: "Checks trial environments and connections, keeps the result and works out which reminders are due. Reads only.", permission: "expiring.read", feature: F }],
  reports: [{ id: "expiring.workbook", name: "Expiring & broken", audience: "internal", formats: ["xlsx"], feature: F,
    description: "Secrets, certificates, trials and connections that have ended, stopped working or end soon, from the latest check.",
    page: "#/expiring", route: "/api/expiring/workbook", run: { route: "/api/expiring/check" } }],
  mcpTools: [],
  useCases: ["expiring"]
};

/** One thing that ends, or has stopped working, and where to fix it. */
export interface ExpiringItem {
  /** Stable key, for reminders. */
  key: string;
  kind: "Trial environment" | "Connection";
  name: string;
  /** The console environment it belongs to; empty for a trial that isn't added to the console. */
  environment: string;
  /** Who made it, when known. */
  owner?: string;
  /** When it ends (YYYY-MM-DD or ISO); none for broken connections. */
  date?: string;
  /** Days left (negative once past). */
  days?: number;
  status: "expired" | "soon" | "later" | "broken";
  /** What stops if nothing is done: flows (on ones first) and connection references. */
  stops: string[];
  detail?: string;
  fix: { label: string; url: string };
}

/** One check, as kept. */
export interface ExpiringReport {
  checkedAt: string;
  items: ExpiringItem[];
  /** Sources that couldn't be read, and why. */
  errors: { source: string; error: string }[];
}

/** A reminder that's due: one per item and step, so each is posted once. */
export interface Reminder {
  id: string;
  key: string;
  /** Days before (60, 30, 14, 7, 1), 0 once past; none for a broken connection. */
  step?: number;
  severity: "warning" | "critical";
  title: string;
  detail: string;
  fix: { label: string; url: string };
  at: string;
}

/** A Power Platform environment, as this module needs it. */
export interface PPEnvironment {
  id: string;
  name: string;
  type: string;
  url?: string;
  region?: string;
  state?: string;
  createdBy?: string;
  expiresAt?: string;
}

const daysLeft = (date: string, now: Date) => Math.floor((Date.parse(date) - now.getTime()) / DAY);
const statusOf = (days: number): ExpiringItem["status"] => {
  if (days < 0) return "expired";
  if (days <= SOON_DAYS) return "soon";
  return "later";
};
const origin = (u?: string) => { try { return u ? new URL(u).origin.toLowerCase() : ""; } catch { return ""; } };
const firstLine = (e: unknown) => String((e as Error)?.message ?? e).split("\n")[0]!.slice(0, 300);

/** One environment from the Power Platform admin API, in the shape above. Pure. */
export function toPPEnvironment(raw: Record<string, unknown>): PPEnvironment | undefined {
  const name = typeof raw.name === "string" ? raw.name : "";
  if (!name) return undefined;
  const p = (raw.properties ?? {}) as Record<string, any>;
  const by = p.createdBy ?? {};
  return {
    id: name,
    name: p.displayName || name,
    type: p.environmentSku ?? (p.isDefault ? "Default" : "Unknown"),
    ...(p.linkedEnvironmentMetadata?.instanceUrl ? { url: trimChar(String(p.linkedEnvironmentMetadata.instanceUrl), "/", "end") } : {}),
    ...(p.azureRegion || p.location ? { region: p.azureRegion || p.location } : {}),
    ...(p.states?.runtime?.id ? { state: p.states.runtime.id } : {}),
    ...(by.userPrincipalName || by.email || by.displayName ? { createdBy: by.userPrincipalName || by.email || by.displayName } : {}),
    ...(p.expirationTime ? { expiresAt: p.expirationTime } : {})
  };
}

/** Trial environments and when each ends, with the console environment each one is, if any. Pure. */
export function trials(list: PPEnvironment[], consoleEnvs: Environment[], now: Date): ExpiringItem[] {
  return list.filter((e) => e.type === "Trial").map((e) => {
    const days = e.expiresAt ? daysLeft(e.expiresAt, now) : undefined;
    const mine = consoleEnvs.find((c) => e.url && origin(c.address) === origin(e.url));
    const statusValue = () => {
      if (days === undefined) {
        if (e.state === "Disabled") return "expired" as const;
        return "later" as const;
      }
      return statusOf(days);
    };
    return {
      key: `trial:${e.id}`, kind: "Trial environment" as const, name: e.name, environment: mine?.name ?? "",
      ...(e.createdBy ? { owner: e.createdBy } : {}),
      ...(e.expiresAt ? { date: e.expiresAt } : {}), ...(days !== undefined ? { days } : {}),
      status: statusValue(),
      stops: [mine ? `Everything in ${mine.name}: its apps, flows and data` : "Everything in the environment: its apps, flows and data"],
      detail: `Trial${e.region ? (" in " + e.region) : ""}. Convert it if it's still needed.`,
      fix: { label: "Power Platform admin center", url: `https://admin.powerplatform.microsoft.com/manage/environments/environment/${e.id}/hub` }
    };
  });
}

/** A cloud flow, with the connections and references its definition names. */
export interface FlowUse { name: string; on: boolean; connections: string[]; references: string[] }
/** A connection reference and the connection it points at. */
export interface ReferenceUse { logicalName: string; displayName: string; connectionId?: string }

/** What stops if a connection stays broken: flows that name it or use a reference to it (on ones first), then those references. Pure. */
export function whatStops(c: PowerConnection, flows: FlowUse[], refs: ReferenceUse[]): string[] {
  const myRefs = refs.filter((r) => r.connectionId === c.name);
  const names = new Set(myRefs.map((r) => r.logicalName.toLowerCase()));
  const using = flows.filter((f) => f.connections.includes(c.name) || f.references.some((r) => names.has(r)));
  using.sort((a, b) => Number(b.on) - Number(a.on) || a.name.localeCompare(b.name));
  return [...using.map((f) => `Flow: ${f.name}${f.on ? "" : " (off)"}`), ...myRefs.map((r) => `Connection reference: ${r.displayName}`)];
}

/** Every cloud flow's connections. Reads only. */
async function flowUses(dv: Reader): Promise<FlowUse[]> {
  const rows = await dv.all<Record<string, unknown>>("workflows?$select=workflowid,name,statecode,clientdata&$filter=category eq 5", 2000);
  return rows.map((r) => {
    const entries = flowEntries(String(r.clientdata ?? ""));
    return {
      name: String(r.name ?? ""), on: Number(r.statecode) === 1,
      connections: entries.flatMap((e) => (e.connectionName ? [e.connectionName] : [])),
      references: entries.flatMap((e) => (e.referenceLogicalName ? [e.referenceLogicalName] : []))
    };
  });
}

/** Every connection reference. Reads only. */
async function referenceUses(dv: Reader): Promise<ReferenceUse[]> {
  const rows = await dv.all<Record<string, unknown>>("connectionreferences?$select=connectionreferencelogicalname,connectionreferencedisplayname,connectionid");
  return rows.map((r) => ({
    logicalName: String(r.connectionreferencelogicalname ?? ""),
    displayName: String(r.connectionreferencedisplayname || r.connectionreferencelogicalname || ""),
    ...(typeof r.connectionid === "string" && r.connectionid ? { connectionId: r.connectionid } : {})
  }));
}

const ORDER: Record<ExpiringItem["status"], number> = { expired: 0, broken: 1, soon: 2, later: 3 };

/** Reads trials and each environment's connections, most urgent first. A source that can't be read is listed with why. GET only. */
export async function checkExpiring(hub: ConnectorHub, envs: Environment[], now = new Date()): Promise<ExpiringReport> {
  const items: ExpiringItem[] = [];
  const errors: ExpiringReport["errors"] = [];
  const dvEnvs = envs.filter((e) => e.kind === "dataverse");
  let tenant: PPEnvironment[] = [];
  try {
    const raw = await adminReader(hub.use(POWER_AUTOMATE)).all<Record<string, unknown>>("environments?api-version=2021-04-01", 2000);
    tenant = raw.map(toPPEnvironment).filter((e): e is PPEnvironment => !!e);
    items.push(...trials(tenant, dvEnvs, now));
  } catch (e) {
    errors.push({ source: "Trial environments (Power Platform admin)", error: firstLine(e) });
  }
  await Promise.all(dvEnvs.map(async (env) => {
    try {
      const dv = dataverseReader(env.address, hub.use(DATAVERSE));
      const ppId = tenant.find((t) => t.url && origin(t.url) === origin(env.address))?.id ?? (await powerPlatformId(dv));
      if (!ppId) throw new Error("Couldn't find its Power Platform environment ID.");
      const conns = (await connectionsReader(ppId, hub.use(POWER_AUTOMATE)).all<Record<string, unknown>>("connections?api-version=2016-11-01", 5000)).map(toConnection);
      const broken = conns.filter((c) => !c.connected);
      if (!broken.length) return;
      const [flows, refs] = await Promise.all([flowUses(dv), referenceUses(dv)]);
      for (const c of broken) items.push({
        key: `conn:${ppId}:${c.name}`, kind: "Connection", name: c.displayName || c.name, environment: env.name,
        ...(c.createdByEmail ? { owner: c.createdByEmail } : {}), status: "broken", stops: whatStops(c, flows, refs),
        detail: `${c.connectorName.replace(/^shared_/, "")}: it needs signing in again.`,
        fix: { label: "Connections in Power Apps", url: `https://make.powerapps.com/environments/${ppId}/connections` }
      });
    } catch (e) {
      errors.push({ source: `Connections in ${env.name}`, error: firstLine(e) });
    }
  }));
  items.sort((a, b) => ORDER[a.status] - ORDER[b.status] || (a.days ?? 1e9) - (b.days ?? 1e9) || a.environment.localeCompare(b.environment) || a.name.localeCompare(b.name));
  return { checkedAt: now.toISOString(), items, errors };
}

/** Where a client's latest check, the reminders already given and those due are kept. Per client: the store is the organisation's. */
const REPORT = (clientId: string) => `client/${clientId}/expiring/latest`;
const SENT = (clientId: string) => `client/${clientId}/expiring/sent`;
const DUE = (clientId: string) => `client/${clientId}/expiring/due`;

/** The latest check kept, if any. */
export async function loadReport(store: OrgStore, clientId: string): Promise<ExpiringReport | undefined> {
  const raw = await store.getState(REPORT(clientId));
  try { return raw ? (JSON.parse(raw) as ExpiringReport) : undefined; } catch { return undefined; }
}

/**
 * The reminders due now that haven't been given before: at 60, 30, 14, 7 and 1 days before an end
 * date and once past, and once for each connection that stops working. Pure.
 */
export function dueReminders(r: ExpiringReport, sent: Set<string>, now = new Date()): Reminder[] {
  const out: Reminder[] = [];
  for (const it of r.items) {
    const whereParts = [it.environment, it.owner ? `made by ${it.owner}` : ""].filter(Boolean).join(", ");
    const where = whereParts ? ` (${whereParts})` : "";
    let stops;
    if (it.stops.length) stops = ` Stops: ${it.stops.slice(0, 5).join("; ")}${it.stops.length > 5 ? (" and " + (it.stops.length - 5) + " more") : ""}.`;
    else stops = "";
    if (it.status === "broken") {
      const id = `${it.key}|broken`;
      if (!sent.has(id)) out.push({ id, key: it.key, severity: "warning", title: `Connection not working: ${it.name}${where}`, detail: `${it.detail ?? ""}${stops}`.trim(), fix: it.fix, at: now.toISOString() });
      continue;
    }
    const days = it.date ? daysLeft(it.date, now) : it.days;
    const step = reminderStep(days);
    if (step === undefined) continue;
    const id = `${it.key}|${step}`;
    if (sent.has(id)) continue;
    let when;
    if (days! < 0) when = `ended ${-days!} day${days === -1 ? "" : "s"} ago`;
    else if (days === 0) when = "ends today";
    else when = `ends in ${days} day${days === 1 ? "" : "s"}`;
    out.push({ id, key: it.key, step, severity: step <= 7 ? "critical" : "warning", title: `${it.kind} ${it.name}${where} ${when}`, detail: stops.trim(), fix: it.fix, at: now.toISOString() });
  }
  return out;
}

/** Checks, keeps the result and the reminders now due (newest first, at most 200), and returns both. */
async function checkAndKeep(hub: ConnectorHub, store: OrgStore, clientId: string, envs: Environment[], now: Date): Promise<{ report: ExpiringReport; reminders: Reminder[] }> {
  const report = await checkExpiring(hub, envs, now);
  await store.putState(REPORT(clientId), JSON.stringify(report));
  let sent = new Set<string>();
  try { sent = new Set(JSON.parse((await store.getState(SENT(clientId))) ?? "[]") as string[]); } catch { /* start again */ }
  const fresh = dueReminders(report, sent, now);
  for (const r of fresh) sent.add(r.id);
  await store.putState(SENT(clientId), JSON.stringify([...sent].slice(-2000)));
  const due = [...fresh, ...(await loadDue(store, clientId))].slice(0, 200);
  await store.putState(DUE(clientId), JSON.stringify(due));
  return { report, reminders: fresh };
}

async function loadDue(store: OrgStore, clientId: string): Promise<Reminder[]> {
  try { return JSON.parse((await store.getState(DUE(clientId))) ?? "[]") as Reminder[]; } catch { return []; }
}

/** The workbook: every item, with what stops and its fix link. */
export function expiringWorkbook(r: ExpiringReport, brand?: string): Buffer {
  const head = ["Status", "Ends", "Days left", "What", "Name", "Environment", "Made by", "What stops", "Detail", "Fix", "Fix link"];
  const rows: XCell[][] = [
    [{ v: `Expiring & broken, checked ${r.checkedAt.slice(0, 16).replace("T", " ")}`, s: "title" }], [],
    head.map((v) => ({ v, s: "head" })),
    ...r.items.map((i) => [i.status, i.date?.slice(0, 10) ?? "", i.days ?? "", i.kind, i.name, i.environment, i.owner ?? "", { v: i.stops.join("\n"), s: "wrap" as const }, i.detail ?? "", i.fix.label, { v: i.fix.url, s: "link" as const }])
  ];
  const sheets = [{ name: "Expiring and broken", rows, freezeRow: 3, widths: [10, 12, 10, 18, 32, 18, 28, 48, 40, 26, 50] }];
  if (r.errors.length) sheets.push({ name: "Not read", rows: [["Source", "Why"].map((v) => ({ v, s: "head" })), ...r.errors.map((e) => [e.source, e.error])], freezeRow: 1, widths: [40, 80] } as never);
  return buildXlsx(sheets, { title: "Expiring & broken", ...(brand ? { brand } : {}) });
}

/** The daily check. */
export const EXPIRING_JOBS: Record<string, JobWork> = {
  "expiring.daily": async ({ ctx, store, environments, systems, now }) => {
    if (!ctx.clientId) return "No client.";
    if (!environments.some((e) => e.kind === "dataverse")) return "No Dataverse environments.";
    const { report, reminders } = await checkAndKeep(await systems(), store, ctx.clientId, environments, now);
    if (!report.items.length && report.errors.length) throw new Error(report.errors.map((e) => `${e.source}: ${e.error}`).join("; "));
    return [`${report.items.length} item${report.items.length === 1 ? "" : "s"}`, `${reminders.length} reminder${reminders.length === 1 ? "" : "s"} due`, ...report.errors.map((e) => `couldn't read ${e.source}`)].join("; ");
  }
};

/** The module's route handlers. */
export const EXPIRING_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/expiring/report": async (c) => {
    if (!c.ctx.clientId) throw new HttpError(400, "Choose a client first.");
    const report = (await loadReport(c.store, c.ctx.clientId)) ?? null;
    return { report, reminders: (await loadDue(c.store, c.ctx.clientId)).slice(0, 30), reminderDays: [...REMINDER_DAYS], canCheck: can(c.ctx, c.access, "expiring.run") };
  },
  "POST /api/expiring/check": async (c) => {
    if (!c.ctx.clientId) throw new HttpError(400, "Choose a client first.");
    const envs = await c.directory.environments(c.ctx.clientId);
    const { report, reminders } = await checkAndKeep(await c.systems(), c.store, c.ctx.clientId, envs, new Date());
    await writeAudit(c.store, c.ctx, { what: "expiring.check", ...(c.ctx.clientId ? { clientId: c.ctx.clientId } : {}), result: "ok", detail: { items: report.items.length, reminders: reminders.length, notRead: report.errors.length } });
    return { report, reminders: (await loadDue(c.store, c.ctx.clientId)).slice(0, 30), reminderDays: [...REMINDER_DAYS], canCheck: true };
  },
  "GET /api/expiring/workbook": async (c) => {
    if (!c.ctx.clientId) throw new HttpError(400, "Choose a client first.");
    const r = await loadReport(c.store, c.ctx.clientId);
    if (!r) throw new HttpError(404, "Nothing checked yet. Choose Check now first.");
    return { file: expiringWorkbook(r, (await c.directory.branding()).textColour!), type: XLSX, name: `expiring-${r.checkedAt.slice(0, 10)}.xlsx` };
  }
};

/** The overview tile: what has ended, stopped working or ends within 30 days, from the latest check kept. */
export const EXPIRING_TILES: Record<string, TileWork> = {
  due: async ({ ctx, store }) => {
    const r = await loadReport(store, ctx.clientId);
    if (!r) return undefined;
    const ended = r.items.filter((i) => i.status === "expired").length;
    const broken = r.items.filter((i) => i.status === "broken").length;
    const soon = r.items.filter((i) => i.status === "soon").length;
    const n = ended + broken + soon;
    const toneValue = () => {
      if (ended || broken) return "bad";
      if (soon) return "warn";
      return "good";
    };
    return {
      value: n,
      sub: n ? [broken && `${broken} not working`, ended && `${ended} ended`, soon && `${soon} within 30 days`].filter(Boolean).join(", ") : "Nothing due",
      tone: toneValue(),
      parts: [{ name: "Not working", v: broken, tone: "bad" as const }, { name: "Ended", v: ended, tone: "bad" as const }, { name: "Within 30 days", v: soon, tone: "warn" as const }].filter((p) => p.v),
      partsLabel: "Expiring and broken"
    };
  }
};
