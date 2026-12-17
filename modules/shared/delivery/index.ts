/**
 * Scheduled report delivery: any report on the Reports page, made on a schedule (daily, weekly or monthly
 * at an hour you choose) and saved to a folder on this PC, with an optional note in a Teams channel.
 *
 * The console on your PC fetches the report from its own route (platform/jobs/selffetch), so a delivered
 * file is exactly what the Reports page gives you, branding included. The file goes to the folder only:
 * the console keeps the delivery settings and a one-line log of each delivery (time, report, file name,
 * result), never the report itself. Making a report only reads the client's systems.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { randomUUID } from "node:crypto";
import { validateWebhook } from "../../../legacy/src/core/alerts.js";
import { postMessage } from "../../../legacy/src/core/monthlymessage.js";
import { writeAudit } from "../../../platform/audit/audit.js";
import { can } from "../../../platform/identity/permissions.js";
import { HttpError, type RouteHandler } from "../../../platform/http/server.js";
import type { JobWork } from "../../../platform/jobs/schedules.js";
import { selfFetch, type SelfFetch } from "../../../platform/jobs/selffetch.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";
import type { OrgStore } from "../../../platform/storage/store.js";

const F = "delivery";

export const DELIVERY_MANIFEST: ModuleManifest = {
  id: "delivery",
  version: "1.0.0",
  name: "Report delivery",
  dependsOn: [],
  permissions: [
    { id: "delivery.read", name: "See report deliveries", description: "See which reports are delivered on a schedule, and how each delivery went." },
    { id: "delivery.manage", name: "Set up report deliveries", description: "Add, change, remove or send now a scheduled report delivery, and choose its Teams channel. Reports only read client systems." }
  ],
  features: [{ id: F, name: "Scheduled report delivery", plan: "essentials", useCases: ["delivery", "reports"] }],
  routes: [
    { method: "GET", path: "/api/delivery/list", permission: "delivery.read", feature: F },
    { method: "PUT", path: "/api/delivery/save", permission: "delivery.manage", feature: F, changesClientSystem: false },
    { method: "POST", path: "/api/delivery/remove", permission: "delivery.manage", feature: F, changesClientSystem: false },
    { method: "POST", path: "/api/delivery/send", permission: "delivery.manage", feature: F, changesClientSystem: false },
    { method: "PUT", path: "/api/delivery/teams", permission: "delivery.manage", feature: F, changesClientSystem: false }
  ],
  pages: [{ route: "#/delivery", title: "Report delivery", group: "Shared", permission: "delivery.read", feature: F }],
  jobs: [{ id: "delivery.send", schedule: "hourly", name: "Report delivery", description: "Every hour, makes the reports that are due and saves them to their folder on this PC (and notes them in Teams if set). Reads only.", permission: "delivery.read", feature: F }],
  reports: [],
  tiles: [],
  mcpTools: [],
  useCases: ["delivery", "reports"]
};

/** One scheduled delivery of a report. */
export interface Delivery {
  id: string;
  /** The report's name, as the Reports page shows it. */
  name: string;
  /** The report's GET route and the format to make. */
  route: string;
  format: string;
  /** The environment, for reports that ask for one, and the query name it goes in. */
  environment?: { query: string; id: string; name: string };
  /** The month, for reports that ask for one: the month before the delivery. */
  monthQuery?: string;
  frequency: "daily" | "weekly" | "monthly";
  /** Weekly: 1 (Monday) to 7 (Sunday). Monthly: 1 to 28. */
  day: number;
  /** The hour (0–23, this PC's time) it is made from. */
  hour: number;
  /** Where the file is saved; the default folder when not set. */
  folder?: string;
  teams: boolean;
  on: boolean;
}

/** One line in the delivery log: what was delivered, never the report itself. */
export interface DeliveryLog { id: string; deliveryId: string; name: string; at: string; ok: boolean; file?: string; teams?: boolean; error?: string; byHand?: boolean }

interface Settings { deliveries: Delivery[]; webhook?: string }

