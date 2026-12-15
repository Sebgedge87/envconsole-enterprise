import type { EnvConfig } from "./config.js";
import type { DataverseClient } from "./dataverse.js";
import type { Store } from "./store.js";
import { csvCell } from "./util.js";

/**
 * User activity for licence reviews: for each person who signs in to an environment, the days they were
 * active and how many sign-ins there were, month by month, their last sign-in, their licences, and a
 * suggestion where a licence looks unused or heavier than needed.
 *
 * Source: the audit log's "user access" records (operation 4), which Dataverse writes when someone opens the
 * environment (it needs "Log access" on in the audit settings). Dataverse doesn't record how long a session
 * lasts, so this counts days active and sign-ins, not hours. Finished months are kept in the store, so the
 * history outlasts the audit log's retention. Reads only.
 *
 * Where it's used: GET /api/useractivity (routes/useractivity.ts) and the User activity page.
 */

/** One person's activity in one month. */
export interface MonthActivity { days: number; signIns: number }

/** One month's activity for everyone, as kept in the store (by user id). */
interface MonthRecord { month: string; people: Record<string, MonthActivity>; last: Record<string, string>; capped?: boolean }

export interface PersonActivity {
  userId: string;
  name: string;
  login?: string;
  /** The Dataverse licence type (Professional, Basic, Team Member, Device…), when the environment says. */
  licenceType?: string;
  /** Licences assigned in the tenant (Dynamics 365 and Power Platform), when Microsoft Graph could be read. */
  licences?: string[];
  createdOn?: string;
  /** Latest sign-in seen in the months read. */
  lastSignIn?: string;
  /** By month ("2026-11"), oldest first, the same months as UserActivity.months. */
  months: MonthActivity[];
  /** Average days active a month over the last three finished months. */
  avgDays: number;
  suggestion?: { kind: "reclaim" | "light"; text: string };
}

export interface UserActivity {
  env: string;
  url: string;
  /** "2026-01" … the current month, oldest first. */
  months: string[];
  /** Whether "Log access" is on (without it there are no sign-in records). */
  accessLogged: boolean;
  people: PersonActivity[];
  /** Months whose records were too many to count completely (the figures for them are a lower bound). */
  capped: string[];
  /** Months read from the kept copy rather than the audit log. */
  fromStore: string[];
  error?: string;
}

type Row = Record<string, unknown>;

/** No sign-in for this long: the licence could go to someone else. */
export const RECLAIM_DAYS = 90;
/** Fewer days active than this a month, on average: a lighter licence may do. */
export const LIGHT_DAYS = 2;

