/**
 * The environment lock: only one change runs in an environment at a time, across every instance of
 * the hosted site. The lock is a lease kept in the organisation's state, renewed while the work runs
 * and left to expire if the process dies. Ported from the current console's operationlock.ts.
 */
import { randomUUID } from "node:crypto";
import type { OrgStore } from "../storage/store.js";

interface Lease {
  owner: string;
  purpose: string;
  expiresAt: string;
}

/** Another change already holds this environment's lock (the API answers 409). */
export class EnvironmentBusyError extends Error {
  constructor(readonly purpose: string) {
    super(`Another change is running in this environment (${purpose}). Try again when it has finished.`);
    this.name = "EnvironmentBusyError";
  }
}

/** The lock was lost while the work ran; the work's signal has been aborted. */
export class LeaseLostError extends Error {}

const parse = (raw: string | undefined): Lease | undefined => (raw && raw !== "null" ? (JSON.parse(raw) as Lease) : undefined);

/**
 * Runs `work` while holding the lock on one environment. `work` gets a signal that aborts if the
 * lock is lost. Changes already made aren't undone if that happens.
 */
export async function withEnvironmentLock<T>(store: OrgStore, environmentId: string, purpose: string, work: (signal: AbortSignal) => Promise<T>, leaseMinutes = 30): Promise<T> {
  if (!(leaseMinutes >= 1 && leaseMinutes <= 120)) throw new Error("The lock must last between 1 and 120 minutes.");
  const key = `env-lock/${environmentId}`;
  const owner = randomUUID();
  const ttl = leaseMinutes * 60_000;
  await store.mutateState(key, (cur) => {
    const l = parse(cur);
    if (l && Date.parse(l.expiresAt) > Date.now()) throw new EnvironmentBusyError(l.purpose);
    return JSON.stringify({ owner, purpose, expiresAt: new Date(Date.now() + ttl).toISOString() } satisfies Lease);
  });
  const controller = new AbortController();
  let lost: Error | undefined;
  let inFlight: Promise<unknown> | undefined;
  const timer = setInterval(() => {
    if (inFlight || controller.signal.aborted) return;
    inFlight = store
      .mutateState(key, (cur) => {
        const l = parse(cur);
        if (l?.owner !== owner) throw new LeaseLostError("Someone else holds the environment lock now.");
        return JSON.stringify({ ...l, expiresAt: new Date(Date.now() + ttl).toISOString() });
      })
      .catch((e: Error) => {
        lost = e instanceof LeaseLostError ? e : new LeaseLostError(e.message);
        controller.abort();
      })
      .finally(() => (inFlight = undefined));
  }, Math.min(60_000, Math.max(10_000, ttl / 3)));
  timer.unref();
  try {
    const result = await work(controller.signal);
    if (lost) throw lost;
    return result;
  } finally {
    clearInterval(timer);
    if (inFlight) await inFlight;
    await store.mutateState(key, (cur) => (parse(cur)?.owner === owner ? "null" : (cur ?? "null"))).catch(() => undefined);
  }
}
