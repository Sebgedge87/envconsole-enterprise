/**
 * Demo mode's Customer Insights – Journeys: made-up marketing tables for UAT and production environments
 * (dev environments don't have it). Untidy on purpose: a journey in error, one ending within a week, one
 * stopped recently, a failed segment, a domain still pending and a quota near its limit.
 *
 * Where it's used: src/demo/demofetch.ts.
 */

const FV = "@OData.Community.Display.V1.FormattedValue";
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
const id = (n: number) => `0000c1a0-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** The tables, as the metadata read sees them. */
const TABLES: [string, string, string, string][] = [
  ["msdynmkt_journey", "msdynmkt_journeys", "msdynmkt_journeyid", "msdynmkt_journeyname"],
  ["msdynmkt_email", "msdynmkt_emails", "msdynmkt_emailid", "msdynmkt_name"],
  ["msdynmkt_sms", "msdynmkt_smses", "msdynmkt_smsid", "msdynmkt_name"],
  ["msdynmkt_segment", "msdynmkt_segments", "msdynmkt_segmentid", "msdynmkt_display_name"],
  ["msdynmkt_trigger", "msdynmkt_triggers", "msdynmkt_triggerid", "msdynmkt_title"],
  ["msdynmkt_compliancesettings3", "msdynmkt_compliancesettings3s", "msdynmkt_compliancesettings3id", "msdynmkt_name"],
  ["msdynmkt_contactpointconsent4", "msdynmkt_contactpointconsent4s", "msdynmkt_contactpointconsent4id", "msdynmkt_contactpointvalue"],
  ["msdynmkt_domainauthentication", "msdynmkt_domainauthentications", "msdynmkt_domainauthenticationid", "msdynmkt_domainname"],
  ["msdynmkt_quotalimit", "msdynmkt_quotalimits", "msdynmkt_quotalimitid", "msdynmkt_name"]
];

/** The marketing tables' metadata, for an environment that has them. */
export function cijTables(): Record<string, unknown>[] {
  return TABLES.map(([LogicalName, EntitySetName, PrimaryIdAttribute, PrimaryNameAttribute]) => ({ LogicalName, EntitySetName, PrimaryIdAttribute, PrimaryNameAttribute }));
}

const row = (t: string, n: number, name: string, status: string, modified: number, extra: Record<string, unknown> = {}) => {
  const [, , pid, pname] = TABLES.find((x) => x[0] === t)!;
  return { [pid]: id(n), [pname]: name, statuscode: 1, [`statuscode${FV}`]: status, modifiedon: day(modified), ...extra };
};

/**
 * Answers a Dataverse path for the marketing tables, or undefined when it isn't one. `untidy` adds the
 * problems (0 = tidy, 1 = untidy).
 */
export function demoCij(p: string, untidy: number): Response | undefined {
  const v = (value: unknown[], count?: number) => json({ value, ...(count === undefined ? {} : { "@odata.count": count }) });
  if (p.startsWith("EntityDefinitions(LogicalName='msdynmkt_journey')/Attributes")) return v(["msdynmkt_startdatetime", "msdynmkt_enddatetime", "msdynmkt_journeyname"].map((LogicalName) => ({ LogicalName, AttributeType: "DateTime" })));
  if (p.startsWith("EntityDefinitions(LogicalName='msdynmkt_quotalimit')/Attributes")) return v(["msdynmkt_used", "msdynmkt_limit"].map((LogicalName) => ({ LogicalName, AttributeType: "Integer" })));
  const messy = untidy >= 0.4;
  if (p.startsWith("msdynmkt_journeys")) return v([
    row("msdynmkt_journey", 1, "Welcome series", "Live", -12, { msdynmkt_startdatetime: day(-90) }),
    row("msdynmkt_journey", 2, "Spring trade show invitations", "Live", -5, { msdynmkt_startdatetime: day(-20), msdynmkt_enddatetime: day(4) }),
    row("msdynmkt_journey", 3, "Service renewal reminders", messy ? "Error" : "Live", -1, { msdynmkt_startdatetime: day(-60) }),
    row("msdynmkt_journey", 4, "Product recall notice", "Stopped", -3, { msdynmkt_startdatetime: day(-10) }),
    row("msdynmkt_journey", 5, "Webinar follow-up", "Completed", -40, { msdynmkt_startdatetime: day(-70), msdynmkt_enddatetime: day(-41) }),
    row("msdynmkt_journey", 6, "Newsletter (draft)", "Draft", -2)
  ]);
  if (p.startsWith("msdynmkt_emails")) return v([
    row("msdynmkt_email", 11, "Welcome email 1", "Ready to send", -30), row("msdynmkt_email", 12, "Welcome email 2", "Ready to send", -30),
    row("msdynmkt_email", 13, "Trade show invitation", "Ready to send", -21), row("msdynmkt_email", 14, "Renewal reminder", "Ready to send", -15),
    row("msdynmkt_email", 15, "Recall notice", "Ready to send", -4), row("msdynmkt_email", 16, "Newsletter December", "Draft", -2)
  ]);
  if (p.startsWith("msdynmkt_smses")) return v([row("msdynmkt_sms", 21, "Delivery window", "Ready to send", -8)]);
  if (p.startsWith("msdynmkt_segments")) return v([
    row("msdynmkt_segment", 31, "Customers in the UK", "Live", -6), row("msdynmkt_segment", 32, "Trade show prospects", "Live", -9),
    row("msdynmkt_segment", 33, "Lapsed service contracts", messy ? "Failed" : "Live", -1), row("msdynmkt_segment", 34, "Newsletter subscribers", "Draft", -2)
  ]);
  if (p.startsWith("msdynmkt_triggers")) return v([row("msdynmkt_trigger", 41, "Order shipped", "Ready to use", -50), row("msdynmkt_trigger", 42, "Contract renewed", "Ready to use", -20)]);
  if (p.startsWith("msdynmkt_compliancesettings3s")) return v([row("msdynmkt_compliancesettings3", 51, "Example Manufacturing (UK)", "Active", -200)]);
  if (p.startsWith("msdynmkt_contactpointconsent4s")) return v([], 18_420);
  if (p.startsWith("msdynmkt_domainauthentications")) return v([
    row("msdynmkt_domainauthentication", 61, "mail.example.com", "Authenticated", -150),
    row("msdynmkt_domainauthentication", 62, "news.example.com", messy ? "Pending" : "Authenticated", -3)
  ]);
  if (p.startsWith("msdynmkt_quotalimits")) return v([
    row("msdynmkt_quotalimit", 71, "Emails sent this month", "Active", -1, { msdynmkt_used: messy ? 86_000 : 41_000, msdynmkt_limit: 100_000 }),
    row("msdynmkt_quotalimit", 72, "Text messages this month", "Active", -1, { msdynmkt_used: 1_200, msdynmkt_limit: 10_000 })
  ]);
  return undefined;
}
