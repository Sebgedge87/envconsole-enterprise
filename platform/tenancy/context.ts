/**
 * Tenancy: every request and job runs for one organisation, and often one client inside it.
 * Nothing in the platform reads or writes data without a context, so no code path can skip
 * the organisation.
 */

/** Who is acting: a partner's staff member, a client contact, or the system itself (jobs). */
export interface Principal {
  id: string;
  kind: "staff" | "contact" | "system";
  /** Trusted group assignment IDs from the verified hosted identity. */
  groups?: string[];
  name?: string;
  /** The account they signed in with (an email), when known. */
  account?: string;
}

/** The context every request and job carries. */
export interface TenantContext {
  orgId: string;
  clientId?: string;
  principal: Principal;
}

/** Ids for organisations, clients and records: letters, digits, dot, dash and underscore, 1 to 100 long. */
export const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

/** Raised when a context is missing, malformed, or used for the wrong organisation or client. */
export class TenancyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TenancyError";
  }
}

/** Throws a TenancyError unless `id` is a valid id; `what` names it in the message. */
export function assertId(id: unknown, what: string): asserts id is string {
  if (typeof id !== "string" || !ID_PATTERN.test(id)) throw new TenancyError(`Not a valid ${what} id.`);
}

/** Checks a context and returns it, so callers can't run with a missing or malformed organisation or client. */
export function checkContext(ctx: TenantContext): TenantContext {
  if (!ctx || typeof ctx !== "object") throw new TenancyError("No tenancy context.");
  assertId(ctx.orgId, "organisation");
  if (ctx.clientId !== undefined) assertId(ctx.clientId, "client");
  if (!ctx.principal || typeof ctx.principal.id !== "string" || !ctx.principal.id) throw new TenancyError("No principal in the context.");
  return ctx;
}

/** Returns the context's client id, or throws when the context has none (for client-scoped work). */
export function requireClient(ctx: TenantContext): string {
  checkContext(ctx);
  if (!ctx.clientId) throw new TenancyError("This needs a client.");
  return ctx.clientId;
}

/** A context for a scheduled job in one organisation (and optionally one client). */
export function systemContext(orgId: string, clientId?: string, job = "job"): TenantContext {
  return checkContext({ orgId, ...(clientId ? { clientId } : {}), principal: { id: `system:${job}`, kind: "system" } });
}
