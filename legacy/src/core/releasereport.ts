import { buildDocx, type Block, type Run } from "./docx.js";
import type { ReleaseImpact, ReleasePlansMeta } from "./releaseplans.js";
import type { McMessage } from "./messagecenter.js";

/**
 * The release wave report for one client environment: what's coming in Microsoft's release plans that
 * affects it, written to send. It's built once as plain sections (headings, sentences and tables of text)
 * so the Word file and the browser's print-to-PDF window say exactly the same thing. Pure: it only uses
 * the impacts already worked out by releaseImpact.
 */

/** A table in the report: column headings and rows of text. */
export interface ReportTable { header: string[]; rows: string[][] }

/** One section of the report. `fill` is a sentence the consultant writes before sending. */
export interface ReportSection { heading: string; text: string[]; fill?: string; table?: ReportTable }

/** The whole report, ready for Word or print. */
export interface ReleaseReport { title: string; subtitle: string; preparedFor: string; preparedBy: string; date: string; sections: ReportSection[] }

/** What the report needs besides the impacts. */
export interface ReleaseReportInput {
  /** The client's name for the environment (its label). */
  env: string;
  impacts: ReleaseImpact[];
  /** Today, YYYY-MM-DD. */
  today: string;
  /** How far ahead the report looks, in days. */
  days: number;
  meta?: ReleasePlansMeta;
  /** When the discovery snapshot used for matching was taken. */
  snapshotAt?: string;
  /** The Microsoft apps it was matched on. */
  products?: string[];
  client?: string;
  preparedBy?: string;
  /** Message Center posts (linked to plans), so features Microsoft has confirmed to the tenant show their post. */
  mc?: McMessage[];
}

