/**
 * Demo mode's stand-in for every outside service (pcx serve --demo). Dataverse, Microsoft Graph, Power
 * Automate, the Power Platform admin API, Azure, Application Insights and the digest's feeds are all
 * answered here, from made-up data about made-up clients. Nothing leaves the machine: any address the
 * demo doesn't know is refused, and so is every change ("Demo: nothing is changed").
 *
 * The data is untidy on purpose, so most health checks find something. `DemoClock` moves it through time
 * (`level` 1 = untidy, 0 = mostly fixed; `day` adds small day-to-day changes) so the seeded history shows
 * health improving, daily changes and a trend.
 *
 * Where it's used: src/demo/demoserve.ts (the server and the seed), and test/demo.test.ts.
 */

/** Where the made-up data is in time. Changed by the seed as it builds history. */
export interface DemoClock {
  /** 1 = as untidy as it gets, 0 = mostly fixed. */
  level: number;
  /** Days since the start of the demo's history: small changes from day to day. */
  day: number;
}

/** The made-up environments' hosts end with this, so nothing real can ever be reached by name. */
export const DEMO_SUFFIX = ".example.invalid";

/** Every request the demo saw, for tests and the sweep. */
export interface DemoCall { url: string; method: string }

import { demoBc } from "./demobc.js";
import { cijTables, demoCij } from "./democij.js";
import { addressLookupVersion, demoSolutionHistory } from "./demoversions.js";
import { DEFAULT_SOLUTION, demoLayers } from "./demolayers.js";
import { demoSpGraph, demoSpRest, isDemoSpHost } from "./demosp.js";
import { demoAppInsights, demoArm, demoAssistant, demoBap, demoEnvId, demoFlow, demoPowerPages, demoVault, DEMO_FLOW_IDS, flowClientdata } from "./demoservices.js";

