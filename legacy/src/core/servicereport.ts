import type { AuditPair } from "./monthlymessage.js";
import type { ImprovementsReport } from "./improvements.js";
import { AREAS } from "./health.js";
import type { BcMonthlyAudit } from "./bcmonthly.js";
import { releaseReportDocx, type ReleaseReport, type ReportSection } from "./releasereport.js";
import { money, valueDelivered } from "./valuereport.js";

/**
 * The monthly service report for one client: one document that brings together each environment's health,
 * what changed, what got better, how much it was used and what Microsoft turns on next. It's built from what
 * the console already keeps (the month's audits and the improvement figures), so making it reads nothing
 * from the client's systems. The same sections make the Word file and the print-to-PDF window.
 */

/** What the service report is made from. */
export interface ServiceReportInput {
  /** The month the report covers (YYYY-MM). */
  month: string;
  /** Each environment's audit for the month, with the month before's where there is one. */
  pairs: AuditPair[];
  /** Improvements over the month (from improvementsReport with from and to both the month). */
  improvements?: ImprovementsReport;
  /** The month's Business Central audits (for the client's chosen Business Central environments). */
  bc?: BcMonthlyAudit[];
  /** The environments asked for, by name, so ones with no audit can be named. */
  wanted?: string[];
  client?: string;
  preparedBy?: string;
  /** Today, YYYY-MM-DD (the report's date). */
  today: string;
}

const n = (v: number) => v.toLocaleString("en-GB");
const plural = (v: number, one: string, many = `${one}s`) => `${n(v)} ${v === 1 ? one : many}`;
const monthName = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
const longDay = (d: string) => new Date(`${d.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const secs = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${n(ms)} ms`);
const signed = (v: number) => (v > 0 ? `+${v}` : String(v));

