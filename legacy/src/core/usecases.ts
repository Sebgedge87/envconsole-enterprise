/**
 * The use-case audit: every page, report and add-on in the console, with the business function it
 * serves, who uses it, what it's for and the value it can show (money, time, risk, upsell or evidence
 * for the client). One list feeds docs/USE-CASES.md, docs/use-cases.xlsx (`pcx docs use-cases`), the
 * published use-case page and the team deck. test/usecases.test.ts checks every page and report has an
 * entry, so a new page can't be added without saying what it's for.
 */
import { buildXlsx, type XCell, type XSheet } from "./xlsx.js";

/** The business functions a feature can serve, in the order they're shown. */
export const FUNCTIONS = [
  "Sales support & ROI",
  "Presales",
  "Delivery",
  "Support & operations",
  "Governance & security",
  "Client success",
  "Practice leadership"
] as const;
export type BusinessFunction = (typeof FUNCTIONS)[number];

/** Who uses it: the role groups of the weekly digest (DIGEST_ROLES in core/digest.ts). */
export const WHO = ["Executive", "Commercial", "Consultancy", "Architecture", "Practice leadership", "Delivery", "Support and operations", "Business Central", "Data", "Finance"] as const;
export type RoleGroup = (typeof WHO)[number];

/** The kind of value a feature shows. */
export const VALUES = ["Money saved", "Time saved", "Risk reduced", "Upsell", "Client evidence", "Quality"] as const;
export type ValueKind = (typeof VALUES)[number];

/** One feature's use case. */
export interface UseCase {
  /** Stable ID; for a page, its route (#/id). */
  id: string;
  feature: string;
  /** The menu area, or "Add-on" for things that aren't a page. */
  area: string;
  /** The page route (#/route), when it is a page. */
  route?: string;
  /** Reports page catalogue IDs this entry covers (public/pages/reports.js). */
  reports?: string[];
  functions: BusinessFunction[];
  who: RoleGroup[];
  useCase: string;
  value: ValueKind[];
  /** The figure it can show and where it comes from. */
  evidence: string;
  audience: "Internal" | "Client" | "Both";
  /** What's missing or weak, if anything. */
  gaps?: string;
}

const S: BusinessFunction = "Sales support & ROI", P: BusinessFunction = "Presales", D: BusinessFunction = "Delivery", O: BusinessFunction = "Support & operations", G: BusinessFunction = "Governance & security", C: BusinessFunction = "Client success", L: BusinessFunction = "Practice leadership";

