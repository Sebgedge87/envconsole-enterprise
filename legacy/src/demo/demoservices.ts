/**
 * Demo mode's other services: the Power Platform admin API (environments, capacity, data policies), Power
 * Automate (flow runs for a record), Azure Resource Manager and Key Vault (one subscription, an expiring
 * secret, a firing alert), Application Insights (page loads for Dataverse, Business Central and a Power
 * Pages site), the Power Pages site's own rows, and a canned assistant. All made up; the shapes are the
 * ones the console's readers expect (src/core/governance.ts, capacity.ts, recordruns.ts, azure.ts,
 * expiring.ts, usage.ts, powerpages.ts, assistant.ts).
 *
 * Where it's used: src/demo/demofetch.ts.
 */

type Body = Record<string, unknown>;

const iso = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
const SUB = "00000000-0000-4000-8000-00000000a2b3";

/** A made-up environment's Power Platform ID, from its host (the same in Dataverse and the admin API). */
export function demoEnvId(host: string): string {
  let n = 0;
  for (const ch of host.toLowerCase()) n = (n * 31 + ch.charCodeAt(0)) % 9_000_000;
  return `00000000-0000-4000-8000-${String(1_000_000 + n).padStart(12, "0")}`;
}

// ------------------------------------------------------------------ Power Platform admin (api.bap.microsoft.com)

/** Answers a Power Platform admin GET. `envs` are the demo's environments (host, display name, kind). */
export function demoBap(path: string, envs: { host: string; name: string; kind: string }[], level: number): Body | undefined {
  if (path.includes("/PowerPlatform.Governance/v2/policies")) {
    const prodIds = envs.filter((e) => e.kind === "prod").map((e) => ({ name: demoEnvId(e.host) }));
    return { value: [
      { name: "p1", displayName: "Client data: production", environmentType: "OnlyEnvironments", environments: prodIds, defaultConnectorsClassification: "General", createdBy: { displayName: "Sam Example" }, lastModifiedTime: iso(-120),
        connectorGroups: [
          { classification: "Confidential", connectors: [{ id: "/providers/Microsoft.PowerApps/apis/shared_commondataserviceforapps", name: "Microsoft Dataverse" }, { id: "/providers/Microsoft.PowerApps/apis/shared_office365", name: "Office 365 Outlook" }, { id: "/providers/Microsoft.PowerApps/apis/shared_sharepointonline", name: "SharePoint" }] },
          { classification: "General", connectors: [{ id: "/providers/Microsoft.PowerApps/apis/shared_rss", name: "RSS" }] },
          { classification: "Blocked", connectors: [{ id: "/providers/Microsoft.PowerApps/apis/shared_dropbox", name: "Dropbox" }] }
        ] },
      ...(level >= 0.3 ? [] : [{ name: "p2", displayName: "Tenant default", environmentType: "AllEnvironments", environments: [], defaultConnectorsClassification: "General", connectorGroups: [{ classification: "Blocked", connectors: [{ id: "/providers/Microsoft.PowerApps/apis/shared_twitter", name: "X (Twitter)" }] }] }])
    ] };
  }
  const one = /\/scopes\/admin\/environments\/([0-9a-f-]{36})/.exec(path);
  if (one) {
    const e = envs.find((x) => demoEnvId(x.host) === one[1]);
    const big = e?.kind === "prod" ? 1 : 0.35;
    return { name: one[1], properties: { displayName: e?.name ?? "Demo", capacity: [
      { capacityType: "Database", actualConsumption: Math.round(3900 * big + 400 * level), capacityUnit: "MB", updatedOn: iso(-0.2) },
      { capacityType: "File", actualConsumption: Math.round(11_200 * big), capacityUnit: "MB", updatedOn: iso(-0.2) },
      { capacityType: "Log", actualConsumption: Math.round(620 * big), capacityUnit: "MB", updatedOn: iso(-0.2) }
    ] } };
  }
  if (path.includes("/scopes/admin/environments")) {
    const rows = envs.map((e) => ({ name: demoEnvId(e.host), location: "unitedkingdom", properties: {
      displayName: e.name, environmentSku: e.kind === "prod" ? "Production" : e.kind === "uat" ? "Sandbox" : "Developer", azureRegion: "uksouth", isDefault: false,
      linkedEnvironmentMetadata: { instanceUrl: `https://${e.host}/`, domainName: e.host.split(".")[0], version: "9.2.26115.00180" },
      governanceConfiguration: { protectionLevel: e.kind === "dev" ? "Basic" : "Standard" }, states: { runtime: { id: "Enabled" } }, createdTime: "2024-03-01T09:00:00Z", createdBy: { displayName: "Sam Example" }
    } }));
    rows.push({ name: "default-0000", location: "unitedkingdom", properties: { displayName: "Example (default)", environmentSku: "Default", azureRegion: "uksouth", isDefault: true, linkedEnvironmentMetadata: {} as never, governanceConfiguration: { protectionLevel: "Basic" }, states: { runtime: { id: "Enabled" } }, createdTime: "2021-01-01T09:00:00Z", createdBy: { displayName: "SYSTEM" } } });
    if (level >= 0.3) rows.push({ name: "trial-0001", location: "unitedkingdom", properties: { displayName: "Alex's trial", environmentSku: "Trial", azureRegion: "uksouth", isDefault: false, linkedEnvironmentMetadata: {} as never, governanceConfiguration: { protectionLevel: "Basic" }, states: { runtime: { id: "Enabled" } }, createdTime: iso(-20), createdBy: { displayName: "Alex Sample" }, expirationTime: iso(10) } as never });
    return { value: rows };
  }
  return undefined;
}

