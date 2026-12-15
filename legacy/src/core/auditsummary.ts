import type { DataverseClient } from "./dataverse.js";
import type { EnvConfig } from "./config.js";
import { getSystemAudit, listTableAudit, type SystemAudit } from "./audit.js";
import { esc, REPORT_CSS } from "./healthreport.js";

/**
 * Audit summary: a report of its own (separate from the health check, in the same branded HTML style)
 * about an environment's auditing:
 *
 * - the settings (auditing, sign-in logging, how long records are kept);
 * - sign-ins: when each enabled person last signed in, from the audit log's sign-in records, and who
 *   hasn't signed in for STALE_DAYS (accounts that may no longer be needed);
 * - changes in the period: how many creates, updates and deletes, by table, by person, and by person and
 *   table (with each person's user ID and email, and each table's logical name and type code);
 * - which key tables have auditing switched on;
 * - findings, rated Red / Amber / Info like the health check.
 *
 * Reads only. Dataverse counts at most 50,000 records in one summary (aggregate) query; above that the
 * breakdown comes from the latest records and says so. Where it's used: GET /api/audit/summary
 * (server/routes/audit.ts), the Audit page's "Audit summary report", `pcx audit summary`.
 */

/** People who haven't signed in for this many days are flagged. */
export const STALE_DAYS = 90;
/** Most sign-in records read (newest first) to find each person's last sign-in. */
export const MAX_SIGNIN_RECORDS = 50_000;
/** Records read for the breakdown when the period has more than Dataverse will count in one query. */
export const SAMPLE_RECORDS = 5_000;
/** Rows of the "by person and table" breakdown shown in the HTML report (the CSV has every row). */
export const PERSON_TABLE_ROWS = 200;
/** Tables whose changes matter most for security and data: auditing should be on for them. */
export const KEY_TABLES = ["account", "contact", "systemuser", "role", "team", "businessunit", "lead", "opportunity", "incident"];

/** One person and their sign-ins. */
export interface SignInPerson {
  name: string;
  /** Their sign-in name (user principal name). */
  login?: string;
  /** Their email address (the user record's primary email, or the sign-in name when there's none). */
  email?: string;
  /** Their user ID in Dataverse (systemuserid). */
  userId?: string;
  lastSignIn?: string;
  /** Sign-in records found in the last STALE_DAYS (Dataverse logs at most one per person per few hours). */
  signIns: number;
  /** When their user record was created (someone new may not have signed in yet). */
  createdOn?: string;
}

/** Who made changes in the period (a person, or an application or system account). */
export interface PersonChanges {
  name: string;
  email?: string;
  userId?: string;
  total: number;
}

/** One person's changes to one table in the period. */
export interface PersonTableChanges {
  name: string;
  email?: string;
  userId?: string;
  /** The table's logical name (e.g. account). */
  table: string;
  /** The table's display name (e.g. Account). */
  tableName: string;
  /** The table's object type code (e.g. 1), when known. */
  typeCode?: number;
  creates: number;
  updates: number;
  deletes: number;
  total: number;
}

/** Changes to one table in the period. */
export interface TableChanges {
  table: string;
  creates: number;
  updates: number;
  deletes: number;
  total: number;
}

/** One environment's audit summary. */
export interface AuditSummary {
  env: string;
  url: string;
  managed: boolean;
  ranAt: string;
  /** The period the changes cover, in days. */
  days: number;
  /** A chosen date range (start, and end not included), instead of "the last N days" up to now. */
  period?: { from: string; to: string };
  settings: SystemAudit;
  signIns: {
    people: SignInPerson[];
    /** Enabled people with no sign-in in STALE_DAYS (and created before then). */
    stale: SignInPerson[];
    recordsRead: number;
    capped: boolean;
    error?: string;
  };
  changes: {
    total: number;
    creates: number;
    updates: number;
    deletes: number;
    byTable: TableChanges[];
    /** The busiest people (at most 15). */
    byPerson: PersonChanges[];
    /** Every person and table with changes, busiest first. */
    byPersonTable: PersonTableChanges[];
    /** Above what Dataverse will count in one query: the breakdown is from the latest `sample` records. */
    capped: boolean;
    sample?: number;
    error?: string;
  };
  tables: { audited: number; total: number; key: { table: string; name: string; auditEnabled: boolean }[] };
  findings: { rag: "red" | "amber" | "info"; title: string; detail: string }[];
}

