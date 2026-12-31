/**
 * Updates & hotfixes: what Microsoft has changed or will change in the client's environments.
 * - Microsoft's own solution updates applied to each Dataverse environment (from solution history),
 *   and each environment's Dataverse version, with the ones that differ marked;
 * - Business Central: the version update scheduled or available and the date it must be taken by,
 *   the update window, and app updates waiting (admin center, needs the admin role);
 * - Message Center posts for the client's products that plan a change or need action, with act-by dates.
 * Reads only. The weekly job passes what's due soon, and failed Microsoft updates, to Alerts.
 */
import { BUSINESS_CENTRAL } from "../../../connectors/business-central/index.js";
import { DATAVERSE, dataverseReader } from "../../../connectors/dataverse/index.js";
import { GRAPH } from "../../../connectors/graph/index.js";
import type { Alert } from "../../../legacy/src/core/alerts.js";
import { bcReader } from "../../../legacy/src/core/bcread.js";
import { bcEnvironmentsOrChosen } from "../../../legacy/src/core/businesscentral.js";
import { graphReader } from "../../../legacy/src/core/graphread.js";
import { readMessageCenter, type McMessage } from "../../../legacy/src/core/messagecenter.js";
import { writeAudit } from "../../../platform/audit/audit.js";
import { ConnectorError } from "../../../platform/connect/contract.js";
import type { ConnectorHub } from "../../../platform/connect/hub.js";
import type { Environment } from "../../../platform/directory/directory.js";
import { HttpError, type RouteHandler } from "../../../platform/http/server.js";
import { can } from "../../../platform/identity/permissions.js";
import type { JobWork } from "../../../platform/jobs/schedules.js";
import type { OrgStore } from "../../../platform/storage/store.js";
import { readEnvironment, isMicrosoft, type HistoryRow } from "./index.js";
import { tablesWorkbook } from "../../../platform/documents/tableexport.js";
import { noteMicrosoftUpdates } from "../whatchanged/index.js";
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";


const BC_APP = "/admin/v2.24/applications/BusinessCentral/environments";
const DAY = 86_400_000;

/** A Microsoft solution update in one environment (the latest per solution). */
export interface MsUpdate { envId: string; env: string; solution: string; version: string; at: string; kind?: string; ok?: boolean; error?: string; /** Not there at the check before. */ isNew?: boolean }

/** One Business Central environment's updates. */
export interface BcUpdates {
  env: string;
  version: string;
  /** The version update selected or available, and the dates. */
  update?: { targetVersion: string; date?: string; latestDate?: string };
  window?: { start: string; end: string; timeZone: string };
  appUpdates: { name: string; publisher: string; version: string }[];
  error?: string;
  /** The version update or an app update wasn't there at the check before. */
  isNew?: boolean;
}

/** What the Updates & hotfixes page shows. */
export interface UpdatesAnswer {
  at: string;
  microsoft: MsUpdate[];
  dataverse: { envId: string; env: string; version?: string; error?: string }[];
  businessCentral: BcUpdates[];
  /** Message Center posts that plan a change or need action, for the client's products. */
  messages: (McMessage & { isNew?: boolean })[];
  errors: { source: string; error: string }[];
}

/** The last updates check as a workbook: Microsoft solution updates, Business Central, Message Center. */
export function updatesWorkbook(u: UpdatesAnswer, brand?: string): Buffer {
  const yes = (b?: boolean) => (b ? "New" : "");
  return tablesWorkbook("Updates & hotfixes", [
    { sheet: "Microsoft solutions", title: `Microsoft solution updates, checked ${u.at.slice(0, 10)}`, columns: ["Environment", "Solution", "Version", "When", "Result", "Error", "Since last check"],
      rows: u.microsoft.map((m) => [m.env, m.solution, m.version, m.at.slice(0, 10), m.ok === false ? "Failed" : "Done", m.error ?? "", yes(m.isNew)]) },
    { sheet: "Business Central", title: "Business Central updates", columns: ["Environment", "Version", "Update to", "Scheduled", "Latest date", "App updates", "Since last check"],
      rows: u.businessCentral.map((b) => [b.env, b.version, b.update?.targetVersion ?? "", b.update?.date?.slice(0, 10) ?? "", b.update?.latestDate?.slice(0, 10) ?? "", b.appUpdates.length, yes(b.isNew)]) },
    { sheet: "Message Center", title: "Message Center posts to plan for", columns: ["Id", "Title", "Services", "Act by", "Major change", "Updated", "Since last check"],
      rows: u.messages.map((m) => [m.id, m.title, m.services.join(", "), m.actBy ?? "", m.isMajorChange ? "Yes" : "", m.updated, yes(m.isNew)]) }
  ], brand);
}