// ------------------------------------------------------------------ Power Automate (api.flow.microsoft.com)

/** The demo record whose flow runs can be looked up (an order in Example Manufacturing). */
export const DEMO_RECORD = "0000abcd-0000-4000-8000-000000001234";
/** The made-up flows with a Dataverse trigger, as Dataverse lists them (resourceid is the flow's ID). */
export const DEMO_FLOW_IDS = { orders: "00000000-0000-4000-8000-0000000f1001", welcome: "00000000-0000-4000-8000-0000000f1002" };

/** A cloud flow definition with one Dataverse trigger (workflow.clientdata). */
export function flowClientdata(table: string, message: number): string {
  return JSON.stringify({ properties: { definition: { triggers: { When_a_row_is_added: { type: "OpenApiConnectionWebhook", inputs: { host: { apiId: "/providers/Microsoft.PowerApps/apis/shared_commondataserviceforapps", connectionName: "shared_commondataserviceforapps", operationId: "SubscribeWebhookTrigger" }, parameters: { "subscriptionRequest/entityname": table, "subscriptionRequest/message": message } } } } } } });
}

/** Answers a Power Automate GET: a flow's runs, or one run's steps. */
export function demoFlow(path: string, level: number): Body | undefined {
  const runs = /\/flows\/([0-9a-f-]{36})\/runs\?/.exec(path);
  if (runs) {
    const orders = runs[1] === DEMO_FLOW_IDS.orders;
    const value = Array.from({ length: 24 }, (_, i) => {
      const start = iso(-i * 0.6 - 0.05);
      const failed = orders && i % 5 === 1 && level >= 0.2;
      const forRecord = orders ? i % 4 === 1 : i === 7;
      return { name: `08585${orders ? 1 : 2}${String(i).padStart(14, "0")}`, properties: {
        startTime: start, endTime: new Date(Date.parse(start) + (failed ? 2_400 : 6_000 + i * 120)).toISOString(), status: failed ? "Failed" : "Succeeded",
        ...(failed ? { code: "BadGateway", error: { code: "BadGateway", message: "The ERP service answered 502 Bad gateway." } } : {}),
        trigger: { name: "When_a_row_is_added", status: "Succeeded", outputsLink: { uri: `https://flowoutputs.example.invalid/run/${forRecord ? DEMO_RECORD : `0000abcd-0000-4000-8000-${String(5000 + i).padStart(12, "0")}`}` } }
      } };
    });
    return { value };
  }
  if (/\/runs\/[0-9a-z]+\/actions\?/i.test(path)) {
    const failed = /\/runs\/085851\d{13}1\//.test(path) || /0{12}6\/actions|0{11}11\/actions/.test(path);
    return { value: [
      { name: "Get_the_order", properties: { status: "Succeeded", startTime: iso(-0.1), endTime: iso(-0.0999) } },
      { name: "Send_to_ERP", properties: { status: failed ? "Failed" : "Succeeded", startTime: iso(-0.0999), endTime: iso(-0.0998), ...(failed ? { code: "BadGateway", error: { code: "BadGateway", message: "The ERP service answered 502 Bad gateway." } } : {}) } },
      { name: "Update_the_order_status", properties: { status: failed ? "Skipped" : "Succeeded", startTime: iso(-0.0998), endTime: iso(-0.0997) } }
    ] };
  }
  return undefined;
}

