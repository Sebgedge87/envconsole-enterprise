/**
 * The code review's own rules, all pure: cloud flow definitions, custom APIs and custom connectors,
 * Azure Functions runtimes, and how the original health check's findings become review findings.
 */

/** How serious a finding is. */
export type Severity = "high" | "medium" | "low" | "info";
/** The kinds of code the review covers, in page order. */
export const AREAS = ["Plug-ins", "JavaScript", "Cloud flows", "Classic workflows", "Custom APIs & connectors", "Solution Checker", "Azure Functions"] as const;
/** One of the review's areas. */
export type Area = (typeof AREAS)[number];

/** One finding: what, where, how serious, and the fix. */
export interface Finding { area: Area; component: string; where?: string; rule: string; severity: Severity; detail: string; fix: string }

const GUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const EMAIL = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const ORG_URL = /https:\/\/[a-z0-9-]+\.(?:crm\d*\.dynamics\.com|sharepoint\.com\/sites\/[^"'\s]+)/gi;

interface Action { type?: string; runAfter?: Record<string, string[]>; actions?: Record<string, Action>; else?: { actions?: Record<string, Action> }; cases?: Record<string, { actions?: Record<string, Action> }>; default?: { actions?: Record<string, Action> }; inputs?: unknown; runtimeConfiguration?: { concurrency?: unknown; secureData?: unknown }; limit?: { count?: unknown; timeout?: unknown } }

/** Every action in a flow, nested ones included, with its name. Pure. */
export function allActions(actions: Record<string, Action> | undefined): [string, Action][] {
  const out: [string, Action][] = [];
  const walk = (set: Record<string, Action> | undefined) => {
    for (const [name, a] of Object.entries(set ?? {})) {
      out.push([name, a]);
      walk(a.actions);
      walk(a.else?.actions);
      for (const c of Object.values(a.cases ?? {})) walk(c.actions);
      walk(a.default?.actions);
    }
  };
  walk(actions);
  return out;
}

/** Literal strings in an action's inputs, leaving out expressions (they start with "@"). Pure. */
function literals(v: unknown, out: string[] = []): string[] {
  if (typeof v === "string") { if (!v.startsWith("@")) out.push(v); }
  else if (Array.isArray(v)) v.forEach((x) => literals(x, out));
  else if (v && typeof v === "object") Object.values(v).forEach((x) => literals(x, out));
  return out;
}

const SECRET_HEADER = /authorization|api[-_]?key|secret|token|password|subscription-key/i;

/** Findings for one cloud flow from its definition (the workflow's clientdata). Pure. */
export function flowFindings(name: string, clientdata: string): Finding[] {
  let def: { properties?: { connectionReferences?: Record<string, { connection?: { connectionReferenceLogicalName?: string }; api?: { name?: string } }>; definition?: { triggers?: Record<string, Action & { inputs?: { host?: { operationId?: string }; parameters?: Record<string, unknown> } }>; actions?: Record<string, Action> } } };
  try { def = JSON.parse(clientdata) as typeof def; } catch { return [{ area: "Cloud flows", component: name, rule: "Definition unreadable", severity: "info", detail: "The flow's definition couldn't be read.", fix: "Open the flow in Power Automate to check it." }]; }
  const d = def.properties?.definition ?? {};
  const actions = allActions(d.actions);
  const out: Finding[] = [];
  const add = (rule: string, severity: Severity, detail: string, fix: string, where?: string) => out.push({ area: "Cloud flows", component: name, ...(where ? { where } : {}), rule, severity, detail, fix });
  if (actions.length && !actions.some(([, a]) => Object.values(a.runAfter ?? {}).some((s) => s.some((x) => /failed|timedout/i.test(x))))) {
    add("No error handling", "medium", "No action runs after a failure, so errors stop the flow with nobody told.", "Put the main steps in a Scope and add a step that runs after it fails or times out, to log or notify.");
  }
  for (const [n, a] of actions) {
    const t = (a.type ?? "").toLowerCase();
    if (t === "foreach" && !a.runtimeConfiguration?.concurrency) add("Loop without a concurrency setting", "low", "Apply to each with no concurrency setting.", "Set concurrency explicitly (sequential when order or shared variables matter, parallel otherwise), and filter the list first so large lists aren't looped.", n);
    if (t === "until" && !(a.limit?.count || a.limit?.timeout)) add("Do until without limits", "low", "Do until with no count or timeout set, so it relies on the defaults.", "Set a count and timeout that fit the work.", n);
    if (t === "http") {
      const inputs = (a.inputs ?? {}) as { headers?: Record<string, unknown>; authentication?: Record<string, unknown>; uri?: string };
      const secretHeader = Object.entries(inputs.headers ?? {}).some(([k, v]) => SECRET_HEADER.test(k) && typeof v === "string" && !v.startsWith("@"));
      const secretAuth = Object.entries(inputs.authentication ?? {}).some(([k, v]) => /password|secret|pfx/i.test(k) && typeof v === "string" && !v.startsWith("@"));
      if ((secretHeader || secretAuth) && !a.runtimeConfiguration?.secureData) add("HTTP action with a secret", "high", "A key, token or password is typed into the action and its inputs aren't secured, so it shows in run history.", "Keep the secret in Key Vault or an environment variable of type secret, and turn on Secure inputs.", n);
    }
  }
  const text = literals(d.actions ?? {}).join("\n");
  const urls = new Set(text.match(ORG_URL) ?? []);
  if (urls.size) add("Fixed addresses", "medium", `Fixed environment or site addresses: ${[...urls].slice(0, 3).join(", ")}.`, "Use an environment variable so the flow works after it's moved to another environment.");
  const emails = new Set((text.match(EMAIL) ?? []).map((e) => e.toLowerCase()));
  if (emails.size) add("Fixed email addresses", "low", `${emails.size} email ${emails.size === 1 ? "address is" : "addresses are"} typed in.`, "Use an environment variable or a lookup so people can change without editing the flow.");
  const guids = new Set((text.match(GUID) ?? []).map((g) => g.toLowerCase()));
  if (guids.size >= 3) add("Fixed IDs", "low", `${guids.size} record or object IDs are typed in; they usually differ between environments.`, "Look records up by name or alternate key, or use environment variables.");
  const direct = Object.entries(def.properties?.connectionReferences ?? {}).filter(([, r]) => !r.connection?.connectionReferenceLogicalName);
  if (direct.length) add("Connections not through connection references", "medium", `${direct.map(([k, r]) => r.api?.name ?? k).join(", ")} ${direct.length === 1 ? "uses" : "use"} a connection directly.`, "Use connection references so the connection can be set per environment when the solution is imported.");
  for (const [n, tr] of Object.entries(d.triggers ?? {})) {
    const p = tr.inputs?.parameters ?? {};
    const isDataverse = tr.inputs?.host?.operationId === "SubscribeWebhookTrigger";
    const message = Number(p["subscriptionRequest/message"] ?? 0);
    if (isDataverse && [3, 4, 6, 7].includes(message) && !p["subscriptionRequest/filteringattributes"] && !p["subscriptionRequest/filterexpression"]) {
      add("Trigger with no filter", "medium", "The Dataverse trigger runs on every update of the table.", "Set Select columns (filtering columns) or a filter row expression so it only runs when it needs to.", n);
    }
  }
  return out;
}

/** Findings for custom APIs: who can call them. Pure. */
export function customApiFindings(apis: { uniquename: string; executeprivilegename?: string | null; allowedcustomprocessingsteptype?: number; isprivate?: boolean }[]): Finding[] {
  return apis.flatMap((a) => {
    const out: Finding[] = [];
    if (!a.executeprivilegename) out.push({ area: "Custom APIs & connectors", component: a.uniquename, rule: "Custom API anyone can call", severity: "medium", detail: "No privilege is needed to call it, so anyone who can sign in to the environment can.", fix: "Set an execute privilege so only roles that need it can call the API." });
    if (a.allowedcustomprocessingsteptype === 2) out.push({ area: "Custom APIs & connectors", component: a.uniquename, rule: "Other plug-ins can run synchronously on it", severity: "info", detail: "Allowed processing steps: synchronous and asynchronous.", fix: "Allow only asynchronous steps (or none) unless other plug-ins must run inside the call." });
    return out;
  });
}

/** How a custom connector signs in, from its connection parameters. Pure. */
export function connectorAuth(parameters: string | null | undefined): string {
  let p: Record<string, { type?: string }> = {};
  try { p = JSON.parse(parameters || "{}") as typeof p; } catch { return "Unknown"; }
  const types = Object.entries(p).map(([k, v]) => [k.toLowerCase(), (v.type ?? "").toLowerCase()]);
  if (types.some(([, t]) => t === "oauthsetting")) return "OAuth";
  if (types.some(([k, t]) => t === "securestring" && /user|pass/.test(k))) return "Basic";
  if (types.some(([, t]) => t === "securestring")) return "API key";
  return types.length ? "Other" : "No authentication";
}

/** Findings for custom connectors: how they authenticate. Pure. */
export function connectorFindings(connectors: { name: string; auth: string }[]): Finding[] {
  return connectors.flatMap((c): Finding[] => {
    if (c.auth === "No authentication") return [{ area: "Custom APIs & connectors", component: c.name, rule: "Custom connector with no authentication", severity: "high", detail: "The API behind it accepts calls without signing in.", fix: "Protect the API with OAuth (Microsoft Entra ID) and set the connector to use it." }];
    if (c.auth === "Basic" || c.auth === "API key") return [{ area: "Custom APIs & connectors", component: c.name, rule: `Custom connector with ${c.auth === "Basic" ? "a user name and password" : "an API key"}`, severity: "low", detail: `It signs in with ${c.auth === "Basic" ? "basic authentication" : "an API key"}, which each maker has to hold.`, fix: "Prefer OAuth with Microsoft Entra ID where the API supports it." }];
    return [];
  });
}

/** When each Azure Functions language version's support ends. */
export const RUNTIME_END: Record<string, Record<string, string>> = {
  ".NET": { "6.0": "2024-11-12", "7.0": "2024-05-14", "8.0": "2026-11-10", "9.0": "2026-11-10", "10.0": "2028-11-14" },
  Node: { "14": "2023-04-30", "16": "2023-09-11", "18": "2025-04-30", "20": "2026-04-30", "22": "2027-04-30", "24": "2028-04-30" },
  Python: { "3.7": "2023-06-27", "3.8": "2024-10-07", "3.9": "2025-10-31", "3.10": "2026-10-31", "3.11": "2027-10-31", "3.12": "2028-10-31" },
  PowerShell: { "7.2": "2024-11-08", "7.4": "2026-11-10" }
};

/** The language and version a function app runs, from its web configuration. Pure. */
export function runtimeOf(cfg: { linuxFxVersion?: string; netFrameworkVersion?: string; powerShellVersion?: string; javaVersion?: string | null }): { stack: string; version: string } | null {
  const fx = (cfg.linuxFxVersion ?? "").split("|");
  if (fx.length === 2 && fx[0]) {
    const s = fx[0].toLowerCase();
    let stack = fx[0];
    if (s.startsWith("dotnet")) stack = ".NET";
    else if (s === "node") stack = "Node";
    else if (s === "python") stack = "Python";
    else if (s === "powershell") stack = "PowerShell";
    else if (s === "java") stack = "Java";
    return { stack, version: fx[1]!.replace(/-lts$/i, "") };
  }
  if (cfg.powerShellVersion && /^\d/.test(cfg.powerShellVersion)) return { stack: "PowerShell", version: cfg.powerShellVersion };
  if (cfg.javaVersion) return { stack: "Java", version: cfg.javaVersion };
  const net = /^v(\d+\.\d+)$/.exec(cfg.netFrameworkVersion ?? "");
  if (net && net[1] !== "4.0") return { stack: ".NET", version: net[1]! };
  return null;
}

/** A finding for a function app's runtime if its support has ended or ends within 180 days. Pure. */
export function runtimeFinding(app: string, rt: { stack: string; version: string } | null, now: Date): Finding | null {
  if (!rt) return { area: "Azure Functions", component: app, rule: "Runtime version not readable", severity: "info", detail: "The language version is kept in app settings, which the console doesn't read.", fix: "Check the version on the function app's Configuration page." };
  const major = rt.stack === "Python" || rt.stack === "PowerShell" ? rt.version.split(".").slice(0, 2).join(".") : rt.version.split(".")[0]!;
  const key = rt.stack === ".NET" ? `${major}.0` : major;
  const end = RUNTIME_END[rt.stack]?.[key];
  if (!end) return null;
  const days = (Date.parse(end) - now.getTime()) / 86_400_000;
  const label = `${rt.stack} ${rt.version}`;
  if (days < 0) return { area: "Azure Functions", component: app, rule: "Runtime out of support", severity: "high", detail: `${label}: support ended ${end}.`, fix: "Move to a supported version and redeploy; out-of-support versions get no security fixes." };
  if (days < 180) return { area: "Azure Functions", component: app, rule: "Runtime support ends soon", severity: "medium", detail: `${label}: support ends ${end}.`, fix: "Plan the move to a newer version before then." };
  return null;
}

/** Severity from a health check rating. Pure. */
export function fromRag(rag: string): Severity | null {
  if (rag === "red") return "high";
  if (rag === "amber") return "medium";
  if (rag === "info") return "info";
  return null;
}

/** Severity from a Solution Checker severity. Pure. */
export function fromChecker(s: string): Severity {
  if (/critical|high/i.test(s)) return "high";
  if (/medium/i.test(s)) return "medium";
  if (/low/i.test(s)) return "low";
  return "info";
}

const ORDER: Severity[] = ["high", "medium", "low", "info"];
/** Findings sorted by area, then severity, then component. Pure. */
export function sortFindings(f: Finding[]): Finding[] {
  return [...f].sort((a, b) => AREAS.indexOf(a.area) - AREAS.indexOf(b.area) || ORDER.indexOf(a.severity) - ORDER.indexOf(b.severity) || a.component.localeCompare(b.component));
}
