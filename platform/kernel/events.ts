/**
 * Events: how modules hear about each other without calling each other. Every event belongs to one
 * organisation; a handler that fails is reported and doesn't stop the others.
 */

/** The events the platform core publishes, with what each carries. */
export interface CoreEvents {
  "organisation.updated": Record<string, never>;
  "client.created": { clientId: string };
  "client.removed": { clientId: string };
  "environment.added": { clientId: string; environmentId: string };
  "environment.removed": { clientId: string; environmentId: string };
  "environment.changed": { clientId: string; environmentId: string };
  "entitlement.changed": { clientId?: string };
  "role.assigned": { principal: string; roleId: string };
  "role.removed": { principal: string; roleId: string };
  "branding.changed": Record<string, never>;
  "connection.changed": { clientId: string };
  "capacity.read": { clientId: string; environmentId: string };
}

/** One event as delivered to a handler. */
export interface EventEnvelope<T = unknown> {
  name: string;
  orgId: string;
  at: string;
  data: T;
}

type Handler = (e: EventEnvelope) => void | Promise<void>;

/** An in-process event bus. The hosted site puts the same envelopes on a queue. */
export class EventBus {
  private readonly handlers = new Map<string, Handler[]>();

  constructor(private readonly onError: (name: string, error: unknown) => void = () => undefined) {}

  /** Calls `handler` for every event with this name, in any organisation. Returns a function that stops it. */
  on<K extends keyof CoreEvents>(name: K, handler: (e: EventEnvelope<CoreEvents[K]>) => void | Promise<void>): () => void;
  on(name: string, handler: Handler): () => void;
  on(name: string, handler: Handler): () => void {
    const list = this.handlers.get(name) ?? [];
    list.push(handler);
    this.handlers.set(name, list);
    return () => this.handlers.set(name, (this.handlers.get(name) ?? []).filter((h) => h !== handler));
  }

  /** Delivers an event to every handler and waits for them; failures go to `onError`. */
  async publish<K extends keyof CoreEvents>(orgId: string, name: K, data: CoreEvents[K]): Promise<void>;
  async publish(orgId: string, name: string, data: unknown): Promise<void>;
  async publish(orgId: string, name: string, data: unknown): Promise<void> {
    const e: EventEnvelope = { name, orgId, at: new Date().toISOString(), data };
    await Promise.all(
      (this.handlers.get(name) ?? []).map(async (h) => {
        try {
          await h(e);
        } catch (err) {
          this.onError(name, err);
        }
      })
    );
  }
}
