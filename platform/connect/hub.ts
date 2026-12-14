/**
 * What a module uses to reach a client's systems: tokens for a connector, refused when the client
 * lacks the connector's add-on (criterion 8), and a count of reads per client and connector.
 */
import type { ClientEntitlement } from "../entitlements/entitlements.js";
import type { TenantContext } from "../tenancy/context.js";
import { requireClient } from "../tenancy/context.js";
import { ConnectorError, type ConnectorId, type ConnectorManifest, type FetchLike, type ReaderOptions, type TokenSource } from "./contract.js";
import type { Connection } from "./connections.js";
import type { TokenCache, TokenProvider } from "./tokens.js";
import { createWriter, type ChangeTicket, type Writer } from "../changes/writer.js";

/** Reaches one client's systems for one request or job. */
export class ConnectorHub {
  private readonly counts = new Map<ConnectorId, number>();

  constructor(
    private readonly ctx: TenantContext,
    private readonly entitlement: ClientEntitlement,
    private readonly connection: Connection | undefined,
    private readonly cache: TokenCache,
    private readonly provider: TokenProvider,
    private readonly fetchImpl?: FetchLike
  ) {
    requireClient(ctx);
  }

  /** Tokens for a connector, after the add-on and connection checks. */
  tokens(m: ConnectorManifest): TokenSource {
    if (m.addOn && !this.entitlement.addOns.includes(m.addOn)) throw new ConnectorError("refused", `${m.name} needs the ${m.addOn === "business-central" ? "Business Central" : "SharePoint"} add-on for this client.`, m.id);
    if (!this.connection) throw new ConnectorError("sign-in", "This client isn't connected yet.", m.id, undefined, "Set up the connection in Admin › Clients › Connection.");
    return this.cache.source(this.ctx, { id: this.connection.clientId, tenantId: this.connection.tenantId }, this.provider);
  }

  /** What a connector's reader needs (tokens, the read counter, and the fetch), after the same checks as tokens(). */
  use(m: ConnectorManifest, signal?: AbortSignal): Omit<ReaderOptions, "base"> {
    return { tokens: this.tokens(m), onRead: this.onRead, ...(this.fetchImpl ? { fetch: this.fetchImpl } : {}), ...(signal ? { signal } : {}) };
  }

  /** A writer for one change (the ticket comes from the change route), after the same checks as tokens(). */
  writer(ticket: ChangeTicket, m: ConnectorManifest, base: string): Writer {
    return createWriter(ticket, m, { base, tokens: this.tokens(m), ...(this.fetchImpl ? { fetch: this.fetchImpl as unknown as typeof fetch } : {}) });
  }

  /** The client's tenant, for links and messages. */
  tenantId(): string | undefined {
    return this.connection?.tenantId;
  }

  /** Counts a read (pass as a reader's onRead). */
  readonly onRead = (c: ConnectorId): void => {
    this.counts.set(c, (this.counts.get(c) ?? 0) + 1);
  };

  /** Reads so far, by connector. */
  reads(): Partial<Record<ConnectorId, number>> {
    return Object.fromEntries(this.counts);
  }
}