/** The latest Microsoft update per solution per environment, newest first. Pure. */
export function microsoftUpdates(history: HistoryRow[]): MsUpdate[] {
  const latest = new Map<string, HistoryRow>();
  for (const h of history) {
    if (!isMicrosoft(h.publisher) || !/import/i.test(h.operation)) continue;
    const k = `${h.envId}|${h.solution}`;
    if (!latest.has(k) || latest.get(k)!.start < h.start) latest.set(k, h);
  }
  return [...latest.values()].sort((a, b) => b.start.localeCompare(a.start)).map((h) => ({
    envId: h.envId, env: h.env, solution: h.solution, version: h.version, at: h.start,
    ...(h.kind ? { kind: h.kind } : {}), ...(h.ok === undefined ? {} : { ok: h.ok }), ...(h.error ? { error: h.error } : {})
  }));
}

/** Message Center posts worth showing here: a planned change, something to fix, a major change, or a date to act by. Pure. */
export function wantedMessage(m: McMessage): boolean {
  return m.category === "planForChange" || m.category === "preventOrFixIssue" || m.isMajorChange || !!m.actBy;
}

const why = (e: unknown) => String((e as Error)?.message ?? e).split("\n")[0]!;
type Row = Record<string, unknown>;
const s = (v: unknown) => (v === undefined || v === null ? "" : String(v));

async function readBc(hub: ConnectorHub, envs: Environment[], addOns: string[] | undefined): Promise<BcUpdates[] | undefined> {
  if (addOns ? !addOns.includes("business-central") : !envs.some((e) => e.kind === "business-central")) return undefined;
  let bc;
  try { bc = hub.use(BUSINESS_CENTRAL); } catch (e) { if (!addOns && e instanceof ConnectorError && e.kind === "refused") return undefined; throw e; }
  const read = bcReader(bc.tokens, bc.fetch);
  const { envs: list, admin } = await bcEnvironmentsOrChosen(read, envs.filter((e) => e.kind === "business-central").map((e) => e.name));
  if (!admin) throw new Error("Updates come from the Business Central admin center, which needs the Dynamics 365 or Business Central administrator role.");
  return Promise.all(list.map(async (env): Promise<BcUpdates> => {
    const e = `${BC_APP}/${encodeURIComponent(env.name)}`;
    const out: BcUpdates = { env: env.name, version: env.version, appUpdates: [] };
    const [apps, upd, win] = await Promise.allSettled([read.all<Row>(`${e}/apps/availableUpdates`), read.all<Row>(`${e}/updates`), read<Row>(`${e}/settings/upgrade`)]);
    const problems: string[] = [];
    if (apps.status === "fulfilled") out.appUpdates = apps.value.map((r) => ({ name: s(r.name), publisher: s(r.publisher), version: s(r.version) }));
    else problems.push(`app updates: ${why(apps.reason)}`);
    if (upd.status === "fulfilled") {
      const pick = upd.value.find((u) => u.selected === true) ?? upd.value.find((u) => u.available === true);
      const sched = (pick?.scheduleDetails ?? {}) as Row;
      if (pick) out.update = { targetVersion: s(pick.targetVersion), ...(sched.selectedDateTime ? { date: s(sched.selectedDateTime) } : {}), ...(sched.latestSelectableDateTime ? { latestDate: s(sched.latestSelectableDateTime) } : {}) };
    } else if ((upd.reason as { status?: number }).status !== 404) problems.push(`version updates: ${why(upd.reason)}`);
    if (win.status === "fulfilled") {
      const w = win.value;
      const start = s(w.preferredStartTime ?? w.preferredStartTimeUtc);
      if (start) out.window = { start, end: s(w.preferredEndTime ?? w.preferredEndTimeUtc), timeZone: s(w.timeZoneId || (w.preferredStartTimeUtc ? "UTC" : "")) };
    }
    if (problems.length) out.error = problems.join("; ");
    return out;
  }));
}

