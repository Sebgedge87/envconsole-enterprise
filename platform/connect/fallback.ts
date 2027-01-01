/**
 * One read from the Power Platform API, with the older admin API as the fallback: for moving a read to
 * `api.powerplatform.com` once Microsoft offers the same data there, without breaking clients where it
 * isn't there yet. GET only, like every reader.
 *
 * The fallback is used only when the new read isn't there or doesn't answer in the expected shape.
 * A refusal for want of a role (401, 403), throttling, a timeout or an outage is passed on as it is,
 * so a missing permission or a real problem is never hidden behind the old call.
 */
import { ConnectorError, type Reader } from "./contract.js";
import { callKey } from "./meter.js";

/** One way to read the same thing: a reader, the path under its base, and how to turn the answer into the result (undefined when it isn't the expected shape). */
export interface ReadWay<T> {
  reader: Reader;
  path: string;
  map: (raw: unknown) => T | undefined;
}

/** Statuses that mean "this read isn't offered here", so the fallback is tried. */
const NOT_HERE = new Set([404, 405, 410, 501]);

/** Whether an error from the primary read means it isn't offered there (so the fallback may answer). Pure. */
export function notOfferedHere(e: unknown): boolean {
  return e instanceof ConnectorError && e.status !== undefined && NOT_HERE.has(e.status);
}

/**
 * Reads from `primary`, or from `fallback` when the primary isn't offered or answers in another shape.
 * `noted` is told the primary's call key when the fallback answered (the hub's `noteFallback`), so the
 * API call meter shows which reads still need the old API.
 */
export async function readEither<T>(primary: ReadWay<T>, fallback: ReadWay<T>, opts: { noted?: (key: string) => void } = {}): Promise<{ value: T; from: "primary" | "fallback" }> {
  try {
    const value = primary.map(await primary.reader.get<unknown>(primary.path));
    if (value !== undefined) return { value, from: "primary" };
  } catch (e) {
    if (!notOfferedHere(e)) throw e;
  }
  const value = fallback.map(await fallback.reader.get<unknown>(fallback.path));
  if (value === undefined) throw new ConnectorError("unavailable", "Neither the Power Platform API nor the older admin API answered in the expected shape.", fallback.reader.connector);
  opts.noted?.(callKey("GET", primary.reader.base + primary.path));
  return { value, from: "fallback" };
}
