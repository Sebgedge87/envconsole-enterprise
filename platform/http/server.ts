/**
 * The web server. Every API request is authenticated, given a tenancy context (organisation, and the
 * client from the `x-client` header when the person may see it), and decided by the module registry
 * from manifests alone: unknown routes 404, features that are off and missing permissions 403 (and
 * audited). Every response carries the security headers; unexpected errors return a reference id
 * and are logged, never the error text.
 */
import { trimChar } from "../kernel/text.js";
import { SignInError } from "../connect/tokens.js";
import { legacyReadFailure } from "../legacy/readErrors.js";
import { brandReport } from "../documents/brand.js";
import { exportNames, readTableExport, tableWorkbook } from "../documents/tableexport.js";
import { buildPack, PACK_REPORT, type PackAudience } from "../legacy/pack.js";
import { createHash, randomUUID } from "node:crypto";
import { overview } from "./overview.js";
import { executive, executiveWorkbook } from "./executive.js";
import { readTiles, type TileAnswer, type TileWork } from "../kernel/tiles.js";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, sep } from "node:path";
import { writeAudit } from "../audit/audit.js";
import { ChangeRefused, runBatch, runChange, type ChangeKind, type ChangeResult, type Risk, type Writer as ChangeWriter } from "../changes/changes.js";
import { findRunner, type ChangeRunner } from "../changes/runners.js";
import { ConnectorError } from "../connect/contract.js";
import type { ConnectorHub } from "../connect/hub.js";
import { legacyHostCalls, readCalls, recordCalls } from "../connect/meter.js";
import { callsWorkbook } from "../connect/meterreport.js";
import type { Environment } from "../directory/directory.js";
import type { ClientEntitlement } from "../entitlements/entitlements.js";
import { ApprovalError, claimForApply, recordApplied, type Approval, type ApprovalPart } from "../changes/approvals.js";
import { EnvironmentBusyError } from "../changes/lock.js";
import { Directory, DirectoryError } from "../directory/directory.js";
import { can, visibleClients, type AccessModel } from "../identity/permissions.js";
import type { EventBus } from "../kernel/events.js";
import type { ModuleRegistry, Entitled } from "../kernel/registry.js";
import { RunLimitError } from "../jobs/runlimit.js";
import { listJobs, runJobNow, saveSetting, type JobInfo, type JobRunRecord, type JobWork, type ScheduleSetting } from "../jobs/schedules.js";
import { OrgStore, type Backend } from "../storage/store.js";
import { checkContext, TenancyError, type Principal, type TenantContext } from "../tenancy/context.js";

/** The section a module's tile sits under on the Modules page: its pages' menu group, "Workspaces" for one-page areas with their own group, or "Platform". */
function moduleGroup(m: { id: string; name: string; pages: { group?: string }[] }): string {
  if (m.id === "admin" || !m.pages.length) return "Platform";
  const g = m.pages.find((p) => p.group && p.group !== "Admin")?.group ?? m.pages[0]!.group ?? "Other";
  return g === m.name ? "Workspaces" : g;
}

/** An error with an HTTP status and a message safe to show. */
export class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/** Who a request is from, or undefined when it isn't signed in. */
export type Authenticator = (req: IncomingMessage) => Promise<{ orgId: string; principal: Principal } | undefined>;

/** What a route handler gets. */
export interface RouteCall {
  ctx: TenantContext;
  overview?: () => Promise<TileAnswer[]>;
  store: OrgStore;
  directory: Directory;
  access: AccessModel;
  entitled: Entitled;
  query: URLSearchParams;
  body: unknown;
  /** The client's systems (connectors), for this request. Fails when the client isn't connected. */
  systems: () => Promise<ConnectorHub>;
  /** One of the client's environments; 404 when it isn't theirs. */
  environment: (id: string | null | undefined) => Promise<Environment>;
  /** Runs a change through the guarded change route, with permissions, approvals and audit. */
  change: <I>(kind: ChangeKind<I>, req: { environmentId: string; items: I[]; reason?: string }, writer: ChangeWriter<I>) => Promise<ChangeResult>;
  /** Asks for one approval covering a change in several environments; it always waits for approval. */
  batch: <I>(kind: ChangeKind<I>, req: { changes: { environmentId: string; items: I[] }[]; reason?: string }) => Promise<ChangeResult>;
  /**
   * Carries out an approved request at once, as the person who asked, environment by environment,
   * and records how it went.
   */
  apply: (approval: Approval) => Promise<Approval>;
  /** True on a local install: the person who asked for a change may approve it themselves. */
  selfApprove: boolean;
  /** The current client's scheduled jobs: list them, change one's setting, or run one now. */
  schedules: { list: () => Promise<JobInfo[]>; set: (key: string, s: ScheduleSetting) => Promise<void>; run: (key: string) => Promise<JobRunRecord> };
}

/** A handler's answer: JSON by default, or a file with its type. */
export type RouteAnswer = unknown | { file: string | Buffer; type: string; name?: string; status?: number };

/** Handles one manifest route. */
export type RouteHandler = (call: RouteCall) => Promise<RouteAnswer>;

