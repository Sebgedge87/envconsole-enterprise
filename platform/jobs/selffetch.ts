/**
 * How a job reaches the console's own routes. The console on your PC sets this when it starts, so scheduled
 * deliveries can fetch a report exactly as the Reports page would (same permissions, same branding). A hosted
 * console doesn't set it, so deliveries there say they only run on a PC.
 */

/** A report file the console made. */
export interface SelfFile { data: Buffer; type: string; name: string }
/** Fetches a GET route of this console for a client; throws with the console's message when it answers an error. */
export type SelfFetch = (path: string, clientId: string) => Promise<SelfFile>;

let current: SelfFetch | undefined;

/** Sets (or clears) how jobs reach the console's own routes. */
export function setSelfFetch(f: SelfFetch | undefined): void {
  current = f;
}

/** How jobs reach the console's own routes, if this console has set it. */
export function selfFetch(): SelfFetch | undefined {
  return current;
}

/** A SelfFetch over HTTP to a console listening at `base` (for example http://127.0.0.1:4850). */
export function httpSelfFetch(base: string, f: typeof fetch = fetch): SelfFetch {
  return async (path, clientId) => {
    const res = await f(base + path, { headers: { "x-client": clientId } });
    const data = Buffer.from(await res.arrayBuffer());
    if (!res.ok) {
      let msg = `HTTP ${res.status}`;
      try { msg = (JSON.parse(data.toString("utf8")) as { error?: string }).error ?? msg; } catch { /* not JSON */ }
      throw new Error(msg);
    }
    const cd = res.headers.get("content-disposition") ?? "";
    const name = /filename\*=UTF-8''([^;]+)/i.exec(cd)?.[1] ?? /filename="?([^";]+)"?/i.exec(cd)?.[1] ?? "report";
    return { data, type: res.headers.get("content-type") ?? "application/octet-stream", name: decodeURIComponent(name) };
  };
}
