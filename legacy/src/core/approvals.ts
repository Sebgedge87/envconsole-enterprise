import { trimChar } from "./util.js";
import { createHash } from "node:crypto";
import type { EnvConfig, PcxConfig } from "./config.js";
import { newestFirstId, type Store } from "./store.js";

/**
 * Production change approvals: on the hosted site, a change in an environment that needs approval
 * (see `approvals` in pcx.config.json) isn't made straight away. The person asks for approval, an
 * Env Console admin (not the same person) approves or rejects it, and the person who asked then runs
 * exactly the change that was approved, once, within the time allowed.
 *
 * The approved change is pinned by a fingerprint of the request (its address and body), so a
 * different change can't be made with someone else's approval. The change itself is still made with
 * the requester's own sign-in, so Dataverse's own permissions and the activity log are unchanged.
 *
 * Writes the Store only (one record per request, collection "approvals").
 * Where it's used: the approval gate and /api/approvals* routes in src/server/index.ts, and the
 * Approvals page (public/approvals.js).
 */

/** Where a request is in its life. */
export type ApprovalStatus = "pending" | "approved" | "rejected" | "used" | "cancelled";

/** One request to make a change that needs approval. */
export interface ApprovalRequest {
  id: string;
  /** The environment's short name and address. */
  env: string;
  envUrl: string;
  /** The console API address the change goes to, for example /api/components/bulk. */
  path: string;
  /** The change's request body, as sent (without approvalId). */
  body: Record<string, unknown>;
  /** One line saying what the change does, for the approver. */
  summary: string;
  reason?: string;
  requestedBy: string;
  requestedByName?: string;
  requestedAt: string;
  status: ApprovalStatus;
  decidedBy?: string;
  decidedByName?: string;
  decidedAt?: string;
  /** The approver's note (why it was approved or rejected). */
  note?: string;
  usedAt?: string;
  /** A hash of path and body: the change that's approved, and only that change. */
  fingerprint: string;
}

/** Thrown when an approval can't be used or decided, with what's wrong. */
export class ApprovalError extends Error {}

const COLLECTION = "approvals";
/** Approvals can be used for this long after they're given, unless the config says otherwise. */
export const DEFAULT_VALID_HOURS = 24;

/**
 * Whether changes in an environment need approval. Only on the hosted site: on your own machine
 * there's no one else to approve. Pure.
 *
 * Called by: the approval gate in server/index.ts.
 */
export function needsApproval(config: PcxConfig, env: EnvConfig, hosted: boolean): boolean {
  const a = config.approvals;
  if (!hosted || !a) return false;
  if (a.environments === "managed") return env.managed;
  return a.environments.includes(trimChar(env.url, "/").toLowerCase());
}

/** JSON with keys in a fixed order, so the same change always gives the same fingerprint. Pure. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort((a, b) => (a < b ? -1 : Number(a > b))).map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v);
}

/** The fingerprint of a change: its address and body (without approvalId). Pure. */
export function fingerprint(path: string, body: Record<string, unknown>): string {
  const { approvalId: _ignored, ...rest } = body;
  return createHash("sha256").update(`${path}\n${canonical(rest)}`).digest("hex");
}

