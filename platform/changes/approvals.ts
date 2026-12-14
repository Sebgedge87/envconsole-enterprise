/**
 * Approvals for changes that need them. A person asks; someone else approves or rejects; the person
 * who asked then makes exactly the approved change, once, within the time allowed. The change is
 * pinned by a fingerprint of what it does, and every step is a conditional write, so an approval
 * can't be used twice even with two hosted instances. Ported from the current console's approvals.ts.
 */
import { createHash, randomUUID } from "node:crypto";
import { canonical } from "../audit/audit.js";
import type { OrgStore } from "../storage/store.js";
import type { TenantContext } from "../tenancy/context.js";

/** Where a request is in its life. */
export type ApprovalStatus = "pending" | "approved" | "rejected" | "used" | "cancelled";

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
}

/** An approval can't be decided or used, with why. */
export class ApprovalError extends Error {}

/** How long an approval can be used after it's given. */
export const VALID_HOURS = 24;

/** The fingerprint of a change: its kind, environment and items. */
export function changeFingerprint(kind: string, environmentId: string, items: unknown[]): string {
  return createHash("sha256").update(canonical({ kind, environmentId, items })).digest("hex");
}

const COLLECTION = "approvals";

/** Saves a new request for approval. */
export async function requestApproval(store: OrgStore, ctx: TenantContext, r: { environmentId: string; kind: string; items: unknown[]; summary: string; reason?: string }, now = new Date()): Promise<Approval> {
  const a: Approval = {
    id: randomUUID(),
    ...(ctx.clientId ? { clientId: ctx.clientId } : {}),
    environmentId: r.environmentId,
    kind: r.kind,
    summary: r.summary.slice(0, 300),
    ...(r.reason ? { reason: r.reason.slice(0, 500) } : {}),
    fingerprint: changeFingerprint(r.kind, r.environmentId, r.items),
    requestedBy: ctx.principal.id,
    requestedAt: now.toISOString(),
    status: "pending"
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
