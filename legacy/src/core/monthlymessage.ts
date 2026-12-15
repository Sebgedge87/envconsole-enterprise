import { monthlyAudits, type MonthlyAudit } from "./changes.js";
import { bcMonthlyAudits, type BcMonthlyAudit } from "./bcmonthly.js";
import type { Store } from "./store.js";
import { buildDocx, type Block } from "./docx.js";
import { validateWebhook } from "./alerts.js";

/**
 * The monthly message: the month's audits written up three ways: for the technical team (every figure,
 * what couldn't be read), for the client in plain, friendly words (how things went, what got better,
 * what's coming), and for the customer success manager (adoption, value, risks and what to do next).
 * Each can be posted to Teams and saved as Word or Markdown.
 */

/** A message: a title, an opening line and sections of lines. */
export interface Message {
  kind: "technical" | "client" | "csm" | "weekly" | "weekly-client" | "weekly-department";
  title: string;
  intro: string;
  sections: { heading: string; lines: string[] }[];
}

const n = (v: number) => v.toLocaleString("en-GB");
const plural = (v: number, one: string, many = `${one}s`) => `${n(v)} ${v === 1 ? one : many}`;
const monthName = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
const secs = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toFixed(1)} seconds` : `${n(ms)} ms`);

/** Each environment's audit, and the month before's where there is one (for "faster", "up 4"). */
export type AuditPair = { audit: MonthlyAudit; previous?: MonthlyAudit };

/** The technical write-up: every figure for every environment, and what couldn't be read. Pure. */
export function technicalMessage(month: string, pairs: AuditPair[], bc: BcMonthlyAudit[] = []): Message {
  return {
    kind: "technical",
    title: `Monthly audit: ${monthName(month)}`,
    intro: `${plural(pairs.length + bc.length, "environment")} audited for ${monthName(month)}.`,
    sections: pairs.map(({ audit: a, previous: p }) => {
      const lines: string[] = [];
      const h = a.health;
      if (h) lines.push(`Health score ${h.score ?? "not scored"}${h.label ? ` (${h.label})` : ""}${h.previousScore !== undefined && h.previousScore !== null && h.score !== null ? `, ${h.score - h.previousScore >= 0 ? "+" : ""}${h.score - h.previousScore} since the last run` : ""}; ${n(h.red)} red and ${n(h.amber)} amber findings; ${n(h.better)} better and ${n(h.worse)} worse since the last run.`);
      const c = a.changes;
      lines.push(`Changes: ${n(c.counts.total)} (${n(c.counts.added)} added, ${n(c.counts.changed)} changed, ${n(c.counts.removed)} removed) on ${n(c.daysWithChanges)} of ${n(c.days)} days recorded.${Object.keys(c.byArea).length ? ` By area: ${Object.entries(c.byArea).map(([k, v]) => `${k} ${n(v)}`).join(", ")}.` : ""}`);
      if (c.bySolution.length) lines.push(`Most changed solutions: ${c.bySolution.slice(0, 5).map((s) => `${s.name} (${n(s.changes)})`).join(", ")}.`);
      if (c.byPerson.length) lines.push(`Changed most by: ${c.byPerson.slice(0, 5).map((s) => `${s.name} (${n(s.changes)})`).join(", ")}.`);
      if (a.signIns) lines.push(a.signIns.accessLogged ? `Sign-ins: ${plural(a.signIns.activeUsers, "person", "people")}, ${plural(a.signIns.signIns, "sign-in")}${p?.signIns ? ` (${n(p.signIns.activeUsers)} people the month before)` : ""}.` : "Sign-ins aren't logged (Log access auditing is off).");
      if (a.pageLoad) lines.push(`Page load: average ${n(a.pageLoad.avgMs)} ms, 95% within ${n(a.pageLoad.p95Ms)} ms, ${n(a.pageLoad.views)} pages${p?.pageLoad ? ` (average ${n(p.pageLoad.avgMs)} ms the month before)` : ""}.`);
      if (a.storage) lines.push(`Storage on ${a.storage.date}: database ${n(a.storage.databaseMb)} MB, file ${n(a.storage.fileMb)} MB, log ${n(a.storage.logMb)} MB.`);
      if (a.improvements) lines.push(`Improvements: ${plural(a.improvements.fixed, "check")} fixed in the month, ${n(a.improvements.worse)} worse; about ${n(a.improvements.minutesPerWeek)} minutes a week saved (estimate).${a.improvements.titles.length ? ` Fixed: ${a.improvements.titles.slice(0, 5).join("; ")}.` : ""}`);
      if (a.powerPages) lines.push(`Power Pages: ${plural(a.powerPages.sites, "site")}, ${n(a.powerPages.red)} red and ${n(a.powerPages.amber)} amber findings, ${plural(a.powerPages.changes, "change")} in the month.`);
      if (a.releases) {
        lines.push(`Release plans in the next 90 days: ${n(a.releases.coming)} (${n(a.releases.automatic)} automatic, ${n(a.releases.touchYours)} touching our components).`);
        for (const r of a.releases.top.slice(0, 5)) lines.push(`• ${r.product}: ${r.feature}${r.date ? ` (${r.date})` : ""}${r.automatic ? ", automatic" : ""}`);
      }
      for (const e of a.errors) lines.push(`Not complete: ${e}`);
      return { heading: a.env.name, lines };
    }).concat(bc.map((b) => ({ heading: `Business Central: ${b.env.name}`, lines: [
      `Health score ${b.score ?? "not scored"}${b.label ? ` (${b.label})` : ""}${b.previousScore !== undefined && b.previousScore !== null && b.score !== null ? `, ${b.score - b.previousScore >= 0 ? "+" : ""}${b.score - b.previousScore} since last month` : ""}; ${n(b.red)} red and ${n(b.amber)} amber findings; ${n(b.fixed.length)} fixed and ${n(b.worse)} worse since last month.`,
      `${b.env.type} on version ${b.env.version}: ${plural(b.users, "enabled user")}, ${n(b.superUsers)} with SUPER, ${plural(b.extensions, "extension")} installed, ${plural(b.failedJobs, "job queue entry", "job queue entries")} in error.`,
      ...(b.update ? [`Update to ${b.update.targetVersion}${b.update.date ? ` on ${b.update.date.slice(0, 10)}` : ""}.`] : []),
      ...(b.storageMb !== undefined ? [`Storage: ${n(b.storageMb)} MB.`] : []),
      ...(b.pageLoad ? [`Page load: average ${n(b.pageLoad.avgMs)} ms, 95% within ${n(b.pageLoad.p95Ms)} ms, ${n(b.pageLoad.views)} pages${b.pageLoad.signIns !== undefined ? `, ${n(b.pageLoad.signIns)} sign-ins` : ""}.`] : []),
      ...b.fixed.slice(0, 5).map((t) => `Fixed: ${t}`),
      ...b.errors.map((e) => `Not complete: ${e}`)
    ] })))
  };
}

/** The client's write-up: how each system did, in plain and friendly words, with what got better and what's coming. Pure. */
export function clientMessage(month: string, pairs: AuditPair[], o: { from?: string } = {}, bc: BcMonthlyAudit[] = []): Message {
  return {
    kind: "client",
    title: `Your systems in ${monthName(month)}`,
    intro: `Here's a short look at how your systems did in ${monthName(month)}: how healthy they are, how much they're used, and what's coming next.`,
    sections: pairs.map(({ audit: a, previous: p }) => {
      const lines: string[] = [];
      const h = a.health;
      if (h && h.score !== null) {
        const diff = h.previousScore !== undefined && h.previousScore !== null ? h.score - h.previousScore : null;
        lines.push(`Health score: ${h.score} out of 100${h.label ? ` (${h.label.toLowerCase()})` : ""}${diff === null ? "." : diff > 0 ? `, up ${diff} on last time.` : diff < 0 ? `, down ${-diff} on last time.` : ", the same as last time."}`);
        if (h.better) lines.push(`${plural(h.better, "item")} from the last check ${h.better === 1 ? "is" : "are"} now better.`);
        if (h.red) lines.push(`${plural(h.red, "item needs", "items need")} attention, and we're on ${h.red === 1 ? "it" : "them"}.`);
      }
      const c = a.changes.counts.total;
      if (c) lines.push(`${plural(c, "update")} ${c === 1 ? "was" : "were"} made to the system over ${plural(a.changes.daysWithChanges, "day")}, each one recorded.`);
      else if (a.changes.days) lines.push("No changes were made to the system this month.");
      if (a.signIns?.accessLogged && a.signIns.activeUsers) {
        const before = p?.signIns?.accessLogged ? p.signIns.activeUsers : undefined;
        lines.push(`${plural(a.signIns.activeUsers, "person", "people")} used it, signing in ${plural(a.signIns.signIns, "time")}${before !== undefined && before !== a.signIns.activeUsers ? ` (${a.signIns.activeUsers > before ? "up" : "down"} from ${n(before)})` : ""}.`);
      }
      if (a.pageLoad) {
        const was = p?.pageLoad?.avgMs;
        const pct = was ? Math.round(((was - a.pageLoad.avgMs) / was) * 100) : 0;
        lines.push(`Pages opened in ${secs(a.pageLoad.avgMs)} on average${pct >= 3 ? `, ${pct}% faster than the month before` : pct <= -3 ? `, ${-pct}% slower than the month before; we're looking into it` : ""}.`);
      }
      if (a.improvements?.fixed) lines.push(`${plural(a.improvements.fixed, "item")} from the health check ${a.improvements.fixed === 1 ? "was" : "were"} fixed this month.`);
      if (a.powerPages) lines.push(`Your ${a.powerPages.sites === 1 ? "website was" : `${n(a.powerPages.sites)} websites were`} checked too${a.powerPages.red ? `: ${plural(a.powerPages.red, "item needs", "items need")} attention, and we're on ${a.powerPages.red === 1 ? "it" : "them"}` : ", with nothing urgent"}.`);
      if (a.releases?.coming) {
        lines.push(`Coming from Microsoft in the next three months: ${plural(a.releases.coming, "update")}${a.releases.automatic ? `, ${n(a.releases.automatic)} of which switch on by themselves` : ""}. We're checking the ones that touch your setup${a.releases.top.length ? ", including:" : "."}`);
        for (const r of a.releases.top.slice(0, 3)) lines.push(`• ${r.feature} (${r.product}${r.date ? `, ${monthName(r.date.slice(0, 7))}` : ""})`);
      }
      if (!lines.length) lines.push("No figures were recorded for this system this month: the health check, change record and sign-ins weren't available.");
      return { heading: a.env.name, lines };
    }).concat(bc.map((b) => ({ heading: `Business Central: ${b.env.name}`, lines: [
      b.score !== null ? `Health score: ${b.score} out of 100${b.label ? ` (${b.label.toLowerCase()})` : ""}${b.previousScore !== undefined && b.previousScore !== null ? (b.score > b.previousScore ? `, up ${b.score - b.previousScore} on last month.` : b.score < b.previousScore ? `, down ${b.previousScore - b.score} on last month.` : ", the same as last month.") : "."}` : "The health check couldn't score it this month.",
      ...(b.fixed.length ? [`${plural(b.fixed.length, "item")} from last month ${b.fixed.length === 1 ? "is" : "are"} now fixed.`] : []),
      ...(b.red ? [`${plural(b.red, "item needs", "items need")} attention, and we're on ${b.red === 1 ? "it" : "them"}.`] : []),
      ...(b.update ? [`Microsoft updates it to ${b.update.targetVersion}${b.update.date ? ` on ${new Date(b.update.date).toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" })}` : ""}.`] : [])
    ] }))).concat(o.from ? [{ heading: "Questions?", lines: [`Get in touch with ${o.from}.`] }] : [])
  };
}

/**
 * The customer success manager's report: per environment, adoption (people and the trend), value
 * delivered (what got better, faster pages, changes made), risks (red findings, slower pages, fewer people,
 * automatic Microsoft changes touching their setup, parts that couldn't be checked), and what to do next,
 * with an overall rating to start the conversation with the client. Pure.
 */
export function csmMessage(month: string, pairs: AuditPair[], bc: BcMonthlyAudit[] = []): Message {
  let atRisk = 0;
  const sections = pairs.map(({ audit: a, previous: p }) => {
    const adoption: string[] = [];
    const value: string[] = [];
    const risks: string[] = [];
    const next: string[] = [];
    const users = a.signIns?.accessLogged ? a.signIns.activeUsers : undefined;
    const usersBefore = p?.signIns?.accessLogged ? p.signIns.activeUsers : undefined;
    if (users !== undefined) {
      const change = usersBefore ? Math.round(((users - usersBefore) / usersBefore) * 100) : undefined;
      adoption.push(`${plural(users, "person", "people")} active, ${plural(a.signIns!.signIns, "sign-in")}${change !== undefined ? ` (${change >= 0 ? "+" : ""}${change}% on the month before)` : ""}.`);
      if (change !== undefined && change <= -10) risks.push(`Fewer people using it: down ${-change}%. Check whether a team has stopped using it, or licences could be reclaimed.`);
    } else {
      adoption.push("Sign-ins aren't logged, so adoption can't be measured.");
      next.push("Turn on Log access auditing so adoption can be reported.");
    }
    const h = a.health;
    if (h && h.score !== null) {
      if (h.better) value.push(`${plural(h.better, "health finding")} improved since the last check.`);
      if (h.previousScore !== undefined && h.previousScore !== null && h.score > h.previousScore) value.push(`Health score up ${h.score - h.previousScore} to ${h.score}.`);
      if (h.red) { risks.push(`${plural(h.red, "red health finding")}.`); next.push("Agree a date to fix the red health findings."); }
      if (h.worse) risks.push(`${plural(h.worse, "finding")} got worse since the last check.`);
      if (h.score < 60) risks.push(`Health score is low (${h.score}).`);
    } else if (h) {
      risks.push("The health check couldn't score this environment.");
    }
    if (a.pageLoad) {
      const was = p?.pageLoad?.avgMs;
      const pct = was ? Math.round(((was - a.pageLoad.avgMs) / was) * 100) : 0;
      if (pct >= 3) value.push(`Pages ${pct}% faster (${secs(a.pageLoad.avgMs)} on average).`);
      if (pct <= -10) { risks.push(`Pages ${-pct}% slower (${secs(a.pageLoad.avgMs)} on average).`); next.push("Look at the slowest pages on Usage & performance."); }
    }
    if (a.changes.counts.total) value.push(`${plural(a.changes.counts.total, "change")} made, on ${plural(a.changes.daysWithChanges, "day")}.`);
    if (a.improvements?.fixed) value.push(`${plural(a.improvements.fixed, "check")} fixed in the month, saving about ${n(a.improvements.minutesPerWeek)} minutes a week (estimate).`);
    if (a.powerPages?.red) { risks.push(`${plural(a.powerPages.red, "red Power Pages finding")} on their ${a.powerPages.sites === 1 ? "site" : "sites"}.`); next.push("Fix the red Power Pages findings: the site is public."); }
    if (a.releases?.automatic) {
      risks.push(`${plural(a.releases.automatic, "Microsoft update")} switch${a.releases.automatic === 1 ? "es" : ""} on by ${a.releases.automatic === 1 ? "itself" : "themselves"} in the next 90 days${a.releases.touchYours ? `; ${n(a.releases.touchYours)} touch${a.releases.touchYours === 1 ? "es" : ""} their setup` : ""}.`);
      if (a.releases.touchYours) next.push("Brief the client on the Microsoft updates that touch their setup, and plan testing.");
    }
    if (a.errors.length) risks.push(`Not everything could be checked: ${a.errors.length} part${a.errors.length === 1 ? "" : "s"} missing (see the technical report).`);
    const rating = risks.length >= 3 || ((h?.red ?? 0) > 0 && (h?.worse ?? 0) > 0) ? "At risk" : risks.length ? "Watch" : "Healthy";
    if (rating === "At risk") atRisk++;
    if (!next.length) next.push("Share the client summary and ask what they'd like to improve next.");
    return { heading: `${a.env.name}: ${rating}`, lines: [
      ...adoption.map((l) => `Adoption: ${l}`), ...value.map((l) => `Value: ${l}`), ...risks.map((l) => `Risk: ${l}`), ...next.map((l) => `Next: ${l}`)
    ] };
  });
  for (const b of bc) {
    const value: string[] = [], risks: string[] = [], next: string[] = [];
    if (b.fixed.length) value.push(`${plural(b.fixed.length, "check")} fixed since last month.`);
    if (b.score !== null && b.previousScore !== undefined && b.previousScore !== null && b.score > b.previousScore) value.push(`Health score up ${b.score - b.previousScore} to ${b.score}.`);
    if (b.red) { risks.push(`${plural(b.red, "red health finding")}.`); next.push("Agree a date to fix the red Business Central findings."); }
    if (b.superUsers) risks.push(`${plural(b.superUsers, "user")} with SUPER.`);
    if (b.failedJobs) { risks.push(`${plural(b.failedJobs, "job queue entry", "job queue entries")} in error.`); next.push("Look at the failed job queue entries with the client."); }
    if (b.update) next.push(`Plan testing before the update to ${b.update.targetVersion}${b.update.date ? ` on ${b.update.date.slice(0, 10)}` : ""}.`);
    if (b.errors.length) risks.push(`Not everything could be checked: ${b.errors.length} part${b.errors.length === 1 ? "" : "s"} missing.`);
    const rating = risks.length >= 3 || (b.red > 0 && b.worse > 0) ? "At risk" : risks.length ? "Watch" : "Healthy";
    if (rating === "At risk") atRisk++;
    if (!next.length) next.push("Share the client summary and ask what they'd like to improve next.");
    sections.push({ heading: `Business Central ${b.env.name}: ${rating}`, lines: [...value.map((l) => `Value: ${l}`), ...risks.map((l) => `Risk: ${l}`), ...next.map((l) => `Next: ${l}`)] });
  }
  return {
    kind: "csm",
    title: `Customer success report: ${monthName(month)}`,
    intro: `${plural(pairs.length + bc.length, "environment")} reviewed: ${atRisk ? `${n(atRisk)} at risk` : "none at risk"}. Adoption, value delivered, risks and what to do next, for the client conversation.`,
    sections
  };
}

/** A message as Markdown. Pure. */
export function messageMarkdown(m: Message): string {
  return [`# ${m.title}`, "", m.intro, "", ...m.sections.flatMap((s) => [`## ${s.heading}`, "", ...s.lines.map((l) => (l.startsWith("• ") ? `- ${l.slice(2)}` : `- ${l}`)), ""])].join("\n");
}

/** A message as a Word document. */
export function messageDocx(m: Message): Buffer {
  const blocks: Block[] = [{ kind: "h", level: 1, text: m.title }, { kind: "p", runs: [m.intro] }];
  for (const s of m.sections) {
    blocks.push({ kind: "h", level: 2, text: s.heading });
    for (const l of s.lines) blocks.push({ kind: "bullet", runs: [l.replace(/^• /, "")], level: l.startsWith("• ") ? 1 : 0 });
  }
  return buildDocx(blocks, { title: m.title });
}

/** A message as a Teams card (Adaptive Card through an incoming or Workflows webhook). Pure. */
export function messageCard(m: Message, dashboardUrl?: string): unknown {
  const body: unknown[] = [
    { type: "TextBlock", text: m.title, weight: "Bolder", size: "Large", wrap: true },
    { type: "TextBlock", text: { technical: "For the technical team", client: "For the client: ready to share", csm: "For the customer success manager", weekly: "Weekly Microsoft updates digest", "weekly-client": "Weekly Microsoft updates for the client: ready to share", "weekly-department": "Weekly Microsoft updates for a department" }[m.kind], isSubtle: true, spacing: "None", wrap: true },
    { type: "TextBlock", text: m.intro, wrap: true }
  ];
  for (const s of m.sections) {
    body.push({ type: "TextBlock", text: s.heading, weight: "Bolder", spacing: "Medium", wrap: true });
    body.push({ type: "TextBlock", text: s.lines.map((l) => (l.startsWith("• ") ? `   - ${l.slice(2)}` : `- ${l}`)).join("\n"), wrap: true });
  }
  const content: Record<string, unknown> = { $schema: "http://adaptivecards.io/schemas/adaptive-card.json", type: "AdaptiveCard", version: "1.4", body };
  if (dashboardUrl) content.actions = m.kind.startsWith("weekly")
    ? [{ type: "Action.OpenUrl", title: "Open Weekly digest", url: `${dashboardUrl.replace(/#.*$/, "")}#/digest` }]
    : [{ type: "Action.OpenUrl", title: "Open Monthly audits", url: `${dashboardUrl.replace(/#.*$/, "")}#/monthly` }];
  return { type: "message", attachments: [{ contentType: "application/vnd.microsoft.card.adaptive", content }] };
}

/** Posts a message to a Teams channel through its webhook. */
export async function postMessage(webhook: string, m: Message, o: { dashboardUrl?: string; fetchImpl?: typeof fetch } = {}): Promise<void> {
  const f = o.fetchImpl ?? fetch;
  const res = await f(validateWebhook(webhook), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(messageCard(m, o.dashboardUrl)) });
  if (!res.ok) throw new Error(`Teams returned HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
}

/** The month before a YYYY-MM month. */
export function monthBefore(month: string): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7);
}

/** The three kinds of monthly message, by kind. */
export const MESSAGE_KINDS = { technical: "Technical", client: "Client summary", csm: "Customer success report" } as const;

/** Each environment's audit for a month, with the month before's (from what the console keeps). */
export async function auditPairs(store: Store, envs: { url: string }[], month: string): Promise<AuditPair[]> {
  const before = monthBefore(month);
  const out: AuditPair[] = [];
  for (const e of envs) {
    const list = await monthlyAudits(store, e.url, 36);
    const audit = list.find((a) => a.id === month);
    if (audit) out.push({ audit, previous: list.find((a) => a.id === before) });
  }
  return out;
}

/** The month's three messages from the audits kept (none when nothing was audited that month). */
export async function monthlyMessages(store: Store, envs: { url: string }[], month: string, bcNames: string[] = []): Promise<Message[]> {
  const pairs = await auditPairs(store, envs, month);
  const bc = await bcAuditsFor(store, bcNames, month);
  if (!pairs.length && !bc.length) return [];
  return [technicalMessage(month, pairs, bc), clientMessage(month, pairs, {}, bc), csmMessage(month, pairs, bc)];
}

/** The month's audit for each Business Central environment named (those audited). */
export async function bcAuditsFor(store: Store, names: string[], month: string): Promise<BcMonthlyAudit[]> {
  const out: BcMonthlyAudit[] = [];
  for (const name of names) {
    const a = (await bcMonthlyAudits(store, name).catch(() => [])).find((x) => x.id === month);
    if (a) out.push(a);
  }
  return out;
}
