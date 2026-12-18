/**
 * Microsoft's AI at Work roadmap: since September 2026 the single roadmap for Dynamics 365, Power
 * Platform, Dataverse and Microsoft 365 (it replaced the Microsoft 365 roadmap, the release planner,
 * which retired on 15 November 2026, and the twice-yearly release waves). Items move through In
 * development, Rolling out and Launched, with a month and year for rollout (for example "December CY2026").
 *
 * The console reads it two ways, both public and read-only, with no client data sent:
 * - the roadmap's public JSON feed (the one the Microsoft 365 roadmap had), when you choose Fetch;
 * - the CSV the roadmap site exports, when you import a file.
 * Only business applications items are kept, as release plan items, so Release wave impact and the
 * Roadmap timeline match them to each environment as before. Old release planner downloads still import.
 */
import { parseReleasePlans, type ReleasePlanItem } from "../../../legacy/src/core/releaseplans.js";
import { parseCsv } from "../../../legacy/src/core/sheetexport.js";

/** The roadmap's public feed (JSON, every item). */
export const AI_AT_WORK_URL = "https://www.microsoft.com/releasecommunications/api/v1/m365";
/** Where people look at it. */
export const AI_AT_WORK_SITE = "https://www.microsoft.com/microsoft-365/roadmap";

/** Products the console covers (business applications), as the roadmap tags them. */
const BUSINESS = /dynamics 365|power apps|power automate|power pages|power platform|dataverse|copilot studio|business central|customer insights|power bi/i;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

const clean = (v: unknown) => String(v ?? "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();

/** A roadmap date ("December CY2026", "Q1 CY2027", "2027-01", "2026-12-01T00:00:00Z") as text the planner dates understand ("December 2026", "2027-01-01"). Pure. */
export function roadmapDate(v: unknown): string | undefined {
  const t = clean(v).replace(/\bCY\s*/i, "");
  if (!t || /^(tbd|n\/?a|-|none|null)$/i.test(t)) return undefined;
  const q = /^Q([1-4])\s+(\d{4})$/i.exec(t);
  if (q) return `${MONTHS[(Number(q[1]) - 1) * 3]} ${q[2]}`;
  const ym = /^(\d{4})-(\d{2})$/.exec(t);
  if (ym) return `${ym[1]}-${ym[2]}-01`;
  return t;
}

/** The business applications products among an item's tags, or undefined when it has none. */
function productOf(tags: string[]): string | undefined {
  return tags.map(clean).find((t) => BUSINESS.test(t));
}

/** What a roadmap status means for the planner's stages: launched and rolling out items are generally available at their date; in development ones are a preview. */
function stages(status: string, release?: string, preview?: string): Pick<ReleasePlanItem, "preview" | "ga"> {
  return { ...(preview ? { preview } : {}), ...(release ? (/development/i.test(status) && !preview ? { preview: release } : { ga: release }) : {}) };
}

/** Items from the roadmap's JSON feed (a list, or `{value}`), business applications only. Pure. */
export function fromRoadmapJson(json: unknown): ReleasePlanItem[] {
  const list = Array.isArray(json) ? json : ((json as { value?: unknown[] })?.value ?? []);
  const out: ReleasePlanItem[] = [];
  for (const r of list as Record<string, unknown>[]) {
    const tags = (r.tagsContainer ?? {}) as { products?: { tagName?: string }[]; releasePhase?: { tagName?: string }[] };
    const product = productOf((tags.products ?? []).map((p) => p.tagName ?? ""));
    const feature = clean(r.title);
    if (!product || !feature || r.id === undefined) continue;
    const status = clean(r.status);
    const release = roadmapDate(r.publicDisclosureAvailabilityDate ?? r.generalAvailabilityDate);
    const preview = roadmapDate(r.publicPreviewDate);
    out.push({
      id: `aiatwork-${clean(r.id)}`, product, feature, enabledFor: "",
      ...((tags.releasePhase ?? []).length ? { area: (tags.releasePhase ?? []).map((p) => clean(p.tagName)).join(", ") } : {}),
      ...stages(status, release, preview), ...(status ? { wave: status } : {}),
      ...(clean(r.description) ? { details: clean(r.description).slice(0, 600) } : {})
    });
  }
  return out;
}

/** Items from the roadmap site's CSV export (Feature ID, Description, Details, Status, Tags, Release, Preview…), business applications only. Pure. */
export function fromRoadmapCsv(text: string): ReleasePlanItem[] {
  const table = parseCsv(text);
  const head = table.findIndex((r) => r.some((c) => /^feature id$/i.test(c.trim())) && r.some((c) => /^tags$/i.test(c.trim())));
  if (head < 0) return [];
  const names = table[head]!.map((c) => c.trim().toLowerCase());
  const col = (row: string[], ...want: string[]) => { for (const w of want) { const i = names.indexOf(w); if (i >= 0 && row[i]?.trim()) return row[i]!.trim(); } return ""; };
  const out: ReleasePlanItem[] = [];
  for (const row of table.slice(head + 1)) {
    const product = productOf(col(row, "tags", "products").split(/[,;]/));
    const feature = clean(col(row, "description", "title", "feature"));
    const id = col(row, "feature id");
    if (!product || !feature || !id) continue;
    const status = col(row, "status");
    const details = clean(col(row, "details"));
    out.push({ id: `aiatwork-${id}`, product, feature, enabledFor: "", ...stages(status, roadmapDate(col(row, "release", "rollout start", "general availability")), roadmapDate(col(row, "preview", "public preview"))),
      ...(status ? { wave: status } : {}), ...(details ? { details: details.slice(0, 600) } : {}) });
  }
  return out;
}

/**
 * Reads a roadmap file: the AI at Work JSON feed or CSV export, or an old release planner download.
 * @throws Error when nothing in it is a business applications roadmap item or release plan.
 */
export function parseRoadmap(file: Buffer, name = ""): ReleasePlanItem[] {
  const text = file.toString("utf8").replace(/^\uFEFF/, "");
  if (/^\s*[[{]/.test(text)) {
    const json = JSON.parse(text) as unknown;
    const items = fromRoadmapJson(json);
    if (items.length) return items;
  } else if (!(file.subarray(0, 2).toString() === "PK" || /\.xlsx$/i.test(name))) {
    const items = fromRoadmapCsv(text);
    if (items.length) return items;
  }
  try { return parseReleasePlans(file, name); } catch {
    throw new Error("No roadmap items found in that file. Export the AI at Work roadmap as CSV (filtered to Dynamics 365 and Power Platform, or not filtered) and import it.");
  }
}

/**
 * Fetches the AI at Work roadmap's public feed and keeps the business applications items. GET only.
 * @throws Error when the feed can't be reached or has no business applications items.
 */
export async function fetchRoadmap(fetchImpl: typeof fetch = fetch): Promise<ReleasePlanItem[]> {
  let r: Response;
  try {
    r = await fetchImpl(AI_AT_WORK_URL, { method: "GET", headers: { Accept: "application/json" }, signal: AbortSignal.timeout(60_000) });
  } catch (e) {
    throw new Error(`Couldn't reach the AI at Work roadmap (${(e as Error).message}). Export it as CSV from the roadmap site and import the file instead.`);
  }
  if (!r.ok) throw new Error(`The AI at Work roadmap answered ${r.status}. Export it as CSV from the roadmap site and import the file instead.`);
  const items = fromRoadmapJson(JSON.parse(await r.text()) as unknown);
  if (!items.length) throw new Error("The AI at Work roadmap had no Dynamics 365 or Power Platform items. Export it as CSV from the roadmap site and import the file instead.");
  return items;
}
