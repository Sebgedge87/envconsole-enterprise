/** Requests are decided by a second person and claimed once by the runner. */
import { createHash, randomUUID } from "node:crypto";
import { canonical } from "../audit/audit.js";
import type { OrgStore } from "../storage/store.js";
import type { Principal, TenantContext } from "../tenancy/context.js";

/** The runner claims an approved request before recording the final result. */
export type ApprovalStatus = "pending" | "approved" | "rejected" | "used" | "cancelled" | "applied" | "failed";

/** The result for one item, as recorded on the approval once it's carried out. */
export interface StoredItemResult {
  item: string;
  ok: boolean;
  error?: string;
}

/** One environment's part of a request: what to change there and, once carried out, how it went. */
export interface ApprovalPart {
  environmentId: string;
  environmentName?: string;
  items: unknown[];
  status?: "applied" | "failed";
  results?: StoredItemResult[];
  error?: string;
}

/** One request for approval. */
export interface Approval {
  id: string;
  clientId?: string;
  environmentId: string;
  kind: string;
  summary: string;
  reason?: string;
  fingerprint: string;
  requestedBy: string;
  requestedAt: string;
  status: ApprovalStatus;
  decidedBy?: string;
  decidedAt?: string;
  note?: string;
  /** Approved by the person who asked (a local install, where there is only one person). */
  selfApproved?: boolean;
  usedAt?: string;
  /** Who asked, in full, so the change can be carried out as them once approved. */
  requester?: Principal;
  /** What to change, per environment (one part for a single environment, more for a batch). */
  parts?: ApprovalPart[];
  /** More than one environment, or a whole environment at once: always needs approval. */
  batch?: boolean;
  appliedAt?: string;
  cancelledAt?: string;
  /** Different people who must approve it (two to restore over production); one when absent. */
  approvalsNeeded?: number;
  /** The approvals given so far, when more than one is needed. */
  approvals?: { by: string; at: string; note?: string }[];
}

/** An approval can't be decided or used, with why. */
export class ApprovalError extends Error {}

/** The fingerprint of a change: its kind, environment and items. */
export function changeFingerprint(kind: string, environmentId: string, items: unknown[]): string {
  return createHash("sha256").update(canonical({ kind, environmentId, items })).digest("hex");
}

/** The fingerprint of a batch: its kind and every environment's items, in order. */
export function batchFingerprint(kind: string, parts: { environmentId: string; items: unknown[] }[]): string {
  return createHash("sha256").update(canonical({ kind, parts: parts.map((p) => ({ environmentId: p.environmentId, items: p.items })) })).digest("hex");
}

const COLLECTION = "approvals";

/** Saves a new request for approval. */
export async function requestApproval(
  store: OrgStore,
  ctx: TenantContext,
  r: { environmentId: string; kind: string; items: unknown[]; summary: string; reason?: string; environmentName?: string; parts?: ApprovalPart[]; batch?: boolean; approvalsNeeded?: number },
  now = new Date()
): Promise<Approval> {
  const parts = r.parts ?? [{ environmentId: r.environmentId, ...(r.environmentName ? { environmentName: r.environmentName } : {}), items: r.items }];
  const a: Approval = {
    id: randomUUID(),
    ...(ctx.clientId ? { clientId: ctx.clientId } : {}),
    environmentId: r.environmentId,
    kind: r.kind,
    summary: r.summary.slice(0, 300),
    ...(r.reason ? { reason: r.reason.slice(0, 500) } : {}),
    fingerprint: r.batch ? batchFingerprint(r.kind, parts) : changeFingerprint(r.kind, r.environmentId, r.items),
    requestedBy: ctx.principal.id,
    requestedAt: now.toISOString(),
    status: "pending",
    requester: ctx.principal,
    parts,
    ...(r.batch ? { batch: true } : {}),
    ...(r.approvalsNeeded && r.approvalsNeeded > 1 ? { approvalsNeeded: r.approvalsNeeded, approvals: [] } : {})
  };
  await store.putRecord(COLLECTION, a.id, a);
  return a;
}

/** Reads one approval. */
export function getApproval(store: OrgStore, id: string): Promise<Approval | undefined> {
  return store.getRecord<Approval>(COLLECTION, id);
}