/** What the server needs. */
export interface ServerOptions {
  backend: Backend;
  registry: ModuleRegistry;
  handlers: Record<string, RouteHandler>;
  authenticate: Authenticator;
  events?: EventBus;
  /**
   * Pages outside /api/ that an app answers itself (local mode's sign-in callback): return true when
   * the request was answered. Called before the web shell's files.
   */
  outside?: (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<boolean>;
  /** Folder of the web shell's files, served for everything outside /api/. */
  staticDir?: string;
  /** Hosted adds HSTS. */
  hosted?: boolean;
  /** Builds the connector hub for a client (sign-in and tokens). Without it, client systems can't be reached. */
  connect?: (ctx: TenantContext, store: OrgStore, entitlement: ClientEntitlement) => Promise<ConnectorHub>;
  /** Where unexpected errors are logged with their reference id. */
  log?: (ref: string, error: unknown) => void;
  /** How each module carries out an approved change, by change-kind prefix (see changes/runners.ts). */
  runners?: Record<string, ChangeRunner>;
  /** A local install has one person, who may approve their own changes (recorded as self-approved). Never set on the hosted console. */
  selfApprove?: boolean;
  /** The work of each module's jobs, by `module/job` (see jobs/schedules.ts). */
  jobs?: Record<string, JobWork>;
  /** The work of each module's overview tiles, by `module/tile` (see kernel/tiles.ts). */
  tiles?: Record<string, TileWork>;
}

/** A message that is safe to record on an approval: known errors say why, anything else gets a reference. */
function safeMessage(e: unknown, log: (ref: string, error: unknown) => void): string {
  if (e instanceof HttpError || e instanceof ChangeRefused || e instanceof ApprovalError || e instanceof EnvironmentBusyError || e instanceof ConnectorError || e instanceof DirectoryError) return e.message;
  const plain = readableFailure(e);
  if (plain) return plain.error;
  const ref = randomUUID().slice(0, 8);
  log(ref, e);
  return `Something went wrong. Reference ${ref}.`;
}

/**
 * Microsoft read and sign-in failures in plain words, with an HTTP status and what to do. Undefined for
 * anything else (which keeps its reference number).
 */
export function readableFailure(e: unknown): { status: number; error: string; fix?: string } | undefined {
  if (e instanceof SignInError) return { status: 502, error: e.message, fix: "Open your menu (your name, top right) and choose Microsoft account… to sign in again." };
  const read = legacyReadFailure(e);
  if (read) {
    const { service } = read;
    const e2 = read;
    const detail = e2.message.replace(/^[^:]*\(\d+\):\s*/, "").trim();
    const said = detail && detail !== "no details" ? ` Microsoft said: ${detail}` : "";
    if (e2.status === 401) return { status: 502, error: `${service} didn't accept the sign-in for this tenant.${said}`, fix: "Sign in to this tenant again from your menu, or check the client's connection under Clients." };
    if (e2.status === 403) return { status: 502, error: `${service} refused the read: the account or app doesn't have permission.${said}`, fix: service === "Business Central" ? "Give the signed-in account the D365 Administrator or Business Central administrator role (or grant the app admin consent), then try again." : "Give the account SharePoint administrator or site access (or grant the app Sites.Read.All consent), then try again." };
    if (e2.status === 404) return { status: 404, error: `${service} couldn't find that. It may have been renamed or removed.${said}` };
    if (e2.status === 429) return { status: 429, error: `${service} is busy and asked us to slow down. Try again in a minute.` };
    if (e2.status >= 500) return { status: 502, error: `${service} had a problem on Microsoft's side (${e2.status}). Try again shortly.${said}` };
    return { status: 502, error: `${service} couldn't complete the read (${e2.status}).${said}` };
  }
  const cause = (e as { cause?: { code?: string } } | undefined)?.cause?.code;
  if (e instanceof TypeError && /fetch failed/i.test(e.message)) return { status: 502, error: `Couldn't reach Microsoft${cause ? (" (" + cause + ")") : ""}. Check this PC's internet connection or proxy, then try again.` };
  if (e instanceof Error && e.name === "AbortError") return { status: 504, error: "Microsoft took too long to answer. Try again shortly." };
  return undefined;
}

const MAX_BODY = 1_000_000;
/** The most a file sent as the request body (an Excel workbook) may be. */
const MAX_FILE_BODY = 10_000_000;
/** Request types sent as a file: the handler gets the bytes as a Buffer instead of parsed JSON. */
const FILE_TYPES = ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "application/octet-stream"];

/** The security headers on every response. */
export function securityHeaders(hosted: boolean): Record<string, string> {
  return {
    "content-security-policy": "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "cross-origin-opener-policy": "same-origin",
    ...(hosted ? { "strict-transport-security": "max-age=31536000; includeSubDomains" } : {})
  };
}

/** The day a time falls on in the UK, as yyyy-mm-dd. Pure. */
export const ukDay = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" }).format(d);

/** A report file kept for the day, so a second download that day doesn't read Microsoft again. */
interface ReportCopy { day: string; at: string; type: string; name?: string; file: string; text: boolean }

