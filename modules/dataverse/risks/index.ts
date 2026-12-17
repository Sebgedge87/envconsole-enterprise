/**
 * Risk and technical debt register: the health check's technical risks (with their loss scenario)
 * and red or amber findings as register items, plus items people add themselves. Ported from the
 * original's riskregister.ts. Refreshing reads every Dataverse environment live (GET only); only the
 * register items are kept. People own status, resolution, concerns, go-live and scoring; a refresh
 * never overwrites those. Every change is audited. The Excel books are made live and not kept.
 */
import { registerItems, renderMatrixBook, renderRiskBook, type RegisterItem } from "../../../legacy/src/core/riskregister.js";
import type { EnvHealthCheck } from "../../../legacy/src/core/health.js";
import { writeAudit } from "../../../platform/audit/audit.js";
import { HttpError, type RouteCall, type RouteHandler } from "../../../platform/http/server.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";
import type { TileWork } from "../../../platform/kernel/tiles.js";
import type { OrgStore } from "../../../platform/storage/store.js";
import { liveFullCheck } from "../health/legacy.js";

const F = "risk-register";
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

export const RISKS_MANIFEST: ModuleManifest = {
  id: "risks",
  version: "1.0.0",
  name: "Risk & tech debt register",
  dependsOn: [],
  permissions: [
    { id: "risks.read", name: "See the risk register", description: "See the register and download its workbooks." },
    { id: "risks.manage", name: "Keep the risk register", description: "Refresh it from the health check (reads only), add items and change their status. Kept in the console and audited." }
  ],
  features: [{ id: F, name: "Risk & tech debt register", plan: "professional", useCases: ["risks"] }],
  routes: [
    { method: "GET", path: "/api/risks/list", permission: "risks.read", feature: F },
    { method: "POST", path: "/api/risks/refresh", permission: "risks.manage", feature: F, changesClientSystem: false },
    { method: "POST", path: "/api/risks/item", permission: "risks.manage", feature: F, changesClientSystem: false },
    { method: "PATCH", path: "/api/risks/item", permission: "risks.manage", feature: F, changesClientSystem: false },
    { method: "GET", path: "/api/risks/workbook", permission: "risks.read", feature: F }
  ],
  pages: [{ route: "#/risks", title: "Risk register", group: "Health & monitoring", permission: "risks.read", feature: F }],
  jobs: [],
  reports: [{ id: "risks.workbook", name: "Risk & tech debt register", audience: "client", formats: ["xlsx"], feature: F,
    description: "Client risks, technical risks, findings and tech debt and a RAID log, scored on a 5 × 5 impact and likelihood matrix (or with FAIR loss ranges). Read live.",
    page: "#/risks", route: "/api/risks/workbook" }],
  tiles: [{ id: "open", name: "Risk register", route: "#/risks", permission: "risks.read", feature: F }],
  mcpTools: [],
  useCases: ["risks"]
};

/** A register item as kept: the original's columns, where it came from, and whether a refresh still finds it. */
export interface RiskItem extends RegisterItem { source: "health" | "manual"; owner?: string; lastSeen?: string; gone?: boolean; updatedAt: string; updatedBy: string }

const OWNED = ["status", "resolution", "concerns", "golive", "owner", "impact", "likelihood", "approach"] as const;
const STATUS = ["Open", "In progress", "Accepted", "Mitigated", "Closed"];
const AREAS = ["Security", "Platform", "Architecture", "Integration", "Code", "Data", "Quality"];
const col = (clientId: string) => `client/${clientId}/risks`;
const rid = (id: string) => id.replace(/[^A-Za-z0-9-]/g, "_").slice(0, 120);
const who = (c: RouteCall) => c.ctx.principal.name ?? c.ctx.principal.id;
const need = (id: string | null | undefined) => { if (!id) { throw new HttpError(400, "Choose a client first."); } return id; };
/** Red, amber or green from a 5 × 5 score, as the original's matrix rates it. */
const rate = (i: number, l: number) => {
  if (i * l >= 15) return "Red";
  if (i * l >= 6) return "Amber";
  return "Green";
};

