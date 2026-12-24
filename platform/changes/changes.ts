/**
 * The guarded change route: the only way anything changes a client system. Each change is checked
 * (permission, the client's entitlement, a reason, the item limit and approval for its risk level),
 * takes the environment lock, runs item by item through the writer the connector hands over for
 * this change only, and writes one audit entry per item with what it was before and after.
 */
import { ChangeTicket } from "./writer.js";
import { writeAudit } from "../audit/audit.js";
import { can, type AccessModel } from "../identity/permissions.js";
import type { EventBus } from "../kernel/events.js";
import type { OrgStore } from "../storage/store.js";
import { requireClient, type TenantContext } from "../tenancy/context.js";
import { requestApproval, type Approval, type ApprovalPart } from "./approvals.js";
import { LeaseLostError, withEnvironmentLock } from "./lock.js";

/** How risky a kind of change is. */
export type Risk = "low" | "medium" | "high";

const ORDER: Record<Risk, number> = { low: 0, medium: 1, high: 2 };

/** Items allowed in one change, by risk level (pack 2, part 4). */
export const ITEM_LIMITS: Record<Risk, number> = { low: 200, medium: 25, high: 1 };

/** A kind of change a module offers, declared once. */
export interface ChangeKind<I> {
  id: string;
  name: string;
  risk: Risk;
  permission: string;
  /** Always needs a reason, whatever the environment's policy (roles and organisation settings). */
  alwaysReason?: boolean;
  /** Always needs approval, whatever the risk and environment (a whole environment at once). */
  alwaysApproval?: boolean;
  /** Its own item limit, in place of the risk level's (a whole environment at once). */
  maxItems?: number;
  /**
   * How many different people must approve it for this environment (one when absent). Above one, it
   * always waits for approval, and the person who asked is never one of them, even on a local install.
   */
  approvers?: (target: ChangeTarget) => number;
  /** One line describing one item, for previews, approvals and the audit log. */
  describe(item: I): string;
}

/** The environment a change is for. */
export interface ChangeTarget {
  id: string;
  name: string;
  production: boolean;
  /** The environment's policy asks for a reason for every change. */
  reasonRequired?: boolean;
}

/** What a writer reports for one item. */
export interface ItemOutcome {
  before?: unknown;
  after?: unknown;
}

/** Applies one item. Made by the connector for this change only; never kept. */
export type Writer<I> = (item: I, signal: AbortSignal, ticket: ChangeTicket) => Promise<ItemOutcome>;

/** The result for one item. */
export interface ItemResult {
  item: string;
  ok: boolean;
  error?: string;
}

/** What a change produced. */
export type ChangeResult = { status: "applied"; results: ItemResult[] } | { status: "approval-needed"; approval: Approval };

/** A change was refused before anything was sent (the API answers 400 or 403). */
export class ChangeRefused extends Error {
  constructor(message: string, readonly status: 400 | 403 = 403) {
    super(message);
    this.name = "ChangeRefused";
  }
}

/** What the route needs from the platform. */
export interface ChangeDeps {
  store: OrgStore;
  access: AccessModel;
  /** Whether the feature this change belongs to is on for the client. */
  featureOn: boolean;
  /** The organisation's stricter levels for some kinds (never looser than the kind's own). */
  riskOverrides?: Record<string, Risk>;
  events?: EventBus;
  /** Who approved it, when the change is carried out on approval (named in each audit entry). */
  approvedBy?: string;
}

/** The risk level in force for a kind: the stricter of its own and the organisation's. */
export function effectiveRisk(kind: { id: string; risk: Risk }, overrides: Record<string, Risk> = {}): Risk {
  const o = overrides[kind.id];
  return o && ORDER[o] > ORDER[kind.risk] ? o : kind.risk;
}

/** Whether a change needs approval: always at High; at Medium in production. */
export function needsApproval(risk: Risk, target: ChangeTarget): boolean {
  return risk === "high" || (risk === "medium" && target.production);
}

