/**
 * The client report pack: one zip for a client and month. It opens with an executive summary (a Word
 * document that is also the contents page), then holds every report the person may make that has
 * something to report on, and ends with the reports left out and why.
 *
 * The summary is made from the overview tiles, which are filled from what the console has already kept,
 * so it never reads a client's systems. Each report is made through its own route, with the same
 * permissions and choices as the Reports page; a report that would need a live check first is left out
 * and listed, never run. Making the pack changes nothing anywhere.
 */
import { releaseReportDocx, type ReportSection } from "../../legacy/src/core/releasereport.js";
import type { ReportDef } from "../kernel/manifest.js";
import type { TileAnswer } from "../kernel/tiles.js";
import { zipStore } from "../documents/zip.js";

/** Who the pack is for: your own team (every report) or the client (reports marked for clients). */
export type PackAudience = "internal" | "client";

/** What the person chose. */
export interface PackChoice {
  /** YYYY-MM. */
  month: string;
  audience: PackAudience;
  /** Dataverse environments for reports that ask for one; each such report is made once per environment. */
  environments: { id: string; name: string }[];
}

/** A file a report route made. */
export interface PackFile { data: Buffer; name: string }

/** One report the pack tried, and how it went. */
export interface PackEntry { report: string; environment?: string; file?: string; leftOut?: string }

/** The format the pack takes from a report: the most useful one it offers. */
const PREFERRED = ["docx", "xlsx", "pdf", "html", "csv"];

/** The format to take for a report, or undefined when it offers none the pack can hold. Pure. */
export function packFormat(formats: string[]): string | undefined {
  return PREFERRED.find((f) => formats.includes(f));
}

/** The reports the pack tries for an audience, the pack itself left out. Pure. */
export function packReports(reports: ReportDef[], audience: PackAudience): ReportDef[] {
  return reports.filter((r) => r.id !== PACK_REPORT.id && (audience === "internal" || r.audience !== "internal"));
}

/** The address a report is made at for one environment and month, or undefined when it has no route. Pure. */
export function reportPath(r: ReportDef, format: string, month: string, environmentId?: string): string | undefined {
  if (!r.route) return undefined;
  const q = new URLSearchParams({ format });
  if (r.ask?.environment && environmentId) q.set(r.ask.environment, environmentId);
  if (r.ask?.month) q.set(r.ask.month, month);
  if (r.ask?.period) q.set(r.ask.period, "month");
  return `${r.route}?${q}`;
}

/** Why a report is left out, in plain words, from the error its route gave. Pure. */
export function leftOutReason(e: unknown): string {
  const status = (e as { status?: number }).status;
  const msg = String((e as Error)?.message ?? e).split("\n")[0]!.slice(0, 200);
  if (status === 404 || status === 409) return `Nothing to report on yet: ${msg}`;
  if (status === 403) return `Not allowed: ${msg}`;
  return `Couldn't be made: ${msg}`;
}

const safe = (s: string) => s.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/\s+/g, " ").trim().slice(0, 80);
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** "December 2026" from "2026-12". Pure. */
export function monthName(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return `${MONTHS[(m ?? 1) - 1] ?? ""} ${y}`;
}

/** Up, down or flat, in words, from a tile's trend. Pure. */
function direction(t: TileAnswer): string {
  const pts = t.trend ?? [];
  // Only when the figure is a plain number: a trend in other units (milliseconds behind "3.0 s") would mislead.
  if (pts.length < 2 || typeof t.value !== "number") return "";
  const first = pts[0]!.v, last = pts[pts.length - 1]!.v;
  if (last === first) return "unchanged";
  return last > first ? `up from ${first}` : `down from ${first}`;
}

const TONE: Record<string, string> = { bad: "Needs action", warn: "Worth a look", good: "Good", neutral: "" };

