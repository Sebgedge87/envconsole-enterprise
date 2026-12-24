/**
 * Code review: a review of the client's own code in one Dataverse environment, optionally limited to
 * one solution. Plug-ins, JavaScript web resources, cloud flows, classic workflows, custom APIs and
 * connectors, Microsoft Solution Checker results and the Azure Functions in the client's
 * subscriptions, listed by component with severity and the fix. Excel and Word downloads.
 *
 * Reads only (GET). It never changes the client's code. Several rules come from the original
 * console's health check (run through the bridge), the rest are in `rules.ts`.
 */
import { MS_PREFIX } from "../../../legacy/src/core/firstparty.js";
import { healthCheckList, runHealthCheck, type Finding as LegacyFinding } from "../../../legacy/src/core/health.js";
import { releaseReportDocx } from "../../../legacy/src/core/releasereport.js";
import { checkerResults, checkerRuns, CheckerNotInstalledError } from "../../../legacy/src/core/solutionchecker.js";
import { AZURE, azureReader } from "../../../connectors/azure/index.js";
import { DATAVERSE, dataverseReader } from "../../../connectors/dataverse/index.js";
import type { Reader } from "../../../platform/connect/contract.js";
import type { ConnectorHub } from "../../../platform/connect/hub.js";
import type { Environment } from "../../../platform/directory/directory.js";
import { tablesWorkbook } from "../../../platform/documents/tableexport.js";
import { HttpError, type RouteHandler } from "../../../platform/http/server.js";
import { azureSubscriptionId } from "../../../platform/kernel/address.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";
import { legacyClient, legacyEnv } from "../../../platform/legacy/bridge.js";
import { scanEnvironment } from "../clientscript/index.js";
import { AREAS, connectorAuth, connectorFindings, customApiFindings, flowFindings, fromChecker, fromRag, runtimeFinding, runtimeOf, sortFindings, type Area, type Finding, type Severity } from "./rules.js";

const F = "codereview";
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The module's manifest. */
export const CODEREVIEW_MANIFEST: ModuleManifest = {
  id: "codereview",
  version: "1.0.0",
  name: "Code review",
  dependsOn: [],
  permissions: [{ id: "codereview.read", name: "Review the client's code", description: "Read plug-ins, scripts, flows, workflows, custom APIs, connectors, Solution Checker results and function apps to review them. Reads only." }],
  features: [{ id: F, name: "Code review", plan: "essentials", useCases: ["codereview"] }],
  routes: [{ method: "GET", path: "/api/codereview/report", permission: "codereview.read", feature: F }],
  pages: [{ route: "#/codereview", title: "Code review", group: "Apps & automation", permission: "codereview.read", feature: F }],
  jobs: [],
  reports: [{ id: "codereview.report", name: "Code review", audience: "client", formats: ["docx", "xlsx"], feature: F, description: "Findings in the client's own code by component, with severity and the fix.", page: "#/codereview", route: "/api/codereview/report", ask: { environment: "environment" } }],
  mcpTools: [],
  useCases: ["codereview"]
};

/** The original health checks the review reuses, by name, and the area each belongs to. */
export const LEGACY_CHECKS: Record<string, Area> = {
  "Plugin errors": "Plug-ins",
  "Plugin steps without filtering attributes": "Plug-ins",
  "Plugins on Retrieve": "Plug-ins",
  "Plugin code: secrets and hard-coded endpoints": "Plug-ins",
  "Plugin assemblies: isolation, framework and deployment": "Plug-ins",
  "Plugin step configuration": "Plug-ins",
  "Service endpoints and webhooks": "Plug-ins",
  "Web resources (JavaScript)": "JavaScript",
  "Classic background workflows": "Classic workflows",
  "Real-time workflows": "Classic workflows",
  "Dialogs": "Classic workflows"
};
/** Script rules the deprecated client script scan reports with line numbers instead. */
const COVERED_BY_SCAN = new Set(["js-xrm-page", "js-server-url", "js-odata2011"]);