const pad = (n: number) => String(n).padStart(2, "0");
/** "2026-11" for a date (UTC). */
export const monthKey = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`;
/** The first moment of a month, n months before the month of `d` (UTC). */
const monthStart = (d: Date, back = 0) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - back, 1));

/**
 * A chosen span of months: "6", "12" or "24" (back from this month), or "YYYY-MM..YYYY-MM" (both months
 * included). Gives how many months to read back from this month (at most 24) and the first and last month
 * to show. Throws on a bad or too-long span.
 */
export function monthSpan(spec: string | undefined, now = new Date()): { read: number; from: string; to: string } {
  const current = monthKey(now);
  const text = (spec ?? "12").trim();
  const m = /^(\d{4}-(?:0[1-9]|1[0-2]))\.\.(\d{4}-(?:0[1-9]|1[0-2]))$/.exec(text);
  if (!m) {
    const n = Number(text);
    if (!Number.isInteger(n) || n < 1 || n > 24) throw new Error("months must be 1-24, or YYYY-MM..YYYY-MM");
    const list = monthsBack(now, n);
    return { read: n, from: list[0]!, to: current };
  }
  const [from, to] = [m[1]!, m[2]!];
  if (from > to) throw new Error("The first month must be on or before the last");
  if (to > current) throw new Error("The last month can't be in the future");
  const read = (now.getUTCFullYear() - Number(from.slice(0, 4))) * 12 + now.getUTCMonth() + 1 - Number(from.slice(5, 7)) + 1;
  if (read > 24) throw new Error("Months can go back at most two years");
  return { read, from, to };
}

/** A report cut to the months from `from` to `to` (both included); everything else stays. Pure. */
export function activityBetween(a: UserActivity, from: string, to: string): UserActivity {
  const keep = a.months.map((m, i) => (m >= from && m <= to ? i : -1)).filter((i) => i >= 0);
  return { ...a, months: keep.map((i) => a.months[i]!), people: a.people.map((p) => ({ ...p, months: keep.map((i) => p.months[i]!).filter(Boolean) })), capped: a.capped.filter((m) => m >= from && m <= to), fromStore: a.fromStore.filter((m) => m >= from && m <= to) };
}

/** The last `count` months up to and including the month of `now`, oldest first. */
export function monthsBack(now: Date, count: number): string[] {
  return Array.from({ length: count }, (_, i) => monthKey(monthStart(now, count - 1 - i)));
}

/** A licence that's lighter than a full one already (so "use a lighter licence" doesn't apply). */
const LIGHT_LICENCE = /team member|basic|device|essential|attach|activity/i;

/**
 * The suggestion for one person, if any. Pure.
 * - reclaim: an enabled account older than RECLAIM_DAYS with no sign-in in that time;
 * - light: a full licence used on fewer than LIGHT_DAYS days a month over the last three finished months.
 */
export function suggestionFor(p: Pick<PersonActivity, "lastSignIn" | "createdOn" | "avgDays" | "licenceType" | "licences">, now: Date, accessLogged: boolean): PersonActivity["suggestion"] {
  if (!accessLogged) return undefined;
  const cutoff = now.getTime() - RECLAIM_DAYS * 86_400_000;
  const old = !p.createdOn || Date.parse(p.createdOn) < cutoff;
  if (old && (!p.lastSignIn || Date.parse(p.lastSignIn) < cutoff)) {
    return { kind: "reclaim", text: `No sign-in for ${RECLAIM_DAYS} days or more: the licence could go to someone else.` };
  }
  const full = [p.licenceType ?? "", ...(p.licences ?? [])].some((l) => l && !LIGHT_LICENCE.test(l));
  if (old && full && p.avgDays < LIGHT_DAYS) {
    return { kind: "light", text: `Active on under ${LIGHT_DAYS} days a month: a lighter licence (such as Team Members) may do, if their work fits it.` };
  }
  return undefined;
}

/** Most groups one aggregate query returns before Dataverse refuses to count them. */
const AGGREGATE_LIMIT = 50_000;

/** One month of sign-ins, counted by person and day of the month (one aggregate query). */
async function readMonth(client: DataverseClient, month: string): Promise<MonthRecord> {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const from = new Date(Date.UTC(y, m - 1, 1)).toISOString();
  const to = new Date(Date.UTC(y, m, 1)).toISOString();
  const fetch = `<fetch aggregate="true"><entity name="audit">` +
    `<attribute name="objectid" alias="u" groupby="true"/>` +
    `<attribute name="createdon" alias="d" groupby="true" dategrouping="day"/>` +
    `<attribute name="auditid" alias="n" aggregate="count"/>` +
    `<attribute name="createdon" alias="last" aggregate="max"/>` +
    `<filter><condition attribute="operation" operator="eq" value="4"/>` +
    `<condition attribute="createdon" operator="ge" value="${from}"/><condition attribute="createdon" operator="lt" value="${to}"/></filter>` +
    `</entity></fetch>`;
  const rec: MonthRecord = { month, people: {}, last: {} };
  let rows: Row[];
  try {
    rows = await client.getAll<Row>(`audits?fetchXml=${encodeURIComponent(fetch)}`);
  } catch (e) {
    if (!/AggregateQueryRecordLimit|0x8004E023|record limit/i.test((e as Error).message)) throw e;
    // Too many sign-ins to count in one go: read the records themselves, up to the limit.
    rec.capped = true;
    rows = (await client.getAll<Row>(`audits?$select=createdon,_objectid_value&$filter=operation eq 4 and createdon ge ${from} and createdon lt ${to}&$orderby=createdon desc`, AGGREGATE_LIMIT))
      .map((r) => ({ u: r._objectid_value, d: new Date(String(r.createdon)).getUTCDate(), n: 1, last: r.createdon }));
  }
  const days = new Map<string, Set<number>>();
  for (const r of rows) {
    const id = String(r.u ?? "").toLowerCase();
    if (!id) continue;
    const a = (rec.people[id] ??= { days: 0, signIns: 0 });
    a.signIns += Number(r.n ?? 0);
    const set = days.get(id) ?? new Set<number>();
    set.add(Number(r.d));
    days.set(id, set);
    const last = String(r.last ?? "");
    if (last && (!rec.last[id] || last > rec.last[id])) rec.last[id] = last;
  }
  for (const [id, set] of days) rec.people[id]!.days = set.size;
  return rec;
}

/** Whether "Log access" (user access auditing) is on in this environment. */
async function accessLogging(client: DataverseClient): Promise<boolean> {
  const r = await client.get<{ value: Row[] }>("organizations?$select=isauditenabled,isuseraccessauditenabled");
  const o = r.value[0] ?? {};
  return o.isauditenabled === true && o.isuseraccessauditenabled === true;
}

/**
 * One environment's user activity over the last `months` months (12 by default). Finished months already
 * kept in `store` aren't read again; newly read finished months are kept. Reads only (Dataverse).
 *
 * Called by: GET /api/useractivity.
 * @param licencesOf Optional: a person's tenant licences by sign-in name (from Microsoft Graph).
 */
export async function userActivity(client: DataverseClient, env: EnvConfig, o: { months?: number; now?: Date; store?: Store; licencesOf?: Map<string, string[]> } = {}): Promise<UserActivity> {
  const now = o.now ?? new Date();
  const months = monthsBack(now, Math.min(Math.max(o.months ?? 12, 1), 24));
  const current = monthKey(now);
  const collection = `useractivity|${new URL(env.url).host.toLowerCase()}`;
  const out: UserActivity = { env: env.name, url: env.url, months, accessLogged: false, people: [], capped: [], fromStore: [] };

  const [accessLogged, users, kept] = await Promise.all([
    accessLogging(client).catch(() => false),
    client.getAll<Row>("systemusers?$select=systemuserid,fullname,domainname,createdon,accessmode,applicationid,isdisabled,caltype"),
    o.store ? o.store.listRecords<MonthRecord>(collection, 100).catch(() => []) : Promise.resolve([])
  ]);
  out.accessLogged = accessLogged;
  const keptByMonth = new Map(kept.map((r) => [r.data.month, r.data]));

  const records: MonthRecord[] = [];
  try {
    for (const month of months) {
      const saved = month !== current ? keptByMonth.get(month) : undefined;
      if (saved) {
        records.push(saved);
        out.fromStore.push(month);
        continue;
      }
      const rec = await readMonth(client, month);
      records.push(rec);
      // A finished month won't change: keep it, so it's still there after the audit log has been cleared.
      if (month !== current && o.store && (Object.keys(rec.people).length || accessLogged)) await o.store.putRecord(collection, month, rec).catch(() => undefined);
    }
  } catch (e) {
    out.error = `Sign-ins couldn't be read: ${(e as Error).message.split("\n")[0]}`;
  }
  out.capped = records.filter((r) => r.capped).map((r) => r.month);

  // People who sign in themselves: enabled, not application users, not administrative or non-interactive accounts.
  const people = users.filter((u) => u.isdisabled !== true && !u.applicationid && (Number(u.accessmode ?? 0) === 0 || Number(u.accessmode) === 1));
  const finished = months.filter((m) => m !== current).slice(-3);
  out.people = people.map((u) => {
    const id = String(u.systemuserid).toLowerCase();
    const login = u.domainname ? String(u.domainname).toLowerCase() : undefined;
    const byMonth = months.map((m) => records.find((r) => r.month === m)?.people[id] ?? { days: 0, signIns: 0 });
    const lastSignIn = records.map((r) => r.last[id]).filter(Boolean).sort().at(-1);
    const recent = finished.map((m) => byMonth[months.indexOf(m)]!.days);
    const p: PersonActivity = {
      userId: id,
      name: String(u.fullname || u.domainname || u.systemuserid),
      login,
      licenceType: u["caltype@OData.Community.Display.V1.FormattedValue"] ? String(u["caltype@OData.Community.Display.V1.FormattedValue"]) : undefined,
      licences: login ? o.licencesOf?.get(login) : undefined,
      createdOn: u.createdon ? String(u.createdon) : undefined,
      lastSignIn,
      months: byMonth,
      avgDays: recent.length ? Math.round((recent.reduce((a, b) => a + b, 0) / recent.length) * 10) / 10 : 0
    };
    p.suggestion = out.error ? undefined : suggestionFor(p, now, accessLogged);
    return p;
  }).sort((a, b) => (a.suggestion ? 0 : 1) - (b.suggestion ? 0 : 1) || (a.lastSignIn ?? "").localeCompare(b.lastSignIn ?? "") || a.name.localeCompare(b.name));
  return out;
}

/** Hides people's names: Person 1, Person 2… with no sign-in names or user IDs. */
export function pseudonymiseActivity(r: UserActivity): UserActivity {
  return { ...r, people: r.people.map((p, i) => ({ ...p, name: `Person ${i + 1}`, login: undefined, userId: "" })) };
}

/** The activity as CSV (for the Excel download): one row per person, then days active in each month. */
export function activityCsv(reports: UserActivity[]): string {
  const months = reports[0]?.months ?? [];
  const head = ["Environment", "Person", "Sign-in name", "Licence type (environment)", "Licences (tenant)", "Last sign-in", "Average days active (last 3 months)", "Suggestion", ...months.map((m) => `Days active ${m}`), ...months.map((m) => `Sign-ins ${m}`)];
  const rows = reports.flatMap((r) => r.people.map((p) => [r.env, p.name, p.login ?? "", p.licenceType ?? "", (p.licences ?? []).join("; "), p.lastSignIn?.slice(0, 10) ?? "", String(p.avgDays), p.suggestion?.text ?? "", ...p.months.map((m) => String(m.days)), ...p.months.map((m) => String(m.signIns))]));
  return [head, ...rows].map((r) => r.map((c) => csvCell(c)).join(",")).join("\r\n");
}
