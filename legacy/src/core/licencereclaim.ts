import { csvCell } from "./util.js";
import { LIGHT_DAYS, RECLAIM_DAYS, type UserActivity } from "./useractivity.js";

/**
 * Licences to reclaim: everyone who holds a Dynamics 365 or Power Platform licence in the tenant (from
 * Microsoft Graph), cross-referenced with their sign-ins in every environment checked (from each
 * environment's audit log, see useractivity.ts). A licence is only worth keeping if its holder uses it
 * somewhere, so the last sign-in is the latest across all environments, not per environment.
 *
 * Pure: the route (routes/useractivity.ts, GET /api/licences/reclaim) reads the data and passes it in.
 */

/** One person holding licences in the tenant. */
export interface LicenceHolder {
  name: string;
  /** Sign-in name, lower case. */
  login: string;
  /** False when the Entra account is turned off. */
  enabled: boolean;
  licences: string[];
}

/** What to do about one person's licences. */
export type ReclaimVerdict = "reclaim" | "check" | "light" | "in-use";

export interface ReclaimRow {
  name: string;
  login: string;
  licences: string[];
  accountEnabled: boolean;
  /** Latest sign-in in any environment checked. */
  lastSignIn?: string;
  /** Where that latest sign-in was. */
  lastEnv?: string;
  /** Environments the person is a user in. */
  userIn: string[];
  /** Environments they signed in to in the months read. */
  signedInTo: string[];
  /** Days active a month over the last three finished months, added up across environments. */
  avgDays: number;
  verdict: ReclaimVerdict;
  reason: string;
}

export interface ReclaimReport {
  ranAt: string;
  environments: { name: string; accessLogged: boolean; error?: string }[];
  rows: ReclaimRow[];
  totals: Record<ReclaimVerdict, number> & { holders: number };
  notes: string[];
}

/** A licence that's lighter than a full one already. */
const LIGHT_LICENCE = /team member|basic|device|essential|attach|activity/i;
const ORDER: Record<ReclaimVerdict, number> = { reclaim: 0, check: 1, light: 2, "in-use": 3 };

/**
 * Cross-references licence holders with sign-ins in every environment checked. Pure.
 * @param holders Everyone with a Dynamics 365 or Power Platform licence (Graph).
 * @param reports Each environment's user activity (a few months is enough).
 */