type Row = Record<string, unknown>;
const FV = "@OData.Community.Display.V1.FormattedValue";
const shown = (r: Row, k: string) => String(r[`${k}${FV}`] ?? r[k] ?? "");
const iso = (d: Date) => d.toISOString();

/** One group of changes: who, which table, which operation (1 create, 2 update, 3 delete), how many. */
interface ChangeGroup {
  userId: string;
  userName: string;
  table: string;
  op: number;
  n: number;
}

/** Changes in the period as groups, worked out from either Dataverse's counts or the latest records. */
interface Breakdown {
  byTable: TableChanges[];
  byPerson: PersonChanges[];
  byPersonTable: PersonTableChanges[];
}

/** Adds up change groups by table, by person, and by person and table. Pure. */
function breakdown(groups: ChangeGroup[]): Breakdown {
  const tables = new Map<string, TableChanges>();
  const people = new Map<string, PersonChanges>();
  const pairs = new Map<string, PersonTableChanges>();
  const add = (t: { creates: number; updates: number; deletes: number; total: number }, op: number, n: number) => {
    if (op === 1) t.creates += n; else if (op === 2) t.updates += n; else if (op === 3) t.deletes += n;
    t.total += n;
  };
  for (const g of groups) {
    const t = tables.get(g.table) ?? { table: g.table, creates: 0, updates: 0, deletes: 0, total: 0 };
    add(t, g.op, g.n);
    tables.set(g.table, t);
    const who = g.userId || g.userName;
    const p = people.get(who) ?? { name: g.userName, userId: g.userId || undefined, total: 0 };
    p.total += g.n;
    people.set(who, p);
    const key = `${who}|${g.table}`;
    const pt = pairs.get(key) ?? { name: g.userName, userId: g.userId || undefined, table: g.table, tableName: g.table, creates: 0, updates: 0, deletes: 0, total: 0 };
    add(pt, g.op, g.n);
    pairs.set(key, pt);
  }
  const busiest = <T extends { total: number }>(xs: Iterable<T>) => [...xs].sort((a, b) => b.total - a.total);
  return { byTable: busiest(tables.values()), byPerson: busiest(people.values()), byPersonTable: busiest(pairs.values()) };
}

/**
 * Changes in the period by person, table and operation, with one Dataverse aggregate query.
 * Returns undefined when the period has more records than Dataverse will count in one query.
 */
async function countChanges(client: DataverseClient, days: number, period?: { from: Date; to: Date }): Promise<Breakdown | undefined> {
  const when = period ? `<condition attribute="createdon" operator="ge" value="${iso(period.from)}"/><condition attribute="createdon" operator="lt" value="${iso(period.to)}"/>` : `<condition attribute="createdon" operator="last-x-days" value="${days}"/>`;
  const where = `<filter>${when}<condition attribute="operation" operator="in"><value>1</value><value>2</value><value>3</value></condition></filter>`;
  const inner = `<attribute name="userid" alias="u" groupby="true"/><attribute name="objecttypecode" alias="t" groupby="true"/><attribute name="operation" alias="o" groupby="true"/><attribute name="auditid" alias="n" aggregate="count"/>`;
  try {
    const rows = await client.getAll<Row>(`audits?fetchXml=${encodeURIComponent(`<fetch aggregate="true"><entity name="audit">${inner}${where}</entity></fetch>`)}`);
    return breakdown(rows.map((r) => ({ userId: String(r.u ?? "").toLowerCase(), userName: shown(r, "u") || "(unknown)", table: String(r.t ?? ""), op: Number(r.o), n: Number(r.n ?? 0) })));
  } catch (e) {
    // Too many records to count in one query (AggregateQueryRecordLimit): the caller samples instead.
    if (/AggregateQueryRecordLimit|0x8004E023|record limit/i.test((e as Error).message)) return undefined;
    throw e;
  }
}