const longDay = (d?: string) => (d ? new Date(`${d.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }) : "No date yet");
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const compList = (i: ReleaseImpact) => (i.components.length ? i.components.map((c) => `${c.type}: ${c.name}`).join("; ") + (i.more ? `; and ${i.more} more` : "") : "None named");
const bySoonest = (a: ReleaseImpact, b: ReleaseImpact) => (a.next?.date ?? "9999").localeCompare(b.next?.date ?? "9999") || a.item.product.localeCompare(b.item.product);

/** The report's sections from the impacts. Automatic features come first, soonest first. Pure. */
export function releaseReport(r: ReleaseReportInput): ReleaseReport {
  const until = new Date(Date.parse(`${r.today}T00:00:00Z`) + r.days * 86_400_000).toISOString().slice(0, 10);
  const auto = r.impacts.filter((i) => i.automatic).sort(bySoonest);
  const yours = r.impacts.filter((i) => i.components.length).sort((a, b) => Number(b.automatic) - Number(a.automatic) || bySoonest(a, b));
  const optional = r.impacts.filter((i) => !i.automatic).sort(bySoonest);
  const both = r.impacts.filter((i) => i.automatic && i.components.length).length;
  const sections: ReportSection[] = [];
  const confirmed = (i: ReleaseImpact) => (r.mc ?? []).filter((m) => m.plans?.includes(i.item.id)).map((m) => `${m.id}${m.actBy ? `, act by ${longDay(m.actBy)}` : ""}`).join("; ");
  const anyConfirmed = auto.some((i) => confirmed(i));

  const summary: string[] = r.impacts.length
    ? [`Between ${longDay(r.today)} and ${longDay(until)}, Microsoft plans ${plural(r.impacts.length, "change")} to the apps ${r.env} uses.`,
      `${plural(auto.length, "of them turns", "of them turn")} on by itself, without anyone choosing to. ${plural(yours.length, "touches", "touch")} the tables or kinds of component your own solutions use${both ? `, and ${both} of those also turn${both === 1 ? "s" : ""} on by itself` : ""}.`]
    : [`Nothing in Microsoft's release plans affects ${r.env} between ${longDay(r.today)} and ${longDay(until)}.`];
  if (r.products?.length) summary.push(`Matched on the Microsoft apps installed: ${r.products.join(", ")}, plus the Power Platform features every environment has.`);
  sections.push({
    heading: "Summary", text: summary,
    table: { header: ["", "Number"], rows: [["Changes coming", String(r.impacts.length)], ["Turn on by themselves", String(auto.length)], ["Touch your own components", String(yours.length)], ["Both", String(both)]] }
  });

  sections.push(auto.length
    ? { heading: "Turns on by itself", text: ["These are switched on by Microsoft on the date shown. Test them in a sandbox before then, and tell users what will look different."],
      table: anyConfirmed
        ? { header: ["Date", "Stage", "Product", "Feature", "Your components", "Microsoft has confirmed"], rows: auto.map((i) => [longDay(i.next?.date), i.next?.stage ?? "", i.item.product, i.item.feature, compList(i), confirmed(i) || "Not yet"]) }
        : { header: ["Date", "Stage", "Product", "Feature", "Your components"], rows: auto.map((i) => [longDay(i.next?.date), i.next?.stage ?? "", i.item.product, i.item.feature, compList(i)]) } }
    : { heading: "Turns on by itself", text: ["Nothing turns on by itself in this period."] });

  sections.push(yours.length
    ? { heading: "Touches your own components", text: ["These features change the tables or kinds of component that your own forms, views, flows, plug-ins or apps use. Each match is by name, so check that it really applies."],
      table: { header: ["Feature", "Turns on", "Date", "Component", "Table", "Solution"], rows: yours.flatMap((i) => [
        ...i.components.map((c, n) => [n ? "" : i.item.feature, n ? "" : i.automatic ? "By itself" : "When turned on", n ? "" : longDay(i.next?.date), `${c.type}: ${c.name}`, c.table ?? "", c.solutions]),
        ...(i.more ? [["", "", "", `and ${i.more} more`, "", ""]] : [])]) } }
    : { heading: "Touches your own components", text: ["None of the features coming names a table or kind of component your own solutions use."] });

  sections.push(optional.length
    ? { heading: "Optional features", text: ["These only change anything once someone turns them on. They're worth a look for what they could add."],
      table: { header: ["Date", "Stage", "Product", "Feature", "Who turns it on"], rows: optional.map((i) => [longDay(i.next?.date), i.next?.stage ?? "", i.item.product, i.item.feature, i.item.enabledFor]) } }
    : { heading: "Optional features", text: ["There are no optional features in this period."] });

  sections.push({ heading: "What we recommend", text: auto.length ? ["Test the features that turn on by themselves in a sandbox environment before their dates."] : [],
    fill: "What we recommend for this client, and when we'll do it" });

  sections.push({ heading: "How this was worked out", text: [
    r.meta ? `Microsoft's release plans: ${plural(r.meta.count, "plan")}, ${r.meta.source.toLowerCase()} on ${longDay(r.meta.importedAt)}.` : "Microsoft's release plans.",
    r.mc?.length ? "Microsoft has confirmed: the Message Center post (in the Microsoft 365 admin centre) that announces the feature to your tenant, and its act-by date." : "",
    r.snapshotAt ? `Your environment: the configuration discovery taken on ${longDay(r.snapshotAt)}.` : "",
    "Features are listed when they're in a Microsoft app the environment has. Your components are matched by the tables and kinds of component each feature names. Dates are Microsoft's and can move."
  ].filter(Boolean) });

  return { title: "Release wave report", subtitle: r.env, preparedFor: r.client || r.env, preparedBy: r.preparedBy || "FormusPro", date: longDay(r.today), sections };
}

const toFill = (text: string): Run => ({ text: `[${text}]`, italic: true, color: "8A6D00", highlight: "FFF4CC" });

/** The report as a Word document, to edit and send. */
export function releaseReportDocx(rep: ReleaseReport): Buffer {
  const b: Block[] = [
    { kind: "p", style: "Title", runs: [rep.title] },
    { kind: "p", style: "Subtitle", runs: [rep.subtitle] },
    { kind: "table", header: ["", ""], keyColumn: true, widths: [2600, 6700], rows: [[["Prepared for"], [{ text: rep.preparedFor, bold: true }]], [["Prepared by"], [{ text: rep.preparedBy, bold: true }]], [["Date"], [rep.date]]] }
  ];
  for (const s of rep.sections) {
    b.push({ kind: "h", level: 1, text: s.heading });
    for (const t of s.text) b.push({ kind: "p", runs: [t] });
    if (s.fill) b.push({ kind: "p", runs: [toFill(s.fill)] });
    if (s.table) b.push({ kind: "table", header: s.table.header, rows: s.table.rows.map((r) => r.map((c, i) => (i === 0 && s.table!.header[0] === "" ? [{ text: c, bold: true }] : [c]))), keyColumn: s.table.header[0] === "" });
  }
  return buildDocx(b, { title: `${rep.title}: ${rep.subtitle}`, author: rep.preparedBy, footer: `${rep.title}, ${rep.subtitle}, ${rep.date}` });
}