const key = (clientId: string, what: string) => `client/${clientId}/delivery/${what}`;
const FORMATS = new Set(["docx", "xlsx", "html", "csv", "pdf", "zip", "json", "pptx", "powerbi"]);
const pad = (n: number) => String(n).padStart(2, "0");
const localDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

async function settings(store: OrgStore, clientId: string): Promise<Settings> {
  const raw = await store.getState(key(clientId, "settings"));
  return raw ? (JSON.parse(raw) as Settings) : { deliveries: [] };
}

/** The folder a client's reports go to unless a delivery says otherwise. */
export function defaultFolder(clientName: string): string {
  return join(homedir(), "Documents", "Admin Console reports", clientName.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").trim() || "Client");
}

/**
 * The period a delivery is due in at `now` (so it is made once per period), or undefined when it isn't due.
 * Weekly and monthly deliveries missed while the PC was off are made later in the same week or month.
 */
export function duePeriod(d: Pick<Delivery, "frequency" | "day" | "hour" | "on">, now: Date): string | undefined {
  if (!d.on) return undefined;
  const reached = (dayNow: number) => dayNow > d.day || (dayNow === d.day && now.getHours() >= d.hour);
  if (d.frequency === "daily") return now.getHours() >= d.hour ? localDay(now) : undefined;
  if (d.frequency === "weekly") {
    const wd = now.getDay() || 7;
    const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (wd - 1));
    return reached(wd) ? `w${localDay(monday)}` : undefined;
  }
  return reached(now.getDate()) ? localDay(now).slice(0, 7) : undefined;
}

/** The route a delivery fetches. */
export function deliveryPath(d: Delivery, now: Date): string {
  const q = new URLSearchParams({ format: d.format });
  if (d.environment) q.set(d.environment.query, d.environment.id);
  if (d.monthQuery) { const m = new Date(now.getFullYear(), now.getMonth() - 1, 1); q.set(d.monthQuery, `${m.getFullYear()}-${pad(m.getMonth() + 1)}`); }
  return `${d.route}?${q}`;
}

const safeName = (s: string) => s.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").slice(0, 150);

/** Makes one delivery now: fetches the report, saves it to the folder, notes it in Teams, and logs a summary. */
export async function deliver(o: { store: OrgStore; clientId: string; clientName: string; delivery: Delivery; webhook?: string; fetchReport: SelfFetch; now: Date; logId: string; byHand?: boolean; teamsFetch?: typeof fetch }): Promise<DeliveryLog> {
  const d = o.delivery;
  const log: DeliveryLog = { id: o.logId, deliveryId: d.id, name: d.name, at: o.now.toISOString(), ok: false, ...(o.byHand ? { byHand: true } : {}) };
  try {
    const file = await o.fetchReport(deliveryPath(d, o.now), o.clientId);
    const folder = d.folder || defaultFolder(o.clientName);
    await mkdir(folder, { recursive: true });
    const name = safeName(`${localDay(o.now)} ${file.name}`);
    await writeFile(join(folder, name), file.data);
    log.ok = true;
    log.file = name;
    if (d.teams && o.webhook) {
      try { await postMessage(o.webhook, { kind: "client", title: `${d.name} for ${o.clientName}`, intro: `Made and saved as ${name}.`, sections: [] }, o.teamsFetch ? { fetchImpl: o.teamsFetch } : {}); log.teams = true; } catch (e) { log.teams = false; log.error = `Saved, but couldn't post to Teams: ${(e as Error).message}`; }
    }
  } catch (e) {
    log.error = (e as Error).message.split("\n")[0]!.slice(0, 300);
  }
  await o.store.putRecord(key(o.clientId, "log"), o.logId, log);
  return log;
}