/** The breakdown from the latest SAMPLE_RECORDS changes, when there are too many to count. */
async function sampleChanges(client: DataverseClient, since: Date, until?: Date): Promise<Breakdown & { read: number }> {
  const rows = await client.getAll<Row>(`audits?$select=objecttypecode,operation,_userid_value&$filter=createdon ge ${iso(since)}${until ? ` and createdon lt ${iso(until)}` : ""} and (operation eq 1 or operation eq 2 or operation eq 3)&$orderby=createdon desc`, SAMPLE_RECORDS);
  const groups = rows.map((r) => ({ userId: String(r._userid_value ?? "").toLowerCase(), userName: shown(r, "_userid_value") || "(unknown)", table: String(r.objecttypecode ?? ""), op: Number(r.operation), n: 1 }));
  return { ...breakdown(groups), read: rows.length };
}

/** A date as "1 Nov 2026". */
const dayText = (d: string) => new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
/**
 * A chosen range as "1 Nov 2026 and 30 Nov 2026". The browser sends its own midnights, so each end is
 * moved half a day inwards before the date is taken: the right days for any time zone.
 */
const rangeText = (p: { from: string; to: string }) => `${dayText(new Date(Date.parse(p.from) + 43_200_000).toISOString())} and ${dayText(new Date(Date.parse(p.to) - 43_200_000).toISOString())}`;
/** The changes' period: "over the last 30 days", or "between 1 Nov 2026 and 30 Nov 2026". */
const changesSpan = (r: AuditSummary) => (r.period ? `between ${rangeText(r.period)}` : `over the last ${r.days} days`);
/** The sign-ins' period, for headings: "90 days", or "1 Nov 2026 to 30 Nov 2026". */
const signInSpan = (r: AuditSummary) => (r.period ? rangeText(r.period).replace(" and ", " to ") : `${STALE_DAYS} days`);
/** The heading for people with no sign-in. */
const notSignedIn = (r: AuditSummary) => (r.period ? "Not signed in during the period" : `Not signed in for ${STALE_DAYS} days`);

/**
 * Reads one environment's audit summary. Reads only.
 *
 * Called by: GET /api/audit/summary and `pcx audit summary`.
 * @param days The period the changes cover (sign-ins always look back STALE_DAYS).
 * @param period A chosen date range instead: changes and sign-ins in it, and who didn't sign in during it.
 */
