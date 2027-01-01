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
import { callKey, type Metered } from "./meter.js";

/** Reaches one client's systems for one request or job. */
export class ConnectorHub implements Metered {
  private readonly counts = new Map<ConnectorId, number>();
  private readonly sent = new Map<string, number>();
  /** The fetch every reader and writer from this hub uses: the real one, counting each call for the API call meter. */
  private readonly metered: FetchLike = async (url, init) => {
    const k = callKey(init.method, url);
    this.sent.set(k, (this.sent.get(k) ?? 0) + 1);
    const r = await (this.fetchImpl ?? (globalThis.fetch as FetchLike))(url, init);
    if (r.status === 429) this.throttled.set(k, (this.throttled.get(k) ?? 0) + 1);
    return r;
  };
  private readonly throttled = new Map<string, number>();
  private readonly fellBack = new Map<string, number>();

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
    return { tokens: this.tokens(m), onRead: this.onRead, fetch: this.metered, ...(signal ? { signal } : {}) };
  }

  /** A writer for one change (the ticket comes from the change route), after the same checks as tokens(). */
  writer(ticket: ChangeTicket, m: ConnectorManifest, base: string): Writer {
    return createWriter(ticket, m, { base, tokens: this.tokens(m), fetch: this.metered as unknown as typeof fetch });
  }

  /** The client's tenant, for links and messages. */
  tenantId(): string | undefined {
    return this.connection?.tenantId;
  }

  /** Counts a read (pass as a reader's onRead). */
  readonly onRead = (c: ConnectorId): void => {
    this.counts.set(c, (this.counts.get(c) ?? 0) + 1);
  };

  /** Calls sent so far (reads and changes, retries included), by host, method and endpoint. */
  calls(): ReadonlyMap<string, number> {
    return this.sent;
  }

  /** Calls answered "too many requests" (429) so far, by host, method and endpoint. */
  throttles(): ReadonlyMap<string, number> {
    return this.throttled;
  }

  /** Notes that a read was answered by the older API, keyed like calls() by the new call (pass as `readEither`'s `noted`). */
  readonly noteFallback = (key: string): void => {
    this.fellBack.set(key, (this.fellBack.get(key) ?? 0) + 1);
  };

  /** Reads the older API answered because the Power Platform API didn't offer them, keyed like calls(). */
  fallbacks(): ReadonlyMap<string, number> {
    return this.fellBack;
  }

  /** Reads so far, by connector. */
  reads(): Partial<Record<ConnectorId, number>> {
    return Object.fromEntries(this.counts);
  }
}