/** Every kept item for a client. */
export async function riskItems(store: OrgStore, clientId: string): Promise<RiskItem[]> {
  return (await store.listRecords<RiskItem>(col(clientId), 5000)).map((r) => r.data);
}

async function liveChecks(c: RouteCall): Promise<EnvHealthCheck[]> {
  const envs = (await c.directory.environments(need(c.ctx.clientId))).filter((e) => e.kind === "dataverse");
  if (!envs.length) throw new HttpError(404, "There's no Dataverse environment to read.");
  const hub = await c.systems();
  const out: EnvHealthCheck[] = [];
  for (const e of envs) out.push(await liveFullCheck(hub, e));
  return out;
}

/** The overview tile: open items by rating. */
export const RISKS_TILES: Record<string, TileWork> = {
  open: async ({ ctx, store }) => {
    const open = (await riskItems(store, ctx.clientId)).filter((i) => !["Closed", "Mitigated"].includes(i.status));
    if (!open.length) return undefined;
    const n = (r: string) => open.filter((i) => i.rag === r).length;
    const toneValue = () => {
      if (n("Red")) return "bad";
      if (n("Amber")) return "warn";
      return "good";
    };
    return { value: open.length, sub: `${n("Red")} red, ${n("Amber")} amber open`, tone: toneValue(),
      parts: [{ name: "Red", v: n("Red"), tone: "bad" as const }, { name: "Amber", v: n("Amber"), tone: "warn" as const }, { name: "Green", v: n("Green"), tone: "good" as const }].filter((p) => p.v), partsLabel: "Open items by rating" };
  }
};

