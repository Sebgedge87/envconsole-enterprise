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
import { changeFingerprint, requestApproval, useApproval, type Approval } from "./approvals.js";
import { withEnvironmentLock } from "./lock.js";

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
 * Runs a change. Without the approval it needs, saves a request and returns `approval-needed`; with
 * an approval, uses it (once) and applies the change. Throws ChangeRefused before anything is sent
 * when a check fails; refusals are in the audit log too.
 */
export async function runChange<I>(
  deps: ChangeDeps,
  ctx: TenantContext,
  kind: ChangeKind<I>,
  req: { target: ChangeTarget; items: I[]; reason?: string; approvalId?: string },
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
  if (req.items.length > ITEM_LIMITS[risk]) return refuse(`At ${risk} risk, one change can cover at most ${ITEM_LIMITS[risk]} item(s); this has ${req.items.length}.`, 400);
  if (!reason && (kind.alwaysReason || risk === "high" || req.target.reasonRequired)) return refuse("Give a reason for this change.", 400);

  if (needsApproval(risk, req.target)) {
    const fp = changeFingerprint(kind.id, req.target.id, req.items);
    if (!req.approvalId) {
      const summary = `${kind.name} in ${req.target.name}: ${req.items.slice(0, 3).map(kind.describe).join("; ")}${req.items.length > 3 ? ` and ${req.items.length - 3} more` : ""}`;
      const approval = await requestApproval(deps.store, ctx, { environmentId: req.target.id, kind: kind.id, items: req.items, summary, ...(reason ? { reason } : {}) });
      await writeAudit(deps.store, ctx, { what: `change.${kind.id}`, clientId, environment: req.target.id, ...(reason ? { reason } : {}), result: "ok", detail: { approvalRequested: approval.id } });
      return { status: "approval-needed", approval };
    }
    try {
      await useApproval(deps.store, ctx, req.approvalId, fp);
    } catch (e) {
      return refuse((e as Error).message);
    }
  }

  const results = await withEnvironmentLock(deps.store, req.target.id, kind.name, async (signal) => {
    const out: ItemResult[] = [];
    const ticket = ChangeTicket.issue(req.target.id, kind.id);
    try {
      for (const item of req.items) {
        const label = kind.describe(item);
        if (signal.aborted) {
          out.push({ item: label, ok: false, error: "Stopped: the environment lock was lost." });
          continue;
        }
        try {
          const o = await writer(item, signal, ticket);
          out.push({ item: label, ok: true });
          await writeAudit(deps.store, ctx, { what: `change.${kind.id}`, clientId, environment: req.target.id, ...(reason ? { reason } : {}), result: "ok", detail: { item: label, before: o.before, after: o.after, ...(req.approvalId ? { approvalId: req.approvalId } : {}) } });
        } catch (e) {
          const error = (e as Error).message;
          out.push({ item: label, ok: false, error });
          await writeAudit(deps.store, ctx, { what: `change.${kind.id}`, clientId, environment: req.target.id, ...(reason ? { reason } : {}), result: "failed", detail: { item: label, error } });
        }
      }
    } finally {
      ChangeTicket.end(ticket);
    }
    return out;
  });
  await deps.events?.publish(ctx.orgId, results.every((r) => r.ok) ? "change.applied" : "change.failed", { clientId, environmentId: req.target.id, kind: kind.id, items: results.length, failed: results.filter((r) => !r.ok).length });
  return { status: "applied", results };
}