/** The report's sections for the month. Pure. */
export function serviceReport(r: ServiceReportInput): ReleaseReport {
  const when = monthName(r.month);
  const client = r.client?.trim() || (r.pairs.length === 1 ? r.pairs[0]!.audit.env.name : "your organisation");
  const sections: ReportSection[] = [];
  const audited = new Set(r.pairs.map((p) => p.audit.env.name));
  const missing = (r.wanted ?? []).filter((w) => !audited.has(w));

  // 1. Summary: one line per environment.
  const summary: string[] = [];
  const bc = r.bc ?? [];
  if (!r.pairs.length && !bc.length) summary.push(`No environment was audited for ${when}, so there are no figures for this month. The monthly audit runs on the 1st of each month, or from the Reports page.`);
  else summary.push(`This report covers ${plural(r.pairs.length + bc.length, "environment")} for ${when}: how healthy each one is, what changed, what got better, how much it was used, and what Microsoft is changing next.`);
  const change = (diff: number | null) => (diff === null ? "" : diff === 0 ? " (no change)" : ` (${signed(diff)})`);
  const rows: string[][] = r.pairs.map(({ audit: a }) => {
    const h = a.health;
    const diff = h && h.score !== null && h.previousScore !== undefined && h.previousScore !== null ? h.score - h.previousScore : null;
    return [a.env.name, h?.score !== null && h?.score !== undefined ? `${h.score}${change(diff)}` : "Not scored", h ? `${n(h.red)} / ${n(h.amber)}` : "Not checked",
      n(a.changes.counts.total), a.signIns?.accessLogged ? n(a.signIns.activeUsers) : "Not logged", a.pageLoad ? secs(a.pageLoad.avgMs) : "Not measured"];
  });
  for (const b of bc) {
    const diff = b.score !== null && b.previousScore !== undefined && b.previousScore !== null ? b.score - b.previousScore : null;
    rows.push([`Business Central ${b.env.name}`, b.score !== null ? `${b.score}${change(diff)}` : "Not scored", `${n(b.red)} / ${n(b.amber)}`, "Not tracked", n(b.users), b.pageLoad ? secs(b.pageLoad.avgMs) : "Not measured"]);
  }
  if (missing.length) summary.push(`Not audited this month: ${missing.join(", ")}.`);
  sections.push({ heading: "Summary", text: summary, ...(rows.length ? { table: { header: ["Environment", "Health score", "Red / amber", "Changes", "People", "Page load"], rows } } : {}) });

  // 2. Health.
  const health = r.pairs.filter((p) => p.audit.health);
  const healthText = (list: string[]) => [...list,
    ...r.pairs.filter((p) => p.audit.powerPages).map(({ audit: a }) => `${a.env.name} website${a.powerPages!.sites === 1 ? "" : "s"} (Power Pages): ${plural(a.powerPages!.sites, "site")} checked, ${plural(a.powerPages!.red, "item needs", "items need")} attention and ${plural(a.powerPages!.amber, "is", "are")} worth a look; ${plural(a.powerPages!.changes, "change")} in the month.`),
    ...bc.map((b) => `Business Central ${b.env.name}: ${b.score !== null ? `${b.score} out of 100${b.label ? ` (${b.label.toLowerCase()})` : ""}` : "not scored"}. ${plural(b.red, "item needs", "items need")} attention and ${plural(b.amber, "is", "are")} worth a look; ${plural(b.superUsers, "user has", "users have")} SUPER and ${plural(b.failedJobs, "job queue entry is", "job queue entries are")} in error.`)];
  sections.push(health.length || bc.length || r.pairs.some((p) => p.audit.powerPages)
    ? { heading: "Health", text: healthText(health.map(({ audit: a }) => {
        const h = a.health!;
        const diff = h.score !== null && h.previousScore !== undefined && h.previousScore !== null ? h.score - h.previousScore : null;
        return `${a.env.name}: ${h.score !== null ? `${h.score} out of 100${h.label ? ` (${h.label.toLowerCase()})` : ""}` : "not scored"}${diff === null ? "" : diff > 0 ? `, up ${diff} on the last check` : diff < 0 ? `, down ${-diff} on the last check` : ", the same as the last check"}. ${plural(h.red, "item needs", "items need")} attention and ${plural(h.amber, "is", "are")} worth a look; ${n(h.better)} better and ${n(h.worse)} worse since the last check.`;
      })) }
    : { heading: "Health", text: ["The health check wasn't run for this month."] });

  // 3. What changed.
  const changed = r.pairs.filter((p) => p.audit.changes.days);
  sections.push(changed.length
    ? { heading: "What changed", text: ["Every change to each system is recorded each day: solutions, settings, processes, tables and security."],
      table: { header: ["Environment", "Added", "Changed", "Removed", "Days with changes", "Most changed"], rows: changed.map(({ audit: a }) => [a.env.name, n(a.changes.counts.added), n(a.changes.counts.changed), n(a.changes.counts.removed),
        `${n(a.changes.daysWithChanges)} of ${n(a.changes.days)}`, a.changes.bySolution.slice(0, 3).map((s) => `${s.name} (${n(s.changes)})`).join(", ") || "None"]) } }
    : { heading: "What changed", text: ["Changes weren't recorded this month (the daily record wasn't running)."] });

  // 4. What got better.
  const imp = r.improvements;
  const better: string[] = [];
  const betterRows: string[][] = [];
  for (const e of imp?.envs ?? []) {
    if (e.health?.fixed.length) for (const f of e.health.fixed) betterRows.push([e.env, AREAS.find((a) => a.id === f.area)?.name ?? f.area, f.title, f.from === "red" ? "Red to green" : "Amber to green"]);
    if (e.pageLoad) {
      const pct = Math.round(((e.pageLoad.from.avgMs - e.pageLoad.to.avgMs) / e.pageLoad.from.avgMs) * 100);
      if (pct >= 3) better.push(`${e.env}: pages open ${pct}% faster than at the start of the month (${secs(e.pageLoad.from.avgMs)} to ${secs(e.pageLoad.to.avgMs)}).`);
    }
    const proc = e.process.at(-1);
    if (proc?.flowRate !== null && proc?.flowRate !== undefined) better.push(`${e.env}: ${proc.flowRate}% of flow runs succeeded (${plural(proc.flowRuns, "run")}).`);
  }
  for (const b of bc) for (const t of b.fixed) betterRows.push([`Business Central ${b.env.name}`, "Business Central", t, "Now passing"]);
  if (betterRows.length) better.unshift(`${plural(betterRows.length, "check")} went from red or amber to green.`);
  if (imp?.licences?.freed) better.push(`${plural(imp.licences.freed, "licence")} freed${imp.licences.savingPerMonth ? `, about ${n(imp.licences.savingPerMonth)} a month` : ""}.`);
  if (imp?.hoursPerMonth) better.push(`About ${n(imp.hoursPerMonth)} hours a month saved by the fixes (an estimate, from the time each kind of fix usually saves).`);
  // Value delivered: the licence and time savings in money, when the costs are set.
  const value = imp ? valueDelivered(imp) : undefined;
  if (value?.perYear) better.push(`Value delivered: about ${money(value.perYear, value.currency)} a year (${value.money.map((m) => `${m.what.toLowerCase()} ${money(m.perYear, value.currency)}`).join(", ")}). The Value delivered report shows how this was worked out.`);
  sections.push(better.length || betterRows.length
    ? { heading: "What got better", text: better, ...(betterRows.length ? { table: { header: ["Environment", "Area", "Check", "Was"], rows: betterRows.slice(0, 40) } } : {}) }
    : { heading: "What got better", text: ["Nothing measurable changed for the better this month: no checks were fixed and page load and flow runs held steady."] });

  // 5. Usage.
  const used = r.pairs.filter((p) => p.audit.signIns || p.audit.pageLoad || p.audit.storage);
  sections.push(used.length
    ? { heading: "Usage", text: ["How many people used each system, how quickly pages opened and how much storage it uses."],
      table: { header: ["Environment", "People", "Sign-ins", "Page load (average)", "95% within", "Storage (database, file, log)"], rows: used.map(({ audit: a, previous: p }) => [a.env.name,
        a.signIns?.accessLogged ? `${n(a.signIns.activeUsers)}${p?.signIns?.accessLogged ? ` (was ${n(p.signIns.activeUsers)})` : ""}` : "Not logged",
        a.signIns?.accessLogged ? n(a.signIns.signIns) : "",
        a.pageLoad ? `${secs(a.pageLoad.avgMs)}${p?.pageLoad ? ` (was ${secs(p.pageLoad.avgMs)})` : ""}` : "Not measured", a.pageLoad ? secs(a.pageLoad.p95Ms) : "",
        a.storage ? `${n(a.storage.databaseMb)} MB, ${n(a.storage.fileMb)} MB, ${n(a.storage.logMb)} MB` : ""]) } }
    : { heading: "Usage", text: ["Sign-ins and page load weren't measured this month."] });

  // 6. What's coming.
  const coming = r.pairs.filter((p) => p.audit.releases);
  const comingRows = coming.flatMap(({ audit: a }) => a.releases!.top.slice(0, 8).map((t) => [a.env.name, t.date ? longDay(t.date) : "No date yet", t.product, t.feature, t.automatic ? "By itself" : "When turned on"]));
  const bcUpdates = bc.filter((b) => b.update).map((b) => `Business Central ${b.env.name} is updated to ${b.update!.targetVersion}${b.update!.date ? ` on ${longDay(b.update!.date)}` : ""}.`);
  sections.push(coming.length
    ? { heading: "What's coming", text: [...coming.map(({ audit: a }) => `${a.env.name}: ${plural(a.releases!.coming, "change")} from Microsoft in the next 90 days, ${n(a.releases!.automatic)} turning on by ${a.releases!.automatic === 1 ? "itself" : "themselves"} and ${n(a.releases!.touchYours)} touching your own setup.`), ...bcUpdates],
      ...(comingRows.length ? { table: { header: ["Environment", "Date", "Product", "Feature", "Turns on"], rows: comingRows } } : {}) }
    : { heading: "What's coming", text: ["Microsoft's release plans haven't been imported, so what's coming isn't listed. The release wave report covers it once they are.", ...bcUpdates] });

  // 7. Recommendations, written by the consultant.
  sections.push({ heading: "What we recommend", text: [], fill: "What we recommend for the coming month, and when we'll do it" });

  // 8. How this was worked out.
  const incomplete = [...r.pairs.flatMap(({ audit: a }) => a.errors.map((e) => `${a.env.name}: ${e}`)), ...bc.flatMap((b) => b.errors.map((e) => `Business Central ${b.env.name}: ${e}`))];
  sections.push({ heading: "How this was worked out", text: [
    `From the monthly audit of each environment for ${when}: the full read-only health check, the daily record of changes, sign-ins from the audit log, storage, and page loads from Application Insights where it's connected.`,
    "What got better compares the last health check before the month with the last one in it. Time saved is an estimate.",
    "Nothing in your systems was changed to make this report.",
    ...(incomplete.length ? [`Not complete: ${incomplete.slice(0, 10).join(" ")}`] : [])
  ] });

  return { title: "Service report", subtitle: `${client}, ${when}`, preparedFor: client, preparedBy: r.preparedBy || "FormusPro", date: longDay(r.today), sections };
}

/** The service report as a Word document, to edit and send. */
export function serviceReportDocx(rep: ReleaseReport): Buffer {
  return releaseReportDocx(rep);
}
