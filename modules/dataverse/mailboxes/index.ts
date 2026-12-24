/**
 * Mailbox and email health: every mailbox in a Dataverse environment with its approval and test
 * status, server-side synchronisation errors, and the email server profiles. Reads only.
 */
import { DATAVERSE, dataverseReader } from "../../../connectors/dataverse/index.js";
import type { Reader } from "../../../platform/connect/contract.js";
import { tablesWorkbook } from "../../../platform/documents/tableexport.js";
import { HttpError, type RouteHandler } from "../../../platform/http/server.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";

const F = "mailboxes";
/** Days of synchronisation errors read. */
export const ERROR_DAYS = 7;

/** The module's manifest. */
export const MAILBOXES_MANIFEST: ModuleManifest = {
  id: "mailboxes",
  version: "1.0.0",
  name: "Mailbox health",
  dependsOn: [],
  permissions: [{ id: "mailboxes.read", name: "See mailbox health", description: "See mailboxes, their approval and test status, synchronisation errors and email server profiles. Reads only." }],
  features: [{ id: F, name: "Mailbox health", plan: "essentials", useCases: ["mailboxes"] }],
  routes: [{ method: "GET", path: "/api/mailboxes/health", permission: "mailboxes.read", feature: F }],
  pages: [{ route: "#/mailboxes", title: "Mailbox health", group: "Health & monitoring", permission: "mailboxes.read", feature: F }],
  jobs: [],
  reports: [{ id: "mailboxes.health", name: "Mailbox health", audience: "internal", formats: ["xlsx"], feature: F, description: "Every mailbox's approval, test and synchronisation status, with recent errors.", page: "#/mailboxes", route: "/api/mailboxes/health", ask: { environment: "environment" } }],
  mcpTools: [],
  useCases: ["mailboxes"]
};

const STATUS: Record<number, string> = { 0: "Not run", 1: "Success", 2: "Failure" };
const APPROVAL: Record<number, string> = { 0: "Not asked", 1: "Approved", 2: "Waiting for approval", 3: "Rejected" };
const DELIVERY: Record<number, string> = { 0: "None", 1: "Microsoft Dynamics 365 for Outlook", 2: "Server-side synchronisation", 3: "Forward mailbox" };

/** One mailbox as the page shows it. */
export interface MailboxRow {
  id: string; name: string; email: string; active: boolean; forQueue: boolean; approval: string;
  incoming: string; outgoing: string; appointments: string; incomingVia: string; outgoingVia: string;
  profile: string; lastSync?: string; problem: "none" | "warning" | "error"; why: string[];
}

interface RawMailbox {
  mailboxid: string; name?: string; emailaddress?: string; statecode?: number; isforwardmailbox?: boolean; _regardingobjectid_value?: string;
  "_regardingobjectid_value@Microsoft.Dynamics.CRM.lookuplogicalname"?: string; emailrouteraccessapproval?: number; isemailaddressapprovedbyo365admin?: boolean;
  incomingemailstatus?: number; outgoingemailstatus?: number; actstatus?: number; incomingemaildeliverymethod?: number; outgoingemaildeliverymethod?: number;
  "_emailserverprofile_value@OData.Community.Display.V1.FormattedValue"?: string; lastsuccessfulsynccompletedon?: string; enabledforincomingemail?: boolean; enabledforoutgoingemail?: boolean;
}

/** One mailbox row from the Dataverse record, with what's wrong. Pure. */
export function toMailbox(m: RawMailbox, now = new Date()): MailboxRow {
  const why: string[] = [];
  const approved = m.emailrouteraccessapproval === 1 || m.isemailaddressapprovedbyo365admin === true;
  const sss = m.incomingemaildeliverymethod === 2 || m.outgoingemaildeliverymethod === 2;
  const active = m.statecode !== 1;
  if (active && sss && !approved) why.push("Email address not approved");
  if (m.incomingemailstatus === 2) why.push("Incoming email failing");
  if (m.outgoingemailstatus === 2) why.push("Outgoing email failing");
  if (m.actstatus === 2) why.push("Appointments, contacts and tasks failing");
  const synced = m.lastsuccessfulsynccompletedon ? Date.parse(m.lastsuccessfulsynccompletedon) : NaN;
  if (active && m.incomingemaildeliverymethod === 2 && (Number.isNaN(synced) || now.getTime() - synced > 86_400_000)) why.push(Number.isNaN(synced) ? "Never synchronised" : "Not synchronised for over a day");
  let problem: MailboxRow["problem"] = "none";
  if (why.some((w) => /failing|not approved/i.test(w))) problem = "error";
  else if (why.length) problem = "warning";
  return {
    id: m.mailboxid, name: m.name ?? m.emailaddress ?? m.mailboxid, email: m.emailaddress ?? "", active,
    forQueue: m["_regardingobjectid_value@Microsoft.Dynamics.CRM.lookuplogicalname"] === "queue", approval: APPROVAL[m.emailrouteraccessapproval ?? 0] ?? "Unknown",
    incoming: STATUS[m.incomingemailstatus ?? 0] ?? "Unknown", outgoing: STATUS[m.outgoingemailstatus ?? 0] ?? "Unknown", appointments: STATUS[m.actstatus ?? 0] ?? "Unknown",
    incomingVia: DELIVERY[m.incomingemaildeliverymethod ?? 0] ?? "Unknown", outgoingVia: DELIVERY[m.outgoingemaildeliverymethod ?? 0] ?? "Unknown",
    profile: m["_emailserverprofile_value@OData.Community.Display.V1.FormattedValue"] ?? "", ...(m.lastsuccessfulsynccompletedon ? { lastSync: m.lastsuccessfulsynccompletedon } : {}),
    problem, why
  };
}