/** The deliveries due now for one client, made in turn. Returns one line saying what it did. */
export async function deliverDue(o: { store: OrgStore; clientId: string; clientName: string; fetchReport: SelfFetch; now: Date; teamsFetch?: typeof fetch }): Promise<string> {
  const s = await settings(o.store, o.clientId);
  let made = 0, failed = 0;
  for (const d of s.deliveries) {
    const period = duePeriod(d, o.now);
    if (!period) continue;
    const logId = `${period}-${d.id}`;
    if (!(await o.store.createRecord(key(o.clientId, "log"), logId, { id: logId, deliveryId: d.id, name: d.name, at: o.now.toISOString(), ok: false }))) continue;
    const r = await deliver({ ...o, delivery: d, ...(s.webhook ? { webhook: s.webhook } : {}), logId });
    if (r.ok) made++; else failed++;
  }
  if (made || failed) return `${made} report${made === 1 ? "" : "s"} delivered${failed ? (", " + failed + " failed") : ""}`;
  return "Nothing due.";
}

const need = (id: string | null | undefined) => { if (!id) { throw new HttpError(400, "Choose a client first."); } return id; };
const int = (v: unknown, lo: number, hi: number, what: string) => {
  if (typeof v !== "number" || !Number.isInteger(v) || v < lo || v > hi) throw new HttpError(400, `${what} must be ${lo} to ${hi}.`);
  return v;
};

/** Checks a delivery sent from the page and returns it as it will be kept. */
export function validDelivery(b: Record<string, unknown>, id: string): Delivery {
  const name = typeof b.name === "string" ? b.name.trim().slice(0, 120) : "";
  if (!name) throw new HttpError(400, "Choose a report.");
  if (typeof b.route !== "string" || !/^\/api\/[a-z0-9-]+(\/[a-z0-9-]+)+$/.test(b.route)) throw new HttpError(400, "That report can't be delivered.");
  if (typeof b.format !== "string" || !FORMATS.has(b.format)) throw new HttpError(400, "Choose a format.");
  const frequency = b.frequency === "daily" || b.frequency === "weekly" || b.frequency === "monthly" ? b.frequency : undefined;
  if (!frequency) throw new HttpError(400, "Choose daily, weekly or monthly.");
  let day;
  if (frequency === "daily") day = 1;
  else day = int(b.day, 1, frequency === "weekly" ? 7 : 28, frequency === "weekly" ? "The weekday" : "The day of the month");
  const hour = int(b.hour, 0, 23, "The hour");
  const folder = typeof b.folder === "string" && b.folder.trim() ? b.folder.trim() : undefined;
  if (folder && (!isAbsolute(folder) || folder.length > 400)) throw new HttpError(400, "The folder must be a full path, like C:\\Reports\\Example.");
  const e = b.environment as { query?: unknown; id?: unknown; name?: unknown } | undefined;
  let environment;
  if (e && typeof e.query === "string" && /^[a-zA-Z]+$/.test(e.query) && typeof e.id === "string" && e.id) environment = { query: e.query, id: e.id, name: typeof e.name === "string" ? e.name.slice(0, 120) : e.id };
  else environment = undefined;
  const monthQuery = typeof b.monthQuery === "string" && /^[a-zA-Z]+$/.test(b.monthQuery) ? b.monthQuery : undefined;
  return { id, name, route: b.route, format: b.format, frequency, day, hour, teams: b.teams === true, on: b.on !== false, ...(folder ? { folder } : {}), ...(environment ? { environment } : {}), ...(monthQuery ? { monthQuery } : {}) };
}