/** Every request, newest first; with `clientId`, only that client's. */
export async function listApprovals(store: OrgStore, clientId?: string): Promise<Approval[]> {
  return (await store.listRecords<Approval>(COLLECTION, 10_000))
    .map((r) => r.data)
    .filter((a) => !clientId || a.clientId === clientId)
    .sort((a, b) => b.requestedAt.localeCompare(a.requestedAt));
}

function transition(store: OrgStore, id: string, change: (a: Approval) => Approval): Promise<Approval> {
  return store.mutateRecord<Approval>(COLLECTION, id, (a) => {
    if (!a) throw new ApprovalError("There's no such approval request.");
    return change(a);
  });
}

/**
 * Approves or rejects a pending request. The person who asked can't decide it, except on a local
 * install (one person), where `selfApprove` lets them and the approval records that it was self-approved.
 */
export function decideApproval(store: OrgStore, ctx: TenantContext, id: string, approve: boolean, note?: string, opts: { selfApprove?: boolean; now?: Date } = {}): Promise<Approval> {
  const now = opts.now ?? new Date();
  return transition(store, id, (a) => {
    if (a.status !== "pending") throw new ApprovalError(`This request is already ${a.status}.`);
    const own = a.requestedBy === ctx.principal.id;
    const needed = a.approvalsNeeded ?? 1;
    if (needed > 1) {
      // Two (or more) different people, neither of them the person who asked, whatever the install.
      if (own) throw new ApprovalError(`This change needs ${needed} other people to approve it; you asked for it.`);
      const given = a.approvals ?? [];
      if (given.some((g) => g.by === ctx.principal.id)) throw new ApprovalError("You've already approved this; someone else has to give the next approval.");
      if (!approve) return { ...a, status: "rejected", decidedBy: ctx.principal.id, decidedAt: now.toISOString(), ...(note ? { note: note.slice(0, 500) } : {}) };
      const approvals = [...given, { by: ctx.principal.id, at: now.toISOString(), ...(note ? { note: note.slice(0, 500) } : {}) }];
      if (approvals.length < needed) return { ...a, approvals };
      return { ...a, approvals, status: "approved", decidedBy: ctx.principal.id, decidedAt: now.toISOString(), ...(note ? { note: note.slice(0, 500) } : {}) };
    }
    if (own && !opts.selfApprove) throw new ApprovalError("Someone else has to approve your own request.");
    return { ...a, status: approve ? "approved" : "rejected", decidedBy: ctx.principal.id, decidedAt: now.toISOString(), ...(note ? { note: note.slice(0, 500) } : {}), ...(own ? { selfApproved: true } : {}) };
  });
}

/** The person who asked withdraws a request that hasn't been decided yet. */
export function cancelApproval(store: OrgStore, ctx: TenantContext, id: string, now = new Date()): Promise<Approval> {
  return transition(store, id, (a) => {
    if (a.status !== "pending") throw new ApprovalError(`This request is already ${a.status}.`);
    if (a.requestedBy !== ctx.principal.id) throw new ApprovalError("Only the person who asked can cancel this request.");
    return { ...a, status: "cancelled", cancelledAt: now.toISOString() };
  });
}

/**
 * Takes an approved request for carrying out, once: only one caller can ever move it on from
 * `approved`, so it can't be applied twice even with two hosted instances.
 */
export function claimForApply(store: OrgStore, id: string, now = new Date()): Promise<Approval> {
  return transition(store, id, (a) => {
    if (a.status !== "approved") throw new ApprovalError(a.status === "applied" || a.status === "failed" ? "This change has already been carried out." : `This request is ${a.status}, not approved.`);
    return { ...a, status: "used", usedAt: now.toISOString() };
  });
}

/** Records how carrying out an approved request went, per environment. */
export function recordApplied(store: OrgStore, id: string, parts: ApprovalPart[], now = new Date()): Promise<Approval> {
  return transition(store, id, (a) => ({ ...a, parts, status: parts.every((p) => p.status === "applied") ? "applied" : "failed", appliedAt: now.toISOString() }));
}

/** Requests waiting for a decision, for the menu count. */
export async function waitingCount(store: OrgStore, clientId?: string): Promise<number> {
  return (await listApprovals(store, clientId)).filter((a) => a.status === "pending").length;
}