/** Reads every source (GET only). `addOns` undefined (a job): Business Central is tried when the client has one, and skipped quietly without the add-on. */
export async function readUpdates(hub: ConnectorHub, envs: Environment[], addOns: string[] | undefined, now = new Date()): Promise<UpdatesAnswer> {
  const errors: UpdatesAnswer["errors"] = [];
  const dv = envs.filter((e) => e.kind === "dataverse");
  const history: HistoryRow[] = [];
  const dataverse: UpdatesAnswer["dataverse"] = [];
  await Promise.all(dv.map(async (e) => {
    const r = dataverseReader(e.address, hub.use(DATAVERSE));
    const [h, v] = await Promise.allSettled([readEnvironment(r, e), r.get<{ Version?: string }>("RetrieveVersion()")]);
    if (h.status === "fulfilled") history.push(...h.value.history);
    else errors.push({ source: `Solution history (${e.name})`, error: why(h.reason) });
    dataverse.push({ envId: e.id, env: e.name, ...(v.status === "fulfilled" ? { version: s(v.value.Version) } : { error: why(v.reason) }) });
  }));
  let businessCentral: BcUpdates[] = [];
  try { businessCentral = (await readBc(hub, envs, addOns)) ?? []; } catch (e) { errors.push({ source: "Business Central", error: why(e) }); }
  let messages: McMessage[] = [];
  try {
    const g = hub.use(GRAPH);
    messages = (await readMessageCenter(graphReader(g.tokens, g.fetch), now, { days: 120 })).filter(wantedMessage);
  } catch (e) { errors.push({ source: "Message Center", error: why(e) }); }
  dataverse.sort((a, b) => a.env.localeCompare(b.env));
  return { at: now.toISOString(), microsoft: microsoftUpdates(history), dataverse, businessCentral, messages, errors };
}

/** What's due or went wrong, as alerts: failed Microsoft updates, Business Central updates to take within 14 days, Message Center actions within 30. Pure. */
export function updateAlerts(u: UpdatesAnswer, now = new Date()): Alert[] {
  const within = (iso: string | undefined, days: number) => !!iso && Date.parse(iso) - now.getTime() <= days * DAY && Date.parse(iso) >= now.getTime() - DAY;
  return [
    ...u.microsoft.filter((m) => m.ok === false).map((m): Alert => ({ id: `updates|ms|${m.envId}|${m.solution}|${m.version}`, env: m.env, severity: "critical", kind: "release", title: `Microsoft update failed: ${m.solution} ${m.version}`, ...(m.error ? { detail: m.error } : {}), route: "#/updates" })),
    ...u.businessCentral.filter((b) => within(b.update?.latestDate, 14)).map((b): Alert => ({ id: `updates|bc|${b.env}|${b.update!.targetVersion}`, env: `Business Central ${b.env}`, severity: "warning", kind: "release", title: `Business Central ${b.update!.targetVersion} must be taken by ${b.update!.latestDate!.slice(0, 10)}`, route: "#/updates" })),
    ...u.messages.filter((m) => within(m.actBy, 30)).map((m): Alert => ({ id: `updates|mc|${m.id}`, env: "Tenant", severity: "warning", kind: "mc", title: `Act by ${m.actBy}: ${m.title}`, route: "#/updates" }))
  ];
}

const msKey = (m: MsUpdate) => `${m.envId}|${m.solution}|${m.version}`;
const bcKey = (b: BcUpdates) => [b.update?.targetVersion ?? "", ...b.appUpdates.map((a) => `${a.name}@${a.version}`)].join("|");