/**
 * Runs a change. Without the approval it needs, saves a request and returns `approval-needed`; the runner applies a claimed request once. Throws ChangeRefused before anything is sent
 * when a check fails; refusals are in the audit log too.
 */
export async function runChange<I>(
  deps: ChangeDeps,
  ctx: TenantContext,
  kind: ChangeKind<I>,
  req: { target: ChangeTarget; items: I[]; reason?: string; approvalId?: string; preApproved?: boolean },
  writer: Writer<I>
): Promise<ChangeResult> {
  const clientId = requireClient(ctx);
  const risk = effectiveRisk(kind, deps.riskOverrides);
  const reason = req.reason?.trim();
  const refuse = async (message: string, status: 400 | 403 = 403): Promise<never> => {
    await writeAudit(deps.store, ctx, { what: `change.${kind.id}`, clientId, environment: req.target.id, ...(reason ? { reason } : {}), result: "refused", detail: { why: message } });
    throw new ChangeRefused(message, status);
  };

  if (!deps.featureOn) return refuse("This isn't available for this client.");
  if (!can(ctx, deps.access, kind.permission)) return refuse(`You need the ${kind.permission} permission.`);
  if (!req.items.length) return refuse("There's nothing to change.", 400);
  const limit = kind.maxItems ?? ITEM_LIMITS[risk];
  if (req.items.length > limit) return refuse(`At ${risk} risk, one change can cover at most ${limit} item(s); this has ${req.items.length}.`, 400);
  if (!reason && (kind.alwaysReason || risk === "high" || req.target.reasonRequired)) return refuse("Give a reason for this change.", 400);

  const approvers = Math.max(1, Math.floor(kind.approvers?.(req.target) ?? 1));
  if (!req.preApproved && (kind.alwaysApproval || approvers > 1 || needsApproval(risk, req.target))) {
      const summary = `${kind.name} in ${req.target.name}: ${req.items.slice(0, 3).map(kind.describe).join("; ")}${req.items.length > 3 ? (" and " + (req.items.length - 3) + " more") : ""}`;
    const approval = await requestApproval(deps.store, ctx, { environmentId: req.target.id, environmentName: req.target.name, kind: kind.id, items: req.items, summary, ...(reason ? { reason } : {}), ...(approvers > 1 ? { approvalsNeeded: approvers } : {}) });
    await writeAudit(deps.store, ctx, { what: `change.${kind.id}`, clientId, environment: req.target.id, ...(reason ? { reason } : {}), result: "ok", detail: { approvalRequested: approval.id } });
    return { status: "approval-needed", approval };
}

  // Environment ids are unique only within a client, so the lock is per client and environment.
  const out: ItemResult[] = [];
  const work = withEnvironmentLock(deps.store, `${clientId}/${req.target.id}`, kind.name, async (signal) => {
    const ticket = ChangeTicket.issue(req.target.id, kind.id);
    try {
      for (const item of req.items) {
        const label = kind.describe(item);
        if (signal.aborted) {
          out.push({ item: label, ok: false, error: "Stopped: the environment lock was lost." });
          continue;
        }
        let o: Awaited<ReturnType<Writer<I>>>;
        try {
          o = await writer(item, signal, ticket);
        } catch (e) {
          const error = (e as Error).message;
          out.push({ item: label, ok: false, error });
          await writeAudit(deps.store, ctx, { what: `change.${kind.id}`, clientId, environment: req.target.id, ...(reason ? { reason } : {}), result: "failed", detail: { item: label, error } }).catch(() => undefined);
          continue;
        }
        // The item was changed: record it as done whatever happens to the audit write, and keep going.
        out.push({ item: label, ok: true });
        await writeAudit(deps.store, ctx, { what: `change.${kind.id}`, clientId, environment: req.target.id, ...(reason ? { reason } : {}), result: "ok", detail: { item: label, before: o.before, after: o.after, ...(req.approvalId ? { approvalId: req.approvalId } : {}), ...(deps.approvedBy ? { approvedBy: deps.approvedBy } : {}) } })
          .catch(() => { out[out.length - 1] = { item: label, ok: true, error: "Changed, but the audit entry couldn't be saved." }; });
      }
    } finally {
      ChangeTicket.end(ticket);
    }
    return out;
  });
  // If the lock is lost part-way, items already changed are still reported (the rest say "Stopped").
  const results = await work.catch((e: unknown) => {
    if (e instanceof LeaseLostError) return out;
    throw e;
  });
  await deps.events?.publish(ctx.orgId, results.every((r) => r.ok) ? "change.applied" : "change.failed", { clientId, environmentId: req.target.id, kind: kind.id, items: results.length, failed: results.filter((r) => !r.ok).length });
  return { status: "applied", results };
}