/** Every feature's use case, by menu area. */
export const USE_CASES: UseCase[] = [
  // Overview and alerts
  { id: "overview", route: "overview", feature: "Overview", area: "Overview", functions: [O, C], who: ["Support and operations", "Delivery", "Practice leadership"], useCase: "Start the day: every environment's health, alerts, failures and changes on one screen.", value: ["Time saved", "Risk reduced"], evidence: "Counts of red checks, failed runs and alerts per environment.", audience: "Internal" },
  { id: "alerts", route: "alerts", reports: ["envhealth"], feature: "Alerts", area: "Overview", functions: [O], who: ["Support and operations"], useCase: "Hear about failing flows, plug-ins, jobs and expiring items before the client does, with Teams posts.", value: ["Risk reduced", "Time saved"], evidence: "Alerts raised and the date each was first seen (alert history).", audience: "Internal" },
  { id: "environments", route: "environments", feature: "Manage environments", area: "Overview", functions: [D, O], who: ["Delivery", "Support and operations"], useCase: "Add and label each client's environments once, so every page can read them.", value: ["Time saved"], evidence: "None on its own (set-up).", audience: "Internal" },
  { id: "area", route: "area", feature: "Area overviews", area: "Overview", functions: [O], who: ["Support and operations", "Consultancy"], useCase: "Find the right page for a job from a tile per page.", value: ["Time saved"], evidence: "None on its own (navigation).", audience: "Internal" },

  // Monitoring
  { id: "runs", route: "runs", feature: "Run history", area: "Monitoring", functions: [O], who: ["Support and operations", "Consultancy"], useCase: "See every failed flow run and plug-in error with the error behind it, to fix the cause.", value: ["Time saved", "Risk reduced"], evidence: "Failures by day and by flow; success rate over time (Improvements).", audience: "Internal" },
  { id: "recordruns", route: "recordruns", feature: "Flow runs for a record", area: "Monitoring", functions: [O], who: ["Support and operations"], useCase: "Answer \"what happened to this record?\" from a support ticket without opening each flow.", value: ["Time saved"], evidence: "Runs found for the record and where each stopped.", audience: "Internal" },
  { id: "jobs", route: "jobs", reports: ["jobs"], feature: "Background jobs", area: "Monitoring", functions: [O], who: ["Support and operations"], useCase: "Clear failed, suspended and stuck system jobs that slow the environment.", value: ["Risk reduced", "Quality"], evidence: "Failed and waiting job counts before and after.", audience: "Internal" },
  { id: "healthtrend", route: "healthtrend", feature: "Health trends", area: "Monitoring", functions: [C, S], who: ["Commercial", "Practice leadership", "Support and operations"], useCase: "Show a client their health score going up month by month.", value: ["Client evidence"], evidence: "Health score and red/amber counts by month, per area.", audience: "Both" },
  { id: "usage", route: "usage", reports: ["usage"], feature: "Usage & performance", area: "Monitoring", functions: [C, S, O], who: ["Commercial", "Support and operations", "Architecture"], useCase: "Prove adoption (sign-ins a month) and speed (page load) and find the slowest forms to fix.", value: ["Client evidence", "Upsell"], evidence: "Distinct users and sign-ins a month; average and 95% page load; slowest forms and views.", audience: "Both", gaps: "Page load needs the client's Application Insights connected." },
  { id: "improvements", route: "improvements", reports: ["improvements"], feature: "Improvements", area: "Monitoring", functions: [S, C], who: ["Commercial", "Executive", "Finance", "Practice leadership"], useCase: "Show what the service has improved: score, checks fixed, licences freed, page load and time saved.", value: ["Money saved", "Time saved", "Client evidence"], evidence: "Licences freed × licence cost; hours saved from checks fixed (an estimate, set in Settings).", audience: "Internal" },
  { id: "value", route: "value", reports: ["value"], feature: "Value delivered", area: "Monitoring", functions: [S, C], who: ["Commercial", "Executive", "Finance", "Practice leadership"], useCase: "Show a client the return on the service in one report: money a year from licences freed and time saved, issues fixed and faster pages.", value: ["Money saved", "Time saved", "Client evidence"], evidence: "Licences freed × licence cost, plus hours saved × hourly rate (both from Settings, labelled as estimates); checks fixed; page load change.", audience: "Client" },
  { id: "expiring", route: "expiring", reports: ["expiring"], feature: "Expiring & broken", area: "Monitoring", functions: [O, G], who: ["Support and operations"], useCase: "Renew secrets and certificates and fix broken connections before an integration stops.", value: ["Risk reduced"], evidence: "Items caught before their expiry date, with where to fix each.", audience: "Internal" },
  { id: "monitoring", route: "monitoring", feature: "Scheduled monitoring", area: "Monitoring", functions: [O], who: ["Support and operations"], useCase: "Run the checks on a schedule so nobody has to remember to.", value: ["Time saved", "Risk reduced"], evidence: "Runs completed and changes reported.", audience: "Internal" },
  { id: "azure", route: "azure", feature: "Azure", area: "Monitoring", functions: [O, G], who: ["Support and operations", "Architecture"], useCase: "See the Azure resources an environment depends on, read-only, and their alerts.", value: ["Risk reduced"], evidence: "Resources, Key Vault expiry and firing alerts.", audience: "Internal" },

  // Reviews
  { id: "health", route: "health", reports: ["health"], feature: "Health check", area: "Reviews", functions: [P, S, C, D], who: ["Consultancy", "Architecture", "Commercial", "Practice leadership"], useCase: "Win and keep work: a read-only review of a client's environment rated Red, Amber, Green with recommendations, as a Word draft.", value: ["Upsell", "Client evidence", "Risk reduced"], evidence: "Red and amber findings with evidence; each is a piece of remediation work to quote.", audience: "Both" },
  { id: "risks", route: "risks", feature: "Risk & tech debt register", area: "Reviews", functions: [P, S, G], who: ["Architecture", "Commercial", "Executive", "Practice leadership"], useCase: "Turn findings into costed risks (FAIR) so a client can see the money at stake and prioritise.", value: ["Upsell", "Risk reduced", "Client evidence"], evidence: "Expected annual loss per risk and for the portfolio (FAIR simulation).", audience: "Both" },
  { id: "checklist", route: "checklist", feature: "Build checklist", area: "Reviews", functions: [D, L], who: ["Delivery", "Consultancy"], useCase: "Check a new build against the practice's standards before go-live, and fix what can be fixed.", value: ["Quality", "Time saved"], evidence: "Checklist items passed and fixed.", audience: "Internal" },
  { id: "monthly", route: "monthly", reports: ["monthly"], feature: "Monthly audits", area: "Reviews", functions: [C, O], who: ["Commercial", "Support and operations", "Practice leadership"], useCase: "One full audit a month per environment, with a technical and a customer-success message.", value: ["Client evidence"], evidence: "Score and change, what changed, sign-ins, storage and page load for the month.", audience: "Both" },
  { id: "service", reports: ["service"], feature: "Service report (client)", area: "Reviews", functions: [C, S], who: ["Commercial", "Practice leadership"], useCase: "Send the client one monthly report on health, changes, improvements, usage and what's coming.", value: ["Client evidence"], evidence: "Brings together the monthly audit, improvements and release wave.", audience: "Client" },
  { id: "digest", route: "digest", reports: ["digest"], feature: "Weekly digest", area: "Reviews", functions: [L, C], who: ["Practice leadership", "Consultancy", "Commercial", "Executive"], useCase: "Keep every role current on Microsoft changes, with a version per department and per client.", value: ["Time saved", "Upsell"], evidence: "Act-by dates and retirements flagged per department; new features to pitch.", audience: "Both" },
  { id: "releasewave", route: "releasewave", reports: ["releasewave"], feature: "Release wave impact", area: "Reviews", functions: [C, S, D], who: ["Consultancy", "Commercial", "Architecture"], useCase: "Tell a client which Microsoft changes turn on by themselves and touch their own components, before they land.", value: ["Risk reduced", "Upsell", "Client evidence"], evidence: "Features that turn on automatically, by date, with the client's components affected.", audience: "Client" },
  { id: "messagecenter", feature: "Message Center", area: "Add-on", functions: [O, L], who: ["Support and operations", "Practice leadership"], useCase: "Read Microsoft's confirmed changes and act-by dates, split by department.", value: ["Risk reduced"], evidence: "Act-by items flagged in time.", audience: "Internal" },

  // Solutions
  { id: "solutions", route: "solutions", feature: "Installed solutions", area: "Solutions", functions: [D, O], who: ["Delivery", "Consultancy"], useCase: "See every solution and version in every environment.", value: ["Time saved"], evidence: "Version differences between environments.", audience: "Internal" },
  { id: "appsfeatures", route: "appsfeatures", reports: ["appsfeatures"], feature: "Apps & features", area: "Solutions", functions: [P, S, D], who: ["Consultancy", "Commercial", "Architecture"], useCase: "Know which Microsoft apps and features a client has and uses, to spot unused capability to sell or switch on.", value: ["Upsell"], evidence: "Apps installed and features on or off, side by side.", audience: "Internal" },
  { id: "envcompare", route: "envcompare", reports: ["envcompare"], feature: "Environment compare", area: "Solutions", functions: [D, O], who: ["Delivery", "Consultancy", "Architecture"], useCase: "Find every difference between two environments before a release or after an incident.", value: ["Time saved", "Risk reduced"], evidence: "Differences per section.", audience: "Internal" },
  { id: "compare", route: "compare", feature: "Solution compare", area: "Solutions", functions: [D], who: ["Delivery", "Consultancy"], useCase: "See what's missing or different in a solution between two environments.", value: ["Quality"], evidence: "Components missing or different.", audience: "Internal" },
  { id: "checker", route: "checker", feature: "Solution checker", area: "Solutions", functions: [D, L], who: ["Delivery", "Architecture"], useCase: "Fix Microsoft's Solution Checker issues worst first.", value: ["Quality"], evidence: "Issues by severity.", audience: "Internal" },
  { id: "dependencies", route: "dependencies", feature: "Dependency impact", area: "Solutions", functions: [D], who: ["Delivery", "Consultancy"], useCase: "Check what depends on a component before changing or removing it.", value: ["Risk reduced"], evidence: "Dependent components.", audience: "Internal" },
  { id: "readiness", route: "readiness", feature: "Deployment readiness", area: "Solutions", functions: [D], who: ["Delivery"], useCase: "Confirm a solution is ready to deploy from one environment to another.", value: ["Risk reduced", "Quality"], evidence: "Blocking and warning items before deployment.", audience: "Internal" },
  { id: "baselines", route: "baselines", feature: "Environment snapshots", area: "Solutions", functions: [D, O], who: ["Delivery", "Support and operations"], useCase: "Snapshot an environment to compare against later (for example before and after a release).", value: ["Risk reduced"], evidence: "Processes switched on or off since the snapshot.", audience: "Internal" },
  { id: "layers", route: "layers", reports: ["layers"], feature: "Unmanaged layers", area: "Solutions", functions: [D, G], who: ["Delivery", "Architecture"], useCase: "Find changes made directly in an environment on top of a managed solution.", value: ["Quality", "Risk reduced"], evidence: "Unmanaged layers per solution.", audience: "Internal" },
  { id: "discovery", route: "discovery", reports: ["discovery"], feature: "Configuration discovery", area: "Solutions", functions: [G, O], who: ["Support and operations", "Architecture"], useCase: "Know what is configured, what changed and who changed it, and anything not on the approved list.", value: ["Risk reduced"], evidence: "Unapproved items; changes by person.", audience: "Internal" },
  { id: "changes", route: "changes", reports: ["changes"], feature: "What changed", area: "Solutions", functions: [O, G], who: ["Support and operations"], useCase: "See what changed each day, to link an incident to a change.", value: ["Time saved"], evidence: "Changes per day by kind.", audience: "Internal" },
  { id: "config", route: "config", feature: "Connections & variables", area: "Solutions", functions: [D, O], who: ["Delivery"], useCase: "Check environment variables and connection references in every environment.", value: ["Risk reduced"], evidence: "Missing or different values.", audience: "Internal" },

  // Data and automation
  { id: "components", route: "components", feature: "Flows & plugins on/off", area: "Data & automation", functions: [O, D], who: ["Support and operations", "Delivery"], useCase: "Switch flows, workflows, business rules and plug-in steps on or off, with a reason logged.", value: ["Time saved"], evidence: "Changes logged with who and why.", audience: "Internal" },
  { id: "plugins", route: "plugins", feature: "Plugin & integration checks", area: "Data & automation", functions: [G, D], who: ["Architecture", "Delivery"], useCase: "Find secrets and fixed addresses in plug-in code and check integration set-up.", value: ["Risk reduced"], evidence: "Secrets and hard-coded addresses found.", audience: "Internal" },
  { id: "powerpages", route: "powerpages", reports: ["powerpages"], feature: "Power Pages sites", area: "Data & automation", functions: [G, C, P], who: ["Architecture", "Consultancy"], useCase: "Check a public site's security (anonymous access, table permissions, Web API) and its changes.", value: ["Risk reduced", "Upsell"], evidence: "Red and amber site findings.", audience: "Both", gaps: "Excel only; no client-ready version." },
  { id: "handover", route: "handover", feature: "Connection handover", area: "Data & automation", functions: [O], who: ["Support and operations"], useCase: "Move a leaver's flows onto another account's connections so nothing stops.", value: ["Risk reduced", "Time saved"], evidence: "Flows moved.", audience: "Internal" },
  { id: "datamodel", route: "datamodel", feature: "Data model", area: "Data & automation", functions: [P, D], who: ["Architecture", "Consultancy", "Data"], useCase: "Check a list of tables and draw their relationships, for design or a data migration.", value: ["Time saved"], evidence: "Tables found and relationships.", audience: "Internal" },
  { id: "drift", route: "drift", feature: "Data model drift", area: "Data & automation", functions: [D], who: ["Delivery", "Data"], useCase: "Find tables and columns that differ between two environments.", value: ["Quality"], evidence: "Differences found.", audience: "Internal" },
  { id: "cascade", route: "cascade", feature: "Delete & update check", area: "Data & automation", functions: [O, D], who: ["Support and operations", "Data"], useCase: "See what a bulk delete or update would also delete, clear or block, before running it.", value: ["Risk reduced"], evidence: "Records affected by cascade.", audience: "Internal" },

  // Security and users
  { id: "security", route: "security", feature: "Security roles", area: "Security & users", functions: [G], who: ["Architecture", "Support and operations"], useCase: "See who has which roles and how roles differ between environments.", value: ["Risk reduced"], evidence: "Privileged role holders.", audience: "Internal" },
  { id: "rolebuilder", route: "rolebuilder", feature: "Role builder", area: "Security & users", functions: [D], who: ["Delivery", "Consultancy"], useCase: "Build and update security roles from a spreadsheet instead of clicking through each.", value: ["Time saved"], evidence: "Roles created or updated from the workbook.", audience: "Internal" },
  { id: "usersettings", route: "usersettings", feature: "User settings", area: "Security & users", functions: [D, O], who: ["Delivery", "Support and operations"], useCase: "Apply regional formats, time zone and language to many users at once.", value: ["Time saved"], evidence: "Users updated.", audience: "Internal" },
  { id: "audit", route: "audit", feature: "Audit", area: "Security & users", functions: [G], who: ["Architecture", "Support and operations"], useCase: "Check auditing is on where the client needs it.", value: ["Risk reduced"], evidence: "Tables and columns without auditing.", audience: "Internal" },
  { id: "auditexplorer", route: "auditexplorer", feature: "Audit explorer", area: "Security & users", functions: [G, O], who: ["Support and operations"], useCase: "Answer \"who changed or deleted this?\" for a person or the environment.", value: ["Time saved", "Risk reduced"], evidence: "Changes by person and period.", audience: "Internal" },
  { id: "useractivity", route: "useractivity", reports: ["useractivity"], feature: "User activity", area: "Security & users", functions: [S, C, G], who: ["Commercial", "Finance", "Support and operations"], useCase: "See licences against real use each month: who to remove or move to a cheaper licence.", value: ["Money saved", "Client evidence"], evidence: "Licences unused or lightly used, by month.", audience: "Both" },

  // Tenant
  { id: "governance", route: "governance", feature: "Tenant environments & DLP", area: "Tenant", functions: [G], who: ["Architecture", "Support and operations"], useCase: "See every environment in the tenant and its data loss prevention policies.", value: ["Risk reduced"], evidence: "Environments without a DLP policy.", audience: "Internal" },
  { id: "licences", route: "licences", reports: ["reclaim"], feature: "Licences & activity (licences to reclaim)", area: "Tenant", functions: [S, C], who: ["Commercial", "Finance", "Executive"], useCase: "The ROI headline: licences that can be reclaimed or downgraded, priced per month and year.", value: ["Money saved", "Client evidence"], evidence: "Licences to reclaim × licence cost a month (Settings › Improvements).", audience: "Both" },
  { id: "capacity", route: "capacity", feature: "Capacity", area: "Tenant", functions: [O, S], who: ["Support and operations", "Commercial", "Finance"], useCase: "Track storage use and growth, to clean up before buying more capacity.", value: ["Money saved", "Risk reduced"], evidence: "Database, file and log storage and growth a month.", audience: "Both", gaps: "No price per GB yet, so storage savings aren't in money." },

  // Business Central
  { id: "bc", route: "bc", reports: ["bc"], feature: "Business Central environments & apps", area: "Business Central", functions: [O, D], who: ["Business Central"], useCase: "See each BC environment's version, next update and apps.", value: ["Risk reduced"], evidence: "Updates due and apps out of date.", audience: "Internal" },
  { id: "bchealth", route: "bchealth", feature: "BC health check", area: "Business Central", functions: [P, C, S], who: ["Business Central", "Commercial"], useCase: "A Red, Amber, Green review of a client's Business Central, to win and keep BC work.", value: ["Upsell", "Client evidence"], evidence: "BC score and findings; job queue failures.", audience: "Both" },
  { id: "bcusers", route: "bcusers", feature: "BC users & permissions", area: "Business Central", functions: [G, S], who: ["Business Central", "Commercial"], useCase: "See who has SUPER and which permission sets, per company.", value: ["Risk reduced", "Money saved"], evidence: "Users with SUPER; unused BC users.", audience: "Internal" },
  { id: "bccompare", route: "bccompare", feature: "Compare BC environments", area: "Business Central", functions: [D], who: ["Business Central"], useCase: "Compare versions, apps and permissions between two BC environments.", value: ["Quality"], evidence: "Differences found.", audience: "Internal" },

  // SharePoint
  { id: "sp", route: "sp", reports: ["sp"], feature: "SharePoint sites & storage", area: "SharePoint", functions: [O, S], who: ["Support and operations", "Commercial"], useCase: "See storage and folder sizes per site, to clean up before buying storage.", value: ["Money saved"], evidence: "Storage used per site and library.", audience: "Both" },
  { id: "spaccess", route: "spaccess", feature: "SharePoint access & sharing", area: "SharePoint", functions: [G], who: ["Support and operations", "Architecture"], useCase: "Find \"Anyone\" links, guests and folders with their own permissions.", value: ["Risk reduced"], evidence: "Anyone links, guests and unique permissions.", audience: "Both" },
  { id: "sphealth", route: "sphealth", feature: "SharePoint health check", area: "SharePoint", functions: [P, C], who: ["Consultancy", "Commercial"], useCase: "A Red, Amber, Green review of a client's SharePoint.", value: ["Upsell", "Client evidence"], evidence: "SharePoint score and findings.", audience: "Both" },

  // Console
  { id: "reports", route: "reports", feature: "Reports", area: "Console", functions: [C, S], who: ["Commercial", "Consultancy", "Support and operations"], useCase: "Generate any report when needed, without knowing which page or command makes it.", value: ["Time saved"], evidence: "Recent list of reports generated.", audience: "Internal" },
  { id: "activity", route: "activity", feature: "Console activity", area: "Console", functions: [G], who: ["Practice leadership", "Support and operations"], useCase: "Show every change made through the console, with who and why.", value: ["Risk reduced", "Client evidence"], evidence: "Changes with reasons.", audience: "Both" },
  { id: "approvals", route: "approvals", feature: "Approvals", area: "Console", functions: [G], who: ["Practice leadership"], useCase: "Make risky changes to production wait for an admin's approval.", value: ["Risk reduced"], evidence: "Changes approved or refused.", audience: "Internal" },
  { id: "access", route: "access", reports: ["access"], feature: "Console access", area: "Console", functions: [G], who: ["Practice leadership"], useCase: "See who signed in to the console with which role.", value: ["Risk reduced"], evidence: "Sign-ins and roles.", audience: "Internal" },
  { id: "cli", route: "cli", feature: "CLI", area: "Console", functions: [D, O], who: ["Delivery", "Support and operations"], useCase: "Run pcx commands from the browser.", value: ["Time saved"], evidence: "None on its own.", audience: "Internal" },
  { id: "help", route: "help", feature: "Help", area: "Console", functions: [L], who: ["Consultancy", "Delivery"], useCase: "Learn a page from the user guide without leaving the console.", value: ["Time saved"], evidence: "None on its own.", audience: "Internal" },
  { id: "settings", route: "settings", feature: "Settings", area: "Console", functions: [L], who: ["Practice leadership"], useCase: "Set licence cost, hourly rate, health score weights and the menu.", value: ["Quality"], evidence: "The inputs behind every money and time figure.", audience: "Internal" },
  { id: "register", route: "register", feature: "Tech debt register (old address)", area: "Reviews", functions: [P], who: ["Architecture"], useCase: "Opens the Risk & tech debt register (kept for old links).", value: ["Quality"], evidence: "See Risk & tech debt register.", audience: "Internal" },

  // Add-ons (not pages)
  { id: "assistant", feature: "Assistant panel", area: "Add-on", functions: [O, S, C], who: ["Support and operations", "Commercial", "Consultancy"], useCase: "Ask questions in plain words (\"what's red in PROD?\", \"what expires this month?\") and get answers from the console's data.", value: ["Time saved"], evidence: "Answers with the pages they came from.", audience: "Internal" },
  { id: "mcp", feature: "MCP connector (Claude, Copilot Studio)", area: "Add-on", functions: [O, L], who: ["Practice leadership", "Support and operations"], useCase: "Use the console's read-only data from Claude or a Teams agent.", value: ["Time saved"], evidence: "None on its own.", audience: "Internal" },
  { id: "demo", feature: "Demo mode", area: "Add-on", functions: [S, P], who: ["Commercial", "Consultancy"], useCase: "Show a prospect the whole console with made-up data, with no client data on screen.", value: ["Upsell"], evidence: "A full demo in minutes, with nothing real read.", audience: "Client" },
  { id: "pagetest", feature: "Page-open test", area: "Add-on", functions: [O, C], who: ["Support and operations", "Architecture"], useCase: "Time real page opens from a PC, to prove a performance fix.", value: ["Client evidence"], evidence: "Seconds to open, before and after.", audience: "Both" }
];

