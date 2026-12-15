import { AREAS } from "./health.js";
import { DEFAULT_IMPROVEMENT_SETTINGS, type ImprovementsReport } from "./improvements.js";
import { releaseReportDocx, type ReleaseReport, type ReportSection } from "./releasereport.js";
import { buildXlsx, type XCell, type XSheet } from "./xlsx.js";

/**
 * "Value delivered": what the service saved or improved for a client over a span of months, in money,
 * time, risk and performance, for sales and account managers to show the return. Worked out only from
 * the improvement figures the console keeps (improvementsReport), so it reads nothing from a client's
 * systems. Money and time are estimates from Settings (licence cost, hourly rate, minutes per fix) and
 * every figure says how it was worked out. A cost left at 0 leaves that line out instead of showing 0.
 */

/** One money line: what, how much a month and a year, and how it was worked out. */
export interface MoneyLine { what: string; perMonth: number; perYear: number; how: string; estimate: boolean }

/** The value delivered over a span. */
export interface ValueReport {
  from: string;
  to: string;
  client: string;
  currency: string;
  /** One plain sentence with the main figures. */
  headline: string;
  money: MoneyLine[];
  /** Total of the money lines, a year. */
  perYear: number;
  time: { hoursPerMonth: number; byArea: { area: string; checks: number; minutesPerWeek: number }[] };
  risk: { fixed: number; fromRed: number; worse: number; byEnv: { env: string; from: string; to: string; fixed: number }[]; expiringWatched?: number };
  performance: { env: string; fromMs: number; toMs: number; changePct: number }[];
  process: { env: string; fromRate: number; toRate: number }[];
  bc: { env: string; from: number | null; to: number | null; fixed: number }[];
  licences?: { from: number; to: number; freed: number };
  /** Licence saving by month, adding up over the span (for the chart). */
  cumulative: { month: string; saving: number }[];
  /** True when nothing in the span shows a change. */
  empty: boolean;
  /** The inputs behind the estimates. */
  inputs: { licenceCost: number; hourlyRate: number; minutesPerFix: Record<string, number> };
}

const round = (v: number) => Math.round(v * 100) / 100;
const SYMBOL: Record<string, string> = { GBP: "£", USD: "$", EUR: "€" };
/** An amount with its currency: £1,200. */
export function money(v: number, currency: string): string {
  const sym = SYMBOL[currency];
  const num = Math.round(v).toLocaleString("en-GB");
  return sym ? `${sym}${num}` : `${currency} ${num}`;
}
const monthName = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
/** "June to November 2026", "December 2025 to May 2026" or "November 2026". */
export function spanName(from: string, to: string): string {
  if (from === to) return monthName(from);
  const a = monthName(from), b = monthName(to);
  return from.slice(0, 4) === to.slice(0, 4) ? `${a.replace(/ \d{4}$/, "")} to ${b}` : `${a} to ${b}`;
}
const plural = (v: number, one: string, many = `${one}s`) => `${v.toLocaleString("en-GB")} ${v === 1 ? one : many}`;
const areaName = (id: string) => AREAS.find((a) => a.id === id)?.name ?? id;

/**
 * The value delivered, from an improvements report over the span. Pure.
 *
 * Called by: GET /api/value (server/routes/value.ts) and `pcx report value`.
 */