/**
 * Asks for one approval covering a change in several environments (or a whole environment at once).
 * A batch always waits for approval, whatever the risk; each environment is checked against the
 * same rules as a single change before the request is saved. Nothing is sent to a client system.
 */
export async function runBatch<I>(
  deps: ChangeDeps,
  ctx: TenantContext,
  kind: ChangeKind<I>,
  req: { targets: { target: ChangeTarget; items: I[] }[]; reason?: string }
): Promise<{ status: "approval-needed"; approval: Approval }> {
  const clientId = requireClient(ctx);
  const risk = effectiveRisk(kind, deps.riskOverrides);
  const reason = req.reason?.trim();
  const refuse = async (message: string, status: 400 | 403 = 403): Promise<never> => {
    await writeAudit(deps.store, ctx, { what: `change.${kind.id}`, clientId, ...(reason ? { reason } : {}), result: "refused", detail: { why: message, batch: req.targets.map((t) => t.target.id) } });
    throw new ChangeRefused(message, status);
  };
  if (!deps.featureOn) return refuse("This isn't available for this client.");
  if (!can(ctx, deps.access, kind.permission)) return refuse(`You need the ${kind.permission} permission.`);
  const targets = req.targets.filter((t) => t.items.length);
  if (!targets.length) return refuse("There's nothing to change.", 400);
  if (new Set(targets.map((t) => t.target.id)).size !== targets.length) return refuse("Each environment can appear once in a batch.", 400);
  const limit = kind.maxItems ?? ITEM_LIMITS[risk];
  for (const t of targets) {
    if (t.items.length > limit) return refuse(`At ${risk} risk, one change can cover at most ${limit} item(s) per environment; ${t.target.name} has ${t.items.length}.`, 400);
    if (!reason && (kind.alwaysReason || risk === "high" || t.target.reasonRequired)) return refuse(`Give a reason for this change (${t.target.name} asks for one).`, 400);
  }
  const approvers = Math.max(1, ...targets.map((t) => Math.floor(kind.approvers?.(t.target) ?? 1)));
  const parts: ApprovalPart[] = targets.map((t) => ({ environmentId: t.target.id, environmentName: t.target.name, items: t.items }));
  const count = targets.reduce((n, t) => n + t.items.length, 0);
  const names = targets.map((t) => t.target.name);
  const summary = `${kind.name} in ${names.length === 1 ? names[0] : (String(names.length) + " environments (" + names.join(", ") + ")")}: ${count} item${count === 1 ? "" : "s"}, ${targets[0]!.items.slice(0, 2).map(kind.describe).join("; ")}${count > 2 ? " and more" : ""}`;
  const approval = await requestApproval(deps.store, ctx, { environmentId: targets[0]!.target.id, environmentName: targets[0]!.target.name, kind: kind.id, items: [], summary, ...(reason ? { reason } : {}), parts, batch: true, ...(approvers > 1 ? { approvalsNeeded: approvers } : {}) });
  await writeAudit(deps.store, ctx, { what: `change.${kind.id}`, clientId, environment: targets[0]!.target.id, ...(reason ? { reason } : {}), result: "ok", detail: { approvalRequested: approval.id, batch: names } });
  return { status: "approval-needed", approval };
}