/** The executive summary's sections, from the overview tiles and the pack's contents. Pure. */
export function summarySections(tiles: TileAnswer[], entries: PackEntry[], audience: PackAudience): ReportSection[] {
  const read = tiles.filter((t) => !t.empty && !t.error && t.value !== undefined);
  const attention = read.filter((t) => t.tone === "bad" || t.tone === "warn").sort((a, b) => Number(b.tone === "bad") - Number(a.tone === "bad"));
  const health = read.find((t) => /health score/i.test(t.name));
  const made = entries.filter((e) => e.file);
  const left = entries.filter((e) => e.leftOut);
  const opening = [
    health ? `Health score ${health.value}${direction(health) ? `, ${direction(health)}` : ""}. ${health.sub ?? ""}` : "There's no health score yet: run a health check to add one.",
    attention.length ? `${attention.length} area${attention.length === 1 ? " needs" : "s need"} attention: ${attention.map((t) => t.name).join(", ")}.` : "Nothing in the areas below needs attention.",
    `This pack holds ${made.length} report${made.length === 1 ? "" : "s"}${left.length ? `; ${left.length} ${left.length === 1 ? "was" : "were"} left out, listed at the end` : ""}.`
  ];
  const sections: ReportSection[] = [
    { heading: "Summary", text: opening },
    { heading: "At a glance", text: [], table: { header: ["Area", "Figure", "What it shows", "Status"], rows: read.map((t) => [t.name, String(t.value), t.sub ?? "", TONE[t.tone ?? "neutral"] ?? ""]) } }
  ];
  for (const t of attention) {
    const parts = (t.parts ?? []).filter((p) => p.v > 0).sort((a, b) => b.v - a.v).slice(0, 6);
    sections.push({ heading: t.name, text: [t.sub ?? "", ...(direction(t) ? [`Trend: ${direction(t)}.`] : [])], ...(parts.length ? { table: { header: [t.partsLabel ?? "Where", "Figure"], rows: parts.map((p) => [p.group ? `${p.name} (${p.group})` : p.name, String(p.v)]) } } : {}) });
  }
  const notRead = tiles.filter((t) => t.empty || t.error);
  if (notRead.length && audience === "internal") sections.push({ heading: "Not in this summary", text: notRead.map((t) => `${t.name}: ${t.error ?? "nothing kept yet"}.`) });
  sections.push({ heading: "Contents", text: made.length ? [] : ["No reports had anything to report on."], ...(made.length ? { table: { header: ["File", "Report", "Environment"], rows: made.map((e) => [e.file!, e.report, e.environment ?? "All"]) } } : {}) });
  if (left.length) sections.push({ heading: "Left out, and why", text: [], table: { header: ["Report", "Environment", "Why"], rows: left.map((e) => [e.report, e.environment ?? "All", e.leftOut!]) } });
  return sections;
}

/**
 * Makes the pack. `make` fetches a report route (with the person's permissions) and throws with a
 * status when it can't; `tiles` are the overview tiles for the client.
 */
export async function buildPack(o: {
  reports: ReportDef[];
  choice: PackChoice;
  clientName: string;
  preparedBy: string;
  tiles: TileAnswer[];
  make: (path: string) => Promise<PackFile>;
  today: string;
}): Promise<{ zip: Buffer; entries: PackEntry[] }> {
  const entries: PackEntry[] = [];
  const files: [string, Buffer][] = [];
  let n = 1;
  for (const r of packReports(o.reports, o.choice.audience)) {
    const format = packFormat(r.formats);
    if (!r.route) { entries.push({ report: r.name, leftOut: "Made on its page, with choices made there." }); continue; }
    if (!format) { entries.push({ report: r.name, leftOut: `No format a pack can hold (${r.formats.join(", ")}).` }); continue; }
    if (r.ask?.environment && !o.choice.environments.length) { entries.push({ report: r.name, leftOut: "Needs an environment: none were chosen." }); continue; }
    const targets: ({ id: string; name: string } | undefined)[] = r.ask?.environment ? o.choice.environments : [undefined];
    for (const env of targets) {
      try {
        const f = await o.make(reportPath(r, format, o.choice.month, env?.id)!);
        const name = `${String(++n).padStart(2, "0")} ${safe(r.name)}${env ? ` - ${safe(env.name)}` : ""}.${f.name.split(".").pop() ?? format}`;
        files.push([name, f.data]);
        entries.push({ report: r.name, ...(env ? { environment: env.name } : {}), file: name });
      } catch (e) {
        entries.push({ report: r.name, ...(env ? { environment: env.name } : {}), leftOut: leftOutReason(e) });
      }
    }
  }
  const summary = releaseReportDocx({
    title: "Executive summary",
    subtitle: `${monthName(o.choice.month)}${o.choice.audience === "internal" ? " · for our team" : ""}`,
    preparedFor: o.clientName, preparedBy: o.preparedBy, date: o.today,
    sections: summarySections(o.tiles, entries, o.choice.audience)
  });
  const left = entries.filter((e) => e.leftOut).map((e) => `${e.report}${e.environment ? ` (${e.environment})` : ""}: ${e.leftOut}`);
  const zip = zipStore([
    ["01 Executive summary and contents.docx", summary],
    ...files,
    [`${String(n + 1).padStart(2, "0")} Left out and why.txt`, left.length ? left.join("\r\n") + "\r\n" : "Nothing was left out.\r\n"]
  ]);
  return { zip, entries };
}

/** The pack, as the Reports page and Report delivery list it. */
export const PACK_REPORT: ReportDef = {
  id: "platform.pack",
  name: "Client report pack",
  audience: "both",
  formats: ["zip"],
  feature: "reports",
  description: "One zip for the month: an executive summary and contents page, every report that has something to report on, and the ones left out and why.",
  page: "#/reports",
  route: "/api/reports/pack",
  ask: { month: "month" }
};
