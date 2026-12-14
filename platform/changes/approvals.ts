/**
 * Approvals for changes that need them. A person asks; someone else approves or rejects; the person
 * who asked then makes exactly the approved change, once, within the time allowed. The change is
 * pinned by a fingerprint of what it does, and every step is a conditional write, so an approval
 * can't be used twice even with two hosted instances. Ported from the current console's approvals.ts.
 */
import { createHash, randomUUID } from "node:crypto";
import { canonical } from "../audit/audit.js";
import type { OrgStore } from "../storage/store.js";
import type { Principal, TenantContext } from "../tenancy/context.js";

/**
 * Where a request is in its life. A change kind with a runner is carried out as soon as it's
 * approved and ends `applied` or `failed`; one without a runner ends `used` when the person who
 * asked makes it within VALID_HOURS.
 */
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
  usedAt?: string;
  /** Who asked, in full, so the change can be carried out as them once approved. */
  requester?: Principal;
  /** What to change, per environment (one part for a single environment, more for a batch). */
  parts?: ApprovalPart[];
  /** More than one environment, or a whole environment at once: always needs approval. */
  batch?: boolean;
  appliedAt?: string;
  cancelledAt?: string;
}

/** An approval can't be decided or used, with why. */
export class ApprovalError extends Error {}

/** How long an approval can be used after it's given. */
export const VALID_HOURS = 24;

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
  r: { environmentId: string; kind: string; items: unknown[]; summary: string; reason?: string; environmentName?: string; parts?: ApprovalPart[]; batch?: boolean },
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
    ...(r.batch ? { batch: true } : {})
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

/** Approves or rejects a pending request. The person who asked can't decide it. */
export function decideApproval(store: OrgStore, ctx: TenantContext, id: string, approve: boolean, note?: string, now = new Date()): Promise<Approval> {
  return transition(store, id, (a) => {
    if (a.status !== "pending") throw new ApprovalError(`This request is already ${a.status}.`);
    if (a.requestedBy === ctx.principal.id) throw new ApprovalError("Someone else has to approve your own request.");
    return { ...a, status: approve ? "approved" : "rejected", decidedBy: ctx.principal.id, decidedAt: now.toISOString(), ...(note ? { note: note.slice(0, 500) } : {}) };
  });
}

/**
 * Marks an approval used for exactly this change. Fails unless it's approved, unused, within
 * VALID_HOURS, asked for by this person, and for the same change. Only one caller can ever succeed.
 */
export function useApproval(store: OrgStore, ctx: TenantContext, id: string, fingerprint: string, now = new Date()): Promise<Approval> {
  return transition(store, id, (a) => {
    if (a.status !== "approved") throw new ApprovalError(a.status === "used" ? "This approval has already been used." : `This request is ${a.status}, not approved.`);
    if (a.requestedBy !== ctx.principal.id) throw new ApprovalError("Only the person who asked can use this approval.");
    if (a.fingerprint !== fingerprint) throw new ApprovalError("This isn't the change that was approved.");
    if (now.getTime() - Date.parse(a.decidedAt ?? "") > VALID_HOURS * 3_600_000) throw new ApprovalError("This approval has expired; ask again.");
    return { ...a, status: "used", usedAt: now.toISOString() };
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