/** Where today's copy of a report download is kept: per client, path and query (without `refresh`). Pure. */
export function reportCopyKey(clientId: string, url: URL): string {
  const q = [...url.searchParams].filter(([k]) => k !== "refresh").sort(([a, x], [b, y]) => a.localeCompare(b) || x.localeCompare(y));
  return `client/${clientId}/report-copies/${createHash("sha256").update(url.pathname + "?" + new URLSearchParams(q).toString()).digest("hex").slice(0, 40)}`;
}

function readBody(req: IncomingMessage): Promise<unknown> {
  if (req.method === "GET" || req.method === "HEAD") return Promise.resolve(undefined);
  const type = String(req.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
  const isFile = FILE_TYPES.includes(type);
  const cap = isFile ? MAX_FILE_BODY : MAX_BODY;
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooBig = false;
    req.on("data", (c: Buffer) => {
      size += c.length;
      // Past the cap a little more is read and dropped, so the sender usually gets the answer; past twice the cap the connection is closed.
      if (size > cap * 2) {
        req.destroy();
        reject(new HttpError(413, "The request is too large."));
      } else if (size > cap) tooBig = true;
      else chunks.push(c);
    });
    req.on("error", reject);
    req.on("end", () => {
      if (tooBig) return reject(new HttpError(413, "The request is too large."));
      if (!size) return resolve(undefined);
      // Only JSON or a file: a form or plain text body (which another site can send without asking) is refused.
      if (!isFile && type !== "application/json") return reject(new HttpError(415, "Send JSON."));
      if (isFile) return resolve(Buffer.concat(chunks));
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new HttpError(400, "The request isn't valid JSON."));
      }
    });
  });
}

const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".json": "application/json", ".ico": "image/x-icon", ".webmanifest": "application/manifest+json" };

/** One request's view: who is asking, what they can see and do, and the client they chose. */
interface Scope {
  who: { orgId: string; principal: Principal };
  base: TenantContext;
  store: OrgStore;
  dir0: Directory;
  access: AccessModel;
  visible: string[];
  clientId: string | undefined;
  ctx: TenantContext;
  directory: Directory;
  entitled: Entitled;
}