/** A short description of a change for the approver, from its address and body. Pure. */
export function describeChange(path: string, body: Record<string, unknown>): string {
  const items = Array.isArray(body.items) ? body.items.length : Array.isArray(body.ids) ? body.ids.length : undefined;
  const action = path.replace(/^\/api\//, "").replace(/\//g, " › ");
  const extra = [typeof body.kind === "string" ? body.kind : "", typeof body.on === "boolean" ? (body.on ? "turn on" : "turn off") : "", typeof body.mode === "string" ? body.mode : "", typeof body.schemaName === "string" ? body.schemaName : "", items !== undefined ? `${items} item(s)` : ""].filter(Boolean);
  return `${action}${extra.length ? `: ${extra.join(", ")}` : ""}`.slice(0, 300);
}

/**
 * Saves a new request for approval. Writes the Store only.
 *
 * Called by: POST /api/approvals.
 */
export async function requestApproval(store: Store, r: { env: EnvConfig; path: string; body: Record<string, unknown>; summary?: string; user: string; name?: string; now?: Date }): Promise<ApprovalRequest> {
  const { approvalId: _ignored, ...body } = r.body;
  const now = r.now ?? new Date();
  const request: ApprovalRequest = {
    id: newestFirstId(now),
    env: r.env.label ?? r.env.name,
    envUrl: r.env.url,
    path: r.path,
    body,
    summary: (r.summary?.trim() || describeChange(r.path, body)).slice(0, 300),
    reason: typeof body.reason === "string" ? body.reason.slice(0, 500) : undefined,
    requestedBy: r.user,
    requestedByName: r.name,
    requestedAt: now.toISOString(),
    status: "pending",
    fingerprint: fingerprint(r.path, body)
  };
  await store.putRecord(COLLECTION, request.id, request);
  return request;
}

/** The latest requests (newest first, up to `limit`). Reads the Store only. */
export async function listApprovals(store: Store, limit = 200): Promise<ApprovalRequest[]> {
  return (await store.listRecords<ApprovalRequest>(COLLECTION, limit)).map((r) => r.data);
}

/** One request by its ID, or undefined. Reads the Store only. */
export async function getApproval(store: Store, id: string): Promise<ApprovalRequest | undefined> {
  if (!/^[0-9]{13}-[0-9a-f]{8}$/.test(id)) return undefined;
  return ((await store.getRecord<ApprovalRequest>(COLLECTION, id)) ?? undefined) as ApprovalRequest | undefined;
}

/**
 * An admin approves or rejects a pending request. The person who asked can't decide their own;
 * they can only cancel it. Writes the Store only.
 *
 * Called by: POST /api/approvals/decide.
 * @throws ApprovalError when it's not pending, or it's the requester's own.
 */
export async function decideApproval(store: Store, id: string, d: { decision: "approve" | "reject" | "cancel"; user: string; name?: string; note?: string; now?: Date }): Promise<ApprovalRequest> {
  const r = await getApproval(store, id);
  if (!r) throw new ApprovalError("There's no such approval request.");
  if (r.status !== "pending") throw new ApprovalError(`This request is already ${r.status}.`);
  const own = r.requestedBy.toLowerCase() === d.user.toLowerCase();
  if (d.decision === "cancel" && !own) throw new ApprovalError("Only the person who asked can cancel a request; reject it instead.");
  if (d.decision !== "cancel" && own) throw new ApprovalError("You can't approve or reject your own request: another Env Console admin has to.");
  const done: ApprovalRequest = {
    ...r,
    status: d.decision === "approve" ? "approved" : d.decision === "reject" ? "rejected" : "cancelled",
    decidedBy: d.user,
    decidedByName: d.name,
    decidedAt: (d.now ?? new Date()).toISOString(),
    note: d.note?.trim().slice(0, 500) || undefined
  };
  await store.putRecord(COLLECTION, id, done);
  return done;
}

/**
 * Checks an approval can be used for this exact change by this person, and marks it used (so it can't
 * be used again). Writes the Store only.
 *
 * Called by: the approval gate in server/index.ts, just before the change is made.
 * @throws ApprovalError saying why it can't be used (not approved, someone else's, a different change,
 *   or too old).
 */
export async function useApproval(store: Store, id: string, c: { path: string; body: Record<string, unknown>; user: string; validHours?: number; now?: Date }): Promise<ApprovalRequest> {
  // One use at a time: a second request with the same approval, sent before the first is marked used, is refused.
  if (approvalsInUse.has(id)) throw new ApprovalError("This approval is being used by another request.");
  approvalsInUse.add(id);
  try {
    return await markUsed(store, id, c);
  } finally {
    approvalsInUse.delete(id);
  }
}

/** Approvals being used right now in this process (see useApproval). */
const approvalsInUse = new Set<string>();

async function markUsed(store: Store, id: string, c: { path: string; body: Record<string, unknown>; user: string; validHours?: number; now?: Date }): Promise<ApprovalRequest> {
  const r = await getApproval(store, id);
  if (!r) throw new ApprovalError("There's no such approval request.");
  if (r.status !== "approved") throw new ApprovalError(r.status === "pending" ? "This change hasn't been approved yet." : `This approval can't be used: it's ${r.status}.`);
  if (r.requestedBy.toLowerCase() !== c.user.toLowerCase()) throw new ApprovalError("This approval was given to someone else's request.");
  if (r.fingerprint !== fingerprint(c.path, c.body)) throw new ApprovalError("This isn't the change that was approved. Ask for approval for this change.");
  const now = c.now ?? new Date();
  const hours = c.validHours ?? DEFAULT_VALID_HOURS;
  if (now.getTime() - Date.parse(r.decidedAt!) > hours * 3_600_000) throw new ApprovalError(`This approval was given more than ${hours} hours ago, so it's expired. Ask again.`);
  const used: ApprovalRequest = { ...r, status: "used", usedAt: now.toISOString() };
  await store.putRecord(COLLECTION, id, used);
  return used;
}