export async function auditSummary(client: DataverseClient, env: EnvConfig, o: { days?: number; now?: Date; period?: { from: Date; to: Date } } = {}): Promise<AuditSummary> {
  const period = o.period;
  const days = period ? Math.max(1, Math.round((period.to.getTime() - period.from.getTime()) / 86_400_000)) : o.days ?? 30;
  const now = o.now ?? new Date();
  const staleSince = period ? period.from : new Date(now.getTime() - STALE_DAYS * 86_400_000);
  const [settings, users, tableAudit] = await Promise.all([
    getSystemAudit(client),
    // Everyone, disabled too, so changes made by people since disabled still get their email.
    client.getAll<Row>("systemusers?$select=systemuserid,fullname,domainname,internalemailaddress,createdon,accessmode,applicationid,isdisabled"),
    listTableAudit(client).catch(() => [])
  ]);
  // People who sign in themselves (not application users, not administrative or non-interactive accounts).
  const people = users.filter((u) => u.isdisabled !== true && !u.applicationid && (Number(u.accessmode ?? 0) === 0 || Number(u.accessmode) === 1));
  const userById = new Map(users.map((u) => [String(u.systemuserid).toLowerCase(), u]));
  const emailOf = (u: Row | undefined) => (u ? String(u.internalemailaddress || u.domainname || "") || undefined : undefined);

  // Sign-ins: the audit log's "user access" records (operation 4), newest first, so the first seen is the latest.
  const signIns: AuditSummary["signIns"] = { people: [], stale: [], recordsRead: 0, capped: false };
  const last = new Map<string, { at: string; n: number }>();
  try {
    const rows = await client.getAll<Row>(`audits?$select=createdon,_objectid_value&$filter=operation eq 4 and createdon ge ${iso(staleSince)}${period ? ` and createdon lt ${iso(period.to)}` : ""}&$orderby=createdon desc`, MAX_SIGNIN_RECORDS + 1);
    signIns.capped = rows.length > MAX_SIGNIN_RECORDS;
    signIns.recordsRead = Math.min(rows.length, MAX_SIGNIN_RECORDS);
    for (const r of rows.slice(0, MAX_SIGNIN_RECORDS)) {
      const id = String(r._objectid_value ?? "").toLowerCase();
      const seen = last.get(id);
      if (seen) seen.n++;
      else last.set(id, { at: String(r.createdon), n: 1 });
    }
  } catch (e) {
    signIns.error = (e as Error).message.split("\n")[0];
  }
  signIns.people = people
    .map((u) => {
      const s = last.get(String(u.systemuserid).toLowerCase());
      return { name: String(u.fullname || u.domainname || u.systemuserid), login: u.domainname ? String(u.domainname) : undefined, email: emailOf(u), userId: String(u.systemuserid).toLowerCase(), lastSignIn: s?.at, signIns: s?.n ?? 0, createdOn: u.createdon ? String(u.createdon) : undefined };
    })
    .sort((a, b) => (b.lastSignIn ?? "").localeCompare(a.lastSignIn ?? "") || a.name.localeCompare(b.name));
  signIns.stale = settings.userAccessAudit && !signIns.error ? signIns.people.filter((p) => !p.lastSignIn && (!p.createdOn || p.createdOn < iso(staleSince))) : [];

  // Changes in the period: counted when Dataverse can, otherwise a breakdown of the latest ones.
  const changes: AuditSummary["changes"] = { total: 0, creates: 0, updates: 0, deletes: 0, byTable: [], byPerson: [], byPersonTable: [], capped: false };
  try {
    const counted = await countChanges(client, days, period);
    let used: Breakdown;
    if (counted) used = counted;
    else {
      const sample = await sampleChanges(client, period ? period.from : new Date(now.getTime() - days * 86_400_000), period?.to);
      used = sample;
      changes.capped = true;
      changes.sample = sample.read;
    }
    changes.byTable = used.byTable;
    const withEmail = <T extends { userId?: string }>(p: T): T & { email?: string } => ({ ...p, email: emailOf(userById.get(p.userId ?? "")) });
    changes.byPerson = used.byPerson.slice(0, 15).map(withEmail);
    changes.byPersonTable = used.byPersonTable.map(withEmail);
    for (const t of used.byTable) { changes.creates += t.creates; changes.updates += t.updates; changes.deletes += t.deletes; changes.total += t.total; }
  } catch (e) {
    changes.error = (e as Error).message.split("\n")[0];
  }

  const byName = new Map(tableAudit.map((t) => [t.logicalName, t]));
  const tables = {
    audited: tableAudit.filter((t) => t.auditEnabled).length,
    total: tableAudit.length,
    key: KEY_TABLES.filter((t) => byName.has(t)).map((t) => ({ table: t, name: byName.get(t)!.displayName, auditEnabled: byName.get(t)!.auditEnabled }))
  };
  const nameOf = (logical: string) => byName.get(logical)?.displayName;
  changes.byTable = changes.byTable.map((t) => ({ ...t, table: nameOf(t.table) ? `${nameOf(t.table)} (${t.table})` : t.table }));
  changes.byPersonTable = changes.byPersonTable.map((p) => ({ ...p, tableName: nameOf(p.table) ?? p.table, typeCode: byName.get(p.table)?.typeCode }));

  // Findings, rated like the health check.
  const findings: AuditSummary["findings"] = [];
  if (!settings.auditEnabled) findings.push({ rag: env.managed ? "red" : "amber", title: "Auditing is off", detail: "Changes to data and settings aren't being recorded, so there's no trail of who changed what. Turn auditing on (Audit page, or Power Platform admin centre › the environment › Auditing)." });
  if (!settings.userAccessAudit) findings.push({ rag: "amber", title: "Sign-in logging is off", detail: "Without it, there's no record of who signs in, so unused accounts (which still hold licences and access) can't be found. Turn on \"Log access\" in the environment's auditing settings." });
  if (!period && settings.retentionDays !== undefined && settings.retentionDays >= 0 && settings.retentionDays < STALE_DAYS)
    findings.push({ rag: "info", title: `Audit records are kept for ${settings.retentionDays} days`, detail: `Sign-ins older than that are gone, so people who last signed in ${settings.retentionDays}–${STALE_DAYS} days ago look as if they never did. Check against the data retention policy.` });
  if (signIns.stale.length) findings.push({ rag: "amber", title: `${signIns.stale.length} enabled ${signIns.stale.length === 1 ? "person hasn't" : "people haven't"} signed in ${period ? `between ${rangeText({ from: iso(period.from), to: iso(period.to) })}` : `for ${STALE_DAYS} days`}`, detail: "Check whether they still need access: disable accounts that are no longer used, and reassign their licences." });
  const keyOff = tables.key.filter((t) => !t.auditEnabled);
  if (settings.auditEnabled && keyOff.length) findings.push({ rag: "amber", title: `Auditing is off for ${keyOff.length} key table${keyOff.length === 1 ? "" : "s"}`, detail: `${keyOff.map((t) => t.name).join(", ")}. Changes to these matter most for security and data, so audit them.` });
  if (changes.deletes >= 1000) findings.push({ rag: "info", title: `${changes.deletes.toLocaleString("en-GB")} records deleted ${period ? `between ${rangeText({ from: iso(period.from), to: iso(period.to) })}` : `in ${days} days`}`, detail: "Check these were expected (clean-ups, integrations); the breakdown by table and person is below." });
  if (signIns.error) findings.push({ rag: "info", title: "Sign-ins couldn't be read", detail: signIns.error });
  if (changes.error) findings.push({ rag: "info", title: "Changes couldn't be counted", detail: changes.error });

  return { env: env.label ?? env.name, url: env.url, managed: env.managed, ranAt: now.toISOString(), days, ...(period ? { period: { from: iso(period.from), to: iso(period.to) } } : {}), settings, signIns, changes, tables, findings };
}