export function valueDelivered(imp: ImprovementsReport, opts: { client?: string; expiringWatched?: number } = {}): ValueReport {
  // Settings missing a value (older saved settings) fall back to the defaults.
  const s = { ...DEFAULT_IMPROVEMENT_SETTINGS, ...imp.settings, minutesPerFix: { ...DEFAULT_IMPROVEMENT_SETTINGS.minutesPerFix, ...imp.settings?.minutesPerFix } };
  const cur = s.currency;
  const moneyLines: MoneyLine[] = [];
  const lic = imp.licences;
  if (lic && lic.freed > 0 && s.licenceCost > 0) {
    const perMonth = round(lic.freed * s.licenceCost);
    moneyLines.push({ what: "Licences freed", perMonth, perYear: round(perMonth * 12), how: `${plural(lic.freed, "licence")} freed × ${money(s.licenceCost, cur)} a month each.`, estimate: false });
  }
  if (imp.hoursPerMonth > 0 && s.hourlyRate > 0) {
    const perMonth = round(imp.hoursPerMonth * s.hourlyRate);
    moneyLines.push({ what: "Time saved", perMonth, perYear: round(perMonth * 12), how: `about ${imp.hoursPerMonth} hours a month × ${money(s.hourlyRate, cur)} an hour (an estimate from the minutes saved per check fixed).`, estimate: true });
  }
  const perYear = round(moneyLines.reduce((n, m) => n + m.perYear, 0));

  const areaCount = new Map<string, { checks: number; minutes: number }>();
  let fixed = 0, fromRed = 0, worse = 0;
  const byEnv: ValueReport["risk"]["byEnv"] = [];
  for (const e of imp.envs) {
    if (!e.health) continue;
    fixed += e.health.fixed.length;
    fromRed += e.health.fixed.filter((f) => f.from === "red").length;
    worse += e.health.worse;
    for (const f of e.health.fixed) {
      const a = areaCount.get(f.area) ?? { checks: 0, minutes: 0 };
      a.checks++;
      a.minutes += s.minutesPerFix[f.area] ?? 0;
      areaCount.set(f.area, a);
    }
    const fmt = (x: { score: number | null; red: number; amber: number }) => `${x.score ?? "—"} (${x.red} red, ${x.amber} amber)`;
    byEnv.push({ env: e.env, from: fmt(e.health.from), to: fmt(e.health.to), fixed: e.health.fixed.length });
  }
  const performance = imp.envs.filter((e) => e.pageLoad && e.pageLoad.from.avgMs > 0).map((e) => ({
    env: e.env, fromMs: e.pageLoad!.from.avgMs, toMs: e.pageLoad!.to.avgMs, changePct: Math.round(((e.pageLoad!.to.avgMs - e.pageLoad!.from.avgMs) / e.pageLoad!.from.avgMs) * 100)
  }));
  const process = imp.envs.flatMap((e) => {
    const rated = e.process.filter((m) => m.flowRate !== null);
    return rated.length >= 2 ? [{ env: e.env, fromRate: rated[0]!.flowRate!, toRate: rated.at(-1)!.flowRate! }] : [];
  });
  const bc = (imp.bc ?? []).map((b) => ({ env: b.env, from: b.from?.score ?? null, to: b.to?.score ?? null, fixed: b.fixed.length }));

  let running = 0;
  const cumulative = (lic?.byMonth ?? []).map((m) => {
    running += Math.max(0, lic!.byMonth[0]!.holders - m.holders) * s.licenceCost;
    return { month: m.month, saving: round(running) };
  });

  const parts: string[] = [];
  if (perYear > 0) parts.push(`${money(perYear, cur)} a year`);
  if (lic && lic.freed > 0) parts.push(plural(lic.freed, "licence") + " freed");
  if (imp.hoursPerMonth > 0) parts.push(`about ${imp.hoursPerMonth} hours a month saved`);
  if (fixed > 0) parts.push(`${plural(fixed, "issue")} fixed${fromRed ? ` (${fromRed} of them red)` : ""}`);
  const faster = performance.filter((p) => p.changePct < 0);
  if (faster.length) parts.push(`pages up to ${Math.abs(Math.min(...faster.map((p) => p.changePct)))}% faster`);
  const empty = !parts.length && !bc.some((b) => b.fixed > 0);
  const span = spanName(imp.from, imp.to);
  const headline = empty
    ? `No improvements were recorded for ${span}. Figures come from the monthly audits, health checks and licence snapshots the console keeps; run them for a few months to see a change.`
    : `In ${span}: ${parts.join(", ")}.`;

  return {
    from: imp.from, to: imp.to, client: opts.client?.trim() || "your organisation", currency: cur, headline, money: moneyLines, perYear,
    time: { hoursPerMonth: imp.hoursPerMonth, byArea: [...areaCount].map(([area, v]) => ({ area: areaName(area), checks: v.checks, minutesPerWeek: v.minutes })).sort((a, b) => b.minutesPerWeek - a.minutesPerWeek) },
    risk: { fixed, fromRed, worse, byEnv, ...(opts.expiringWatched !== undefined ? { expiringWatched: opts.expiringWatched } : {}) },
    performance, process, bc,
    ...(lic ? { licences: { from: lic.from.holders, to: lic.to.holders, freed: lic.freed } } : {}),
    cumulative, empty,
    inputs: { licenceCost: s.licenceCost, hourlyRate: s.hourlyRate, minutesPerFix: { ...s.minutesPerFix } as Record<string, number> }
  };
}

