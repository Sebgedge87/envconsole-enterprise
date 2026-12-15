import { randomUUID } from "node:crypto";
import type { Store } from "./store.js";

/** A lease stops two operators performing conflicting bulk changes at once. */
export interface OperationLease {
  owner: string;
  acquiredAt: string;
  expiresAt: string;
  purpose: string;
}

/** Another operation already holds this environment's lock (the message says which); the API answers 409. */
export class OperationBusyError extends Error {
  constructor(readonly purpose: string) {
    super(`An operation is already running for this environment (${purpose}). Retry after it finishes.`);
    this.name = "OperationBusyError";
  }
}

const stateKey = (environmentUrl: string): string =>
  `operation-lock:${new URL(environmentUrl).origin.toLowerCase()}`;

function parseLease(raw: string | undefined): OperationLease | undefined {
  if (!raw) return undefined;
  const parsed: unknown = JSON.parse(raw);
  if (parsed === null) return undefined;
  if (typeof parsed !== "object" || !("owner" in parsed) || !("expiresAt" in parsed) || !("purpose" in parsed)) {
    throw new Error("Invalid operation lock state");
  }
  return parsed as OperationLease;
}

/** The lock was lost while the work ran (it couldn't be renewed, or someone else holds it now); the work is stopped. */
export class OperationLeaseLostError extends Error {
  constructor(reason = "The environment operation lease could not be renewed") {
    super(reason);
    this.name = "OperationLeaseLostError";
  }
}

/**
 * Run work while holding an exclusive, time-limited lock on one environment, so two people (or the
 * scheduled monitor) can't run conflicting bulk operations at once. Works across hosted instances.
 *
 * The lock is renewed while the work runs; if renewal fails, the work's AbortSignal fires so further
 * Dataverse requests stop (pass it to Workspace.withSignal). A crash leaves the lock to expire rather
 * than stay locked. Changes already made in Dataverse aren't undone.
 *
 * Called by: POST /api/components/bulk and runMonitoringCycle.
 * Storage: Store.mutateState (conditional Azure Table writes when hosted). Never changes Dataverse
 * itself; only `work` does.
 *
 * @param store Azure-backed Store when hosted; FileStore only coordinates within one process.
 * @param environmentUrl The environment's address, never a short name like DEV or UAT.
 * @param purpose Shown to anyone else who tries while it's held.
 * @param work Runs once, after the lock is taken.
 * @param leaseMinutes How long the lock lasts without renewal (1-120, default 30).
 */
export async function withEnvironmentLease<T>(
  store: Pick<Store, "mutateState">,
  environmentUrl: string,
  purpose: string,
  work: (signal: AbortSignal) => Promise<T>,
  leaseMinutes = 30
): Promise<T> {
  if (!Number.isFinite(leaseMinutes) || leaseMinutes < 1 || leaseMinutes > 120) throw new Error("Invalid operation lease duration");
  const owner = randomUUID();
  const key = stateKey(environmentUrl);
  const ttl = leaseMinutes * 60_000;
  const acquiredAt = new Date();
  await store.mutateState(key, (current) => {
    const existing = parseLease(current);
    if (existing) {
      const expiry = Date.parse(existing.expiresAt);
      if (!Number.isFinite(expiry)) throw new Error("Invalid expiry in operation lock");
      if (expiry > Date.now()) throw new OperationBusyError(existing.purpose);
    }
    return JSON.stringify({
      owner, purpose, acquiredAt: acquiredAt.toISOString(), expiresAt: new Date(Date.now() + ttl).toISOString()
    } satisfies OperationLease);
  });

  const controller = new AbortController();
  let lost: Error | undefined;
  let inFlight: Promise<void> | undefined;
  const renew = () => {
    if (inFlight || controller.signal.aborted) return;
    inFlight = store.mutateState(key, (current) => {
      const existing = parseLease(current);
      if (existing?.owner !== owner) throw new OperationLeaseLostError("Another operator owns the environment lease");
      return JSON.stringify({ ...existing, expiresAt: new Date(Date.now() + ttl).toISOString() } satisfies OperationLease);
    }).catch((error: Error) => {
      lost = error instanceof OperationLeaseLostError ? error : new OperationLeaseLostError(error.message);
      controller.abort();
    }).finally(() => { inFlight = undefined; });
  };
  // Allow even a minimum one-minute lease to renew well before expiry.
  const interval = setInterval(renew, Math.min(60_000, Math.max(10_000, ttl / 3)));
  interval.unref();

  let result: T | undefined;
  let workError: unknown;
  try {
    result = await work(controller.signal);
  } catch (error) {
    workError = error;
  } finally {
    clearInterval(interval);
    if (inFlight) await inFlight;
    try {
      // A delayed worker must never release a newer operator's lease.
      await store.mutateState(key, (current) => {
        const existing = parseLease(current);
        return existing?.owner === owner ? "null" : current ?? "null";
      });
    } catch (error) {
      // Surface release failures, allowing the lease to expire safely.
      if (!workError) workError = error;
    }
  }
  if (lost) throw lost;
  if (workError) throw workError;
  return result as T;
}