/** The module's route handlers. */
export const RISKS_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/risks/list": async ({ ctx, store }) => {
    const clientId = need(ctx.clientId);
    const meta = JSON.parse((await store.getState(`${col(clientId)}/meta`)) ?? "null") as { refreshedAt: string; environments: string[] } | null;
    return { items: await riskItems(store, clientId), refreshed: meta, statuses: STATUS, areas: AREAS };
  },
  "POST /api/risks/refresh": async (c) => {
    const clientId = need(c.ctx.clientId);
    const checks = await liveChecks(c);
    const fresh = registerItems(checks, { preparedBy: who(c) });
    const kept = new Map((await riskItems(c.store, clientId)).map((i) => [i.id, i]));
    const now = new Date().toISOString();
    let added = 0, updated = 0, gone = 0;
    for (const f of fresh) {
      const was = kept.get(f.id);
      const next: RiskItem = was
        ? { ...was, ...f, ...Object.fromEntries(OWNED.filter((k) => was[k] !== undefined).map((k) => [k, was[k]])), dateRaised: was.dateRaised, raisedBy: was.raisedBy, rag: rate(was.impact, was.likelihood), lastSeen: now, gone: false, source: "health", updatedAt: was.updatedAt, updatedBy: was.updatedBy }
        : { ...f, source: "health", lastSeen: now, updatedAt: now, updatedBy: who(c) };
      if (!was) added++; else updated++;
      await c.store.putRecord(col(clientId), rid(f.id), next);
      kept.delete(f.id);
    }
    for (const left of kept.values()) if (left.source === "health" && !left.gone) { gone++; await c.store.putRecord(col(clientId), rid(left.id), { ...left, gone: true }); }
    await c.store.putState(`${col(clientId)}/meta`, JSON.stringify({ refreshedAt: now, environments: checks.map((x) => x.env) }));
    await writeAudit(c.store, c.ctx, { what: "risks.refresh", clientId, result: "ok", detail: { added, updated, gone } });
    return { added, updated, gone };
  },
  "POST /api/risks/item": async (c) => {
    const clientId = need(c.ctx.clientId);
    const b = (c.body ?? {}) as Record<string, unknown>;
    const title = typeof b.title === "string" ? b.title.trim().slice(0, 200) : "";
    if (!title) throw new HttpError(400, "An item needs a title.");
    const n = (v: unknown) => (typeof v === "number" && v >= 1 && v <= 5 ? Math.round(v) : 3);
    const items = await riskItems(c.store, clientId);
    const id = `MAN-${String(items.filter((i) => i.source === "manual").length + 1).padStart(3, "0")}`;
    const s = (k: string, max = 2000) => (typeof b[k] === "string" ? (b[k] as string).trim().slice(0, max) : "");
    const impact = n(b.impact), likelihood = n(b.likelihood), now = new Date().toISOString();
    const item: RiskItem = { id, area: AREAS.includes(s("area")) ? s("area") : "Platform", title, relates: s("relates", 300), current: s("current"), concerns: s("concerns"), approach: s("approach"), golive: "No",
      rag: rate(impact, likelihood), impact, likelihood, dateRaised: now.slice(0, 10), raisedBy: who(c), status: "Open", resolution: "", source: "manual", ...(s("owner", 120) ? { owner: s("owner", 120) } : {}), updatedAt: now, updatedBy: who(c) };
    await c.store.putRecord(col(clientId), rid(id), item);
    await writeAudit(c.store, c.ctx, { what: "risks.added", clientId, result: "ok", detail: { id, title } });
    return item;
  },
  "PATCH /api/risks/item": async (c) => {
    const clientId = need(c.ctx.clientId);
    const b = (c.body ?? {}) as Record<string, unknown>;
    if (typeof b.id !== "string") throw new HttpError(400, "Which item?");
    const was = await c.store.getRecord<RiskItem>(col(clientId), rid(b.id));
    if (!was) throw new HttpError(404, "There's no such item.");
    const next: RiskItem = { ...was };
    for (const k of ["resolution", "concerns", "approach", "owner"] as const) if (typeof b[k] === "string") next[k] = (b[k] as string).trim().slice(0, 2000);
    if (typeof b.status === "string") { if (!STATUS.includes(b.status)) { throw new HttpError(400, `Status must be one of ${STATUS.join(", ")}.`); } next.status = b.status; }
    if (b.golive === "Yes" || b.golive === "No") next.golive = b.golive;
    for (const k of ["impact", "likelihood"] as const) if (b[k] !== undefined) { const v = Number(b[k]); if (!(v >= 1 && v <= 5)) { throw new HttpError(400, `${k} must be 1 to 5.`); } next[k] = Math.round(v); }
    next.rag = rate(next.impact, next.likelihood);
    next.updatedAt = new Date().toISOString();
    next.updatedBy = who(c);
    await c.store.putRecord(col(clientId), rid(b.id), next);
    const changed = Object.fromEntries(Object.keys(next).filter((k) => k !== "updatedAt" && JSON.stringify(next[k as keyof RiskItem]) !== JSON.stringify(was[k as keyof RiskItem])).map((k) => [k, { from: was[k as keyof RiskItem], to: next[k as keyof RiskItem] }]));
    await writeAudit(c.store, c.ctx, { what: "risks.changed", clientId, result: "ok", detail: { id: b.id, changed } });
    return next;
  },
  "GET /api/risks/workbook": async (c) => {
    const clientId = need(c.ctx.clientId);
    const fair = c.query.get("fair") === "1";
    const checks = await liveChecks(c);
    const client = (await c.directory.clients()).find((x) => x.id === clientId)?.name ?? "Client";
    const opts = { client, preparedBy: who(c), currency: "£" };
    await writeAudit(c.store, c.ctx, { what: "risks.workbook", clientId, result: "ok", detail: { fair } });
    return { file: fair ? renderRiskBook(checks, opts) : renderMatrixBook(checks, opts), type: XLSX, name: `risk-register${fair ? "-fair" : ""}.xlsx` };
  }
};