const secs = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${ms} ms`);

/** The report as sections, for Word and the print window. Pure. */
export function valueSections(v: ValueReport, meta: { preparedBy?: string; today: string }): ReleaseReport {
  const cur = v.currency;
  const sections: ReportSection[] = [{ heading: "Summary", text: [v.headline] }];
  if (v.money.length) {
    sections.push({
      heading: "Money",
      text: [`About ${money(v.perYear, cur)} a year. Each line says how it was worked out.`],
      table: { header: ["What", "A month", "A year", "How it was worked out"], rows: v.money.map((m) => [m.what + (m.estimate ? " (estimate)" : ""), money(m.perMonth, cur), money(m.perYear, cur), m.how]) }
    });
  } else if (!v.empty) {
    sections.push({ heading: "Money", text: ["No money figure is shown: set the licence cost and the hourly rate in the console's Improvements settings to put the savings below in money."] });
  }
  if (v.time.hoursPerMonth > 0) {
    sections.push({
      heading: "Time saved",
      text: [`About ${v.time.hoursPerMonth} hours a month. This is an estimate: each check fixed saves the minutes a week set for its area.`],
      table: { header: ["Area", "Checks fixed", "Minutes a week saved"], rows: v.time.byArea.map((a) => [a.area, String(a.checks), String(a.minutesPerWeek)]) }
    });
  }
  if (v.risk.fixed || v.risk.byEnv.length || v.risk.expiringWatched) {
    const text = [`${plural(v.risk.fixed, "issue")} found by the health check ${v.risk.fixed === 1 ? "was" : "were"} fixed${v.risk.fromRed ? `, ${v.risk.fromRed} of them rated red` : ""}.`];
    if (v.risk.worse) text.push(`${plural(v.risk.worse, "check")} got worse over the same period, and ${v.risk.worse === 1 ? "is" : "are"} in the health check report.`);
    if (v.risk.expiringWatched) text.push(`${plural(v.risk.expiringWatched, "secret, certificate or connection", "secrets, certificates and connections")} ${v.risk.expiringWatched === 1 ? "is" : "are"} watched so ${v.risk.expiringWatched === 1 ? "it's" : "they're"} renewed before ${v.risk.expiringWatched === 1 ? "it expires" : "they expire"}.`);
    sections.push({ heading: "Risk reduced", text, ...(v.risk.byEnv.length ? { table: { header: ["Environment", "Health at the start", "Health at the end", "Checks fixed"], rows: v.risk.byEnv.map((e) => [e.env, e.from, e.to, String(e.fixed)]) } } : {}) });
  }
  if (v.performance.length || v.process.length) {
    const rows = [...v.performance.map((p) => [p.env, "Average page load", secs(p.fromMs), secs(p.toMs), `${p.changePct > 0 ? "+" : ""}${p.changePct}%`]),
      ...v.process.map((p) => [p.env, "Flow runs that succeeded", `${Math.round(p.fromRate * 100)}%`, `${Math.round(p.toRate * 100)}%`, `${p.toRate >= p.fromRate ? "+" : ""}${Math.round((p.toRate - p.fromRate) * 100)} points`])];
    sections.push({ heading: "Performance", text: ["Page load comes from the client's Application Insights; flow runs from the daily run counts."], table: { header: ["Environment", "Measure", "Start", "End", "Change"], rows } });
  }
  if (v.bc.length) sections.push({ heading: "Business Central", text: ["From the monthly Business Central audits."], table: { header: ["Environment", "Score at the start", "Score at the end", "Checks fixed"], rows: v.bc.map((b) => [b.env, b.from === null ? "—" : String(b.from), b.to === null ? "—" : String(b.to), String(b.fixed)]) } });
  sections.push({
    heading: "How this was worked out",
    text: [
      "Every figure comes from what the console keeps each month: health check results, licence snapshots (licence holders against sign-ins), page load from Application Insights, and daily flow run counts. Nothing was read from your systems to make this report.",
      `Licence cost: ${v.inputs.licenceCost ? `${money(v.inputs.licenceCost, cur)} a month` : "not set"}. Hourly rate: ${v.inputs.hourlyRate ? money(v.inputs.hourlyRate, cur) : "not set"}. Minutes a week saved per check fixed: ${Object.entries(v.inputs.minutesPerFix).map(([a, m]) => `${areaName(a)} ${m}`).join(", ")}.`
    ]
  });
  const span = spanName(v.from, v.to);
  return { title: "Value delivered", subtitle: `${v.client}, ${span}`, preparedFor: v.client, preparedBy: meta.preparedBy || "", date: meta.today, sections };
}

/** The report as Word. */
export function valueDocx(v: ValueReport, meta: { preparedBy?: string; today: string }): Buffer {
  return releaseReportDocx(valueSections(v, meta));
}

/** The report as Excel: a summary sheet, then money, risk and performance. */
export function valueXlsx(v: ValueReport): Buffer {
  const head = (cols: string[]): XCell[] => cols.map((c) => ({ v: c, s: "head" as const }));
  const cur = v.currency;
  const sheets: XSheet[] = [
    { name: "Summary", widths: [36, 60], rows: [[{ v: `Value delivered: ${v.client}`, s: "title" }], [v.headline], [], head(["Figure", "Value"]),
      ["Money a year", v.perYear ? money(v.perYear, cur) : "Not set"], ["Hours a month saved (estimate)", v.time.hoursPerMonth], ["Issues fixed", v.risk.fixed], ["Of them red", v.risk.fromRed],
      ["Licences freed", v.licences?.freed ?? 0], ["Licence cost a month", v.inputs.licenceCost], ["Hourly rate", v.inputs.hourlyRate]] },
    { name: "Money", widths: [24, 14, 14, 70], freezeRow: 2, rows: [head(["What", "A month", "A year", "How it was worked out"]), ...v.money.map((m): XCell[] => [m.what + (m.estimate ? " (estimate)" : ""), { v: m.perMonth, s: "num" }, { v: m.perYear, s: "num" }, m.how])] },
    { name: "Licence saving by month", widths: [12, 16], freezeRow: 2, rows: [head(["Month", "Saving so far"]), ...v.cumulative.map((c): XCell[] => [c.month, { v: c.saving, s: "num" }])] },
    { name: "Risk reduced", widths: [24, 30, 30, 14], freezeRow: 2, rows: [head(["Environment", "Start", "End", "Checks fixed"]), ...v.risk.byEnv.map((e): XCell[] => [e.env, e.from, e.to, e.fixed])] },
    { name: "Time saved", widths: [28, 14, 22], freezeRow: 2, rows: [head(["Area", "Checks fixed", "Minutes a week saved"]), ...v.time.byArea.map((a): XCell[] => [a.area, a.checks, a.minutesPerWeek])] },
    { name: "Performance", widths: [24, 16, 16, 12], freezeRow: 2, rows: [head(["Environment", "Page load start (ms)", "Page load end (ms)", "Change %"]), ...v.performance.map((p): XCell[] => [p.env, p.fromMs, p.toMs, p.changePct])] }
  ];
  return buildXlsx(sheets, { title: `Value delivered: ${v.client}` });
}