// ------------------------------------------------------------------ Azure (management.azure.com, *.vault.azure.net)

const RG = `/subscriptions/${SUB}/resourceGroups/rg-example-integration`;

/** Answers an Azure Resource Manager GET. */
export function demoArm(path: string, level: number): Body | undefined {
  const p = path.split("?")[0]!;
  if (p === "/subscriptions") return { value: [{ subscriptionId: SUB, displayName: "Example Manufacturing - Integration", state: "Enabled" }] };
  const kind = (provider: string) => p.endsWith(`/providers/${provider}`);
  if (kind("Microsoft.Web/sites")) return { value: [
    { id: `${RG}/providers/Microsoft.Web/sites/example-erp-bridge`, name: "example-erp-bridge", kind: "functionapp", properties: { httpsOnly: level < 0.4, state: "Running" } },
    { id: `${RG}/providers/Microsoft.Web/sites/example-portal-api`, name: "example-portal-api", kind: "app", properties: { httpsOnly: true, state: level >= 0.6 ? "Stopped" : "Running" } }
  ] };
  if (/\/sites\/[^/]+\/config\/web$/.test(p)) return { properties: { minTlsVersion: level >= 0.5 ? "1.0" : "1.2", ftpsState: "FtpsOnly", netFrameworkVersion: "v8.0" } };
  if (kind("Microsoft.KeyVault/vaults")) return { value: [{ id: `${RG}/providers/Microsoft.KeyVault/vaults/example-mfg-kv`, name: "example-mfg-kv", properties: { vaultUri: "https://example-mfg-kv.vault.azure.net/", enableSoftDelete: true, enablePurgeProtection: level < 0.3, enableRbacAuthorization: false } }] };
  if (kind("Microsoft.ServiceBus/namespaces")) return { value: [{ id: `${RG}/providers/Microsoft.ServiceBus/namespaces/example-mfg-bus`, name: "example-mfg-bus", properties: { minimumTlsVersion: "1.2", disableLocalAuth: false } }] };
  if (/\/namespaces\/[^/]+\/queues$/.test(p)) return { value: [{ name: "orders", properties: { countDetails: { deadLetterMessageCount: Math.round(37 * level) } } }, { name: "invoices", properties: { countDetails: { deadLetterMessageCount: 0 } } }] };
  if (kind("Microsoft.Storage/storageAccounts")) return { value: [{ id: `${RG}/providers/Microsoft.Storage/storageAccounts/examplemfgfiles`, name: "examplemfgfiles", properties: { supportsHttpsTrafficOnly: true, allowBlobPublicAccess: level >= 0.3, minimumTlsVersion: "TLS1_2", allowSharedKeyAccess: true } }] };
  if (kind("Microsoft.Logic/workflows")) return { value: [{ id: `${RG}/providers/Microsoft.Logic/workflows/example-invoice-import`, name: "example-invoice-import", properties: { state: "Enabled" } }] };
  if (/\/workflows\/[^/]+\/runs$/.test(p)) return { value: Array.from({ length: Math.round(4 * level) }, (_, i) => ({ name: `run${i}` })) };
  if (kind("Microsoft.Insights/components")) return { value: [{ id: `${RG}/providers/Microsoft.Insights/components/example-mfg-insights`, name: "example-mfg-insights", properties: { AppId: "00000000-0000-4000-8000-000000000abc", RetentionInDays: 90, IngestionMode: "LogAnalytics" } }] };
  if (kind("Microsoft.EventHub/namespaces")) return { value: [] };
  if (kind("Microsoft.Authorization/roleAssignments")) return { value: [] };
  if (kind("Microsoft.Advisor/recommendations")) return { value: [
    { id: `${RG}/providers/Microsoft.Advisor/recommendations/r1`, properties: { category: "Security", impact: "High", impactedValue: "examplemfgfiles", shortDescription: { problem: "Storage account public access should be disallowed", solution: "Turn off anonymous public read access to containers and blobs." } } },
    { id: `${RG}/providers/Microsoft.Advisor/recommendations/r2`, properties: { category: "Cost", impact: "Low", impactedValue: "example-portal-api", shortDescription: { problem: "Right-size underused App Service plans", solution: "Move to a smaller plan." } } }
  ] };
  if (kind("Microsoft.AlertsManagement/alerts")) return { value: level < 0.15 ? [] : [
    { id: `/subscriptions/${SUB}/providers/Microsoft.AlertsManagement/alerts/a1`, name: "Dead-lettered orders on example-mfg-bus", properties: { essentials: { severity: "Sev2", monitorCondition: "Fired", alertState: "New", targetResource: `${RG}/providers/Microsoft.ServiceBus/namespaces/example-mfg-bus`, targetResourceName: "example-mfg-bus", startDateTime: iso(-1.5), lastModifiedDateTime: iso(-1.5), description: "More than 10 messages were dead-lettered on the orders queue." } } }
  ] };
  return /\/providers\//.test(p) ? { value: [] } : undefined;
}