/** Days since a date, or "never". */
function ago(at: string | undefined, now: number): string {
  if (!at) return "never (in the log)";
  const d = Math.floor((now - Date.parse(at)) / 86_400_000);
  return d <= 0 ? "today" : d === 1 ? "yesterday" : `${d} days ago`;
}

/**
 * Audit summaries as one branded HTML report (prints to PDF), in the same style as the health check
 * report: a summary across environments, then each environment's findings, sign-ins, changes and
 * table auditing. Pure.
 *
 * Called by: GET /api/audit/summary (format html) and `pcx audit summary`.
 */
export function renderAuditHtml(reports: AuditSummary[], opts: { client?: string; preparedBy?: string; logoDataUri?: string } = {}): string {
  const date = new Date(reports[0]?.ranAt ?? Date.now()).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
  const now = Date.parse(reports[0]?.ranAt ?? new Date().toISOString());
  const pill = (r: "red" | "amber" | "info" | "green") => `<span class="rag ${r}">${{ red: "Red", amber: "Amber", info: "Info", green: "Green" }[r]}</span>`;
  const n = (v: number) => v.toLocaleString("en-GB");
  const onOff = (v: boolean) => (v ? "On" : "<strong>Off</strong>");
  /** Person, Email and User ID cells. */
  const who = (p: { name: string; email?: string; userId?: string }) => `<td>${esc(p.name)}</td><td class="mono">${esc(p.email ?? "")}</td><td class="mono small">${esc(p.userId ?? "")}</td>`;
  const WHO_HEAD = "<th>Person</th><th>Email</th><th>User ID</th>";
  const section = (r: AuditSummary) => `<h2>${esc(r.env)}</h2>
<p class="muted">${esc(r.url)} · ${r.managed ? "managed (test or production)" : "unmanaged (development)"} · read ${esc(new Date(r.ranAt).toUTCString())} · changes ${changesSpan(r)}, sign-ins over the last ${STALE_DAYS}</p>
<div class="tiles">
  <div class="tile"><div class="k">Changes recorded</div><div class="v">${r.changes.error ? "–" : `${r.changes.capped ? "&gt;" : ""}${n(r.changes.capped ? 50_000 : r.changes.total)}`}</div></div>
  <div class="tile"><div class="k">People signed in (${signInSpan(r)})</div><div class="v">${r.settings.userAccessAudit ? n(r.signIns.people.filter((p) => p.lastSignIn).length) : "–"}</div></div>
  <div class="tile"><div class="k">${notSignedIn(r)}</div><div class="v">${r.settings.userAccessAudit ? n(r.signIns.stale.length) : "–"}</div></div>
  <div class="tile"><div class="k">Tables audited</div><div class="v">${n(r.tables.audited)}<span class="muted small"> of ${n(r.tables.total)}</span></div></div>
</div>
<h3>Settings</h3>
<table><tbody>
<tr><th scope="row">Auditing</th><td>${onOff(r.settings.auditEnabled)}</td></tr>
<tr><th scope="row">Sign-in logging ("log access")</th><td>${onOff(r.settings.userAccessAudit)}</td></tr>
<tr><th scope="row">Records kept</th><td>${r.settings.retentionDays === undefined ? "Unknown" : r.settings.retentionDays < 0 ? "Forever" : `${r.settings.retentionDays} days`}</td></tr>
</tbody></table>
<h3>Findings</h3>
${r.findings.length ? r.findings.map((f) => `<section class="finding ${f.rag}"><div class="fhead">${pill(f.rag)}<h4>${esc(f.title)}</h4></div><p>${esc(f.detail)}</p></section>`).join("") : `<p>${pill("green")} No problems found.</p>`}
<h3>Sign-ins</h3>
${!r.settings.userAccessAudit ? `<p class="note">Sign-in logging is off, so there's no record of who signs in.</p>` : r.signIns.error ? `<p class="note">Couldn't be read: ${esc(r.signIns.error)}</p>` : `
<p class="muted">Each enabled person who signs in themselves (not application users), with their last sign-in ${r.period ? `between ${rangeText(r.period)}` : `in the last ${STALE_DAYS} days`}. Dataverse logs at most one sign-in per person every few hours.${r.signIns.capped ? ` Only the latest ${n(MAX_SIGNIN_RECORDS)} sign-in records were read.` : ""}</p>
${r.signIns.stale.length ? `<h4>${notSignedIn(r)} (${n(r.signIns.stale.length)})</h4><table><thead><tr>${WHO_HEAD}<th>Account created</th></tr></thead><tbody>${r.signIns.stale.map((p) => `<tr>${who(p)}<td>${p.createdOn ? esc(p.createdOn.slice(0, 10)) : ""}</td></tr>`).join("")}</tbody></table>` : ""}
<h4>Everyone</h4>
<table><thead><tr>${WHO_HEAD}<th>Last sign-in</th><th>Sign-ins (${signInSpan(r)})</th></tr></thead><tbody>${r.signIns.people.map((p) => `<tr>${who(p)}<td>${p.lastSignIn ? `${esc(p.lastSignIn.slice(0, 10))} <span class="muted small">(${ago(p.lastSignIn, now)})</span>` : `<span class="muted">${ago(undefined, now)}</span>`}</td><td>${n(p.signIns)}</td></tr>`).join("")}</tbody></table>`}
<h3>Changes ${changesSpan(r)}</h3>
${r.changes.error ? `<p class="note">Couldn't be counted: ${esc(r.changes.error)}</p>` : !r.changes.byTable.length ? `<p>No creates, updates or deletes recorded.</p>` : `
${r.changes.capped ? `<p class="note">More than 50,000 changes in the period, which is more than Dataverse counts in one query: the breakdown below is from the latest ${n(r.changes.sample ?? 0)}.</p>` : `<p class="muted">${n(r.changes.total)} changes: ${n(r.changes.creates)} created, ${n(r.changes.updates)} updated, ${n(r.changes.deletes)} deleted.</p>`}
<h4>By table</h4>
<table><thead><tr><th>Table</th><th>Created</th><th>Updated</th><th>Deleted</th><th>Total</th></tr></thead><tbody>${r.changes.byTable.slice(0, 30).map((t) => `<tr><td>${esc(t.table)}</td><td>${n(t.creates)}</td><td>${n(t.updates)}</td><td>${n(t.deletes)}</td><td><strong>${n(t.total)}</strong></td></tr>`).join("")}</tbody></table>
${r.changes.byTable.length > 30 ? `<p class="muted small">The 30 busiest of ${n(r.changes.byTable.length)} tables.</p>` : ""}
<h4>By person (busiest ${n(r.changes.byPerson.length)})</h4>
<table><thead><tr>${WHO_HEAD}<th>Changes</th></tr></thead><tbody>${r.changes.byPerson.map((p) => `<tr>${who(p)}<td>${n(p.total)}</td></tr>`).join("")}</tbody></table>
<h4>By person and table</h4>
<table><thead><tr>${WHO_HEAD}<th>Table</th><th>Logical name</th><th>Type code</th><th>Created</th><th>Updated</th><th>Deleted</th><th>Total</th></tr></thead><tbody>${r.changes.byPersonTable.slice(0, PERSON_TABLE_ROWS).map((p) => `<tr>${who(p)}<td>${esc(p.tableName)}</td><td class="mono">${esc(p.table)}</td><td>${p.typeCode ?? ""}</td><td>${n(p.creates)}</td><td>${n(p.updates)}</td><td>${n(p.deletes)}</td><td><strong>${n(p.total)}</strong></td></tr>`).join("")}</tbody></table>
${r.changes.byPersonTable.length > PERSON_TABLE_ROWS ? `<p class="muted small">The ${n(PERSON_TABLE_ROWS)} busiest of ${n(r.changes.byPersonTable.length)}; the CSV download has them all.</p>` : ""}`}
<h3>Key tables</h3>
<table><thead><tr><th>Table</th><th>Auditing</th></tr></thead><tbody>${r.tables.key.map((t) => `<tr><td>${esc(t.name)} <span class="mono muted">${esc(t.table)}</span></td><td>${t.auditEnabled ? "On" : "<strong>Off</strong>"}</td></tr>`).join("")}</tbody></table>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(opts.client ? `${opts.client} — ` : "")}Audit summary ${esc(date)}</title>
<style>
${REPORT_CSS}</style></head><body><main>
<div class="cover">
  <div>
    <div class="eyebrow">Audit summary</div>
    <h1>${esc(opts.client || "Dynamics 365 / Power Platform")}</h1>
    <p class="muted">${esc(date)} · ${reports.length} environment${reports.length === 1 ? "" : "s"}${opts.preparedBy ? ` · prepared by ${esc(opts.preparedBy)}` : ""}</p>
  </div>
  ${opts.logoDataUri ? `<img src="${esc(opts.logoDataUri)}" alt="${esc(opts.preparedBy ?? "")}">` : ""}
</div>
<h2 class="first">Summary</h2>
<table><thead><tr><th>Environment</th><th>Auditing</th><th>Sign-in logging</th><th>Kept</th><th>Changes (${reports[0] ? signInSpan(reports[0]).replace(String(STALE_DAYS), String(reports[0].days)) : "30 days"})</th><th>${reports[0] ? notSignedIn(reports[0]) : `Not signed in for ${STALE_DAYS} days`}</th><th>Findings</th></tr></thead><tbody>
${reports.map((r) => `<tr><th scope="row">${esc(r.env)}</th><td>${onOff(r.settings.auditEnabled)}</td><td>${onOff(r.settings.userAccessAudit)}</td><td>${r.settings.retentionDays === undefined ? "?" : r.settings.retentionDays < 0 ? "Forever" : `${r.settings.retentionDays} days`}</td><td>${r.changes.error ? "–" : `${r.changes.capped ? "&gt;50,000" : n(r.changes.total)}`}</td><td>${r.settings.userAccessAudit ? n(r.signIns.stale.length) : "–"}</td><td>${r.findings.filter((f) => f.rag !== "info").map((f) => pill(f.rag)).join(" ") || pill("green")}</td></tr>`).join("")}
</tbody></table>
${reports.map(section).join("")}
<h2>How this summary was made</h2>
<p>The console read each environment's auditing settings, its audit log (sign-in records and the creates, updates and deletes in the period) and its tables' auditing settings through the Dataverse Web API. Nothing was changed, and no field values from the audit log are included: only counts, who and when.</p>
<p class="note">This is separate from the system health check. Sign-ins rely on sign-in logging being on, and only go back as far as audit records are kept. Results reflect the permissions of the account used (reading the audit log needs the View Audit History privilege).</p>
</main></body></html>`;
}

