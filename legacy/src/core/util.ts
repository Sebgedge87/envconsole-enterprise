/** Runs `fn` over `items` with at most `limit` in flight; keeps input order. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!, i);
    }
  });
  await Promise.all(workers);
  return out;
}

/** A chosen date range: "<start>..<end>", each an ISO date or date-time; the end is exclusive. */
const RANGE = /^(\d{4}-\d{2}-\d{2}(?:T[\d:.]+Z)?)\.\.(\d{4}-\d{2}-\d{2}(?:T[\d:.]+Z)?)$/;

/**
 * Parses "24h", "7d", "30m" into a start date (defaults to 24 hours ago), or the start of a chosen range
 * ("2026-11-01T00:00:00Z..2026-12-01T00:00:00Z", as the pages' Custom… period sends it).
 */
export function sinceDate(spec: string | undefined, now = Date.now()): Date {
  const text = (spec ?? "24h").trim();
  const r = rangeOf(text);
  if (r) return r.since;
  const m = /^(\d{1,4})\s*([mhd])$/i.exec(text);
  if (!m) throw new Error(`Time range must look like 30m, 24h or 7d, or start..end dates (got "${spec}")`);
  const n = Number(m[1]);
  const unit = m[2]!.toLowerCase() === "m" ? 60_000 : m[2]!.toLowerCase() === "h" ? 3_600_000 : 86_400_000;
  return new Date(now - n * unit);
}

/** The end of a chosen range (exclusive), or undefined for "24h", "7d"… (which run up to now). */
export function untilDate(spec: string | undefined): Date | undefined {
  return rangeOf((spec ?? "").trim())?.until;
}

/** A "start..end" range, checked: real dates, start before end, at most two years. */
function rangeOf(text: string): { since: Date; until: Date } | undefined {
  const m = RANGE.exec(text);
  if (!m) return undefined;
  const since = new Date(m[1]!), until = new Date(m[2]!);
  if (Number.isNaN(since.getTime()) || Number.isNaN(until.getTime())) throw new Error(`Not a date range: "${text}"`);
  if (until <= since) throw new Error("The range's end must be after its start");
  if (until.getTime() - since.getTime() > 731 * 86_400_000) throw new Error("A date range can be at most two years");
  return { since, until };
}

/** Formatted value annotation helper for Dataverse rows. */
export function fv(row: Record<string, unknown>, field: string): string | undefined {
  const v = row[`${field}@OData.Community.Display.V1.FormattedValue`];
  return typeof v === "string" ? v : undefined;
}

/** A metadata label's text in the user's language. */
export function label(l: unknown): string {
  const x = l as { UserLocalizedLabel?: { Label?: string } | null; LocalizedLabels?: { Label?: string }[] } | null | undefined;
  return x?.UserLocalizedLabel?.Label ?? x?.LocalizedLabels?.[0]?.Label ?? "";
}

/**
 * The text without the given character at its end (or, with `both`, at either end), as many times as it
 * appears there. A loop rather than a regular expression such as /\/+$/, which is slow on long runs. Pure.
 * Called by: everything that tidies an environment address (trailing "/") or a generated name ("-").
 */
export function trimChar(text: string, ch: string, both = false): string {
  let end = text.length;
  while (end > 0 && text[end - 1] === ch) end--;
  let start = 0;
  if (both) while (start < end && text[start] === ch) start++;
  return text.slice(start, end);
}

/**
 * Runs a step that blocks the server while it runs (reading, writing or encrypting a big file) and says so in
 * the console window when it takes over half a second, naming the step, so a frozen dashboard can be traced.
 * Returns what the step returns.
 */
export function slowStep<T>(label: string, fn: () => T, warnMs = 500): T {
  const start = Date.now();
  try {
    return fn();
  } finally {
    const took = Date.now() - start;
    if (took > warnMs) process.stderr.write(`[pcx] slow: ${label} took ${(took / 1000).toFixed(1)}s\n`);
  }
}

/** A CSV cell, quoted, with a leading = + - @ made harmless (Excel would run it as a formula). */
export function csvCell(v: string): string {
  const safe = /^[=+\-@]/.test(v) ? `'${v}` : v;
  return `"${safe.replace(/"/g, '""')}"`;
}