/** Answers a Key Vault GET (secrets and certificates, never their values). */
export function demoVault(path: string): Body | undefined {
  const exp = (days: number) => Math.round((Date.now() + days * 86_400_000) / 1000);
  if (path.startsWith("/secrets")) return { value: [
    { id: "https://example-mfg-kv.vault.azure.net/secrets/erp-api-key", attributes: { enabled: true, exp: exp(12) } },
    { id: "https://example-mfg-kv.vault.azure.net/secrets/sftp-password", attributes: { enabled: true, exp: exp(160) } },
    { id: "https://example-mfg-kv.vault.azure.net/secrets/old-key", attributes: { enabled: false, exp: exp(-40) } }
  ] };
  if (path.startsWith("/certificates")) return { value: [{ id: "https://example-mfg-kv.vault.azure.net/certificates/portal-tls", attributes: { enabled: true, exp: exp(34) } }] };
  return undefined;
}

// ------------------------------------------------------------------ Application Insights (api.applicationinsights.io)

/** The demo's Application IDs: Dataverse environments, Business Central Production and the Power Pages site. */
export const DEMO_APP_IDS = { dataverse: "00000000-0000-4000-8000-000000000abc", bc: "00000000-0000-4000-8000-0000000000bc", site: "00000000-0000-4000-8000-0000000005e1" };

const table = (cols: string[], rows: unknown[][]) => ({ tables: [{ name: "PrimaryResult", columns: cols.map((name) => ({ name })), rows }] });