/** Marks what wasn't there at the check before (nothing is new at the first check). Pure. */
export function markNew(next: UpdatesAnswer, prev: UpdatesAnswer | undefined): UpdatesAnswer {
  if (!prev) return next;
  const ms = new Set(prev.microsoft.map(msKey)), mc = new Set(prev.messages.map((m) => m.id)), bc = new Map(prev.businessCentral.map((b) => [b.env, bcKey(b)]));
  return {
    ...next,
    microsoft: next.microsoft.map((m) => (ms.has(msKey(m)) ? m : { ...m, isNew: true })),
    messages: next.messages.map((m) => (mc.has(m.id) ? m : { ...m, isNew: true })),
    businessCentral: next.businessCentral.map((b) => (bc.get(b.env) === bcKey(b) || !bcKey(b).replace(/\|/g, "") ? b : { ...b, isNew: true }))
  };
}

const key = (clientId: string) => `client/${clientId}/updates/latest`;

async function latest(store: OrgStore, clientId: string): Promise<UpdatesAnswer | undefined> {
  const v = await store.getState(key(clientId));
  return v ? (JSON.parse(v) as UpdatesAnswer) : undefined;
}

/** Reads everything, marks what's new since the last check, keeps it and passes what's due to Alerts. */
export async function checkUpdates(hub: ConnectorHub, store: OrgStore, clientId: string, envs: Environment[], addOns: string[] | undefined, now = new Date()): Promise<UpdatesAnswer> {
  const prev = await latest(store, clientId);
  const u = markNew(await readUpdates(hub, envs, addOns, now), prev);
  await store.putState(key(clientId), JSON.stringify(u));
  // New Microsoft updates also go into What changed, on the day each was applied (kept once each).
  if (prev) await noteMicrosoftUpdates(store, clientId, u.microsoft.filter((m) => m.isNew), u.at);
  await store.putRecord(`client/${clientId}/alerts/external`, "updates", updateAlerts(u, now));
  return u;
}

/** The weekly check (the job runs daily and reads on Mondays only). */
export const UPDATES_JOBS: Record<string, JobWork> = {
  "updates.weekly": async ({ ctx, store, environments, systems, now }) => {
    if (!ctx.clientId) return "No client.";
    if (now.getUTCDay() !== 1) return "Reads on Mondays.";
    const u = await checkUpdates(await systems(), store, ctx.clientId, environments, undefined, now);
    const fresh = u.microsoft.filter((m) => m.isNew).length + u.messages.filter((m) => m.isNew).length + u.businessCentral.filter((b) => b.isNew).length;
    return [`${u.microsoft.length} Microsoft updates`, `${u.messages.length} Message Center posts`, `${fresh} new`, ...u.errors.map((e) => `couldn't read ${e.source}`)].join("; ");
  }
};

/** The Updates & hotfixes routes. */
export const UPDATES_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/versions/updates/workbook": async (c) => {
    if (!c.ctx.clientId) throw new HttpError(400, "Choose a client first.");
    const check = await latest(c.store, c.ctx.clientId);
    if (!check) throw new HttpError(404, "There's no updates check yet. Run one on Updates & hotfixes.");
    return { file: updatesWorkbook(check, (await c.directory.branding()).textColour?.replace("#", "")), type: XLSX, name: "updates-and-hotfixes.xlsx" };
  },
  "GET /api/versions/updates": async (c) => {
    if (!c.ctx.clientId) throw new HttpError(400, "Choose a client first.");
    return { check: (await latest(c.store, c.ctx.clientId)) ?? null, canCheck: can(c.ctx, c.access, "versions.run") };
  },
  "POST /api/versions/updates/check": async (c) => {
    if (!c.ctx.clientId) throw new HttpError(400, "Choose a client first.");
    const check = await checkUpdates(await c.systems(), c.store, c.ctx.clientId, await c.directory.environments(c.ctx.clientId), (await c.directory.entitlement(c.ctx.clientId)).addOns);
    await writeAudit(c.store, c.ctx, { what: "updates.check", clientId: c.ctx.clientId, result: "ok", detail: { microsoft: check.microsoft.length, messages: check.messages.length } });
    return { check, canCheck: true };
  }
};
