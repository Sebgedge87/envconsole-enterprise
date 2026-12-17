/**
 * The only way to send anything but GET to a client system. A writer needs a ticket, and tickets are
 * made only by the change route while it holds the environment lock for one approved, audited change;
 * a ticket stops working when that change ends. A build test fails if any other file sends a write.
 */
import { ConnectorError, hostAllowed, type ConnectorManifest, type TokenSource } from "../connect/contract.js";

/** Proof that the change route is running a change. It can't be made anywhere else. */
export class ChangeTicket {
  private constructor(readonly environmentId: string, readonly kind: string) {}
  /** @internal Used by the change route only. */
  static issue(environmentId: string, kind: string): ChangeTicket {
    const t = new ChangeTicket(environmentId, kind);
    live.add(t);
    return t;
  }
  /** @internal Used by the change route only, when the change ends. */
  static end(t: ChangeTicket): void {
    live.delete(t);
  }
}
const live = new WeakSet<ChangeTicket>();

/** Sends changes to one environment, during one change. */
export interface Writer {
  send<T>(method: "POST" | "PATCH" | "PUT" | "DELETE" | "GET", path: string, body?: unknown, headers?: Record<string, string>): Promise<T>;
}

/** Makes a writer for one base address of a connector, for the change the ticket belongs to. */
export function createWriter(ticket: ChangeTicket, m: ConnectorManifest, o: { base: string; tokens: TokenSource; fetch?: typeof fetch }): Writer {
  const base = o.base.endsWith("/") ? o.base : `${o.base}/`;
  if (!hostAllowed(m, base)) throw new ConnectorError("refused", `${m.name} can't be changed at ${base}.`, m.id);
  const f = o.fetch ?? fetch;
  return {
    async send<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
      if (!live.has(ticket)) throw new ConnectorError("refused", "Changes can only be sent while the change route is running them.", m.id);
      if (/^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith("/") || path.includes("..") || path.includes("\\")) throw new ConnectorError("refused", `Refusing an unsafe path: ${path}`, m.id);
      const r = await f(base + path, {
        method,
        headers: { authorization: `Bearer ${await o.tokens.token(m.resource(base))}`, accept: "application/json", ...(body !== undefined ? { "content-type": "application/json; charset=utf-8" } : {}), ...headers },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {})
      });
      const text = await r.text();
      if (!r.ok) {
        const said = (() => {
          try {
            return (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? "";
          } catch {
            return text.slice(0, 200);
          }
        })();
        const valueFor = () => {
          if (r.status === 403) return "permission";
          if (r.status === 401) return "sign-in";
          return "bad-request";
        };
        throw new ConnectorError(valueFor(), `${m.name} refused the change (${r.status})${said ? (": " + said) : "."}`, m.id, r.status);
      }
      return (text ? JSON.parse(text) : undefined) as T;
    }
  };
}