/** Answers an Application Insights query (GET with ?query=, or POST). Knows each query the console sends by its words. */
export function demoAppInsights(path: string, kql: string): Body {
  const app = /\/apps\/([0-9a-f-]{36})\//.exec(path)?.[1] ?? "";
  const kind = app === DEMO_APP_IDS.bc ? "bc" : app === DEMO_APP_IDS.site ? "site" : "dataverse";
  const from = /datetime\((\d{4}-\d{2}-\d{2})\)/.exec(kql)?.[1];
  const months: string[] = [];
  if (from) {
    const d = new Date(`${from}T00:00:00Z`);
    const now = new Date();
    while (d <= now && months.length < 24) { months.push(d.toISOString()); d.setUTCMonth(d.getUTCMonth() + 1); }
  }
  const slow = (i: number) => 1 + ((months.length - 1 - i) / Math.max(1, months.length - 1)) * 0.6;
  if (/RT0004/.test(kql)) return table(["month", "signIns", "signInUsers"], months.map((m, i) => [m, 1400 + i * 35, 38 + (i % 4)]));
  if (/^requests/.test(kql)) return table(["month", "requests", "failed"], months.map((m, i) => [m, 52_000 + i * 900, Math.round(420 / slow(i)) - 200]));
  if (/by month = startofmonth/.test(kql)) {
    const base = kind === "bc" ? { v: 31_000, u: 41, avg: 1300, p95: 3600 } : kind === "site" ? { v: 88_000, u: 5200, avg: 900, p95: 2600 } : { v: 18_000, u: 42, avg: 2100, p95: 5200 };
    return table(["month", "views", "users", "avgMs", "p95Ms"], months.map((m, i) => [m, base.v + i * 380, base.u + (i % 4), Math.round(base.avg * slow(i)), Math.round(base.p95 * slow(i))]));
  }
  if (/by app\b/.test(kql)) return table(["app", "views", "users", "avgMs", "p95Ms"], [["Order management", 9800, 26, 2500, 6200], ["Customer Service Hub", 6100, 14, 1900, 4400], ["Sales Hub", 2100, 9, 1700, 3900]]);
  if (/by tbl, kind/.test(kql)) return table(["tbl", "kind", "views", "users", "avgMs", "p95Ms"], [["ex_order", "form", 2400, 22, 4300, 9100], ["ex_order", "view", 4100, 25, 1400, 3100], ["account", "form", 5200, 30, 2600, 6100], ["contact", "form", 3300, 27, 1800, 4000], ["incident", "form", 3100, 12, 2300, 5000]]);
  if (/by page, tbl/.test(kql)) {
    const pages: [string, string, number, number, number][] =
      kind === "bc" ? [["Sales Order", "42", 6200, 2100, 5800], ["Item Card", "30", 4800, 900, 2400], ["Posted Sales Invoices", "143", 3900, 2600, 7400], ["Customer Ledger Entries", "25", 2100, 3100, 8800], ["Purchase Order", "50", 1900, 1500, 3900]]
      : kind === "site" ? [["/", "example-portal.powerappsportals.com", 41_000, 700, 1900], ["/repairs/new", "example-portal.powerappsportals.com", 9_200, 1800, 5200], ["/my-account", "example-portal.powerappsportals.com", 7_400, 1300, 3600], ["/search", "example-portal.powerappsportals.com", 5_100, 2100, 6900]]
      : [["Order: main form", "ex_order", 2400, 4300, 9100], ["Account: main form", "account", 5200, 2600, 6100], ["Case: main form", "incident", 3100, 2300, 5000], ["Active orders view", "ex_order", 4100, 1400, 3100]];
    const sorted = /top 10 by views/.test(kql) ? pages.slice().sort((a, b) => b[2] - a[2]) : pages.slice().sort((a, b) => b[4] - a[4]);
    return table(["page", "tbl", "views", "avgMs", "p95Ms"], sorted);
  }
  return table([], []);
}

// ------------------------------------------------------------------ Power Pages (Dataverse rows)