/** The module's route handlers. */
export const DELIVERY_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/delivery/list": async ({ ctx, store, directory, access }) => {
    const clientId = need(ctx.clientId);
    const s = await settings(store, clientId);
    const client = (await directory.clients()).find((c) => c.id === clientId);
    const log = (await store.listRecords<DeliveryLog>(key(clientId, "log"), 500)).map((r) => r.data).sort((a, b) => b.at.localeCompare(a.at)).slice(0, 50);
    return { deliveries: s.deliveries, teams: !!s.webhook, log, defaultFolder: defaultFolder(client?.name ?? clientId), local: !!selfFetch(), canManage: can(ctx, access, "delivery.manage") };
  },
  "PUT /api/delivery/save": async ({ ctx, store, body }) => {
    const clientId = need(ctx.clientId);
    const b = (body ?? {}) as Record<string, unknown>;
    const id = typeof b.id === "string" && /^[a-z0-9-]{8,40}$/.test(b.id) ? b.id : randomUUID();
    const d = validDelivery(b, id);
    await store.mutateState(key(clientId, "settings"), (prev) => {
      const s: Settings = prev ? (JSON.parse(prev) as Settings) : { deliveries: [] };
      const at = s.deliveries.findIndex((x) => x.id === id);
      if (at >= 0) s.deliveries[at] = d; else { if (s.deliveries.length >= 50) { throw new HttpError(400, "A client can have up to 50 deliveries."); } s.deliveries.push(d); }
      return JSON.stringify(s);
    });
    await writeAudit(store, ctx, { what: "delivery.saved", clientId, result: "ok", detail: { id, name: d.name, frequency: d.frequency, folder: !!d.folder, teams: d.teams } });
    return d;
  },
  "POST /api/delivery/remove": async ({ ctx, store, body }) => {
    const clientId = need(ctx.clientId);
    const id = (body as { id?: unknown } | undefined)?.id;
    if (typeof id !== "string") throw new HttpError(400, "Which delivery?");
    await store.mutateState(key(clientId, "settings"), (prev) => {
      const s: Settings = prev ? (JSON.parse(prev) as Settings) : { deliveries: [] };
      return JSON.stringify({ ...s, deliveries: s.deliveries.filter((x) => x.id !== id) });
    });
    await writeAudit(store, ctx, { what: "delivery.removed", clientId, result: "ok", detail: { id } });
    return { ok: true };
  },
  "POST /api/delivery/send": async ({ ctx, store, body, directory }) => {
    const clientId = need(ctx.clientId);
    const fetchReport = selfFetch();
    if (!fetchReport) throw new HttpError(409, "Report delivery runs in the console on your PC.");
    const id = (body as { id?: unknown } | undefined)?.id;
    const s = await settings(store, clientId);
    const d = s.deliveries.find((x) => x.id === id);
    if (!d) throw new HttpError(404, "That delivery isn't set up.");
    const client = (await directory.clients()).find((c) => c.id === clientId);
    const now = new Date();
    const log = await deliver({ store, clientId, clientName: client?.name ?? clientId, delivery: d, ...(s.webhook ? { webhook: s.webhook } : {}), fetchReport, now, logId: `byhand-${now.getTime()}-${d.id}`, byHand: true });
    await writeAudit(store, ctx, { what: "delivery.sent", clientId, result: log.ok ? "ok" : "failed", detail: { id: d.id, name: d.name } });
    return log;
  },
  "PUT /api/delivery/teams": async ({ ctx, store, body }) => {
    const clientId = need(ctx.clientId);
    const w = (body as { webhook?: unknown } | undefined)?.webhook;
    let webhook: string | undefined;
    if (typeof w === "string" && w.trim()) {
      try { webhook = validateWebhook(w.trim()); } catch (e) { throw new HttpError(400, (e as Error).message + "."); }
    }
    await store.mutateState(key(clientId, "settings"), (prev) => {
      const s: Settings = prev ? (JSON.parse(prev) as Settings) : { deliveries: [] };
      if (webhook) s.webhook = webhook; else delete s.webhook;
      return JSON.stringify(s);
    });
    await writeAudit(store, ctx, { what: "delivery.teams", clientId, result: "ok", detail: { set: !!webhook } });
    return { teams: !!webhook };
  }
};

/** The hourly job: makes the deliveries that are due for the client. */
export const DELIVERY_JOBS: Record<string, JobWork> = {
  "delivery.send": async ({ ctx, store, now }) => {
    const fetchReport = selfFetch();
    if (!fetchReport) return "Report delivery runs in the console on your PC.";
    const clientId = ctx.clientId!;
    const s = await settings(store, clientId);
    if (!s.deliveries.length) return "No deliveries set up.";
    const client = (await store.listRecords<{ id: string; name: string }>("client")).find((r) => r.data.id === clientId)?.data;
    return deliverDue({ store, clientId, clientName: client?.name ?? clientId, fetchReport, now });
  }
};