/** The Excel sheets: all features, then one per function. */
function sheets(): XSheet[] {
  const head = ["Feature", "Area", "Functions", "Who", "Use case", "Value", "Evidence (what it can show)", "Audience", "Gaps", "Page"].map((v) => ({ v, s: "head" as const }));
  const row = (u: UseCase): XCell[] => [u.feature, u.area, u.functions.join(", "), u.who.join(", "), { v: u.useCase, s: "wrap" }, u.value.join(", "), { v: u.evidence, s: "wrap" }, u.audience, u.gaps ?? "", u.route ? `#/${u.route}` : ""];
  const widths = [30, 18, 28, 30, 60, 24, 50, 10, 36, 16];
  const all: XSheet = { name: "All features", rows: [head, ...USE_CASES.map(row)], widths, freezeRow: 2, filter: `A1:J${USE_CASES.length + 1}` };
  return [all, ...FUNCTIONS.map((f) => {
    const list = USE_CASES.filter((u) => u.functions.includes(f));
    return { name: f.replace("&", "and").slice(0, 31), rows: [head, ...list.map(row)], widths, freezeRow: 2, filter: `A1:J${list.length + 1}` };
  })];
}

/** docs/use-cases.xlsx. */
export function useCasesXlsx(): Buffer {
  return buildXlsx(sheets(), { title: "Env Console use cases" });
}