/** The Power Pages site's rows (enhanced data model) for a production environment; undefined for other tables. */
export function demoPowerPages(p: string, client: string, level: number, ago: (h: number) => string): Body[] | undefined {
  if (!/^powerpage/.test(p)) return undefined;
  const site = client.startsWith("Sample") ? { id: "00000000-0000-4000-8000-0000000005a1", name: "Tenant portal" } : { id: "00000000-0000-4000-8000-0000000005a2", name: "Dealer portal" };
  if (p.startsWith("powerpagesites")) return [{ powerpagesiteid: site.id, name: site.name, modifiedon: ago(30) }];
  if (/^powerpagecomponents\([^)]+\)\/powerpagecomponent_mspp_webrole_contact/.test(p)) return Array.from({ length: p.includes("r-anon") ? 0 : p.includes("r-admin") ? 6 : 240 }, (_, i) => ({ contactid: `c${i}` }));
  if (p.startsWith("powerpagecomponents")) {
    const c = (id: string, type: number, name: string, content: Body, hoursAgo: number, by = "Sam Example") => ({ powerpagecomponentid: id, name, powerpagecomponenttype: type, content: JSON.stringify(content), _powerpagesiteid_value: site.id, modifiedon: ago(hoursAgo), "_modifiedby_value@OData.Community.Display.V1.FormattedValue": by });
    return [
      c("r-anon", 11, "Anonymous Users", { adx_anonymoususersrole: true }, 900),
      c("r-auth", 11, "Authenticated Users", { adx_authenticatedusersrole: true }, 900),
      c("r-admin", 11, "Administrators", {}, 400),
      c("tp1", 18, "Repairs: own", { adx_entitylogicalname: "ex_repair", adx_scope: 756150001, adx_read: true, adx_write: true, adx_create: true, adx_entitypermission_webrole: ["r-auth"] }, 300),
      c("tp2", 18, "Properties: everyone", { adx_entitylogicalname: "ex_property", adx_scope: 756150000, adx_read: true, adx_write: level >= 0.3, adx_entitypermission_webrole: ["r-anon"] }, 48, "Alex Sample"),
      c("tp3", 18, "Contacts: global", { adx_entitylogicalname: "contact", adx_scope: 756150000, adx_read: true, adx_entitypermission_webrole: ["r-auth"] }, 700),
      c("s1", 9, "Authentication/Registration/Enabled", { adx_value: "true" }, 1000),
      c("s2", 9, "Authentication/Registration/OpenRegistrationEnabled", { adx_value: level >= 0.4 ? "true" : "false" }, 200),
      c("s3", 9, "Webapi/contact/enabled", { adx_value: "true" }, 72, "Alex Sample"),
      c("s4", 9, "Webapi/contact/fields", { adx_value: "*" }, 72, "Alex Sample"),
      c("s5", 9, "HTTP/X-Frame-Options", { adx_value: "SAMEORIGIN" }, 1000),
      c("wt1", 8, "Repair list", { adx_source: "{% fetchxml repairs %}<fetch><entity name=\"ex_repair\"><all-attributes /></entity></fetch>{% endfetchxml %}" }, 26, "Jo Placeholder"),
      c("wp1", 2, "Home", { adx_customjavascript: "" }, 500),
      c("wp2", 2, "Report a repair", { adx_customjavascript: "var apiKey = 'demo-not-a-real-key';" }, 20, "Jo Placeholder"),
      c("sn1", 7, "Footer", { adx_value: "© Example" }, 2000)
    ];
  }
  return [];
}

// ------------------------------------------------------------------ The canned assistant (assistant.example.invalid)

/** The demo assistant's settings (Anthropic Messages format, at a host that can't be reached). */
export const DEMO_ASSISTANT = { provider: "anthropic" as const, baseUrl: "https://assistant.example.invalid", model: "demo-assistant", auth: "key" as const, maxTurns: 4 };
/** The demo assistant's made-up key: only ever sent to assistant.example.invalid, which the demo answers itself. */
export const DEMO_ASSISTANT_KEY = "demo-not-a-real-key";