/** What the APIs can't show, said on the page and in the downloads. */
export const NOT_COVERED = [
  "Business Central extension code (AL) can't be read through the APIs; review it in the source repository.",
  "Canvas app formulas can't be read through the APIs; use the app checker in Power Apps Studio.",
  "Azure Functions app settings (including whether secrets are Key Vault references) need a \"list\" call the console doesn't make, so they aren't checked."
];

/** Review findings from the original health check's findings, one per piece of evidence. Pure. */
export function fromLegacy(findings: (LegacyFinding & { check?: string })[], areaOf: (f: LegacyFinding) => Area | undefined): Finding[] {
  return findings.flatMap((f) => {
    const area = areaOf(f);
    if (!area || COVERED_BY_SCAN.has(f.id)) return [];
    if (f.error) return [{ area, component: "(environment)", rule: f.title, severity: "info" as Severity, detail: `This check couldn't run: ${f.error}`, fix: "" }];
    const severity = fromRag(f.rag);
    if (!severity) return [];
    const fix = f.recommendation ?? "";
    if (!f.evidence.length) return severity === "info" ? [] : [{ area, component: "(environment)", rule: f.title, severity, detail: f.summary, fix }];
    return f.evidence.slice(0, 200).map((e) => ({ area, component: e.label, ...(e.detail ? { where: e.detail } : {}), rule: f.title, severity, detail: f.summary, fix }));
  });
}

interface Inventory { scripts: Map<string, string>; assemblies: Map<string, string>; workflows: Map<string, string>; apis: Map<string, string>; connectors: Map<string, string> }

/** Names of the components in one solution, for limiting the review to it. */
async function inSolution(dv: Reader, solutionId: string, inv: Inventory): Promise<Set<string>> {
  const comps = await dv.all<{ objectid?: string }>(`solutioncomponents?$select=objectid,componenttype&$filter=_solutionid_value eq ${solutionId}`, 20000);
  const names = new Set<string>();
  for (const c of comps) {
    const id = (c.objectid ?? "").toLowerCase();
    for (const m of Object.values(inv)) { const n = (m as Map<string, string>).get(id); if (n) names.add(n.toLowerCase()); }
  }
  return names;
}

