/**
 * The audit log: one append-only, hash-chained log per organisation. Each entry carries the hash of
 * the one before, so changing or removing any entry breaks the chain and `verifyAudit` reports where.
 * Entries are kept by month (`audit/<yyyymm>/<sequence>`) for retention.
 */
import { createHash } from "node:crypto";
import type { OrgStore } from "../storage/store.js";
import type { TenantContext } from "../tenancy/context.js";

/** What happened, as the caller describes it. */
export interface AuditInput {
  what: string;
  clientId?: string;
  environment?: string;
  reason?: string;
  result: "ok" | "refused" | "failed";
  detail?: Record<string, unknown>;
}

/** One stored entry. */
export interface AuditEntry extends AuditInput {
  seq: number;
  at: string;
  who: string;
  whoKind: string;
  prevHash: string;
  hash: string;
}

const GENESIS = "0".repeat(64);
const HEAD = "audit-head";

/** Stable JSON: keys sorted at every level, so the hash doesn't depend on property order. */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.keys(v)
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .sort((a, b) => {
        if (a < b) return -1;
        if (a > b) return 1;
        return 0;
      })
      .map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v);
}

/** The hash of an entry, from everything in it except the hash itself. */
export function entryHash(e: Omit<AuditEntry, "hash">): string {
  return createHash("sha256").update(canonical(e)).digest("hex");
}

const month = (iso: string) => iso.slice(0, 7).replace("-", "");
const seqId = (n: number) => String(n).padStart(12, "0");

/**
 * Appends an entry for the person in `ctx`. The sequence number and previous hash are taken with a
 * conditional write on the log's head, so two writers can't both take the same place in the chain.
 */
export async function writeAudit(store: OrgStore, ctx: TenantContext, input: AuditInput, now = new Date()): Promise<AuditEntry> {
  let entry: AuditEntry | undefined;
  await store.mutateState(HEAD, (prev) => {
    const head = prev ? (JSON.parse(prev) as { seq: number; hash: string }) : { seq: 0, hash: GENESIS };
    const base: Omit<AuditEntry, "hash"> = { ...input, seq: head.seq + 1, at: now.toISOString(), who: ctx.principal.id, whoKind: ctx.principal.kind, prevHash: head.hash };
    entry = { ...base, hash: entryHash(base) };
    return JSON.stringify({ seq: entry.seq, hash: entry.hash, month: month(entry.at) });
  });
  const e = entry as AuditEntry;
  await store.putRecord(`audit/${month(e.at)}`, seqId(e.seq), e);
  return e;
}

/** The result of checking the chain. */
export interface AuditCheck {
  ok: boolean;
  entries: number;
  /** The first sequence number where the chain is broken, with why. */
  brokenAt?: { seq: number; reason: string };
}

/** Reads every entry for the given months (oldest first) and checks each hash and link. */
export async function verifyAudit(store: OrgStore, months: string[]): Promise<AuditCheck> {
  const entries: AuditEntry[] = [];
  for (const m of [...months].sort((a, b) => {
    if (a < b) return -1;
    if (a > b) return 1;
    return 0;
  })) entries.push(...(await store.listRecords<AuditEntry>(`audit/${m}`, 1_000_000)).map((r) => r.data));
  let prev = GENESIS;
  let expect = entries[0]?.seq ?? 1;
  for (const e of entries) {
    if (e.seq !== expect) return { ok: false, entries: entries.length, brokenAt: { seq: expect, reason: "An entry is missing." } };
    const { hash, ...rest } = e;
    if (entryHash(rest) !== hash) return { ok: false, entries: entries.length, brokenAt: { seq: e.seq, reason: "The entry was changed." } };
    if (e.seq > 1 && e.prevHash !== prev) return { ok: false, entries: entries.length, brokenAt: { seq: e.seq, reason: "The link to the entry before is broken." } };
    prev = hash;
    expect++;
  }
  const head = await store.getState(HEAD);
  if (head && entries.length) {
    const h = JSON.parse(head) as { seq: number; hash: string };
    const last = entries[entries.length - 1] as AuditEntry;
    if (h.seq !== last.seq || h.hash !== last.hash) return { ok: false, entries: entries.length, brokenAt: { seq: last.seq + 1, reason: "Entries at the end are missing." } };
  }
  return { ok: true, entries: entries.length };
}