/**
 * The reports with people's names replaced by "Person 1", "Person 2"…, and their sign-in names, email
 * addresses and user IDs left out, for the health check's "Hide people's names". The same person gets
 * the same number in every list and environment (matched by user ID, sign-in name, or name). Pure.
 *
 * Called by: GET /api/audit/summary?pseudo=1 (server/routes/audit.ts).
 */
export function pseudonymiseAudit(reports: AuditSummary[]): AuditSummary[] {
  const numbers = new Map<string, string>();
  const alias = (p: { name: string; login?: string; userId?: string }) => {
    const key = (p.userId || p.login || p.name).toLowerCase();
    if (!numbers.has(key)) numbers.set(key, `Person ${numbers.size + 1}`);
    return numbers.get(key)!;
  };
  const hide = <T extends { name: string; login?: string; email?: string; userId?: string }>(p: T): T => ({ ...p, name: alias(p), login: undefined, email: undefined, userId: undefined });
  return reports.map((r) => ({
    ...r,
    signIns: { ...r.signIns, people: r.signIns.people.map(hide), stale: r.signIns.stale.map(hide) },
    changes: { ...r.changes, byPerson: r.changes.byPerson.map(hide), byPersonTable: r.changes.byPersonTable.map(hide) }
  }));
}

/**
 * Audit summaries as one CSV, for filtering in Excel: a row for each person's sign-ins (Activity
 * "Sign-ins") and for each person's changes to each table (Activity "Changes"), with their user ID and
 * email, and the table's display name, logical name and type code. Pure.
 *
 * Called by: GET /api/audit/summary?format=csv and `pcx audit summary --format csv`.
 */
export function renderAuditCsv(reports: AuditSummary[]): string {
  const cell = (v: unknown) => {
    const s = String(v ?? "");
    // A leading = + - @ would make Excel run it as a formula.
    return `"${(/^[=+\-@]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
  };
  const head = ["Environment", "Activity", "Person", "Email", "User ID", "Table", "Logical name", "Type code", "Created", "Updated", "Deleted", "Changes", `Sign-ins (${reports[0] ? signInSpan(reports[0]) : `${STALE_DAYS} days`})`, "Last sign-in"];
  const rows: unknown[][] = [];
  for (const r of reports) {
    for (const p of r.signIns.people) rows.push([r.env, "Sign-ins", p.name, p.email, p.userId, "", "", "", "", "", "", "", p.signIns, p.lastSignIn ?? "never (in the log)"]);
    for (const p of r.changes.byPersonTable) rows.push([r.env, "Changes", p.name, p.email, p.userId, p.tableName, p.table, p.typeCode, p.creates, p.updates, p.deletes, p.total, "", ""]);
  }
  return [head, ...rows].map((row) => row.map(cell).join(",")).join("\r\n") + "\r\n";
}