const ADMIN_T = "627090ff-40a3-4053-8790-584edc5be201";
const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refused = (why: string, status = 403) => json({ error: { code: "Demo", message: why } }, status);
const guid = (n: number) => `${String(n).padStart(8, "0")}-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** Made-up people: the same names everywhere. */
export const DEMO_PEOPLE = ["Sam Example", "Alex Sample", "Jo Placeholder", "Chris Demo", "Pat Testcase", "Robin Mock", "Lee Stand-in", "Kim Fictional", "Max Madeup", "Ash Pretend", "Dee Dummy", "Rae Notreal"];
/** A made-up person's sign-in, on example.com. */
export const demoEmail = (name: string) => `${name.toLowerCase().replace(/[^a-z]+/g, ".")}@example.com`;

/**
 * A fetch that answers from the demo's data, and refuses everything else. Pass `clock` to move the data
 * through time. Returns the function and the list of calls it saw.
 */
export function demoFetch(clock: DemoClock = { level: 0.4, day: 60 }): { fn: typeof fetch; calls: DemoCall[] } {
  const calls: DemoCall[] = [];
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    calls.push({ url, method });
    let u: URL;
    try { u = new URL(url); } catch { return refused("Demo: not an address"); }
    const host = u.hostname.toLowerCase();
    // Token requests never go anywhere in the demo (its sign-in is made up), but answer them so nothing waits.
    if (host === "login.microsoftonline.com") return json({ access_token: "demo-token", expires_in: 3600, token_type: "Bearer" });
    const bodyText = async () => (typeof init?.body === "string" ? init.body : input instanceof Request ? await input.text() : "");
    const isAssistant = host === `assistant${DEMO_SUFFIX}` && u.pathname === "/v1/messages";
    if (method !== "GET" && !(host === "api.applicationinsights.io" && method === "POST") && !(isAssistant && method === "POST")) return refused("Demo: nothing is changed. This is made-up data.", 405);
    const path = decodeURIComponent(u.pathname + u.search);
    if (isAssistant) {
      let body = {};
      try { body = JSON.parse(await bodyText()); } catch { /* an empty question */ }
      return json(demoAssistant(body));
    }
    if (host.endsWith(DEMO_SUFFIX) && u.pathname.startsWith("/api/data/")) return dataverse(path, host, clock);
    // A flow run's trigger outputs (a signed link in real life): which record started it.
    if (host === `flowoutputs${DEMO_SUFFIX}`) return json({ body: { ex_orderid: u.pathname.split("/").pop(), "@odata.type": "#Microsoft.Dynamics.CRM.ex_order" } });
    if (host === "graph.microsoft.com") {
      const sp = demoSpGraph(path);
      if (typeof sp === "string") return new Response(sp, { status: 200, headers: { "content-type": "text/csv" } });
      if (sp) return json(sp);
      return graph(path, clock);
    }
    if (host === "api.applicationinsights.io") {
      let kql = u.searchParams.get("query") ?? "";
      if (method === "POST") try { kql = String(JSON.parse((await bodyText()) || "{}").query ?? ""); } catch { kql = ""; }
      return json(demoAppInsights(u.pathname, kql));
    }
    if (host === "api.businesscentral.dynamics.com") return answer(demoBc(path, clock.level));
    if (isDemoSpHost(host)) return answer(demoSpRest(path));
    if (host === "api.bap.microsoft.com") return answer(demoBap(path, Object.entries(ENV_DATA).map(([h, e]) => ({ host: h, name: e.name ?? `${e.client} ${e.kind.toUpperCase()}`, kind: e.kind })), clock.level));
    if (host === "api.flow.microsoft.com") return answer(demoFlow(path, clock.level));
    if (host === "management.azure.com") return answer(demoArm(path, clock.level));
    if (/^[a-z0-9-]+\.vault\.azure\.net$/.test(host)) return answer(demoVault(path));
    if (host === "api.powerapps.com" || host === "globaldisco.crm.dynamics.com") return json({ value: [] });
    if (FEED_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) return feed(host, clock);
    return refused(`Demo: ${host} isn't part of the demo, so it isn't reached.`);
  }) as typeof fetch;
  return { fn, calls };
}

/** A demo answer, or a 404 in the service's error shape when the demo has nothing for that address. */
const answer = (body: unknown) => (body === undefined ? json({ error: { code: "NotFound", message: "Demo: there's no made-up data for this address." } }, 404) : json(body));

// ------------------------------------------------------------------ Dataverse

const ENV_DATA: Record<string, { client: string; kind: "dev" | "uat" | "prod"; name?: string }> = {};
/** Registers a made-up environment's host with its client, kind and display name (the seed calls this). */
export function demoEnvironment(host: string, client: string, kind: "dev" | "uat" | "prod", name?: string): void {
  ENV_DATA[host.toLowerCase()] = { client, kind, ...(name ? { name } : {}) };
}

function dataverse(path: string, host: string, clock: DemoClock): Response {
  const p = path.replace(/^\/api\/data\/v[\d.]+\//, "");
  const env = ENV_DATA[host] ?? { client: "Example", kind: "prod" as const };
  const lv = env.kind === "dev" ? Math.min(1, clock.level + 0.1) : env.client.startsWith("Sample") ? clock.level * 0.8 : clock.level;
  const messy = (threshold: number) => lv >= threshold;
  const ago = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
  const v = (value: unknown[]) => json({ value });

  if (p === "WhoAmI" || p.startsWith("WhoAmI")) return json({ UserId: guid(1), BusinessUnitId: guid(900), OrganizationId: guid(901) });
  if (p.startsWith("RetrieveCurrentOrganization")) return json({ Detail: { EnvironmentId: demoEnvId(host), FriendlyName: env.client, UrlName: host.split(".")[0], Version: "9.2.26115.00180" } });
  if (p.startsWith("RetrieveVersion")) return json({ Version: env.kind === "dev" ? "9.2.26101.00210" : "9.2.26115.00180" }); // dev not yet updated, for Updates & hotfixes
  if (/^systemusers\([0-9a-f-]+\)/.test(p) && p.includes("systemuserroles_association")) return json({ fullname: "Sam Example", domainname: "sam.example@example.com", systemuserroles_association: [{ name: "System Administrator", _roletemplateid_value: ADMIN_T }] });
  if (/^systemusers\([0-9a-f-]+\)/.test(p)) return json({ fullname: "Sam Example", domainname: "sam.example@example.com" });
  if (p.startsWith("organizations")) {
    return v([{
      organizationid: guid(901), name: env.client, inactivitytimeoutenabled: !messy(0.5), inactivitytimeoutinmins: 60, sessiontimeoutenabled: true, sessiontimeoutinmins: messy(0.6) ? 1440 : 480,
      enableipbasedfirewallrule: false, blockedattachments: "ade;adp;app;exe;bat;cmd;js;vbs", enabletdsendpoint: messy(0.3), isauditenabled: !messy(0.7), isuseraccessauditenabled: !messy(0.5),
      auditretentionperiodv2: messy(0.6) ? -1 : 365, plugintracelogsetting: messy(0.5) ? 2 : 0, isexternalsearchindexenabled: false, ispreviewenabledforactioncard: true, isappmode: false,
      maxuploadfilesize: 32768000, isdelegateaccessenabled: false, isfolderbasedtrackingenabled: false, isautosaveenabled: true, isduplicatedetectionenabled: true
    }]);
  }
  if (p.startsWith("msdyn_solutioncomponentsummaries") && p.includes("msdyn_hasactivecustomization")) {
    return v(demoLayers(env.kind, /msdyn_solutionid eq ([\w-]+)/.exec(decodeURIComponent(p))?.[1] ?? ""));
  }
  if (p.startsWith("solutions")) {
    const core = 3 + Math.floor(clock.day / 14);
    return v([
      // Only the unmanaged layers check asks for the hidden solutions (it selects isvisible).
      ...(p.includes("isvisible&") ? [DEFAULT_SOLUTION] : []),
      { solutionid: "ms1", uniquename: "msdynce_CustomerService", friendlyname: "Customer Service", version: "9.2.26101.1", ismanaged: true, installedon: "2025-02-01T00:00:00Z", modifiedon: "2026-10-01T00:00:00Z", publisherid: { uniquename: "MicrosoftCorporation", friendlyname: "Microsoft Corporation", customizationprefix: "msdyn" } },
      { solutionid: "ms2", uniquename: "msdynce_Sales", friendlyname: "Sales", version: "9.2.26101.4", ismanaged: true, installedon: "2025-02-01T00:00:00Z", modifiedon: "2026-10-01T00:00:00Z", publisherid: { uniquename: "MicrosoftCorporation", friendlyname: "Microsoft Corporation", customizationprefix: "msdyn" } },
      { solutionid: "s1", uniquename: "ExampleCore", friendlyname: `${env.client} core`, version: `1.4.${core}.0`, ismanaged: env.kind !== "dev", installedon: "2025-03-01T00:00:00Z", modifiedon: ago(24 * (clock.day % 14)), publisherid: { uniquename: "example", friendlyname: "Example Partner", customizationprefix: "ex" } },
      { solutionid: "s2", uniquename: "ExampleIntegrations", friendlyname: "ERP integration", version: `2.1.${Math.floor(clock.day / 30)}.0`, ismanaged: env.kind !== "dev", installedon: "2025-05-01T00:00:00Z", modifiedon: ago(24 * 9), publisherid: { uniquename: "example", friendlyname: "Example Partner", customizationprefix: "ex" } },
      ...(messy(0.4) ? [{ solutionid: "s3", uniquename: "QuickFix", friendlyname: "Quick fix", version: "1.0", ismanaged: false, installedon: ago(24 * 40), modifiedon: ago(24 * 3), publisherid: { uniquename: "DefaultPublisher", friendlyname: "Default Publisher", customizationprefix: "new" } }] : []),
      { solutionid: "s4", uniquename: "AddressLookupConnector", friendlyname: "Address lookup", version: addressLookupVersion(env.kind), ismanaged: true, installedon: "2025-06-01T00:00:00Z", modifiedon: "2026-06-01T00:00:00Z", publisherid: { uniquename: "addressco", friendlyname: "Address Co (made up)", customizationprefix: "adr" } }
    ]);
  }
  if (p.startsWith("msdyn_solutionhistories")) return v(demoSolutionHistory(env.kind, clock.day));
  if (p.startsWith("workflows")) {
    return v([
      { workflowid: "w1", name: "Old notify", category: 0, mode: 0, statecode: clock.day % 20 < 10 ? 1 : 0, primaryentity: "contact", solutionid: "s1" },
      { workflowid: "w2", name: "Validate on save", category: 0, mode: 1, statecode: 1, primaryentity: "account", solutionid: "s1" },
      { workflowid: "f1", resourceid: DEMO_FLOW_IDS.orders, clientdata: flowClientdata("ex_order", 4), name: "Sync orders to ERP", category: 5, statecode: 1, solutionid: "s2", owninguser: { fullname: messy(0.5) ? "Lee Stand-in (left)" : "ERP service account", isdisabled: messy(0.5), applicationid: null } },
      { workflowid: "f2", resourceid: DEMO_FLOW_IDS.welcome, clientdata: flowClientdata("contact", 1), name: "Welcome email to new contacts", category: 5, statecode: 1, solutionid: "s1", owninguser: { fullname: "Sam Example", isdisabled: false, applicationid: null } },
      { workflowid: "f3", name: "Daily stock check", category: 5, statecode: clock.day > 30 ? 1 : 0, solutionid: "s2", owninguser: { fullname: "Sam Example", isdisabled: false, applicationid: null } },
      { workflowid: "msf1", name: "Customer Service: route cases", category: 5, statecode: 1, solutionid: "ms1", owninguser: { fullname: "SYSTEM", isdisabled: true, applicationid: null } }
    ]);
  }
  if (p.startsWith("flowruns")) {
    const fails = Math.round(14 * lv);
    return v([
      ...Array.from({ length: 40 }, (_, i) => ({ flowrunid: `ok${i}`, name: `ok${i}`, status: "Succeeded", starttime: ago(i * 3 + 1), duration: 4_000 + (i % 5) * 900, _workflow_value: i % 3 ? "f2" : "f1" })),
      ...Array.from({ length: fails }, (_, i) => ({ flowrunid: `bad${i}`, name: `bad${i}`, status: "Failed", starttime: ago(i * 5 + 2), duration: 1_200, errormessage: "The ERP service answered 502 Bad gateway", _workflow_value: "f1" }))
    ]);
  }
  if (p.startsWith("asyncoperations")) {
    const failed = Math.round(6 * lv);
    return v([
      ...Array.from({ length: failed }, (_, i) => ({ asyncoperationid: `a${i}`, name: i % 2 ? "Old notify" : "Calculate rollup", operationtype: i % 2 ? 10 : 57, "operationtype@OData.Community.Display.V1.FormattedValue": i % 2 ? "Workflow" : "Calculate rollup field", statuscode: 31, statecode: 3, message: "Object reference not set to an instance of an object.", createdon: ago(10 + i * 7) })),
      { asyncoperationid: "ok1", name: "Bulk delete: completed jobs", operationtype: 13, statuscode: 30, statecode: 3, createdon: ago(30) }
    ]);
  }
  if (p.startsWith("RetrieveTotalRecordCount")) {
    const names = (/\[([^\]]*)\]/.exec(p)?.[1] ?? "").split(",").map((x) => x.replace(/'/g, "").trim()).filter(Boolean);
    const counts: Record<string, number> = { asyncoperation: Math.round(1_400_000 * lv) + 40_000, workflowlog: 120_000, plugintracelog: Math.round(9_000 * lv), principalobjectaccess: 900_000, account: 4_200, contact: 18_500, incident: 7_300, ex_order: 52_000, ex_oldthing: 0, knowledgearticle: 14 };
    return json({ EntityRecordCountCollection: { Keys: names, Values: names.map((n) => counts[n] ?? 120) } });
  }
  if (p.startsWith("plugintracelogs")) {
    return v(lv < 0.3 ? [] : [
      { plugintracelogid: "p1", typename: "Example.Plugins.OrderSync", messagename: "Update", primaryentity: "ex_order", exceptiondetails: "Timeout calling the ERP service", createdon: ago(4), performanceexecutionduration: 75_000, mode: 0 },
      { plugintracelogid: "p2", typename: "Example.Plugins.AccountRules", messagename: "Create", primaryentity: "account", exceptiondetails: "", createdon: ago(9), performanceexecutionduration: 1_800, mode: 0 }
    ]);
  }
  if (p.startsWith("pluginassemblies?")) {
    return v([
      { pluginassemblyid: "pa1", name: "Example.Plugins", version: "1.4.0.0", isolationmode: 2, sourcetype: 0, ismanaged: env.kind !== "dev", publickeytoken: "0011223344556677", solutionid: "s1" }, // NOSONAR: a version number
      ...(messy(0.6) ? [{ pluginassemblyid: "pa2", name: "Example.Legacy", version: "2.0.0.0", isolationmode: 1, sourcetype: 0, ismanaged: true, publickeytoken: "0011223344556677" }] : []) // NOSONAR: a version number
    ]);
  }
  if (p.startsWith("pluginassemblies(")) return json({ content: Buffer.from("MZ\0\0.NETFramework,Version=v4.6.2\0Example.Plugins\0").toString("base64") });
  if (p.startsWith("sdkmessageprocessingsteps")) {
    const st = (id: string, name: string, msg: string, table: string, extra: Record<string, unknown> = {}) => ({ sdkmessageprocessingstepid: id, name, mode: 0, stage: 40, statecode: 0, asyncautodelete: true, filteringattributes: null, sdkmessageid: { name: msg }, sdkmessagefilterid: { primaryobjecttypecode: table }, plugintypeid: { typename: "Example.Plugins.OrderSync" }, ...extra });
    return v([
      st("d1", "OrderSync: Update of ex_order", "Update", "ex_order", { mode: 1, asyncautodelete: !messy(0.5) }),
      st("d2", "AccountRules: Create of account", "Create", "account", messy(0.6) ? { impersonatinguserid: { fullname: "Lee Stand-in (left)", isdisabled: true } } : {}),
      ...(messy(0.5) ? [st("d3", "AccountRules: RetrieveMultiple of contact", "RetrieveMultiple", "contact")] : [])
    ]);
  }
  if (p.startsWith("sdkmessageprocessingstepimages")) return v([]);
  if (p.startsWith("serviceendpoints")) return v([{ name: "Order webhook", contract: 8, authtype: 6, url: "https://orders.example.invalid/api/orders" }]);
  if (p.startsWith("systemusers")) {
    const admins = Math.max(2, Math.round(7 * lv));
    return v([
      ...DEMO_PEOPLE.map((name, i) => ({
        systemuserid: guid(100 + i), fullname: name, domainname: demoEmail(name), accessmode: 0, isdisabled: false, islicensed: true, applicationid: null,
        createdon: "2025-03-01T00:00:00Z", _businessunitid_value: guid(900),
        systemuserroles_association: i < admins ? [{ name: "System Administrator", _roletemplateid_value: ADMIN_T }] : [{ name: i % 2 ? "Salesperson" : "Customer Service Representative" }]
      })),
      ...(messy(0.5) ? [{ systemuserid: guid(150), fullname: "Lee Stand-in (left)", domainname: "lee.stand-in@example.com", accessmode: 0, isdisabled: false, islicensed: true, applicationid: null, systemuserroles_association: [{ name: "Salesperson" }] }] : []),
      { systemuserid: guid(160), fullname: "# ERP integration", applicationid: "11111111-2222-3333-4444-555555555555", accessmode: 4, isdisabled: false, systemuserroles_association: [{ name: messy(0.4) ? "System Administrator" : "ERP integration", _roletemplateid_value: messy(0.4) ? ADMIN_T : null }] }
    ]);
  }
  if (p.startsWith("teams")) return v([{ teamid: guid(700), name: "Service desk (Entra group)", teamtype: 2, _businessunitid_value: guid(900), teamroles_association: [{ name: "Customer Service Representative" }] }]);
  if (p.startsWith("roles")) return v([{ roleid: guid(800), name: "System Administrator", _roletemplateid_value: ADMIN_T, _businessunitid_value: guid(900) }, { roleid: guid(801), name: "ERP integration", _roletemplateid_value: null, _businessunitid_value: guid(900) }, { roleid: guid(802), name: "Salesperson", _roletemplateid_value: guid(803), _businessunitid_value: guid(900) }]);
  if (p.startsWith("RetrieveRolePrivilegesRole(")) return json({ RolePrivileges: Array.from({ length: 12 }, (_, i) => ({ PrivilegeName: `prvRead${["Account", "Contact", "Lead", "Opportunity", "Case", "Order"][i % 6]}`, PrivilegeId: guid(1000 + i), Depth: i % 3 ? "Local" : "Global" })) });
  if (p.startsWith("environmentvariabledefinitions")) return v([{ environmentvariabledefinitionid: "d1", schemaname: "ex_ErpBaseUrl", displayname: "ERP address", type: 100000000, defaultvalue: "https://erp.example.invalid", environmentvariabledefinition_environmentvariablevalue: [] }, { environmentvariabledefinitionid: "d2", schemaname: "ex_StockThreshold", displayname: "Stock threshold", type: 100000001, defaultvalue: "25", environmentvariabledefinition_environmentvariablevalue: [{ value: env.kind === "prod" ? "40" : "25" }] }]);
  if (p.startsWith("connectionreferences")) return v([{ connectionreferenceid: "c1", connectionreferencelogicalname: "ex_erp", connectionreferencedisplayname: "ERP", connectorid: "/providers/Microsoft.PowerApps/apis/shared_erp", connectionid: messy(0.6) ? null : "conn-1", owninguser: { fullname: messy(0.5) ? "Lee Stand-in (left)" : "Sam Example", isdisabled: messy(0.5) } }]);
  if (p.startsWith("appmodules")) return v([{ appmoduleid: guid(600), name: "Order management", uniquename: "ex_OrderApp" }, { appmoduleid: guid(601), name: "Sales Hub", uniquename: "msdynce_saleshub" }, { appmoduleid: guid(602), name: "Customer Service Hub", uniquename: "msdynce_CustomerServiceHub" }]);
  // Customer Insights – Journeys is in UAT and production only.
  const cij = env.kind === "dev" ? undefined : demoCij(p, lv);
  if (cij) return cij;
  if (env.kind !== "dev" && p.startsWith("EntityDefinitions?") && p.includes("PrimaryIdAttribute")) return v([{ LogicalName: "account", EntitySetName: "accounts", PrimaryIdAttribute: "accountid", PrimaryNameAttribute: "name" }, ...cijTables()]);
  if (p.startsWith("EntityDefinitions?") || p === "EntityDefinitions") return v([{ LogicalName: "ex_order", SchemaName: "ex_Order", DisplayName: { UserLocalizedLabel: { Label: "Order" } }, IsCustomEntity: true, IsManaged: env.kind !== "dev" }, { LogicalName: "ex_oldthing", SchemaName: "ex_OldThing", DisplayName: { UserLocalizedLabel: { Label: "Old thing" } }, IsCustomEntity: true }, { LogicalName: "account", SchemaName: "Account", DisplayName: { UserLocalizedLabel: { Label: "Account" } } }, { LogicalName: "contact", SchemaName: "Contact", DisplayName: { UserLocalizedLabel: { Label: "Contact" } } }]);
  if (/^EntityDefinitions\(LogicalName='[a-z_]+'\)\/Attributes/.test(p)) return v(Array.from({ length: 30 }, (_, i) => ({ LogicalName: `ex_field${i}`, AttributeType: i % 7 ? "String" : "Lookup" })));
  if (/^EntityDefinitions\(LogicalName='([a-z_]+)'\)/.test(p)) { const n = /LogicalName='([a-z_]+)'/.exec(p)![1]; return json({ LogicalName: n, PrimaryNameAttribute: "name", EntitySetName: `${n}s`, DisplayName: { UserLocalizedLabel: { Label: n } } }); }
  if (p.startsWith("systemforms?")) return v([{ formid: "f1", name: "Order main", objecttypecode: "ex_order", ismanaged: false, type: 2 }]);
  if (p.startsWith("systemforms(")) return json({ formxml: "<form><tabs><tab name='general'/></tabs><events><event name='onload'><Handler functionName='ex.order.onLoad'/></event></events></form>" });
  if (p.startsWith("webresourceset?")) return v([{ webresourceid: guid(500), name: "ex_/scripts/order.js" }]);
  if (p.startsWith("webresourceset(")) return json({ content: b64(messy(0.5) ? "function onLoad(){ var n = Xrm.Page.getAttribute('ex_name'); }" : "function onLoad(ctx){ var f = ctx.getFormContext(); }") });
  if (p.startsWith("mailboxes")) return v([{ name: "Sales inbox", emailaddress: "sales@example.com", emailrouteraccessapproval: 1, incomingemaildeliverymethod: 2, outgoingemaildeliverymethod: 2, incomingemailstatus: messy(0.5) ? 2 : 1, outgoingemailstatus: 1 }]);
  if (p.startsWith("duplicaterules")) return v([{ name: "Accounts with the same name", baseentityname: "account", statecode: messy(0.5) ? 0 : 1 }]);
  if (p.startsWith("bulkdeleteoperations")) return v([{ name: "Clear completed jobs", isrecurring: !messy(0.7), failurecount: Math.round(10 * lv), successcount: 4000, nextrun: ago(-20) }]);
  if (env.kind === "prod") {
    const pp = demoPowerPages(p, env.client, lv, ago);
    if (pp) return v(pp);
  }
  if (p.startsWith("customapis")) return v([]);
  if (p.startsWith("knowledgearticles")) return v([]);
  if (p.startsWith("msdyn_analysisresults")) return v([]);
  if (p.startsWith("usersettingscollection")) return v([]);
  if (p.startsWith("audits?fetchXml=") && p.includes('attribute="operation" operator="eq" value="4"')) {
    // Sign-ins (user access audit), counted by person and day: most people most working days, two hardly ever.
    const from = /operator="ge" value="([^"]+)"/.exec(p)?.[1];
    if (!from) return v([]);
    const start = new Date(from);
    const rows: Record<string, unknown>[] = [];
    DEMO_PEOPLE.forEach((_, i) => {
      const days = i >= 10 ? (i === 10 ? 1 : 0) : 12 + ((i * 7 + start.getUTCMonth()) % 9);
      for (let d = 1; d <= days; d++) {
        const at = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), d, 9));
        if (at.getTime() > Date.now()) break;
        rows.push({ u: guid(100 + i), d: d, n: 1 + ((i + d) % 4), last: at.toISOString() });
      }
    });
    return v(rows);
  }
  if (p.startsWith("audits")) return v([]);
  return v([]);
}

// ------------------------------------------------------------------ Graph

function graph(path: string, clock: DemoClock): Response {
  const v = (value: unknown[]) => json({ value });
  const inDays = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString();
  if (path.includes("/admin/serviceAnnouncement/messages")) {
    const msg = (id: string, title: string, services: string[], tags: string[], startIn: number, actBy: number | null, body: string, major = false) =>
      ({ id, title, services, tags, category: tags.includes("Retirement") ? "planForChange" : "stayInformed", isMajorChange: major, startDateTime: inDays(startIn), actionRequiredByDateTime: actBy === null ? null : inDays(actBy), lastModifiedDateTime: inDays(-3), body: { content: `<p>${body}</p>` } });
    return v([
      msg("MC900101", "Power Automate: classic workflows that run in real time will be retired", ["Power Automate"], ["Retirement", "Admin impact"], -10, 60, "Real-time classic workflows stop running. Move them to Power Automate flows or plug-ins.", true),
      msg("MC900102", "Dynamics 365 Sales: Copilot summaries turn on for all users", ["Dynamics 365 Apps"], ["New feature", "User impact"], 5, 25, "Copilot summaries appear on the opportunity form for everyone. Admins can turn them off."),
      msg("MC900103", "Dataverse: TLS 1.2 is needed for all connections", ["Microsoft Dataverse"], ["Admin impact", "Major change"], -30, 14, "Old clients using TLS 1.0 or 1.1 can't connect after the date.", true),
      msg("MC900104", "Business Central: new reporting layouts", ["Dynamics 365 Business Central"], ["Feature update"], 12, null, "New Word layouts for sales documents."),
      msg("MC900105", "Power Apps: new look for model-driven apps is on by default", ["Power Apps"], ["Feature update", "User impact"], 20, null, "The modern look is on for every app; a setting turns it off for now.")
    ]);
  }
  if (path.startsWith("/v1.0/applications")) {
    return v([
      { id: guid(300), appId: "11111111-2222-3333-4444-555555555555", displayName: "ERP integration", passwordCredentials: [{ keyId: guid(301), displayName: "prod", startDateTime: inDays(-700), endDateTime: inDays(clock.level > 0.5 ? 9 : 190) }], keyCredentials: [] },
      { id: guid(302), appId: "22222222-3333-4444-5555-666666666666", displayName: "Reporting reader", passwordCredentials: [{ keyId: guid(303), displayName: "main", startDateTime: inDays(-300), endDateTime: inDays(40) }], keyCredentials: [{ keyId: guid(304), displayName: "CN=reporting", startDateTime: inDays(-300), endDateTime: inDays(-2), type: "AsymmetricX509Cert" }] },
      { id: guid(305), appId: "33333333-4444-5555-6666-777777777777", displayName: "Website forms", passwordCredentials: [{ keyId: guid(306), displayName: "site", startDateTime: inDays(-100), endDateTime: inDays(300) }], keyCredentials: [] }
    ]);
  }
  if (path.startsWith("/v1.0/subscribedSkus")) return v([{ skuPartNumber: "DYN365_ENTERPRISE_SALES", consumedUnits: 38, prepaidUnits: { enabled: 45 } }, { skuPartNumber: "DYN365_ENTERPRISE_CUSTOMER_SERVICE", consumedUnits: 22, prepaidUnits: { enabled: 22 } }, { skuPartNumber: "POWERAPPS_PER_USER", consumedUnits: 9, prepaidUnits: { enabled: 15 } }]);
  if (path.startsWith("/v1.0/organization")) return v([{ id: guid(1), displayName: "Example Manufacturing Ltd (demo)", verifiedDomains: [{ name: "example.com", isDefault: true }] }]);
  return v([]);
}

// ------------------------------------------------------------------ the digest's feeds

const FEED_HOSTS = ["microsoft.com", "powerapps.microsoft.com", "powerautomate.microsoft.com", "cloudblogs.microsoft.com", "techcommunity.microsoft.com", "learn.microsoft.com", "api.msrc.microsoft.com", "dynamics.microsoft.com", "fabric.microsoft.com", "github.com", "matthewdevaney.com", "meganvwalker.com", "yzhums.com", "blogspot.com"];

function feed(host: string, clock: DemoClock): Response {
  const day = (d: number) => new Date(Date.now() - d * 86_400_000).toUTCString();
  const items = [
    ["What's new in Power Automate this month", "New connectors, faster cloud flow runs and a change to run history retention."],
    ["Dataverse: elastic tables come to more regions", "Elastic tables are available in UK South and West Europe."],
    ["Dynamics 365 Sales: Copilot for pipeline reviews", "A preview that summarises open deals and risks for a sales manager."],
    ["Business Central: what's coming in the next update", "Reporting, bank reconciliation and e-documents improvements."],
    ["Security update for on-premises data gateway", "Update the gateway to the latest version to fix a security issue."]
  ];
  const pick = items.filter((_, i) => (i + clock.day + host.length) % 2 === 0 || i === 0);
  const rss = `<?xml version="1.0"?><rss version="2.0"><channel><title>${host} (demo)</title>${pick.map(([t, d], i) => `<item><title>${t}</title><link>https://${host}/demo/${i}</link><description>${d}</description><pubDate>${day(i + 1)}</pubDate></item>`).join("")}</channel></rss>`;
  return new Response(rss, { status: 200, headers: { "content-type": "application/rss+xml" } });
}