export function licenceReclaim(holders: LicenceHolder[], reports: UserActivity[], now = new Date()): ReclaimReport {
  const cutoff = now.getTime() - RECLAIM_DAYS * 86_400_000;
  const rows = holders.map((hd): ReclaimRow => {
    const seen = reports.flatMap((r) => r.people.filter((p) => p.login === hd.login).map((p) => ({ r, p })));
    const userIn = seen.map((s) => s.r.env);
    const logged = seen.filter((s) => s.r.accessLogged && !s.r.error);
    const signedInTo = seen.filter((s) => s.p.lastSignIn).map((s) => s.r.env);
    const latest = seen.filter((s) => s.p.lastSignIn).sort((a, b) => b.p.lastSignIn!.localeCompare(a.p.lastSignIn!))[0];
    const created = seen.map((s) => s.p.createdOn).filter(Boolean).sort()[0];
    const avgDays = Math.round(seen.reduce((n, s) => n + s.p.avgDays, 0) * 10) / 10;
    const row: ReclaimRow = { name: hd.name, login: hd.login, licences: hd.licences, accountEnabled: hd.enabled, lastSignIn: latest?.p.lastSignIn, lastEnv: latest?.r.env, userIn, signedInTo, avgDays, verdict: "in-use", reason: "" };
    const days = row.lastSignIn ? Math.floor((now.getTime() - Date.parse(row.lastSignIn)) / 86_400_000) : undefined;
    if (!hd.enabled) return { ...row, verdict: "reclaim", reason: "The account is turned off in Entra but still holds a licence." };
    if (!seen.length) return { ...row, verdict: "check", reason: "Not a user in any environment checked. They may use one the console doesn't know, or Power Apps or Power Automate outside Dataverse." };
    if (latest && Date.parse(latest.p.lastSignIn!) >= cutoff) {
      const full = hd.licences.some((l) => !LIGHT_LICENCE.test(l));
      const old = !created || Date.parse(created) < cutoff;
      if (full && old && avgDays < LIGHT_DAYS) return { ...row, verdict: "light", reason: `Active on under ${LIGHT_DAYS} days a month across all environments: a lighter licence (such as Team Members) may do, if their work fits it.` };
      return { ...row, reason: `Last signed in ${days === 0 ? "today" : `${days} day${days === 1 ? "" : "s"} ago`} (${latest.r.env}).` };
    }
    if (!logged.length) return { ...row, verdict: "check", reason: "Sign-ins aren't logged in the environments they're a user in, so their use can't be seen." };
    if (created && Date.parse(created) >= cutoff) return { ...row, reason: `Added in the last ${RECLAIM_DAYS} days.` };
    const unlogged = seen.length - logged.length;
    return { ...row, verdict: unlogged ? "check" : "reclaim", reason: `${row.lastSignIn ? `Last signed in ${days} days ago (${row.lastEnv})` : "No sign-in in the months read"}, in any environment checked${unlogged ? `; sign-ins aren't logged in ${unlogged} of the environments they're in, so check those` : ""}.` };
  }).sort((a, b) => ORDER[a.verdict] - ORDER[b.verdict] || (a.lastSignIn ?? "").localeCompare(b.lastSignIn ?? "") || a.name.localeCompare(b.name));
  const totals = { holders: rows.length, reclaim: 0, check: 0, light: 0, "in-use": 0 };
  for (const r of rows) totals[r.verdict]++;
  const environments = reports.map((r) => ({ name: r.env, accessLogged: r.accessLogged, error: r.error }));
  const notes = [`A licence is shown as reclaimable when its holder hasn't signed in to any environment checked for ${RECLAIM_DAYS} days, or their account is turned off.`];
  const off = environments.filter((e) => !e.accessLogged).map((e) => e.name);
  if (off.length) notes.push(`Sign-ins aren't logged in ${off.join(", ")}: turn on auditing and "Log access" there, or people who only use ${off.length === 1 ? "it" : "them"} look unused.`);
  notes.push("Only environments in this console are checked. Before removing a licence, check the person doesn't use another environment, Power BI or a Microsoft 365 app that needs it.");
  return { ranAt: now.toISOString(), environments, rows, totals, notes };
}

/** Hides people's names: Person 1, Person 2… with no sign-in names. */
export function pseudonymiseReclaim(r: ReclaimReport): ReclaimReport {
  return { ...r, rows: r.rows.map((x, i) => ({ ...x, name: `Person ${i + 1}`, login: "" })) };
}

const VERDICT_TEXT: Record<ReclaimVerdict, string> = { reclaim: "Reclaim", check: "Check", light: "Lighter licence?", "in-use": "In use" };

/** The report as CSV (for the Excel download): one row per licence holder. */
export function reclaimCsv(r: ReclaimReport): string {
  const head = ["Suggestion", "Person", "Sign-in name", "Licences", "Account turned on", "Last sign-in (any environment)", "Where", "User in", "Signed in to", "Average days active a month (all environments)", "Why"];
  const rows = r.rows.map((x) => [VERDICT_TEXT[x.verdict], x.name, x.login, x.licences.join("; "), x.accountEnabled ? "Yes" : "No", x.lastSignIn?.slice(0, 10) ?? "", x.lastEnv ?? "", x.userIn.join("; "), x.signedInTo.join("; "), String(x.avgDays), x.reason]);
  return [head, ...rows].map((row) => row.map((c) => csvCell(c)).join(",")).join("\r\n");
}