/** Builds the server. Refuses to start when a manifest route has no handler or a handler no route. */
export function createApiServer(o: ServerOptions): Server {
  const routes = new Set(o.registry.list().flatMap((m) => m.routes.map((r) => `${r.method} ${r.path}`)));
  const missing = [...routes].filter((r) => !o.handlers[r]);
  const extra = Object.keys(o.handlers).filter((h) => !routes.has(h));
  if (missing.length || extra.length) throw new Error(`Routes and handlers don't match. Missing handlers: ${missing.join(", ") || "none"}. Handlers without a route: ${extra.join(", ") || "none"}.`);
  const sched = { registry: o.registry, works: o.jobs ?? {}, ...(o.connect ? { connect: o.connect } : {}) };
  const headers = securityHeaders(!!o.hosted);
  const log = o.log ?? ((ref, e) => console.error(`[${ref}]`, e));
  const accessSeen = new Map<string, number>();

  const send = (res: ServerResponse, status: number, body: unknown, type = "application/json; charset=utf-8", extraHeaders: Record<string, string> = {}) => {
    let data;
    if (Buffer.isBuffer(body)) data = body;
    else if (typeof body === "string" && !type.startsWith("application/json")) data = body;
    else data = JSON.stringify(body ?? null);
    res.writeHead(status, { ...headers, "content-type": type, "cache-control": "no-store", ...extraHeaders });
    res.end(data);
  };

  /** Who is asking, what they can see, and the client they chose (the x-client header). */
  const scopeOf = async (req: IncomingMessage): Promise<Scope> => {
    const who = await o.authenticate(req);
    if (!who) throw new HttpError(401, "Please sign in.");
    const base = checkContext({ orgId: who.orgId, principal: who.principal });
    const store = new OrgStore(o.backend, base);
    const dir0 = new Directory(store, base, o.events);
    const access = await dir0.accessModel();
    const visible = visibleClients(base, access, (await dir0.clients()).map((c) => c.id));
    const wanted = req.headers["x-client"];
    let clientId: string | undefined;
    if (typeof wanted === "string" && wanted) {
      if (!visible.includes(wanted)) throw new HttpError(403, "You can't see that client.");
      clientId = wanted;
    }
    const ctx: TenantContext = { ...base, ...(clientId ? { clientId } : {}) };
    const directory = new Directory(store, ctx, o.events);
    const entitled: Entitled = { org: await directory.plan(), client: clientId ? await directory.entitlement(clientId) : { clientId: "", addOns: [] } };
    return { who, base, store, dir0, access, visible, clientId, ctx, directory, entitled };
  };

  /** The chosen client, for pages that read it: needs client.read. */
  const readableClient = (s: Scope): string => {
    if (!s.clientId) throw new HttpError(400, "Choose a client first.");
    if (!can(s.ctx, s.access, "client.read")) throw new HttpError(403, "Needs the client.read permission.");
    return s.clientId;
  };
  const hostOf = (a: string) => { try { return new URL(a).host.toLowerCase(); } catch { return a.toLowerCase(); } };
  const clientName = async (s: Scope, id: string) => (await s.dir0.clients()).find((c) => c.id === id)?.name;
  const attachment = (name: string) => ({ "content-disposition": `attachment; filename="${name.replace(/[^A-Za-z0-9._ -]/g, "_")}"` });
  const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

  /** Routes every signed-in person has, answered by the platform itself rather than a module. */
  const builtIn: Record<string, (s: Scope, res: ServerResponse, url: URL) => Promise<void>> = {
    "/api/me": async (s, res, url) => {
      const clients = (await s.directory.clients()).filter((c) => s.visible.includes(c.id)).map((c) => ({ id: c.id, name: c.name, isTest: !!c.isTest, ...(can(s.base, s.access, "client.manage", c.id) && c.tenantId ? { tenantId: c.tenantId } : {}) }));
      if (url.searchParams.get("overview") === "1") return send(res, 200, await overview(s.base, clients, s.directory, s.store, s.access, o.registry));
      const canProbe = !!s.clientId && can(s.ctx, s.access, "client.manage") && o.registry.list().some((m) => m.id === "connectionreview") && !s.entitled.client.modulesOff?.includes("connectionreview");
      return send(res, 200, { hosted: !!o.hosted, canProbe, principal: s.who.principal, orgId: s.who.orgId, isAdmin: can(s.ctx, s.access, "org.manage") || can(s.ctx, s.access, "client.manage"), clients, client: s.clientId ?? null, menu: o.registry.menu(s.ctx, s.access, s.entitled), branding: await s.directory.branding(), plan: s.entitled.org, modules: o.registry.list().map((m) => ({ id: m.id, name: m.name, group: moduleGroup(m), pages: m.pages.map((p) => p.title), jobs: m.jobs.length, reports: m.reports.length })), selfApprove: !!o.selfApprove });
    },
    "/api/overview/tiles": async (s, res) => {
      const clientId = readableClient(s);
      return send(res, 200, await readTiles(o.registry, o.tiles ?? {}, { ...s.ctx, clientId }, s.access, s.entitled, s.store, await s.directory.environments(clientId)));
    },
    "/api/overview/executive": async (s, res, url) => {
      const clients = (await s.directory.clients()).filter((c) => s.visible.includes(c.id)).map((c) => ({ id: c.id, name: c.name, isTest: !!c.isTest }));
      const rows = await executive(s.base, clients, s.directory, s.store, s.access, o.registry, o.tiles ?? {});
      if (url.searchParams.get("format") !== "xlsx") return send(res, 200, rows);
      const b = await s.directory.branding();
      return send(res, 200, executiveWorkbook(rows, (b.textColour ?? b.colour).slice(1)), XLSX, attachment(`executive-dashboard-${new Date().toISOString().slice(0, 10)}.xlsx`));
    },
    "/api/overview/reports": async (s, res) => {
      const clientId = readableClient(s);
      const environments = (await s.directory.environments(clientId)).map((e) => ({ id: e.id, name: e.name, kind: e.kind, production: e.production }));
      return send(res, 200, { reports: [...o.registry.reports({ ...s.ctx, clientId }, s.access, s.entitled), { ...PACK_REPORT, module: "platform" }], environments });
    },
    // The client report pack: an executive summary, then every report with something to report on. Reads only.
    "/api/reports/pack": async (s, res, url) => {
      const clientId = readableClient(s);
      const month = url.searchParams.get("month") ?? "";
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new HttpError(400, "Choose a month.");
      const audience: PackAudience = url.searchParams.get("audience") === "internal" ? "internal" : "client";
      const all = await s.directory.environments(clientId);
      const wanted = (url.searchParams.get("environments") ?? "").split(",").filter(Boolean);
      if (wanted.some((id) => !all.some((e) => e.id === id))) throw new HttpError(404, "That environment isn't one of this client's.");
      // Reports made per environment are Dataverse ones, as on the Reports page.
      const environments = all.filter((e) => e.kind === "dataverse" && (!wanted.length || wanted.includes(e.id))).map((e) => ({ id: e.id, name: e.name }));
      const ctx = { ...s.ctx, clientId };
      const hubs: ConnectorHub[] = [];
      const { zip } = await buildPack({
        reports: o.registry.reports(ctx, s.access, s.entitled),
        choice: { month, audience, environments },
        clientName: (await clientName(s, clientId)) ?? clientId,
        preparedBy: (await s.directory.branding()).productName,
        tiles: await readTiles(o.registry, o.tiles ?? {}, ctx, s.access, s.entitled, s.store, all),
        make: (path) => readRoute(s, path, hubs),
        today: new Date().toISOString().slice(0, 10)
      }).finally(() => (hubs.length ? recordCalls(s.store, clientId, { module: "platform", key: "GET /api/reports/pack" }, hubs) : Promise.resolve()));
      await writeAudit(s.store, s.ctx, { what: "reports.pack", clientId, result: "ok", detail: { month, audience, environments: environments.length } });
      return sendAnswer(s, res, { file: zip, type: "application/zip", name: `report-pack-${month}.zip`, brand: false });
    },
    // The function list with its routes, and the API calls each made to this client's systems (counts only).
    "/api/overview/apicalls": async (s, res, url) => {
      const clientId = readableClient(s);
      const days = Math.min(Math.max(Number(url.searchParams.get("days")) || 7, 1), 35);
      const menu = o.registry.menu({ ...s.ctx, clientId }, s.access, s.entitled);
      const functions = o.registry.list().filter((m) => menu.some((p) => p.module === m.id)).map((m) => ({
        module: m.id, name: m.name,
        pages: menu.filter((p) => p.module === m.id).map((p) => ({ route: p.route, title: p.title, ...(p.group ? { group: p.group } : {}) })),
        routes: m.routes.map((r) => ({ method: r.method, path: r.path, ...(r.changesClientSystem ? { changes: true } : {}) })),
        jobs: m.jobs.map((j) => ({ id: j.id, ...(j.name ? { name: j.name } : {}) }))
      }));
      const envs = await s.directory.environments(clientId);
      const environments = envs.map((e) => ({ id: e.id, name: e.name, kind: e.kind, production: e.production, host: hostOf(e.address) }));
      const daysRead = await readCalls(s.store, clientId, days);
      if (url.searchParams.get("format") !== "xlsx") return send(res, 200, { functions, days: daysRead, environments, legacy: legacyHostCalls(daysRead) });
      const chosen = envs.find((e) => e.id === url.searchParams.get("environment"));
      const host = chosen ? hostOf(chosen.address) : undefined;
      const name = await clientName(s, clientId);
      const file = callsWorkbook({ ...(name ? { client: name } : {}), period: days === 1 ? "Today" : `The last ${days} days`, days: daysRead, functions,
        hostName: (h) => environments.find((e) => e.host === h)?.name ?? h, ...(host ? { host } : {}), ...(chosen ? { environment: chosen.name } : {}) });
      const today = new Date().toISOString().slice(0, 10);
      return send(res, 200, file, XLSX, attachment(formatClientFilename(`api-calls-${today}.xlsx`, name ?? clientId, today)));
    }
  };

  const overrides = async (store: OrgStore) => JSON.parse((await store.getState("risk-overrides")) ?? "{}") as Record<string, Risk>;
  const target = (env: Environment) => ({ id: env.id, name: env.name, production: env.production, ...(env.reasonRequired ? { reasonRequired: true } : {}) });
  const changeOptions = async (s: Scope) => ({ store: s.store, access: s.access, featureOn: true, riskOverrides: await overrides(s.store), ...(o.events ? { events: o.events } : {}) });

  /** Carries out an approved change once, as the person who asked: their permission is checked again, and their sign-in is used. */
  const applyApproved = async (s: Scope, a: Approval): Promise<Approval> => {
    const runner = findRunner(o.runners ?? {}, a.kind);
    if (!runner || !a.parts?.length || !a.clientId) throw new HttpError(409, "This change cannot be applied. Ask for a new request.");
    await claimForApply(s.store, a.id);
    // Once claimed, the request always ends applied or failed, never stuck as "used".
    let asker: TenantContext, askerEntitlement: ClientEntitlement, envs: Environment[];
    try {
      asker = checkContext({ orgId: s.base.orgId, principal: a.requester ?? { id: a.requestedBy, kind: "staff" }, clientId: a.clientId });
      askerEntitlement = await s.directory.entitlement(a.clientId);
      envs = await s.directory.environments(a.clientId);
    } catch (e) {
      const error = safeMessage(e, log);
      return recordApplied(s.store, a.id, a.parts.map((part) => ({ ...part, status: "failed", error })));
    }
    const askerEntitled: Entitled = { org: s.entitled.org, client: askerEntitlement };
    // The module must still be on for the client when the change is carried out, not only when it was asked for.
    const kindOn = (permission: string) => {
      const routes = o.registry.list().flatMap((m) => m.routes.filter((r) => r.changesClientSystem && r.permission === permission).map((r) => ({ m, r })));
      return !routes.length || routes.some(({ m, r }) => o.registry.featureOn(m.id, r.feature, askerEntitled));
    };
    let hub: Promise<ConnectorHub> | undefined;
    const systems = () => {
      if (!o.connect) return Promise.reject(new HttpError(503, "Client systems can't be reached from here yet: sign-in isn't set up."));
      hub ??= o.connect(asker, s.store, askerEntitlement);
      return hub;
    };
    const reason = a.reason ? { reason: a.reason } : {};
    const parts: ApprovalPart[] = [];
    for (const part of a.parts) {
      try {
        const env = envs.find((e) => e.id === part.environmentId);
        if (!env) throw new HttpError(404, "That environment is no longer one of this client's.");
        const r = await runner({ ctx: asker, store: s.store, environment: env, systems, ...reason }, a.kind, part.items);
        const out = await runChange({ ...(await changeOptions(s)), featureOn: kindOn(r.kind.permission), approvedBy: a.decidedBy ?? s.ctx.principal.id }, asker, r.kind, { target: target(env), items: r.items, ...reason, approvalId: a.id, preApproved: true }, r.writer);
        const results = out.status === "applied" ? out.results : [];
        await r.after?.(results);
        parts.push({ ...part, status: results.length && results.every((x) => x.ok) ? "applied" : "failed", results });
      } catch (e) {
        parts.push({ ...part, status: "failed", error: safeMessage(e, log) });
      }
    }
    if (hub) await recordCalls(s.store, a.clientId, { module: "changes", key: `change ${a.kind}` }, [await hub.catch(() => ({ calls: () => new Map<string, number>() }))]);
    return recordApplied(s.store, a.id, parts);
  };

  /** What a module's handler is given: the request, and the platform's services scoped to this person and client. */
  const routeCall = async (s: Scope, req: IncomingMessage | undefined, url: URL, hubs: ConnectorHub[]): Promise<RouteCall> => {
    const needClient = () => {
      if (!s.clientId) throw new HttpError(400, "Choose a client first.");
      return s.clientId;
    };
    const environment = async (id: string | null | undefined) => {
      const env = id ? (await s.directory.environments(needClient())).find((e) => e.id === id) : undefined;
      if (!env) throw new HttpError(404, "That environment isn't one of this client's.");
      return env;
    };
    const job = async (key: string) => (await listJobs(sched, s.store, needClient(), s.entitled)).find((j) => j.key === key);
    return {
      ctx: s.ctx, store: s.store, directory: s.directory, access: s.access, entitled: s.entitled,
      query: url.searchParams,
      body: req ? await readBody(req) : undefined,
      overview: async () => {
        const id = readableClient(s);
        return readTiles(o.registry, o.tiles ?? {}, { ...s.ctx, clientId: id }, s.access, s.entitled, s.store, await s.directory.environments(id));
      },
      environment,
      selfApprove: !!o.selfApprove,
      schedules: {
        list: async () => listJobs(sched, s.store, needClient(), s.entitled),
        set: async (key, setting) => {
          if (!(await job(key))) throw new HttpError(404, "There's no such job for this client.");
          await saveSetting(s.store, needClient(), key, setting);
        },
        run: async (key) => {
          const j = await job(key);
          if (!j) throw new HttpError(404, "There's no such job for this client.");
          if (!j.available) throw new HttpError(400, "This job can't run in this build yet.");
          return runJobNow(sched, s.store, needClient(), key);
        }
      },
      systems: async () => {
        if (!o.connect) throw new HttpError(503, "Client systems can't be reached from here yet: sign-in isn't set up.");
        const hub = await o.connect(s.ctx, s.store, s.entitled.client);
        hubs.push(hub);
        return hub;
      },
      change: async (kind, r, writer) => {
        const env = await environment(r.environmentId);
        return runChange(await changeOptions(s), s.ctx, kind, { target: target(env), items: r.items, ...(r.reason ? { reason: r.reason } : {}) }, writer);
      },
      batch: async (kind, r) => {
        const targets = await Promise.all(r.changes.map(async (c) => ({ target: target(await environment(c.environmentId)), items: c.items })));
        return runBatch(await changeOptions(s), s.ctx, kind, { targets, ...(r.reason ? { reason: r.reason } : {}) });
      },
      apply: (a) => applyApproved(s, a)
    };
  };

  /** Notes that someone opened an area of the console, at most once every 15 minutes per area. */
  const auditAccess = async (s: Scope, req: IncomingMessage, url: URL) => {
    if (url.pathname.startsWith("/api/admin/audit") || (!s.clientId && !o.hosted)) return;
    const area = url.pathname.split("/").slice(0, 3).join("/");
    const ak = `${s.ctx.orgId}|${s.ctx.principal.id}|${s.clientId ?? ""}|${area}`;
    const nowMs = Date.now();
    if (nowMs - (accessSeen.get(ak) ?? 0) <= 15 * 60_000) return;
    if (accessSeen.size > 5000) accessSeen.clear();
    accessSeen.set(ak, nowMs);
    await writeAudit(s.store, s.ctx, { what: "console.access", ...(s.clientId ? { clientId: s.clientId } : {}), result: "ok", detail: { area, path: url.pathname, method: req.method ?? "GET", hosted: !!o.hosted } });
  };

  /**
   * Makes a report through its own GET route, in this process, for the same person and client: the same
   * permission and feature checks as a request, and the file branded as a download would be.
   */
  const readRoute = async (s: Scope, path: string, hubs: ConnectorHub[]): Promise<{ data: Buffer; name: string }> => {
    const url = new URL(path, "http://localhost");
    const decision = o.registry.authorise(s.ctx, s.access, s.entitled, "GET", url.pathname);
    const handler = o.handlers[`GET ${url.pathname}`];
    if (decision.status === 404 || !handler) throw new HttpError(404, "There's nothing here.");
    if (decision.status === 403) throw new HttpError(403, decision.reason ?? "Not allowed.");
    const answer = await handler(await routeCall(s, undefined, url, hubs));
    if (!answer || typeof answer !== "object" || !("file" in answer)) throw new HttpError(409, "It gave no file.");
    const f = answer as { file: string | Buffer; type: string; name?: string; status?: number; brand?: false };
    if ((f.status ?? 200) !== 200) throw new HttpError(f.status!, "It gave no file.");
    let file = f.file;
    if (f.brand !== false) {
      const b = await s.directory.branding();
      const cl = s.clientId ? (await s.dir0.clients()).find((x) => x.id === s.clientId) : undefined;
      file = brandReport(file, f.type, { productName: b.productName, colour: b.textColour ?? b.colour, ...(b.logo ? { logo: b.logo } : {}), ...(cl ? { clientName: cl.name } : {}), ...(cl?.logo ? { clientLogo: cl.logo } : {}) });
    }
    return { data: Buffer.isBuffer(file) ? file : Buffer.from(file), name: f.name ?? "report" };
  };

  /** Sends a handler's answer: JSON, or a file (Word and HTML reports branded, the name carrying the client). */
  const sendAnswer = async (s: Scope, res: ServerResponse, answer: unknown) => {
    if (!answer || typeof answer !== "object" || !("file" in answer) || !("type" in answer)) return send(res, 200, answer);
    const f = answer as { file: string | Buffer; type: string; name?: string; status?: number; brand?: false };
    // Word and HTML reports carry your logo, the client's logo and a "prepared for" line.
    if (f.brand !== false && (f.status ?? 200) === 200) {
      const b = await s.directory.branding();
      const cl = s.clientId ? (await s.dir0.clients()).find((x) => x.id === s.clientId) : undefined;
      f.file = brandReport(f.file, f.type, { productName: b.productName, colour: b.textColour ?? b.colour, ...(b.logo ? { logo: b.logo } : {}), ...(cl ? { clientName: cl.name } : {}), ...(cl?.logo ? { clientLogo: cl.logo } : {}) });
    }
    let outName = f.name;
    if (outName && s.clientId) outName = formatClientFilename(outName, (await clientName(s, s.clientId)) ?? s.clientId, new Date().toISOString().slice(0, 10));
    return send(res, f.status ?? 200, f.file, f.type, outName ? attachment(outName) : {});
  };

  // The paths that give report files: from the manifests, and any seen giving a file since start-up.
  const fileRoutes = new Set<string>();
  let reportPaths: Set<string> | undefined;
  const reportRoutes = () => (reportPaths ??= new Set(o.registry.list().flatMap((m) => m.reports.map((r) => r.route).filter((r): r is string => !!r)).map((r) => r.split("?")[0]!)));

  const api = async (req: IncomingMessage, res: ServerResponse, url: URL) => {
    // A change sent from another site's page is refused (the browser always sends Origin on those).
    const origin = req.headers.origin;
    if (req.method !== "GET" && origin && origin !== `${o.hosted ? "https" : "http"}://${req.headers.host}`) throw new HttpError(403, "Changes must come from this site.");
    // Without Origin (stripped by some extensions), the browser's Sec-Fetch-Site still says where it came from.
    const site = req.headers["sec-fetch-site"];
    if (req.method !== "GET" && !origin && typeof site === "string" && site !== "same-origin" && site !== "none") throw new HttpError(403, "Changes must come from this site.");
    const s = await scopeOf(req);
    const own = req.method === "GET" ? builtIn[url.pathname] : undefined;
    if (own) return own(s, res, url);
    if (req.method === "POST" && url.pathname === "/api/export/xlsx") {
      if (!can(s.ctx, s.access, "client.read")) throw new HttpError(403, "Not allowed.");
      // Any table on a page, as shown, to Excel. The page already holds the rows; nothing touches a client system.
      const t = readTableExport(await readBody(req));
      const b = await s.directory.branding();
      return sendAnswer(s, res, { file: tableWorkbook(t, (b.textColour ?? b.colour)?.replace("#", "")), type: XLSX, name: exportNames(t.title).file });
    }

    const decision = o.registry.authorise(s.ctx, s.access, s.entitled, req.method ?? "GET", url.pathname);
    if (decision.status === 404) throw new HttpError(404, "There's nothing here.");
    if (decision.status === 403) {
      await writeAudit(s.store, s.ctx, { what: `refused ${req.method} ${url.pathname}`, ...(s.clientId ? { clientId: s.clientId } : {}), result: "refused", detail: { why: decision.reason } });
      throw new HttpError(403, decision.reason ?? "Not allowed.");
    }
    const handler = o.handlers[`${req.method} ${url.pathname}`] as RouteHandler;
    // Reports are made once a day: a second download the same day gets today's copy, unless asked to read again.
    const fileish = fileRoutes.has(url.pathname) || url.searchParams.has("format") || reportRoutes().has(url.pathname);
    const copyKey = req.method === "GET" && s.clientId ? reportCopyKey(s.clientId, url) : undefined;
    if (copyKey && fileish && url.searchParams.get("refresh") !== "1") {
      const kept = await s.store.getState(copyKey).catch(() => undefined);
      const copy = kept ? (JSON.parse(kept) as ReportCopy) : undefined;
      if (copy && copy.day === ukDay(new Date())) {
        res.setHeader("x-report-copy", copy.at);
        await auditAccess(s, req, url);
        return sendAnswer(s, res, { file: copy.text ? copy.file : Buffer.from(copy.file, "base64"), type: copy.type, ...(copy.name ? { name: copy.name } : {}) });
      }
    }
    // Every client-system call this request makes is counted for the API call meter.
    const hubs: ConnectorHub[] = [];
    const meterAfter = () => s.clientId && hubs.length ? recordCalls(s.store, s.clientId, { module: o.registry.route(req.method ?? "GET", url.pathname)?.module.id ?? "platform", key: `${req.method} ${url.pathname}` }, hubs) : Promise.resolve();
    const answer = await handler(await routeCall(s, req, url, hubs)).finally(meterAfter);
    // Tells the page when it read from Microsoft, for its "Read 10:42 today" line.
    const readMicrosoft = hubs.some((h) => [...h.calls()].some(([, n]) => n > 0));
    if (readMicrosoft) res.setHeader("x-read-from-microsoft", new Date().toISOString());
    // Only files that read Microsoft are kept: one made from kept data (a saved health run) is always current.
    if (copyKey && readMicrosoft && answer && typeof answer === "object" && "file" in answer && "type" in answer && ((answer as { status?: number }).status ?? 200) === 200) {
      const f = answer as { file: string | Buffer; type: string; name?: string };
      fileRoutes.add(url.pathname);
      const now = new Date();
      const copy: ReportCopy = { day: ukDay(now), at: now.toISOString(), type: f.type, ...(f.name ? { name: f.name } : {}), text: typeof f.file === "string", file: typeof f.file === "string" ? f.file : f.file.toString("base64") };
      // A file too large for one stored value simply isn't kept.
      await s.store.putState(copyKey, JSON.stringify(copy)).catch(() => undefined);
    }
    await auditAccess(s, req, url);
    return sendAnswer(s, res, answer);
  };

  const files = async (res: ServerResponse, url: URL) => {
    if (!o.staticDir) throw new HttpError(404, "There's nothing here.");
    let rel: string;
    try {
      rel = url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname.slice(1));
    } catch {
      throw new HttpError(404, "There's nothing here.");
    }
    const full = normalize(join(o.staticDir, rel));
    if (!full.startsWith(normalize(o.staticDir) + sep)) throw new HttpError(404, "There's nothing here.");
    try {
      // The installable app's worker may control the whole console.
      const extra: Record<string, string> = rel === "sw.js" ? { "service-worker-allowed": "/" } : {};
      return send(res, 200, await readFile(full), TYPES[extname(full)] ?? "application/octet-stream", extra);
    } catch {
      // Unknown paths get the shell, which routes on the client.
      if (!extname(full)) return send(res, 200, await readFile(join(o.staticDir, "index.html")), TYPES[".html"]);
      throw new HttpError(404, "There's nothing here.");
    }
  };

  return createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const work = url.pathname.startsWith("/api/") ? api(req, res, url) : (async () => ((await o.outside?.(req, res, url)) ? undefined : files(res, url)))();
    work.catch((e: unknown) => {
      let known;
      if (e instanceof HttpError) known = e.status;
      else if (e instanceof ChangeRefused) known = e.status;
      else if (e instanceof DirectoryError || e instanceof TenancyError || e instanceof ApprovalError) known = 400;
      else if (e instanceof EnvironmentBusyError) known = 409;
      else if (e instanceof RunLimitError) known = 429;
      else if (e instanceof ConnectorError) {
        if (e.kind === "refused" || e.kind === "bad-request") known = 400;
        else if (e.kind === "not-found") known = 404;
        else if (e.kind === "busy") known = 429;
        else known = 502;
      }
      else known = 0;
      if (known) return send(res, known, { error: (e as Error).message, ...(e instanceof ConnectorError && e.fix ? { fix: e.fix } : {}) });
      const plain = readableFailure(e);
      if (plain) return send(res, plain.status, { error: plain.error, ...(plain.fix ? { fix: plain.fix } : {}) });
      const ref = randomUUID().slice(0, 8);
      log(ref, e);
      send(res, 500, { error: `Something went wrong. Reference ${ref}.` });
    });
  });
}