/** One synchronisation error. */
export interface SyncError { at: string; mailbox: string; level: string; text: string }
/** One email server profile. */
export interface ServerProfile { id: string; name: string; type: string; active: boolean; incoming: string; outgoing: string }

const PROFILE_TYPE: Record<number, string> = { 0: "Exchange Server", 1: "Other (POP3/SMTP)", 3: "Exchange Server (hybrid)", 4: "Exchange Online" };

async function syncErrors(dv: Reader, now: Date): Promise<SyncError[]> {
  const since = new Date(now.getTime() - ERROR_DAYS * 86_400_000).toISOString();
  const rows = await dv.all<{ createdon: string; level?: number; text?: string; "_regardingobjectid_value@OData.Community.Display.V1.FormattedValue"?: string; "_regardingobjectid_value@Microsoft.Dynamics.CRM.lookuplogicalname"?: string }>(
    `tracelogs?$select=createdon,level,text,_regardingobjectid_value&$filter=createdon ge ${since} and level ge 2&$orderby=createdon desc`, 500
  ).catch(() => []);
  return rows.filter((r) => r["_regardingobjectid_value@Microsoft.Dynamics.CRM.lookuplogicalname"] === "mailbox").map((r) => ({
    at: r.createdon, mailbox: r["_regardingobjectid_value@OData.Community.Display.V1.FormattedValue"] ?? "", level: r.level === 3 ? "Error" : "Warning", text: (r.text ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 500)
  }));
}

/** Mailboxes, recent synchronisation errors and email server profiles for one environment. Reads only. */
export async function readMailboxes(dv: Reader, now = new Date()): Promise<{ mailboxes: MailboxRow[]; errors: SyncError[]; profiles: ServerProfile[] }> {
  const [raw, errors, profiles] = await Promise.all([
    dv.all<RawMailbox>("mailboxes?$select=mailboxid,name,emailaddress,statecode,isforwardmailbox,_regardingobjectid_value,emailrouteraccessapproval,isemailaddressapprovedbyo365admin,incomingemailstatus,outgoingemailstatus,actstatus,incomingemaildeliverymethod,outgoingemaildeliverymethod,_emailserverprofile_value,lastsuccessfulsynccompletedon", 20000),
    syncErrors(dv, now),
    dv.all<{ emailserverprofileid: string; name?: string; servertype?: number; statecode?: number; incomingserverlocation?: string; outgoingserverlocation?: string }>("emailserverprofiles?$select=emailserverprofileid,name,servertype,statecode,incomingserverlocation,outgoingserverlocation", 200).catch(() => [])
  ]);
  const order = { error: 0, warning: 1, none: 2 };
  return {
    mailboxes: raw.map((m) => toMailbox(m, now)).sort((a, b) => order[a.problem] - order[b.problem] || a.name.localeCompare(b.name)),
    errors,
    profiles: profiles.map((p) => ({ id: p.emailserverprofileid, name: p.name ?? "", type: PROFILE_TYPE[p.servertype ?? -1] ?? "Other", active: p.statecode !== 1, incoming: p.incomingserverlocation ?? "", outgoing: p.outgoingserverlocation ?? "" }))
  };
}

/** The module's route handlers. */
export const MAILBOXES_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/mailboxes/health": async (c) => {
    const env = await c.environment(c.query.get("environment"));
    if (env.kind !== "dataverse") throw new HttpError(400, "Mailbox health is for Dataverse environments.");
    const dv = dataverseReader(env.address, { ...(await c.systems()).use(DATAVERSE), headers: { prefer: 'odata.include-annotations="*",odata.maxpagesize=500' } });
    const r = await readMailboxes(dv);
    if (c.query.get("format") === "xlsx") {
      const file = tablesWorkbook(`Mailbox health · ${env.name}`, [
        { sheet: "Mailboxes", title: "Mailboxes", columns: ["Mailbox", "Email", "Queue", "Approval", "Incoming", "Outgoing", "Appointments", "Last synchronised", "Problems"], rows: r.mailboxes.map((m) => [m.name, m.email, m.forQueue ? "Yes" : "No", m.approval, m.incoming, m.outgoing, m.appointments, m.lastSync ?? "", m.why.join("; ")]) },
        { sheet: "Errors", title: `Synchronisation errors, last ${ERROR_DAYS} days`, columns: ["When", "Mailbox", "Level", "Detail"], rows: r.errors.map((e) => [e.at, e.mailbox, e.level, e.text]) },
        { sheet: "Server profiles", title: "Email server profiles", columns: ["Profile", "Type", "Active", "Incoming server", "Outgoing server"], rows: r.profiles.map((p) => [p.name, p.type, p.active ? "Yes" : "No", p.incoming, p.outgoing]) }
      ]);
      return { file, type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", name: `mailbox-health-${env.id}.xlsx` };
    }
    return { environment: { id: env.id, name: env.name }, errorDays: ERROR_DAYS, ...r };
  }
};