/** Which tool the demo assistant uses for a question, by its words, and the arguments (worked out when asked). */
const PICK: [RegExp, string, () => Body][] = [
  [/expir|secret|certificate|renew/i, "expiring", () => ({ withinDays: 60 })],
  [/coming|release|wave|turn on|microsoft/i, "release_wave", () => ({ env: "MFG-PROD", days: 90 })],
  [/chang/i, "changes", () => ({ env: "MFG-PROD", from: iso(-7).slice(0, 10) })],
  [/better|improv|fixed/i, "improvements", () => ({ from: iso(-180).slice(0, 7) })],
  [/department|finance|message center|act on/i, "message_center", () => ({})],
  [/environments|which|list/i, "list_environments", () => ({})],
  [/./, "health_summary", () => ({ env: /SHT|housing/i.test(lastQuestion) ? "SHT-PROD" : /UAT/i.test(lastQuestion) ? "MFG-UAT" : /DEV/i.test(lastQuestion) ? "MFG-DEV" : "MFG-PROD" })]
];
let lastQuestion = "";

/**
 * Answers one assistant turn. The first turn picks a tool from words in the question; the next, given the
 * tool's answer, writes a short reply from it. The real loop, tools and panel run unchanged around it.
 */
export function demoAssistant(body: { messages?: { role: string; content: unknown }[]; tools?: { name: string }[] }): Body {
  const msgs = body.messages ?? [];
  const last = msgs.at(-1);
  const blocks = Array.isArray(last?.content) ? (last!.content as Body[]) : [];
  const result = blocks.find((b) => b.type === "tool_result");
  const reply = (text: string) => ({ id: "msg_demo", type: "message", role: "assistant", model: "demo-assistant", stop_reason: "end_turn", content: [{ type: "text", text }], usage: { input_tokens: 0, output_tokens: 0 } });
  if (result) {
    const raw = typeof result.content === "string" ? result.content : JSON.stringify(result.content);
    return reply(summarise(raw));
  }
  const question = typeof last?.content === "string" ? last.content : blocks.filter((b) => b.type === "text").map((b) => String(b.text)).join(" ");
  if (/^reply ok/i.test(question.trim())) return reply("OK");
  const names = new Set((body.tools ?? []).map((t) => t.name));
  lastQuestion = question;
  const [, tool, args] = PICK.find(([re, t]) => re.test(question) && names.has(t)) ?? [];
  const input = args?.();
  if (!tool) return reply("Demo assistant: I can only answer from the console's made-up data. Try asking what's red in MFG-PROD, or what expires soon.");
  return { id: "msg_demo", type: "message", role: "assistant", model: "demo-assistant", stop_reason: "tool_use", content: [{ type: "tool_use", id: "toolu_demo", name: tool, input }], usage: { input_tokens: 0, output_tokens: 0 } };
}

/** A few plain lines from a tool's answer, for the demo. The answer may be wrapped and cut short, so it's read as text. */
function summarise(raw: string): string {
  const lines: string[] = ["Demo assistant (made-up data, worked out from the console's own tools):"];
  const num = (k: string) => new RegExp(`"${k}":\\s*(-?[\\d.]+|"[^"]*")`).exec(raw)?.[1]?.replace(/"/g, "");
  const facts = [["score", "Health score"], ["overall", "Overall"], ["total", "Changes"], ["count", "Items"]].map(([k, label]) => (num(k!) !== undefined ? `${label}: ${num(k!)}` : "")).filter(Boolean);
  if (facts.length) lines.push(facts.join(" · "));
  const seen = new Set<string>();
  for (const m of raw.matchAll(/"(title|feature|name|area)":\s*"([^"]{3,120})"/g)) {
    if (seen.has(m[2]!) || seen.size >= 6) continue;
    seen.add(m[2]!);
    lines.push(`- ${m[2]}`);
  }
  if (lines.length === 1) lines.push("Nothing to report from the made-up data.");
  lines.push("", "Open the matching page in the console for the detail.");
  return lines.join("\n");
}