/** Standardise a client-scoped download filename to `<Client>-<YYYY-MM-DD>-<stem><ext>`, stripping timestamps. */
export function formatClientFilename(rawName: string, clientName: string, fallbackDate: string): string {
  const ext = extname(rawName);
  const rawStem = ext ? rawName.slice(0, -ext.length) : rawName;
  const clientSlug = trimChar(clientName.replace(/[^A-Za-z0-9]+/g, "-"), "-") || "Client";
  // Extract YYYY-MM-DD date if present, and strip full timestamps (e.g. 2026-12-16T21-01-02Z or 2026-12-16_210102) or bare dates from the stem.
  const dateMatch = /(\d{4}-\d{2}-\d{2})/.exec(rawStem);
  const date = dateMatch ? dateMatch[1]! : fallbackDate;
  let stem = trimChar(rawStem
    .replace(/\d{4}-\d{2}-\d{2}[T_ -]?\d{2}[:._-]?\d{2}(?:[:._-]?\d{2})?Z?/gi, "")
    .replace(/\d{4}-\d{2}-\d{2}/g, "")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/-+/g, "-"), "-");
  // Avoid duplicating the client prefix if the module already included it.
  if (stem.toLowerCase() === clientSlug.toLowerCase()) stem = "";
  else if (stem.toLowerCase().startsWith(clientSlug.toLowerCase() + "-")) stem = stem.slice(clientSlug.length + 1);
  return stem ? `${clientSlug}-${date}-${stem}${ext}` : `${clientSlug}-${date}${ext}`;
}