/** The function apps in the client's Azure subscriptions and their runtime findings. Reads only. */
async function functionApps(hub: ConnectorHub, subs: string[], now: Date): Promise<{ apps: number; findings: Finding[]; error?: string }> {
  const findings: Finding[] = [];
  let apps = 0;
  try {
    for (const sub of subs.slice(0, 10)) {
      const r = azureReader(sub, hub.use(AZURE));
      const sites = (await r.get<{ value?: { id: string; name: string; kind?: string }[] }>("providers/Microsoft.Web/sites?api-version=2023-01-01")).value ?? [];
      for (const s of sites.filter((x) => /functionapp/i.test(x.kind ?? "")).slice(0, 50)) {
        apps++;
        const rel = s.id.replace(/^\/subscriptions\/[^/]+\//i, "");
        type WebConfig = { linuxFxVersion?: string; netFrameworkVersion?: string; powerShellVersion?: string; javaVersion?: string | null; ftpsState?: string; minTlsVersion?: string };
        const cfg: WebConfig = await r.get<{ properties?: WebConfig }>(`${rel}/config/web?api-version=2023-01-01`).then((x) => x.properties ?? {}).catch(() => ({}));
        const f = runtimeFinding(s.name, runtimeOf(cfg), now);
        if (f) findings.push(f);
        if (/allallowed/i.test(cfg.ftpsState ?? "")) findings.push({ area: "Azure Functions", component: s.name, rule: "FTP allowed", severity: "medium", detail: "Plain FTP deployment is allowed.", fix: "Set FTP state to FTPS only, or disabled." });
        if (cfg.minTlsVersion && Number(cfg.minTlsVersion) < 1.2) findings.push({ area: "Azure Functions", component: s.name, rule: "Old TLS allowed", severity: "medium", detail: `Minimum TLS version ${cfg.minTlsVersion}.`, fix: "Set the minimum TLS version to 1.2." });
      }
    }
    return { apps, findings };
  } catch (e) {
    return { apps, findings, error: (e as Error).message.slice(0, 200) };
  }
}

/** The whole review of one environment. Reads only. */
export async function review(hub: ConnectorHub, env: Environment, subs: string[], solutionId: string | null, now = new Date()) {
  const dv = dataverseReader(env.address, { ...hub.use(DATAVERSE), headers: { prefer: 'odata.include-annotations="*",odata.maxpagesize=500' } });
  const wanted = healthCheckList().filter((c) => c.name in LEGACY_CHECKS);
  const areaOfCheck = new Map(wanted.map((c) => [c.id, LEGACY_CHECKS[c.name]!]));
  const notes: string[] = [];
  const [solutions, legacy, scan, flows, workflows, apis, connectors, scripts, assemblies, checker, azure] = await Promise.all([
    dv.all<{ solutionid: string; friendlyname?: string; uniquename?: string; ismanaged?: boolean }>("solutions?$select=solutionid,friendlyname,uniquename,ismanaged&$filter=isvisible eq true", 2000).catch(() => []),
    runHealthCheck(legacyClient(env, { hub, connector: DATAVERSE }), legacyEnv(env), { quick: true, only: wanted.map((c) => c.id), now }).then((r) => r.findings).catch((e: Error) => { notes.push(`Some plug-in and script checks couldn't run: ${e.message.slice(0, 160)}`); return []; }),
    scanEnvironment(dv).catch(() => null),
    dv.all<{ workflowid: string; name: string; clientdata?: string }>("workflows?$select=workflowid,name,clientdata&$filter=category eq 5 and type eq 1", 2000).catch(() => []),
    dv.all<{ workflowid: string; name: string; category: number; statecode: number }>("workflows?$select=workflowid,name,category,statecode&$filter=type eq 1 and (category eq 0 or category eq 2)", 5000).catch(() => []),
    dv.all<{ customapiid: string; uniquename: string; executeprivilegename?: string | null; allowedcustomprocessingsteptype?: number; isprivate?: boolean }>("customapis?$select=customapiid,uniquename,executeprivilegename,allowedcustomprocessingsteptype,isprivate", 2000).catch(() => []),
    dv.all<{ connectorid: string; name?: string; displayname?: string; connectionparameters?: string | null }>("connectors?$select=connectorid,name,displayname,connectionparameters", 500).catch(() => []),
    dv.all<{ webresourceid: string; name: string }>("webresourceset?$select=webresourceid,name&$filter=webresourcetype eq 3", 10000).catch(() => []),
    dv.all<{ pluginassemblyid: string; name: string }>("pluginassemblies?$select=pluginassemblyid,name", 2000).catch(() => []),
    checkerFindings(env, hub).catch((e: Error) => ({ findings: [] as Finding[], note: `Solution Checker results couldn't be read: ${e.message.slice(0, 160)}` })),
    subs.length ? functionApps(hub, subs, now) : Promise.resolve<{ apps: number; findings: Finding[]; error?: string }>({ apps: 0, findings: [] })
  ]);
  const custom = <T extends { name?: string; uniquename?: string }>(x: T) => !MS_PREFIX.test(x.uniquename ?? x.name ?? "");
  let findings: Finding[] = fromLegacy(legacy, (f) => areaOfCheck.get(f.check ?? ""));
  if (scan) {
    findings.push(...scan.hits.map((h): Finding => ({ area: "JavaScript", component: h.file, where: `line ${h.line}`, rule: h.removed ? "Removed client API" : "Deprecated client API", severity: h.removed ? "high" : "medium", detail: h.api, fix: h.replacement })));
    findings.push(...scan.unused.map((n): Finding => ({ area: "JavaScript", component: n, rule: "Script no form loads", severity: "info", detail: "No form's libraries include it. It may be used from the ribbon or a web resource page, or not at all.", fix: "Remove it if nothing uses it." })));
  }
  findings.push(...flows.flatMap((f) => flowFindings(f.name, f.clientdata ?? "")));
  const active = workflows.filter((w) => w.statecode === 1);
  const rules = active.filter((w) => w.category === 2).length;
  if (rules) findings.push({ area: "Classic workflows", component: "(environment)", rule: "Business rules", severity: "info", detail: `${rules} active business ${rules === 1 ? "rule" : "rules"}.`, fix: "Business rules are supported; keep their logic simple and documented." });
  const ownApis = apis.filter(custom);
  findings.push(...customApiFindings(ownApis));
  const conns = connectors.map((c) => ({ id: c.connectorid, name: c.displayname || c.name || c.connectorid, auth: connectorAuth(c.connectionparameters) }));
  findings.push(...connectorFindings(conns));
  findings.push(...checker.findings);
  if ("note" in checker && checker.note) notes.push(checker.note);
  findings.push(...azure.findings);
  if (azure.error) notes.push(`Azure function apps couldn't all be read: ${azure.error}`);
  let solution: { id: string; name: string } | null = null;
  if (solutionId) {
    const s = solutions.find((x) => x.solutionid.toLowerCase() === solutionId.toLowerCase());
    if (!s) throw new HttpError(404, "That solution wasn't found in this environment.");
    solution = { id: s.solutionid, name: s.friendlyname || s.uniquename || s.solutionid };
    const idMap = <T>(rows: T[], id: (r: T) => string, name: (r: T) => string) => new Map(rows.map((r) => [id(r).toLowerCase(), name(r)]));
    const names = await inSolution(dv, s.solutionid, {
      scripts: idMap(scripts, (r) => r.webresourceid, (r) => r.name), assemblies: idMap(assemblies, (r) => r.pluginassemblyid, (r) => r.name),
      workflows: idMap([...flows, ...workflows], (r) => r.workflowid, (r) => r.name), apis: idMap(apis, (r) => r.customapiid, (r) => r.uniquename), connectors: idMap(conns, (r) => r.id, (r) => r.name)
    });
    const asm = assemblies.map((a) => a.name.toLowerCase()).filter((n) => names.has(n));
    const solNames = [s.uniquename, s.friendlyname].filter(Boolean).map((x) => x!.toLowerCase());
    findings = findings.filter((f) => {
      const c = f.component.toLowerCase();
      if (f.area === "Azure Functions") return false;
      if (f.area === "Solution Checker") return solNames.some((n) => (f.where ?? "").toLowerCase().includes(n));
      return names.has(c) || asm.some((a) => c.includes(a));
    });
    notes.push("Limited to one solution: plug-in findings are matched by assembly name, and Azure Functions are left out.");
  }
  const counts = Object.fromEntries(AREAS.map((a) => [a, { high: 0, medium: 0, low: 0, info: 0 } as Record<Severity, number>]));
  for (const f of findings) counts[f.area]![f.severity]++;
  return {
    environment: { id: env.id, name: env.name }, solution,
    solutions: solutions.filter(custom).filter((s) => !/^(Default|Active|Basic)$/i.test(s.uniquename ?? "")).map((s) => ({ id: s.solutionid, name: s.friendlyname || s.uniquename || s.solutionid, managed: !!s.ismanaged })).sort((a, b) => a.name.localeCompare(b.name)),
    findings: sortFindings(findings), counts,
    inventory: { flows: flows.length, classicWorkflows: active.filter((w) => w.category === 0).length, businessRules: rules, customApis: ownApis.length, connectors: conns.length, scripts: scan?.scripts ?? null, functionApps: subs.length ? azure.apps : null },
    notes, notCovered: NOT_COVERED, at: now.toISOString()
  };
}

/** Solution Checker issues from each solution's latest run, as review findings. Reads only. */
async function checkerFindings(env: Environment, hub: ConnectorHub): Promise<{ findings: Finding[]; note?: string }> {
  const client = legacyClient(env, { hub, connector: DATAVERSE });
  try {
    const { latest } = await checkerRuns(client);
    const runs = latest.filter((r) => r.kind === "checker").slice(0, 10);
    const out: Finding[] = [];
    for (const run of runs) {
      const { issues } = await checkerResults(client, run.id);
      out.push(...issues.slice(0, 300).map((i): Finding => ({ area: "Solution Checker", component: i.component || run.solution || "(solution)", where: [run.solution, i.location].filter(Boolean).join(" · "), rule: i.rule, severity: fromChecker(i.severity), detail: i.message.slice(0, 400), fix: i.howToFix ? `See ${i.howToFix}` : "" })));
    }
    return { findings: out, ...(runs.length ? {} : { note: "No Solution Checker runs found. Run the checker on your solutions in Power Apps to add its results here." }) };
  } catch (e) {
    if (e instanceof CheckerNotInstalledError) return { findings: [], note: "Solution Checker isn't set up in this environment." };
    throw e;
  }
}

const SEV: Record<Severity, string> = { high: "High", medium: "Medium", low: "Low", info: "Information" };

/** The module's route handlers. */
export const CODEREVIEW_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/codereview/report": async (c) => {
    const env = await c.environment(c.query.get("environment"));
    if (env.kind !== "dataverse") throw new HttpError(400, "Choose a Dataverse environment to review.");
    const sol = c.query.get("solution");
    if (sol && !GUID.test(sol)) throw new HttpError(400, "That isn't a solution id.");
    const subs = (await c.directory.environments(c.ctx.clientId!)).filter((e) => e.kind === "azure").map((e) => azureSubscriptionId(e.address) ?? "").filter(Boolean);
    const r = await review(await c.systems(), env, subs, sol || null);
    await c.store.putRecord(`client/${c.ctx.clientId}/codereview`, env.id, { at: r.at, solution: r.solution?.name ?? null, counts: r.counts }).catch(() => undefined);
    const scope = r.solution ? `${env.name} · ${r.solution.name}` : env.name;
    const format = c.query.get("format");
    if (format === "xlsx") {
      const file = tablesWorkbook(`Code review · ${scope}`, [
        { sheet: "Findings", title: "Findings", columns: ["Area", "Severity", "Component", "Where", "Rule", "What was found", "Fix"], rows: r.findings.map((f) => [f.area, SEV[f.severity], f.component, f.where ?? "", f.rule, f.detail, f.fix]) },
        { sheet: "Notes", title: "Not covered and notes", columns: ["Note"], rows: [...r.notes, ...r.notCovered].map((n) => [n]) }
      ]);
      return { file, type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", name: `code-review-${env.id}.xlsx` };
    }
    if (format === "docx") {
      const client = await c.directory.client(c.ctx.clientId!);
      const total = (s: Severity) => r.findings.filter((f) => f.severity === s).length;
      const file = releaseReportDocx({
        title: "Code review", subtitle: scope, preparedFor: client?.name ?? "", preparedBy: (await c.directory.branding()).productName, date: r.at.slice(0, 10),
        sections: [
          { heading: "Summary", text: [`${total("high")} high, ${total("medium")} medium and ${total("low")} low findings across plug-ins, scripts, flows, workflows, custom APIs and connectors, Solution Checker and Azure Functions.`, "This review reads the code and its settings only; nothing was changed."] },
          ...AREAS.map((a) => {
            const list = r.findings.filter((f) => f.area === a && f.severity !== "info");
            return { heading: a, text: list.length ? [] : ["Nothing to report."], ...(list.length ? { table: { header: ["Severity", "Component", "Finding", "Fix"], rows: list.slice(0, 150).map((f) => [SEV[f.severity], f.where ? `${f.component} (${f.where})` : f.component, `${f.rule}: ${f.detail}`, f.fix]) } } : {}) };
          }),
          { heading: "Not covered", text: [...r.notCovered, ...r.notes] }
        ]
      });
      return { file, type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", name: `code-review-${env.id}.docx` };
    }
    return r;
  }
};