const cell = (s: string) => s.replace(/\|/g, "\\|");

/** docs/USE-CASES.md: a table per function, the ROI evidence and the gaps. */
export function useCasesMarkdown(): string {
  const out: string[] = [
    "# Use cases by business function",
    "",
    "What each part of the console is for, who uses it, and the value it can show. Generated from `src/core/usecases.ts` by `pcx docs use-cases`; edit that file, not this one.",
    "",
    `${USE_CASES.length} features. A feature can serve more than one function.`,
    ""
  ];
  for (const f of FUNCTIONS) {
    const list = USE_CASES.filter((u) => u.functions.includes(f));
    out.push(`## ${f}`, "", `${list.length} features.`, "", "| Feature | Who | Use case | Value | What it can show | Audience |", "| --- | --- | --- | --- | --- | --- |");
    for (const u of list) out.push(`| ${cell(u.feature)}${u.route ? ` (\`#/${u.route}\`)` : ""} | ${u.who.join(", ")} | ${cell(u.useCase)} | ${u.value.join(", ")} | ${cell(u.evidence)} | ${u.audience} |`);
    out.push("");
  }
  const roi = USE_CASES.filter((u) => u.value.includes("Money saved") || u.value.includes("Time saved") && u.functions.includes("Sales support & ROI"));
  out.push("## ROI evidence", "", "The features that give money or time figures a salesperson or account manager can quote. Money figures use the licence cost and hourly rate set in Settings › Improvements; time saved is an estimate and is labelled as one.", "", "| Feature | Figure | Value |", "| --- | --- | --- |");
  for (const u of roi) out.push(`| ${cell(u.feature)} | ${cell(u.evidence)} | ${u.value.join(", ")} |`);
  out.push("");
  const gaps = USE_CASES.filter((u) => u.gaps);
  out.push("## Gaps", "", "| Feature | Gap |", "| --- | --- |");
  for (const u of gaps) out.push(`| ${cell(u.feature)} | ${cell(u.gaps!)} |`);
  out.push("");
  return out.join("\n");
}
