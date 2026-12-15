import type { EnvConfig } from "./config.js";
import type { PreviousRun } from "./healthtrend.js";
import { DEFAULT_MODEL, healthScore, type HealthScore, type ScoreModel } from "./healthscore.js";
import type { DataverseClient } from "./dataverse.js";
import type { PermittedLayer } from "./unmanagedlayers.js";
import { isStuck, listProblemJobs, PROBLEM_LABEL, type Job } from "./jobs.js";
import { getTraceSetting, listFlowRuns, listPluginLogs, type FlowRun, type PluginLog, type TraceSetting } from "./runs.js";
import { getSystemAudit, type SystemAudit } from "./audit.js";
import { listSolutions, isMicrosoftPublisher, type Solution } from "./solutions.js";
import { listConnectionRefs, listEnvVars, type ConnectionRef, type EnvVar } from "./configdata.js";
import { rolePrivileges, type PrivilegeEntry } from "./security.js";
import { ROLE_TEMPLATES } from "./access.js";
import { mapLimit } from "./util.js";
import { MS_CODE, MS_PREFIX, PEOPLE_JOBS, microsoftSolutionIds } from "./firstparty.js";
import { MORE_CHECKS as HEALTH_MORE, type MoreLoader } from "./healthmore.js";
import { POWER_PAGES_CHECKS } from "./powerpages.js";
/** The checks after the first ones in CHECKS: healthmore.ts, then the Power Pages sites. */
const MORE_CHECKS = [...HEALTH_MORE, ...POWER_PAGES_CHECKS];
import type { GraphRead } from "./graphread.js";

/**
 * System health check for presales and client reviews. Read-only: every query is a GET.
 * Each check gives a RAG rating against documented thresholds, the evidence behind it and a
 * recommendation. The thresholds are in one place (each check's `criteria`) so they're easy to tune.
 */

export type Rag = "red" | "amber" | "green" | "info";
export type AreaId = "processes" | "design" | "integration" | "security" | "alm" | "code" | "data" | "powerpages" | "rulesets";

/** The health check's areas (processes, design, plugins and integrations, security…) in report order, with what each covers. */
export const AREAS: { id: AreaId; name: string; about: string }[] = [
  { id: "processes", name: "Failed and long-running processes", about: "System jobs, cloud flows and plugins that fail, get stuck or run too long." },
  { id: "design", name: "Process design", about: "Automation built with the wrong tool: classic workflows, flows that should be plugins or Azure Functions, plugin registrations that cost performance." },
  { id: "integration", name: "Plugins and integrations", about: "Plugin code and registrations, where Dataverse sends events, custom APIs, and the app registrations integrations sign in with." },
  { id: "security", name: "Security and access", about: "Who has administrator or broader access than they need, and whether changes are audited." },
  { id: "alm", name: "ALM and configuration", about: "How changes reach production, and configuration that breaks automation." },
  { id: "code", name: "Web resources (JavaScript)", about: "Client scripts using deprecated or unsupported techniques, or carrying secrets." },
  { id: "data", name: "Data and storage", about: "Table usage, records without names, knowledge articles, and the system tables that grow without limits." },
  { id: "powerpages", name: "Power Pages sites", about: "Power Pages (portal) sites: data anonymous visitors can reach, permissions that see every record, the Web API, sign-up, error details and security headers." },
  { id: "rulesets", name: "Microsoft health rule sets", about: "Results of Microsoft's own health-check rule sets (Solution Health Hub), where they have been run in the environment." }
];

export interface Evidence {
  label: string;
  detail?: string;
  /** Grouping, e.g. the publisher prefix or plugin namespace. */
  group?: string;
  /** The label is a person's name (hidden when the report is pseudonymised). */
  person?: boolean;
  /** People's names that appear in the detail (hidden when the report is pseudonymised). */
  people?: string[];
}

export interface Finding {
  id: string;
  area: AreaId;
  title: string;
  rag: Rag;
  /** One line: what was found. */
  summary: string;
  /** How the RAG rating is decided. */
  criteria: string;
  recommendation?: string;
  effort?: "S" | "M" | "L";
  quickWin?: boolean;
  evidence: Evidence[];
  /** Set when the check couldn't run (missing permission, feature not available). */
  error?: string;
  /** The check it came from (`c0`, `c1`… as healthCheckList gives them), for its own scoring. */
  check?: string;
}

export interface AreaResult {
  /** None of this area's checks were chosen to run. */
  notRun?: boolean;
  id: AreaId;
  name: string;
  rag: Rag;
  red: number;
  amber: number;
  green: number;
}

export interface EnvHealthCheck {
  env: string;
  label: string;
  url: string;
  managed: boolean;
  ranAt: string;
  days: number;
  overall: Rag;
  areas: AreaResult[];
  findings: Finding[];
  inventory: { label: string; value: string | number }[];
  /** When only some checks were chosen: how many ran, of how many. */
  checksRun?: number;
  checksTotal?: number;
  /** Microsoft first-party items left out of the review (they can't be changed). */
  /** Facts for the "current state" part of a written health check. */
  currentState?: CurrentState;
  /** The health score (healthscore.ts), from the findings and the model below. */
  score?: HealthScore;
  /** Where the red and amber findings are: each component (publisher prefix, plug-in assembly, table…) with its findings. */
  components?: ComponentFindings[];
  /** The score model this run was scored with (so a later change doesn't alter it). Older runs don't have it. */
  scoreModel?: ScoreModel;
  /** The environment's run before this one, and what changed since it (undefined for the first run). */
  previous?: PreviousRun;
  excluded?: { workflows: number; flows: number; steps: number; flowRuns: number; pluginLogs: number; jobs: number; variables: number; connections: number };
}

/** One component (a publisher prefix, plug-in namespace, table or package, as the evidence groups it) and the checks that found problems in it. */
export interface ComponentFindings {
  name: string;
  red: number;
  amber: number;
  /** Items found (evidence rows) in it. */
  items: number;
  /** The findings, worst first: title and rating. */
  findings: { title: string; rag: Rag }[];
}

/**
 * Where a run's red and amber findings are, by component: the evidence's group (publisher prefix, plug-in
 * namespace, table, package). Findings from checks turned off in the score are left out. Pure; worst first.
 */
export function findingsByComponent(findings: Finding[], model?: ScoreModel, max = 30): ComponentFindings[] {
  const by = new Map<string, ComponentFindings>();
  for (const f of findings) {
    if (f.error || (f.rag !== "red" && f.rag !== "amber") || (f.check && model?.checks?.[f.check]?.off)) continue;
    const groups = new Map<string, number>();
    for (const e of f.evidence) if (e.group) groups.set(e.group, (groups.get(e.group) ?? 0) + 1);
    for (const [g, n] of groups) {
      const c = by.get(g) ?? { name: g, red: 0, amber: 0, items: 0, findings: [] };
      c[f.rag]++;
      c.items += n;
      c.findings.push({ title: f.title, rag: f.rag });
      by.set(g, c);
    }
  }
  return [...by.values()]
    .map((c) => ({ ...c, findings: c.findings.sort((a, b) => (a.rag === b.rag ? a.title.localeCompare(b.title) : a.rag === "red" ? -1 : 1)) }))
    .sort((a, b) => b.red - a.red || b.amber - a.amber || b.items - a.items || a.name.localeCompare(b.name))
    .slice(0, max);
}

export interface CurrentState {
  version?: string;
  /** Custom security roles (root business unit). */
  roles: string[];
  /** The same roles with how many privileges they hold and how many enabled people and teams have them. */
  roleDetails?: { name: string; privileges: number; users: number; teams: number }[];
  /** Non-Microsoft solutions, with how long since each was last changed. */
  solutions: { name: string; uniqueName: string; publisher: string; version: string; managed: boolean; daysSinceUpdate?: number }[];
  /** Model-driven apps. */
  apps: { name: string; microsoft: boolean }[];
}

// ------------------------------------------------------------------ data loading

interface RawWorkflow {
  workflowid: string;
  name: string;
  category: number;
  mode?: number;
  statecode: number;
  primaryentity?: string;
  solutionid?: string | null;
  owninguser?: { fullname?: string; isdisabled?: boolean; applicationid?: string | null } | null;
}
interface RawStep {
  sdkmessageprocessingstepid: string;
  name: string;
  mode: number;
  stage: number;
  statecode: number;
  filteringattributes?: string | null;
  sdkmessageid?: { name?: string } | null;
  sdkmessagefilterid?: { primaryobjecttypecode?: string } | null;
  plugintypeid?: { typename?: string } | null;
  solutionid?: string | null;
}
interface RawRole {
  name: string;
  _roletemplateid_value?: string | null;
}
interface RawUser {
  systemuserid: string;
  fullname?: string;
  domainname?: string;
  applicationid?: string | null;
  accessmode?: number;
  systemuserroles_association?: RawRole[];
}
interface RawTeam {
  teamid: string;
  name: string;
  teamtype?: number;
  teamroles_association?: RawRole[];
}
interface CustomRole {
  roleid: string;
  name: string;
  privileges: PrivilegeEntry[];
}
interface Script {
  name: string;
  size: number;
  text: string;
}

/** Microsoft's own model-driven apps. */
const MS_APP = /^(msdyn_|msdynce_|mscrm|AppForOutlook|FieldService|SalesHub|CustomerService|ChannelIntegration|Omnichannel|MarketingHub|Sales|ProjectService|ResourceScheduling|SalesInsights|D365App|PowerPlatform)/i;
const isMsName = (n: string) => MS_PREFIX.test(n) || !/^[a-z0-9]+_/i.test(n);

const prefixOf = (n: string) => /^([a-z0-9]+)_/i.exec(n)?.[1]?.toLowerCase() ?? "";
const isAdminRole = (r: RawRole) => (r._roletemplateid_value ?? "").toLowerCase() === ROLE_TEMPLATES.systemAdministrator;

/** Lazily loads (once) everything the checks share. */
/** What each shared read is, in words (for the progress list). */
export const HEALTH_READS: Record<string, string> = {
  jobs: "System jobs", flows: "Cloud flow runs", plugins: "Plugin trace logs", "all-workflows": "Workflows and cloud flows", workflows: "Your workflows and flows",
  steps: "Plugin steps", "ms-solutions": "Microsoft's solutions", solutions: "Solutions", "solutions-detailed": "Solution details", users: "Users and roles",
  roles: "Security roles", teams: "Teams", audit: "Audit settings", trace: "Plugin trace setting", envvars: "Environment variables",
  connrefs: "Connection references", tables: "Custom tables", scripts: "Web resources (JavaScript)", apps: "Model-driven apps",
  assemblies: "Plugin assemblies (code)", "steps-detailed": "Plugin step settings"
};

class Loader implements MoreLoader {
  graph?: GraphRead;
  /** Unmanaged layers allowed to stay (Settings › permitted layers), kept out of the layers check. */
  permittedLayers?: PermittedLayer[];
  private memo = new Map<string, Promise<unknown>>();
  /** Told when a shared read starts and finishes. */
  onRead?: (key: string, state: "running" | "done" | "failed") => void;
  constructor(
    readonly client: DataverseClient,
    readonly env: EnvConfig,
    readonly days: number,
    readonly now: Date
  ) {}
  private once<T>(key: string, fn: () => Promise<T>): Promise<T> {
    let p = this.memo.get(key) as Promise<T> | undefined;
    if (!p) {
      this.onRead?.(key, "running");
      p = fn();
      p.then(() => this.onRead?.(key, "done"), () => this.onRead?.(key, "failed"));
      this.memo.set(key, p);
    }
    return p;
  }
  since(days = this.days): Date {
    return new Date(this.now.getTime() - days * 86_400_000);
  }
  /**
   * Microsoft's own (first-party) components can't be changed, so every check leaves them out.
   * A component is Microsoft's when the solution it came from has a Microsoft publisher, or (plugins)
   * its code is in a Microsoft namespace. How many were left out is reported, not hidden.
   */
  readonly excluded = { workflows: 0, flows: 0, steps: 0, flowRuns: 0, pluginLogs: 0, jobs: 0, variables: 0, connections: 0 };
  /** A read shared between checks, made once. */
  shared<T>(key: string, fn: () => Promise<T>): Promise<T> {
    return this.once(key, fn);
  }
  isMicrosoftSolution = (id?: string | null) => this.isMsSolution(id);
  private msSolutionIds = () => this.once<Set<string>>("ms-solutions", () => microsoftSolutionIds(this.client));
  private isMsSolution = async (id?: string | null) => !!id && (await this.msSolutionIds().catch(() => new Set<string>())).has(id.toLowerCase());

  private allWorkflows = () =>
    this.once<RawWorkflow[]>("all-workflows", () =>
      this.client
        .getAll<RawWorkflow>("workflows?$select=workflowid,name,category,mode,statecode,primaryentity,solutionid&$expand=owninguser($select=fullname,isdisabled,applicationid)&$filter=type eq 1")
        .catch(() => this.client.getAll<RawWorkflow>("workflows?$select=workflowid,name,category,mode,statecode,primaryentity,solutionid&$filter=type eq 1"))
    );
  /** Your workflows, business rules and cloud flows (Microsoft's left out). */
  workflows = () =>
    this.once<RawWorkflow[]>("workflows", async () => {
      const all = await this.allWorkflows();
      const ms = await Promise.all(all.map((w) => this.isMsSolution(w.solutionid)));
      this.excluded.workflows = all.filter((w, i) => ms[i] && w.category !== 5).length;
      this.excluded.flows = all.filter((w, i) => ms[i] && w.category === 5).length;
      return all.filter((_, i) => !ms[i]);
    });
  /** Your plugin steps (Microsoft's and system ones left out). */
  steps = () =>
    this.once<RawStep[]>("steps", async () => {
      const all = await this.client.getAll<RawStep>(
        "sdkmessageprocessingsteps?$select=sdkmessageprocessingstepid,name,mode,stage,statecode,filteringattributes,solutionid" +
          "&$expand=sdkmessageid($select=name),sdkmessagefilterid($select=primaryobjecttypecode),plugintypeid($select=typename)" +
          "&$filter=customizationlevel eq 1 and ishidden/Value eq false"
      );
      const ms = await Promise.all(all.map(async (st) => MS_CODE.test(st.plugintypeid?.typename ?? "") || (await this.isMsSolution(st.solutionid))));
      this.excluded.steps = ms.filter(Boolean).length;
      return all.filter((_, i) => !ms[i]);
    });
  /** Problem jobs that come from your workflows, your plugins or things people started (imports, bulk deletes, email). */
  jobs = () =>
    this.once<Job[]>("jobs", async () => {
      const all = await listProblemJobs(this.client, this.since(), this.now, 5000);
      const [wf, steps] = await Promise.all([this.workflows().catch(() => []), this.steps().catch(() => [])]);
      const ourWorkflows = new Set(wf.filter((w) => w.category === 0).map((w) => w.name.toLowerCase()));
      const ourSteps = new Set(steps.map((x) => x.sdkmessageprocessingstepid.toLowerCase()));
      const ours = (j: Job) =>
        j.operationType === 10 ? ourWorkflows.has(j.name.toLowerCase()) : j.operationType === 1 ? !!j.stepId && ourSteps.has(j.stepId) : j.operationType === undefined || PEOPLE_JOBS.has(j.operationType);
      const kept = all.filter(ours);
      this.excluded.jobs = all.length - kept.length;
      return kept;
    });
  /** Runs of your cloud flows only. */
  flowRuns = () =>
    this.once<{ available: boolean; error?: string; runs: FlowRun[] }>("flows", async () => {
      const f = await listFlowRuns(this.client, this.since(Math.min(this.days, 7)), { max: 20_000 });
      const all = await this.allWorkflows().catch(() => []);
      const msFlows = new Set<string>();
      for (const w of all) if (w.category === 5 && (await this.isMsSolution(w.solutionid))) msFlows.add(w.workflowid.toLowerCase());
      const runs = f.runs.filter((r) => !(r.flowId && msFlows.has(r.flowId)));
      this.excluded.flowRuns = f.runs.length - runs.length;
      return { ...f, runs };
    });
  /** Trace logs of your plugins only. */
  pluginLogs = () =>
    this.once<PluginLog[]>("plugins", async () => {
      const all = await listPluginLogs(this.client, this.since(Math.min(this.days, 7)), { max: 5000 });
      const kept = all.filter((l) => !MS_CODE.test(l.typeName));
      this.excluded.pluginLogs = all.length - kept.length;
      return kept;
    });
  trace = () => this.once<TraceSetting>("trace", async () => (await getTraceSetting(this.client)).setting);
  audit = () => this.once<SystemAudit>("audit", () => getSystemAudit(this.client));
  solutions = () => this.once<Solution[]>("solutions", () => listSolutions(this.client));
  envVars = () =>
    this.once<EnvVar[]>("envvars", async () => {
      const all = await listEnvVars(this.client);
      const kept = all.filter((v) => !MS_PREFIX.test(v.schemaName));
      this.excluded.variables = all.length - kept.length;
      return kept;
    });
  connRefs = () =>
    this.once<ConnectionRef[]>("connrefs", async () => {
      const all = await listConnectionRefs(this.client);
      const kept = all.filter((r) => !MS_PREFIX.test(r.logicalName));
      this.excluded.connections = all.length - kept.length;
      return kept;
    });
  users = () =>
    this.once<RawUser[]>("users", () =>
      this.client.getAll<RawUser>(
        "systemusers?$select=systemuserid,fullname,domainname,applicationid,accessmode&$expand=systemuserroles_association($select=name,_roletemplateid_value)&$filter=isdisabled eq false"
      )
    );
  teams = () =>
    this.once<RawTeam[]>("teams", () =>
      this.client.getAll<RawTeam>("teams?$select=teamid,name,teamtype&$expand=teamroles_association($select=name,_roletemplateid_value)")
    );
  /** Custom (non built-in) roles with their privileges, plus the System Administrator privilege count. */
  customRoles = () =>
    this.once<{ roles: CustomRole[]; adminCount: number }>("roles", async () => {
      const roots = await this.client.getAll<{ roleid: string; name: string; _roletemplateid_value?: string | null }>("roles?$select=roleid,name,_roletemplateid_value&$filter=_parentroleid_value eq null");
      const admin = roots.find((r) => (r._roletemplateid_value ?? "").toLowerCase() === ROLE_TEMPLATES.systemAdministrator);
      const custom = roots.filter((r) => !r._roletemplateid_value).slice(0, 60);
      const [adminPrivs, roles] = await Promise.all([
        admin ? rolePrivileges(this.client, admin.roleid) : Promise.resolve([] as PrivilegeEntry[]),
        mapLimit(custom, 4, async (r) => ({ roleid: r.roleid, name: r.name, privileges: await rolePrivileges(this.client, r.roleid) }))
      ]);
      return { roles, adminCount: adminPrivs.length };
    });
  recordCounts = (names: string[]) =>
    this.once<Record<string, number>>(`counts:${names.join(",")}`, async () => {
      const out: Record<string, number> = {};
      for (let i = 0; i < names.length; i += 50) {
        const batch = names.slice(i, i + 50).filter((n) => /^[a-z0-9_]+$/.test(n));
        if (!batch.length) continue;
        const r = await this.client.get<{ EntityRecordCountCollection?: { Keys?: string[]; Values?: number[] } }>(
          `RetrieveTotalRecordCount(EntityNames=@p)?@p=[${batch.map((n) => `'${n}'`).join(",")}]`
        );
        const keys = r.EntityRecordCountCollection?.Keys ?? [];
        const values = r.EntityRecordCountCollection?.Values ?? [];
        keys.forEach((k, j) => (out[k] = Number(values[j] ?? 0)));
      }
      return out;
    });
  /** Every visible solution with its publisher and when it last changed. */
  solutionsDetailed = () =>
    this.once<{ name: string; uniqueName: string; version: string; managed: boolean; modifiedOn?: string; publisher: { uniqueName: string; friendlyName: string; prefix: string } }[]>("solutions-detailed", async () => {
      const rows = await this.client.getAll<{ uniquename: string; friendlyname: string; version: string; ismanaged: boolean; modifiedon?: string; installedon?: string; publisherid?: { uniquename?: string; friendlyname?: string; customizationprefix?: string } | null }>(
        "solutions?$select=uniquename,friendlyname,version,ismanaged,modifiedon,installedon&$expand=publisherid($select=uniquename,friendlyname,customizationprefix)&$filter=isvisible eq true"
      );
      return rows
        .filter((r) => !["Default", "Active", "Basic"].includes(r.uniquename))
        .map((r) => ({ name: r.friendlyname, uniqueName: r.uniquename, version: r.version, managed: r.ismanaged, modifiedOn: r.modifiedon ?? r.installedon, publisher: { uniqueName: r.publisherid?.uniquename ?? "", friendlyName: r.publisherid?.friendlyname ?? "", prefix: r.publisherid?.customizationprefix ?? "" } }));
    });
  apps = () => this.once<{ name: string; uniquename: string; ismanaged?: boolean }[]>("apps", () => this.client.getAll<{ name: string; uniquename: string; ismanaged?: boolean }>("appmodules?$select=name,uniquename,ismanaged"));
  customTables = () =>
    this.once<string[]>("tables", async () => {
      const r = await this.client.get<{ value: { LogicalName: string }[] }>("EntityDefinitions?$select=LogicalName&$filter=IsCustomEntity eq true");
      return r.value.map((t) => t.LogicalName).filter((n) => !isMsName(n));
    });
  scripts = () =>
    this.once<{ total: number; scanned: Script[] }>("scripts", async () => {
      const all = await this.client.getAll<{ webresourceid: string; name: string }>("webresourceset?$select=webresourceid,name&$filter=webresourcetype eq 3", 10_000);
      const custom = all.filter((w) => !isMsName(w.name)).slice(0, 400);
      const scanned = await mapLimit(custom, 6, async (w) => {
        const r = await this.client.get<{ content?: string | null }>(`webresourceset(${w.webresourceid})?$select=content`);
        const text = r.content ? Buffer.from(r.content, "base64").toString("utf8") : "";
        return { name: w.name, size: text.length, text };
      });
      return { total: custom.length, scanned };
    });
}

// ------------------------------------------------------------------ checks

type Check = (d: Loader) => Promise<Finding | Finding[]>;

const rag = (value: number, red: number, amber: number): Rag => (value >= red ? "red" : value >= amber ? "amber" : "green");
const n = (x: number) => x.toLocaleString("en-GB");
const plural = (k: number, word: string, many = `${word}s`) => `${n(k)} ${k === 1 ? word : many}`;
/** Verb that agrees with a count: v(1, "has", "have") → "has". */
const v = (k: number, one: string, many: string) => (k === 1 ? one : many);

function countBy<T>(items: T[], key: (t: T) => string): [string, number][] {
  const m = new Map<string, number>();
  for (const i of items) m.set(key(i), (m.get(key(i)) ?? 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
}

const CHECKS: Check[] = [
  // ---------------------------------------------------------------- processes
  async (d) => {
    const failed = (await d.jobs()).filter((j) => j.problem === "failed");
    return {
      id: "jobs-failed",
      area: "processes",
      title: "Failed system jobs",
      rag: rag(failed.length, 20, 1),
      summary: failed.length ? `${plural(failed.length, "system job")} failed in the last ${d.days} days.` : `No system jobs failed in the last ${d.days} days.`,
      criteria: `Red: 20 or more failed in ${d.days} days. Amber: any.`,
      recommendation: "Find the cause of the most common failures (the message is in the evidence), fix the underlying workflow, plugin or data, and add error handling.",
      effort: "M",
      evidence: countBy(failed, (j) => j.type).map(([type, k]) => ({ label: type, detail: `${plural(k, "failure")} · latest: ${failed.find((j) => j.type === type)?.message?.split("\n")[0]?.slice(0, 160) ?? ""}` }))
    };
  },
  async (d) => {
    const stuck = (await d.jobs()).filter(isStuck);
    return {
      id: "jobs-stuck",
      area: "processes",
      title: "Suspended, waiting or long-running system jobs",
      rag: rag(stuck.length, 20, 1),
      summary: stuck.length ? `${plural(stuck.length, "system job")} suspended, waiting over an hour or running over two hours.` : "No stuck system jobs.",
      criteria: "Red: 20 or more. Amber: any.",
      recommendation: "Resume or cancel suspended jobs after fixing the cause; long waits usually mean a backlog or a workflow waiting on a condition that never comes true.",
      effort: "S",
      quickWin: true,
      evidence: stuck.slice(0, 200).map((j) => ({ label: j.name || j.type, detail: `${PROBLEM_LABEL[j.problem]} · ${j.type} · created ${j.created.slice(0, 16).replace("T", " ")}${j.message ? ` · ${j.message.split("\n")[0]!.slice(0, 120)}` : ""}` }))
    };
  },
  async (d) => {
    const counts = await d.recordCounts(["asyncoperation", "workflowlog", "plugintracelog"]);
    const jobs = counts.asyncoperation ?? 0;
    return {
      id: "jobs-backlog",
      area: "processes",
      title: "System job history size",
      rag: rag(jobs, 1_000_000, 250_000),
      summary: `${n(jobs)} system job records, ${n(counts.workflowlog ?? 0)} workflow log records, ${n(counts.plugintracelog ?? 0)} plugin trace records.`,
      criteria: "Red: 1,000,000 or more system jobs. Amber: 250,000 or more.",
      recommendation: "Schedule bulk delete jobs for completed and cancelled system jobs and old workflow logs. They slow the system and use database capacity.",
      effort: "S",
      quickWin: true,
      evidence: Object.entries(counts).map(([k, v]) => ({ label: k, detail: n(v) }))
    };
  },
  async (d) => {
    const f = await d.flowRuns();
    if (!f.available) return { id: "flow-failures", area: "processes", title: "Cloud flow failure rate", rag: "info", summary: "Flow run history isn't available in this environment.", criteria: "", evidence: [], error: f.error };
    const failed = f.runs.filter((r) => r.status === "failed");
    const rate = f.runs.length ? failed.length / f.runs.length : 0;
    const window = Math.min(d.days, 7);
    return {
      id: "flow-failures",
      area: "processes",
      title: "Cloud flow failure rate",
      rag: !f.runs.length ? "info" : rate > 0.1 ? "red" : rate > 0.02 ? "amber" : "green",
      summary: f.runs.length ? `${(rate * 100).toFixed(1)}% of ${n(f.runs.length)} flow runs failed in the last ${window} days.` : `No flow runs in the last ${window} days.`,
      criteria: "Red: over 10% of runs fail. Amber: over 2%.",
      recommendation: "Fix the flows that fail most (evidence), add Scope-based error handling and retry policies, and alert someone when a flow fails.",
      effort: "M",
      evidence: countBy(failed, (r) => r.flowName).map(([name, k]) => ({ label: name, detail: `${plural(k, "failure")} · ${failed.find((r) => r.flowName === name)?.errorMessage?.split("\n")[0]?.slice(0, 140) ?? ""}` }))
    };
  },
  async (d) => {
    const [setting, logs] = await Promise.all([d.trace(), d.pluginLogs()]);
    const failed = logs.filter((l) => l.failed);
    if (setting === "off")
      return { id: "plugin-errors", area: "processes", title: "Plugin errors", rag: "info", summary: "Plugin trace logging is off, so plugin errors aren't recorded.", criteria: "Needs plugin trace logging set to Exceptions.", recommendation: "Set plugin trace logging to Exceptions so failures can be diagnosed.", effort: "S", quickWin: true, evidence: [] };
    return {
      id: "plugin-errors",
      area: "processes",
      title: "Plugin errors",
      rag: rag(failed.length, 50, 1),
      summary: failed.length ? `${plural(failed.length, "plugin error")} in the last ${Math.min(d.days, 7)} days.` : "No plugin errors recorded.",
      criteria: "Red: 50 or more in 7 days. Amber: any.",
      recommendation: "Fix the plugins that fail most; make sure errors users see are clear (InvalidPluginExecutionException with a message).",
      effort: "M",
      evidence: countBy(failed, (l) => `${l.typeName} · ${l.message}${l.table ? ` · ${l.table}` : ""}`).map(([k, c]) => ({ label: k, detail: plural(c, "error"), group: k.split(".")[0] }))
    };
  },
  async (d) => {
    const logs = (await d.pluginLogs()).filter((l) => l.mode === "sync" && (l.durationMs ?? 0) >= 10_000);
    const worst = Math.max(0, ...logs.map((l) => l.durationMs ?? 0));
    return {
      id: "plugin-slow",
      area: "processes",
      title: "Slow synchronous plugins",
      rag: worst >= 60_000 ? "red" : logs.length ? "amber" : "green",
      summary: logs.length ? `${plural(logs.length, "synchronous plugin run")} took 10 seconds or more (slowest ${(worst / 1000).toFixed(0)} s). Users wait for these, and they fail at 2 minutes.` : "No synchronous plugin runs over 10 seconds were recorded.",
      criteria: "Red: any synchronous run of 60 seconds or more. Amber: 10 seconds or more. Needs plugin trace logging.",
      recommendation: "Make long-running work asynchronous, or move it to an Azure Function called from a webhook or Service Bus.",
      effort: "M",
      evidence: countBy(logs, (l) => `${l.typeName} · ${l.message}`).map(([k, c]) => ({ label: k, detail: `${plural(c, "slow run")}`, group: k.split(".")[0] }))
    };
  },

  // ---------------------------------------------------------------- process design
  async (d) => {
    const wf = (await d.workflows()).filter((w) => w.category === 0 && w.statecode === 1 && (w.mode ?? 0) === 0);
    return {
      id: "classic-workflows",
      area: "design",
      title: "Classic background workflows",
      rag: rag(wf.length, 25, 1),
      summary: wf.length ? `${plural(wf.length, "classic background workflow")} switched on.` : "No classic background workflows switched on.",
      criteria: "Red: 25 or more. Amber: any. Microsoft recommends moving them to Power Automate.",
      recommendation: "Plan their move to cloud flows (Microsoft's migration guidance), starting with the busiest. Logic that must run instantly or in the same transaction belongs in a plugin instead.",
      effort: "L",
      evidence: wf.map((w) => ({ label: w.name, detail: w.primaryentity ?? "", group: w.primaryentity }))
    };
  },
  async (d) => {
    const wf = (await d.workflows()).filter((w) => w.category === 0 && w.statecode === 1 && w.mode === 1);
    return {
      id: "realtime-workflows",
      area: "design",
      title: "Real-time (synchronous) workflows",
      rag: rag(wf.length, 10, 1),
      summary: wf.length ? `${plural(wf.length, "real-time workflow")} switched on. They run inside the user's save and slow it down.` : "No real-time workflows switched on.",
      criteria: "Red: 10 or more. Amber: any.",
      recommendation: "Replace with business rules or Power Fx where the logic is simple, and with plugins where it must run in the same transaction.",
      effort: "M",
      evidence: wf.map((w) => ({ label: w.name, detail: w.primaryentity ?? "", group: w.primaryentity }))
    };
  },
  async (d) => {
    const dialogs = (await d.workflows()).filter((w) => w.category === 1);
    return {
      id: "dialogs",
      area: "design",
      title: "Dialogs",
      rag: dialogs.length ? "red" : "green",
      summary: dialogs.length ? `${plural(dialogs.length, "dialog")} still defined. Dialogs are deprecated and don't work in the Unified Interface.` : "No dialogs.",
      criteria: "Red: any.",
      recommendation: "Rebuild as custom pages, canvas apps or model-driven app forms, then remove them.",
      effort: "M",
      evidence: dialogs.map((w) => ({ label: w.name, detail: w.statecode === 1 ? "activated" : "draft" }))
    };
  },
  async (d) => {
    const f = await d.flowRuns();
    const window = Math.min(d.days, 7);
    const busy = countBy(f.runs, (r) => r.flowName).filter(([, k]) => k >= 500);
    return {
      id: "flow-volume",
      area: "design",
      title: "High-volume cloud flows",
      rag: busy.length ? "amber" : "green",
      summary: busy.length ? `${plural(busy.length, "flow")} ran 500 or more times in ${window} days.` : `No flow ran 500 or more times in ${window} days.`,
      criteria: `Amber: any flow with 500 or more runs in ${window} days.`,
      recommendation: "Flows that react to every Dataverse change at this volume cost API capacity and run late. Logic that must be instant or transactional belongs in a plugin; heavy integration in an Azure Function or Logic App; otherwise add trigger conditions so the flow only runs when needed.",
      effort: "M",
      evidence: busy.map(([name, k]) => ({ label: name, detail: `${n(k)} runs` }))
    };
  },
  async (d) => {
    const f = await d.flowRuns();
    const slow = new Map<string, { max: number; total: number; k: number }>();
    for (const r of f.runs) {
      if (r.durationMs === undefined) continue;
      const s = slow.get(r.flowName) ?? { max: 0, total: 0, k: 0 };
      s.max = Math.max(s.max, r.durationMs);
      s.total += r.durationMs;
      s.k++;
      slow.set(r.flowName, s);
    }
    const flagged = [...slow.entries()].filter(([, s]) => s.max >= 30 * 60_000 || s.total / s.k >= 5 * 60_000).sort((a, b) => b[1].max - a[1].max);
    return {
      id: "flow-slow",
      area: "design",
      title: "Long-running cloud flows",
      rag: flagged.length ? "amber" : "green",
      summary: flagged.length ? `${plural(flagged.length, "flow")} ${v(flagged.length, "averages", "average")} over 5 minutes or ${v(flagged.length, "has", "have")} runs over 30 minutes.` : "No long-running flows.",
      criteria: "Amber: average run over 5 minutes, or any run over 30 minutes.",
      recommendation: "Long loops over many records and heavy processing suit an Azure Function, a Logic App or a batch job better than a cloud flow. Check for 'Apply to each' over large lists and add concurrency or paging.",
      effort: "M",
      evidence: flagged.map(([name, s]) => ({ label: name, detail: `average ${(s.total / s.k / 60_000).toFixed(1)} min · longest ${(s.max / 60_000).toFixed(1)} min · ${s.k} runs` }))
    };
  },
  async (d) => {
    const steps = (await d.steps()).filter((s) => s.statecode === 0 && s.sdkmessageid?.name === "Update" && !(s.filteringattributes ?? "").trim());
    return {
      id: "steps-no-filter",
      area: "design",
      title: "Plugin steps on Update without filtering attributes",
      rag: rag(steps.length, 10, 1),
      summary: steps.length ? `${plural(steps.length, "step")} ${v(steps.length, "runs", "run")} on every update of their table, whatever changed.` : "Every Update step has filtering attributes.",
      criteria: "Red: 10 or more. Amber: any.",
      recommendation: "Set filtering attributes to the columns the plugin actually needs. It's a quick change that cuts needless plugin runs.",
      effort: "S",
      quickWin: true,
      evidence: steps.map((s) => ({ label: s.name, detail: s.sdkmessagefilterid?.primaryobjecttypecode ?? "", group: s.plugintypeid?.typename?.split(".")[0] }))
    };
  },
  async (d) => {
    const steps = (await d.steps()).filter((s) => s.statecode === 0 && s.mode === 0 && ["Retrieve", "RetrieveMultiple"].includes(s.sdkmessageid?.name ?? ""));
    return {
      id: "steps-retrieve",
      area: "design",
      title: "Synchronous plugins on Retrieve or RetrieveMultiple",
      rag: steps.length ? "amber" : "green",
      summary: steps.length ? `${plural(steps.length, "step")} ${v(steps.length, "runs", "run")} every time records are read, including every view and search.` : "No plugins on Retrieve or RetrieveMultiple.",
      criteria: "Amber: any.",
      recommendation: "Review whether each is needed; they add time to every grid, form and search on that table.",
      effort: "M",
      evidence: steps.map((s) => ({ label: s.name, detail: `${s.sdkmessageid?.name} · ${s.sdkmessagefilterid?.primaryobjecttypecode ?? "all tables"}`, group: s.plugintypeid?.typename?.split(".")[0] }))
    };
  },

  // ---------------------------------------------------------------- security
  async (d) => {
    const users = (await d.users()).filter((u) => !u.applicationid && (u.accessmode ?? 0) === 0);
    const admins = users.filter((u) => (u.systemuserroles_association ?? []).some(isAdminRole));
    const share = users.length ? admins.length / users.length : 0;
    return {
      id: "admins",
      area: "security",
      title: "System Administrators",
      rag: admins.length > 10 || (admins.length > 3 && share > 0.05) ? "red" : admins.length > 3 ? "amber" : "green",
      summary: `${plural(admins.length, "person", "people")} of ${n(users.length)} enabled users ${admins.length === 1 ? "has" : "have"} System Administrator (${(share * 100).toFixed(1)}%).`,
      criteria: "Red: more than 10, or more than 3 and over 5% of users. Amber: more than 3.",
      recommendation: "Keep System Administrator to a small named group (2 or 3). Give everyone else a role for their job; use System Customizer for makers.",
      effort: "S",
      quickWin: true,
      evidence: admins.map((u) => ({ label: u.fullname || u.domainname || u.systemuserid, detail: u.domainname, person: true }))
    };
  },
  async (d) => {
    const apps = (await d.users()).filter((u) => u.applicationid && (u.systemuserroles_association ?? []).some(isAdminRole));
    return {
      id: "app-admins",
      area: "security",
      title: "Application users with System Administrator",
      rag: apps.length ? "amber" : "green",
      summary: apps.length ? `${plural(apps.length, "application user")} (integrations, service principals) ${apps.length === 1 ? "has" : "have"} System Administrator.` : "No application user has System Administrator.",
      criteria: "Amber: any.",
      recommendation: "Give each integration a custom role with only the tables and privileges it uses. A leaked secret for an admin app user is full access to the system.",
      effort: "M",
      evidence: apps.map((u) => ({ label: u.fullname || u.systemuserid, detail: `app ID ${u.applicationid}` }))
    };
  },
  async (d) => {
    const teams = (await d.teams()).filter((t) => (t.teamroles_association ?? []).some(isAdminRole));
    const groups = teams.filter((t) => t.teamtype === 2 || t.teamtype === 3);
    return {
      id: "team-admins",
      area: "security",
      title: "Teams that grant System Administrator",
      rag: groups.length ? "red" : teams.length ? "amber" : "green",
      summary: teams.length ? `${plural(teams.length, "team")} ${v(teams.length, "grants", "grant")} System Administrator to every member${groups.length ? `, ${n(groups.length)} of them linked to an Entra group (anyone added to the group becomes an administrator)` : ""}.` : "No team grants System Administrator.",
      criteria: "Red: an Entra group team grants it. Amber: any other team does.",
      recommendation: "Remove System Administrator from teams and assign it to named people only. Entra group teams hide who is an administrator.",
      effort: "S",
      quickWin: true,
      evidence: teams.map((t) => ({ label: t.name, detail: t.teamtype === 2 ? "Entra security group team" : t.teamtype === 3 ? "Entra Microsoft 365 group team" : t.teamtype === 1 ? "access team" : "owner team" }))
    };
  },
  async (d) => {
    const { roles, adminCount } = await d.customRoles();
    const flagged = roles.filter((r) => adminCount > 0 && r.privileges.length >= adminCount * 0.8 && r.privileges.filter((p) => p.depth === "Organization").length >= r.privileges.length * 0.5);
    return {
      id: "admin-like-roles",
      area: "security",
      title: "Custom roles that act like System Administrator",
      rag: flagged.length ? "red" : "green",
      summary: flagged.length ? `${plural(flagged.length, "custom role")} ${v(flagged.length, "holds", "hold")} at least 80% of System Administrator's privileges, mostly at organisation level (usually a copy of the admin role).` : `None of the ${n(roles.length)} custom roles look like a copy of System Administrator.`,
      criteria: "Red: a custom role with 80% or more of System Administrator's privileges, at least half at organisation level.",
      recommendation: "Rebuild these roles from a minimal base (for example Basic User) with only what the job needs.",
      effort: "M",
      evidence: flagged.map((r) => ({ label: r.name, detail: `${n(r.privileges.length)} privileges (System Administrator has ${n(adminCount)})` }))
    };
  },
  async (d) => {
    const { roles } = await d.customRoles();
    const RISKY: Record<string, string> = {
      prvActOnBehalfOfAnotherUser: "act on behalf of another user (impersonation)",
      prvBulkDelete: "bulk delete",
      prvAssignRole: "assign security roles",
      prvWriteRole: "change security roles",
      prvCreateEntity: "create tables (customise the system)",
      prvCreateAttribute: "create columns (customise the system)",
      prvPublishCustomizations: "publish customisations"
    };
    const hits: Evidence[] = [];
    let impersonation = false;
    for (const r of roles) {
      for (const p of r.privileges) {
        if (RISKY[p.name]) {
          hits.push({ label: r.name, detail: `${RISKY[p.name]} (${p.depth})` });
          if (p.name === "prvActOnBehalfOfAnotherUser") impersonation = true;
        }
        if (/^prvDelete(Account|Contact|Lead|Opportunity|Incident)$/.test(p.name) && p.depth === "Organization") hits.push({ label: r.name, detail: `delete every ${p.name.slice(9).toLowerCase()} in the organisation` });
      }
    }
    return {
      id: "risky-privileges",
      area: "security",
      title: "High-risk privileges in custom roles",
      rag: impersonation ? "red" : hits.length ? "amber" : "green",
      summary: hits.length ? `${plural(new Set(hits.map((h) => h.label)).size, "custom role")} ${v(new Set(hits.map((h) => h.label)).size, "grants", "grant")} high-risk privileges.` : "No custom role grants the high-risk privileges checked.",
      criteria: "Red: impersonation granted to a custom role. Amber: bulk delete, role management, customisation, or organisation-wide delete on core tables.",
      recommendation: "Check each against what the role's users actually do; most business roles need none of these.",
      effort: "M",
      evidence: hits
    };
  },
  async (d) => {
    const users = (await d.users()).filter((u) => !u.applicationid && (u.accessmode ?? 0) === 0);
    const none = users.filter((u) => !(u.systemuserroles_association ?? []).length);
    const many = users.filter((u) => (u.systemuserroles_association ?? []).length >= 5);
    return {
      id: "user-roles",
      area: "security",
      title: "Role assignment hygiene",
      rag: many.length ? "amber" : "info",
      summary: `${plural(none.length, "enabled user")} with no roles of their own (they may get roles through teams); ${plural(many.length, "user")} with five or more roles.`,
      criteria: "Amber: anyone with five or more roles (hard to reason about). Users without roles are listed for review.",
      recommendation: "Disable people who have left; use team-based roles for groups of similar users; avoid stacking many roles on one person.",
      effort: "S",
      evidence: [
        ...many.map((u) => ({ label: u.fullname || u.systemuserid, detail: `${(u.systemuserroles_association ?? []).length} roles`, person: true })),
        ...none.slice(0, 200).map((u) => ({ label: u.fullname || u.systemuserid, detail: "no roles of their own", person: true }))
      ]
    };
  },
  async (d) => {
    const a = await d.audit();
    const r: Rag = !a.auditEnabled ? (d.env.managed ? "red" : "amber") : "green";
    return {
      id: "auditing",
      area: "security",
      title: "Auditing",
      rag: r,
      summary: `Auditing is ${a.auditEnabled ? "on" : "off"}; sign-in logging is ${a.userAccessAudit ? "on" : "off"}; records are kept ${a.retentionDays === undefined ? "for an unknown time" : a.retentionDays < 0 ? "forever" : `for ${a.retentionDays} days`}.`,
      criteria: "Red: auditing off in a managed (test or production) environment. Amber: off elsewhere.",
      recommendation: "Turn auditing on, and on for key tables and columns; set a retention period that matches the data policy; turn on sign-in logging so stale accounts can be found.",
      effort: "S",
      quickWin: true,
      evidence: []
    };
  },
  async (d) => {
    const t = await d.trace();
    return {
      id: "trace-all",
      area: "security",
      title: "Plugin trace log level",
      rag: t === "all" ? "amber" : "green",
      summary: `Plugin trace logging is set to "${t}".`,
      criteria: 'Amber: "All" (every plugin run is recorded, including data in the trace, and storage fills).',
      recommendation: 'Use "Exceptions" day to day; switch to "All" only while troubleshooting.',
      effort: "S",
      quickWin: true,
      evidence: []
    };
  },
  async (d) => {
    const c = (await d.recordCounts(["principalobjectaccess"])).principalobjectaccess ?? 0;
    return {
      id: "sharing",
      area: "security",
      title: "Record sharing",
      rag: rag(c, 5_000_000, 1_000_000),
      summary: `${n(c)} sharing records (principal object access).`,
      criteria: "Red: 5,000,000 or more. Amber: 1,000,000 or more.",
      recommendation: "Heavy sharing usually means the security model doesn't fit how people work. Review business units, teams and access teams; heavy sharing also slows the system.",
      effort: "L",
      evidence: []
    };
  },

  // ---------------------------------------------------------------- ALM and configuration
  async (d) => {
    const sols = (await d.solutions()).filter((s) => !s.isManaged && !isMicrosoftPublisher(s.publisher));
    return {
      id: "unmanaged-solutions",
      area: "alm",
      title: d.env.managed ? "Unmanaged solutions in a managed environment" : "Unmanaged solutions",
      rag: d.env.managed ? (sols.length ? "red" : "green") : "info",
      summary: d.env.managed
        ? sols.length ? `${plural(sols.length, "unmanaged solution")} in an environment that should only receive managed ones.` : "Only managed solutions."
        : `${plural(sols.length, "unmanaged solution")} (expected in a development environment).`,
      criteria: "Red: unmanaged solutions in a test or production environment.",
      recommendation: "Deploy only managed solutions beyond development, from source control or Power Platform pipelines; move changes made directly in production back to development.",
      effort: "L",
      evidence: sols.map((s) => ({ label: s.friendlyName, detail: `${s.uniqueName} ${s.version}`, group: s.publisher.prefix }))
    };
  },
  async (d) => {
    const sols = (await d.solutions()).filter((s) => !isMicrosoftPublisher(s.publisher) && (s.publisher.prefix === "new" || /^cr[0-9a-f]{3}$/.test(s.publisher.prefix)));
    return {
      id: "default-publisher",
      area: "alm",
      title: "Solutions using a default publisher",
      rag: sols.length ? "amber" : "green",
      summary: sols.length ? `${plural(sols.length, "solution")} ${v(sols.length, "uses", "use")} a default publisher prefix (new_ or cr…_).` : "Every solution has its own publisher.",
      criteria: "Amber: any solution with the new_ or crXXX_ prefix.",
      recommendation: "Create a publisher for the organisation and use it for new work; default prefixes make ownership unclear and clash between projects.",
      effort: "M",
      evidence: sols.map((s) => ({ label: s.friendlyName, detail: `prefix ${s.publisher.prefix}_`, group: s.publisher.prefix }))
    };
  },
  async (d) => {
    const vars = (await d.envVars()).filter((v) => v.missing);
    return {
      id: "env-vars",
      area: "alm",
      title: "Environment variables without a value",
      rag: vars.length ? "amber" : "green",
      summary: vars.length ? `${plural(vars.length, "environment variable")} ${v(vars.length, "has", "have")} no value.` : "Every environment variable has a value.",
      criteria: "Amber: any.",
      recommendation: "Set the values (they are often why flows won't switch on after a deployment) and include them in deployment settings.",
      effort: "S",
      quickWin: true,
      evidence: vars.map((v) => ({ label: v.schemaName, detail: v.type, group: prefixOf(v.schemaName) }))
    };
  },
  async (d) => {
    const refs = (await d.connRefs()).filter((r) => !r.connected);
    return {
      id: "connection-refs",
      area: "alm",
      title: "Connection references without a connection",
      rag: refs.length ? (d.env.managed ? "red" : "amber") : "green",
      summary: refs.length ? `${plural(refs.length, "connection reference")} ${v(refs.length, "has", "have")} no connection, so flows using ${v(refs.length, "it", "them")} can't run.` : "Every connection reference has a connection.",
      criteria: "Red: any, in a managed environment. Amber: any, elsewhere.",
      recommendation: "Connect them using service accounts, not personal accounts.",
      effort: "S",
      quickWin: true,
      evidence: refs.map((r) => ({ label: r.displayName, detail: r.connector, group: prefixOf(r.logicalName) }))
    };
  },
  async (d) => {
    const flows = (await d.workflows()).filter((w) => w.category === 5 && w.statecode === 1 && w.owninguser);
    const disabled = flows.filter((w) => w.owninguser?.isdisabled);
    const personal = flows.filter((w) => !w.owninguser?.isdisabled && !w.owninguser?.applicationid);
    return {
      id: "flow-owners",
      area: "alm",
      title: "Cloud flows owned by people",
      rag: disabled.length ? "red" : personal.length ? "amber" : "green",
      summary: `${plural(disabled.length, "active flow")} owned by disabled users; ${plural(personal.length, "active flow")} owned by individual people.`,
      criteria: "Red: owned by a disabled user (they stop when the connection expires). Amber: owned by a person, not a service account.",
      recommendation: "Move ownership of business-critical flows to a service account or application user, with connection references on service connections.",
      effort: "M",
      evidence: [
        ...disabled.map((w) => ({ label: w.name, detail: `owner ${w.owninguser?.fullname ?? "?"} is disabled`, person: false })),
        ...personal.map((w) => ({ label: w.name, detail: `owner ${w.owninguser?.fullname ?? "?"}` }))
      ]
    };
  },

  // ---------------------------------------------------------------- data and storage
  async (d) => {
    const tables = await d.customTables();
    const counts = await d.recordCounts(tables);
    const empty = tables.filter((t) => (counts[t] ?? 0) === 0);
    const largest = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 10);
    return [
      {
        id: "empty-tables",
        area: "data",
        title: "Unused custom tables",
        rag: empty.length >= 10 ? "amber" : "info",
        summary: `${n(empty.length)} of ${plural(tables.length, "custom table")} ${v(empty.length, "has", "have")} no records.`,
        criteria: "Amber: 10 or more empty custom tables.",
        recommendation: "Remove tables nobody uses (through the solution that owns them); they clutter the model and Advanced Find.",
        effort: "M",
        evidence: empty.map((t) => ({ label: t, group: prefixOf(t) }))
      },
      {
        id: "largest-tables",
        area: "data",
        title: "Largest custom tables",
        rag: "info",
        summary: largest.length ? `The largest custom table is ${largest[0]![0]} with ${n(largest[0]![1])} records.` : "No custom tables.",
        criteria: "For information.",
        recommendation: "Check large tables have a retention or archiving plan.",
        evidence: largest.map(([t, c]) => ({ label: t, detail: `${n(c)} records`, group: prefixOf(t) }))
      }
    ];
  },

  // ---------------------------------------------------------------- solutions (written health check: "Solutions")
  async (d) => {
    const sols = await d.solutionsDetailed();
    const DEPRECATED: [RegExp, string][] = [
      [/fundraising\s*(and|&)\s*engagement|^msnfp/i, "Fundraising and Engagement (deprecated by Microsoft)"],
      [/voice of the customer|^msdyn_?voc/i, "Voice of the Customer (retired; replaced by Customer Voice)"],
      [/project service automation|^msdyn_?psa/i, "Project Service Automation (replaced by Project Operations)"],
      [/outbound marketing|^msdyncrm_?marketing/i, "Outbound marketing (retired; replaced by Customer Insights – Journeys)"],
      [/social engagement/i, "Social Engagement (retired)"],
      [/unified service desk|^uii|dynamicsunifiedservicedesk|^msdyusd/i, "Unified Service Desk (deprecated; move to Customer Service workspace)"]
    ];
    const hits: Evidence[] = [];
    for (const s of sols) {
      const m = DEPRECATED.find(([re]) => re.test(s.name) || re.test(s.uniqueName));
      if (m) hits.push({ label: s.name, detail: `${m[1]} · ${s.uniqueName} ${s.version}`, group: s.publisher.prefix });
    }
    return {
      id: "deprecated-products",
      area: "alm",
      title: "Deprecated Microsoft products",
      rag: hits.length ? "amber" : "green",
      summary: hits.length ? `${plural(hits.length, "solution")} from a product Microsoft has deprecated or retired ${v(hits.length, "is", "are")} installed.` : "No deprecated Microsoft products found.",
      criteria: "Amber: any solution from a deprecated or retired Microsoft product.",
      recommendation: "If the product isn't used, remove its solutions and the dependencies on them; if it is, plan the move to its replacement. Deprecated products stop getting fixes and tie the system to partners who hold the source.",
      effort: "L",
      evidence: hits
    };
  },
  async (d) => {
    const sols = (await d.solutionsDetailed()).filter((s) => !isMicrosoftPublisher(s.publisher));
    const age = (iso?: string) => (iso ? Math.floor((d.now.getTime() - new Date(iso).getTime()) / 86_400_000) : undefined);
    const stale = d.env.managed ? sols.filter((s) => (age(s.modifiedOn) ?? 0) > 30) : [];
    return [
      {
        id: "installed-solutions",
        area: "alm",
        title: "Installed solutions (not Microsoft)",
        rag: "info",
        summary: `${plural(sols.length, "solution")} from ${plural(new Set(sols.map((s) => s.publisher.uniqueName)).size, "publisher")}: ${plural(sols.filter((s) => s.managed).length, "managed")}, ${n(sols.filter((s) => !s.managed).length)} unmanaged.`,
        criteria: "For information: your own solutions and third-party (ISV) ones, by publisher.",
        evidence: sols.map((s) => ({ label: s.name, detail: `${s.publisher.friendlyName || s.publisher.uniqueName} · ${s.version} · ${s.managed ? "managed" : "unmanaged"}${age(s.modifiedOn) !== undefined ? ` · last changed ${age(s.modifiedOn)} days ago` : ""}`, group: s.publisher.prefix }))
      },
      {
        id: "solutions-stale",
        area: "alm",
        title: "Solutions not updated recently",
        rag: stale.length ? "info" : "green",
        summary: stale.length ? `${plural(stale.length, "solution")} not updated in over 30 days. If work is ongoing, this environment may be out of date.` : d.env.managed ? "Every solution has been updated in the last 30 days." : "Not checked in development environments.",
        criteria: "Info: in a managed environment, solutions not changed for over 30 days.",
        recommendation: "Check the environment receives deployments from the pipeline as expected.",
        effort: "S",
        evidence: stale.map((s) => ({ label: s.name, detail: `${s.version} · last changed ${age(s.modifiedOn)} days ago`, group: s.publisher.prefix }))
      }
    ];
  },
  async (d) => {
    const apps = await d.apps();
    const custom = apps.filter((a) => !MS_APP.test(a.uniquename));
    return {
      id: "apps",
      area: "design",
      title: "Model-driven apps",
      rag: "info",
      summary: `${plural(apps.length, "model-driven app")}, ${n(custom.length)} of them custom.`,
      criteria: "For information. A few role-specific apps often help adoption more than one app for everyone.",
      recommendation: "Consider narrower apps for specific roles or teams if everyone uses one large app or the standard Sales / Customer Service apps.",
      effort: "M",
      evidence: apps.map((a) => ({ label: a.name, detail: MS_APP.test(a.uniquename) ? "Microsoft app" : "custom app" }))
    };
  },

  // ---------------------------------------------------------------- data ("Data" section)
  async (d) => {
    const tables = await d.customTables();
    const counts = await d.recordCounts(tables);
    const used = tables.filter((t) => (counts[t] ?? 0) > 0).slice(0, 40);
    const hits: Evidence[] = [];
    await mapLimit(used, 4, async (t) => {
      const meta = await d.client.get<{ PrimaryNameAttribute?: string; EntitySetName?: string; DisplayName?: { UserLocalizedLabel?: { Label?: string } } }>(`EntityDefinitions(LogicalName='${t}')?$select=PrimaryNameAttribute,EntitySetName,DisplayName`);
      if (!meta.PrimaryNameAttribute || !meta.EntitySetName || !/^[a-z0-9_]+$/i.test(meta.EntitySetName)) return;
      const r = await d.client.get<{ "@odata.count"?: number; value: unknown[] }>(`${meta.EntitySetName}?$select=${meta.PrimaryNameAttribute}&$filter=${meta.PrimaryNameAttribute} eq null&$count=true&$top=1`);
      const k = r["@odata.count"] ?? r.value.length;
      if (k > 0) hits.push({ label: meta.DisplayName?.UserLocalizedLabel?.Label ?? t, detail: `${n(k)} of ${n(counts[t] ?? 0)} records have no name (shown as "No name" in lookups)`, group: prefixOf(t) });
    });
    return {
      id: "no-name-records",
      area: "data",
      title: 'Records with no name ("No name" in lookups)',
      rag: hits.length ? "amber" : "green",
      summary: hits.length ? `${plural(hits.length, "custom table")} ${v(hits.length, "has", "have")} records whose primary name is empty.` : "Records in custom tables have names.",
      criteria: "Amber: any custom table with records whose primary name column is empty.",
      recommendation: "Fill the primary name automatically from other fields (for example with a plugin, a calculated value or the autonumber format) so lookups and views show something meaningful.",
      effort: "S",
      evidence: hits
    };
  },
  async (d) => {
    const total = (await d.recordCounts(["knowledgearticle"])).knowledgearticle ?? 0;
    if (!total) return { id: "knowledge", area: "data", title: "Knowledge articles", rag: "info", summary: "No knowledge articles.", criteria: "For information.", evidence: [] };
    const rows = await d.client.getAll<{ statecode: number }>("knowledgearticles?$select=statecode", 5000);
    const published = rows.filter((r) => r.statecode === 3).length;
    const drafts = rows.filter((r) => r.statecode === 0).length;
    return {
      id: "knowledge",
      area: "data",
      title: "Knowledge articles",
      rag: published === 0 ? "amber" : "info",
      summary: `${n(total)} knowledge articles: ${n(published)} published, ${n(drafts)} draft.`,
      criteria: "Amber: articles exist but none is published.",
      recommendation: published === 0 ? "If knowledge is meant to be used here, publish the articles (or check whether this environment is just for testing)." : undefined,
      effort: "S",
      evidence: []
    };
  },
  async (d) => {
    const { roles } = await d.customRoles();
    return {
      id: "security-roles",
      area: "security",
      title: "Custom security roles",
      rag: "info",
      summary: roles.length ? `${plural(roles.length, "custom security role")}: ${roles.map((r) => r.name).slice(0, 30).join(", ")}${roles.length > 30 ? "…" : ""}.` : "No custom security roles; everyone uses the standard roles.",
      criteria: "For information.",
      evidence: roles.map((r) => ({ label: r.name, detail: `${n(r.privileges.length)} privileges` }))
    };
  },

  // ---------------------------------------------------------------- Microsoft rule sets (Solution Health Hub)
  async (d) => {
    let rows: Record<string, unknown>[];
    try {
      rows = await d.client.getAll<Record<string, unknown>>("msdyn_analysisresults?$orderby=createdon desc", 2000);
    } catch (e) {
      const msg = (e as Error).message;
      if (/not found|does not exist|Resource not found|404/i.test(msg)) {
        return { id: "ms-rulesets", area: "rulesets", title: "Microsoft health rule sets", rag: "info", summary: "The Solution Health Hub isn't in this environment, so Microsoft's rule sets can't be read.", criteria: "Needs Microsoft's Solution Health Hub (installed with Dynamics 365 apps).", recommendation: "Where Dynamics 365 apps are installed, run the rule sets from the Solution Health Hub app and run this review again.", effort: "S", evidence: [] };
      }
      throw e;
    }
    const fv2 = (r: Record<string, unknown>, k: string) => (r[`${k}@OData.Community.Display.V1.FormattedValue`] as string | undefined) ?? (r[k] !== undefined && r[k] !== null ? String(r[k]) : "");
    const status = (r: Record<string, unknown>) => fv2(r, "msdyn_resulttype") || fv2(r, "msdyn_severity") || fv2(r, "statuscode");
    const failing = rows.filter((r) => /fail|error|warn/i.test(status(r)));
    // Only the latest result for each rule.
    const seen = new Set<string>();
    const latest = failing.filter((r) => {
      const key = fv2(r, "_msdyn_solutionhealthruleid_value") || fv2(r, "msdyn_name");
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    if (!rows.length) return { id: "ms-rulesets", area: "rulesets", title: "Microsoft health rule sets", rag: "info", summary: "The Solution Health Hub is installed but no rule set has been run.", criteria: "", recommendation: "Run the rule sets from the Solution Health Hub app, then run this review again.", effort: "S", evidence: [] };
    return {
      id: "ms-rulesets",
      area: "rulesets",
      title: "Microsoft health rule sets",
      rag: latest.some((r) => /fail|error/i.test(status(r))) ? "amber" : latest.length ? "info" : "green",
      summary: latest.length ? `${plural(latest.length, "rule")} from Microsoft's rule sets ${v(latest.length, "reports", "report")} a problem in the latest run.` : "Microsoft's rule sets report no problems in the latest run.",
      criteria: "Amber: any failed rule in the latest Solution Health Hub run. Warnings are listed for information.",
      recommendation: "Review each failed rule (the message says what Microsoft checks); some are expected in test environments.",
      effort: "M",
      evidence: latest.map((r) => ({
        label: fv2(r, "_msdyn_solutionhealthruleid_value") || fv2(r, "msdyn_name") || "Rule",
        detail: [status(r), fv2(r, "_msdyn_solutionhealthrulesetid_value"), (fv2(r, "msdyn_message") || fv2(r, "msdyn_description")).split("\n")[0]!.slice(0, 300)].filter(Boolean).join(" · "),
        group: fv2(r, "_msdyn_solutionhealthrulesetid_value") || undefined
      }))
    };
  },

  // ---------------------------------------------------------------- web resources
  async (d) => {
    const { total, scanned } = await d.scripts();
    return JS_RULES.map((rule) => {
      const files = scanned.filter((s) => s.text && rule.test(stripComments(s.text), s));
      return {
        id: `js-${rule.id}`,
        area: "code" as const,
        title: rule.title,
        rag: files.length ? rule.rag : "green",
        summary: files.length ? `Found in ${n(files.length)} of ${plural(total, "custom script")}: ${rule.what}` : `Not found in any of ${plural(total, "custom script")}.`,
        criteria: `${rule.rag === "red" ? "Red" : rule.rag === "amber" ? "Amber" : "Info"}: any script.`,
        recommendation: rule.fix,
        effort: rule.effort,
        quickWin: rule.effort === "S",
        evidence: files.map((f) => ({ label: f.name, detail: `${n(f.size)} characters`, group: prefixOf(f.name) }))
      };
    });
  },
  // ---------------------------------------------------------------- from the implementation portal's rules (Dataverse-readable ones)
  async (d) => {
    // Tables that grow without limit, one count at a time (a table that can't be counted is skipped).
    const TABLES: [string, string, number, number, string][] = [
      ["activitypointer", "Activities", 20_000_000, 5_000_000, "Turn on long-term data retention (archive) for activities, and bulk-delete what isn't needed."],
      ["incident", "Cases", 10_000_000, 2_000_000, "Archive resolved cases with long-term data retention."],
      ["customeraddress", "Customer addresses", 10_000_000, 2_000_000, "Turn off the creation of empty address records, and bulk-delete the empty ones."],
      ["annotation", "Notes and attachments", 10_000_000, 2_000_000, "Move attachments to file or blob storage, and delete old notes."],
      ["post", "Activity feed posts", 5_000_000, 1_000_000, "Turn off auto-posts that aren't used, and bulk-delete old posts."],
      ["postfollow", "Activity feed follows", 5_000_000, 1_000_000, "Bulk-delete follows for inactive records."],
      ["appnotification", "In-app notifications", 5_000_000, 1_000_000, "Set a time to live on notifications so they're cleaned up."],
      ["flowrun", "Flow run history", 20_000_000, 5_000_000, "Shorten flow run retention (the flow run time-to-live setting)."],
      ["conversationtranscript", "Copilot conversation transcripts", 5_000_000, 1_000_000, "Set a retention period for Copilot Studio transcripts."],
      ["tracelog", "Server-side sync trace log", 5_000_000, 1_000_000, "Fix the mailbox and server-side sync errors behind the entries; they're cleaned up automatically once they stop."]
    ];
    const counts: Record<string, number> = {};
    await mapLimit(TABLES, 4, async ([t]) => {
      try {
        const r = await d.client.get<{ EntityRecordCountCollection?: { Keys?: string[]; Values?: number[] } }>(`RetrieveTotalRecordCount(EntityNames=@p)?@p=['${t}']`);
        const i = r.EntityRecordCountCollection?.Keys?.indexOf(t) ?? -1;
        if (i >= 0) counts[t] = Number(r.EntityRecordCountCollection!.Values![i] ?? 0);
      } catch {
        /* not in this environment, or not countable */
      }
    });
    // Long-term retention switched on for the big activity and case tables (where Dataverse says).
    const retention: Record<string, boolean | undefined> = {};
    for (const t of ["activitypointer", "incident"]) {
      try {
        retention[t] = (await d.client.get<{ IsRetentionEnabled?: boolean }>(`EntityDefinitions(LogicalName='${t}')?$select=IsRetentionEnabled`)).IsRetentionEnabled;
      } catch {
        retention[t] = undefined;
      }
    }
    const found = TABLES.filter(([t]) => counts[t] !== undefined);
    const rated = found.map(([t, label, red, amber, fix]) => ({ t, label, fix, count: counts[t]!, r: rag(counts[t]!, red, amber) }));
    const worstOf = rated.some((x) => x.r === "red") ? "red" : rated.some((x) => x.r === "amber") ? "amber" : "green";
    const big = rated.filter((x) => x.r !== "green");
    return {
      id: "large-tables",
      area: "data",
      title: "Tables that grow without limit",
      rag: found.length ? worstOf : "info",
      summary: found.length ? (big.length ? `${plural(big.length, "table")} past the size where they slow the system and use capacity: ${big.map((x) => `${x.label} (${n(x.count)})`).join(", ")}.` : `None of the ${plural(found.length, "table")} checked is past the size where it causes problems.`) : "The table sizes couldn't be read.",
      criteria: "Per table, for example activities: Red at 20 million records, Amber at 5 million; cases, addresses and notes: Red at 10 million, Amber at 2 million.",
      recommendation: big.map((x) => x.fix).filter((v, i, a) => a.indexOf(v) === i).join(" ") || undefined,
      effort: "M",
      evidence: [
        ...rated.sort((a, b) => b.count - a.count).map((x) => ({ label: x.label, detail: `${n(x.count)} records${x.r !== "green" ? ` · ${x.r === "red" ? "Red" : "Amber"}` : ""}`, group: x.t })),
        ...Object.entries(retention).filter(([, v]) => v !== undefined).map(([t, v]) => ({ label: `Long-term retention for ${t === "incident" ? "cases" : "activities"}`, detail: v ? "on" : "off", group: t }))
      ]
    };
  },
  async (d) => {
    // Alternate keys whose supporting index failed to build: the key doesn't work, and duplicates get in.
    const rows = await d.client.getAll<{ LogicalName: string; Keys?: { SchemaName: string; EntityKeyIndexStatus?: string; DisplayName?: { UserLocalizedLabel?: { Label?: string } } }[] }>("EntityDefinitions?$select=LogicalName&$expand=Keys($select=SchemaName,EntityKeyIndexStatus,DisplayName)");
    const failed = rows.flatMap((t) => (t.Keys ?? []).filter((k) => /fail/i.test(String(k.EntityKeyIndexStatus ?? ""))).map((k) => ({ label: `${t.LogicalName}.${k.SchemaName}`, detail: `index ${String(k.EntityKeyIndexStatus).toLowerCase()}`, group: t.LogicalName })));
    const pending = rows.flatMap((t) => (t.Keys ?? []).filter((k) => /pending|inprogress/i.test(String(k.EntityKeyIndexStatus ?? ""))).map((k) => ({ label: `${t.LogicalName}.${k.SchemaName}`, detail: `index ${String(k.EntityKeyIndexStatus).toLowerCase()}`, group: t.LogicalName })));
    return {
      id: "key-indexes",
      area: "data",
      title: "Alternate keys without a working index",
      rag: failed.length ? "red" : pending.length ? "amber" : "green",
      summary: failed.length ? `${plural(failed.length, "alternate key")} couldn't build ${v(failed.length, "its", "their")} index, so ${v(failed.length, "it doesn't", "they don't")} stop duplicates or work for upserts.` : pending.length ? `${plural(pending.length, "alternate key")} still building ${v(pending.length, "its", "their")} index.` : "Every alternate key has a working index.",
      criteria: "Red: any key whose index failed. Amber: any still pending.",
      recommendation: "Find and remove the duplicate values that stop the index building (the key's columns must be unique), then reactivate the key.",
      effort: "M",
      evidence: [...failed, ...pending]
    };
  },
  async (d) => {
    // ResponsibleContactId on cases is deprecated.
    let used = 0;
    try {
      const r = await d.client.get<{ value: { n?: number }[] }>(`incidents?fetchXml=${encodeURIComponent('<fetch aggregate="true"><entity name="incident"><attribute name="incidentid" alias="n" aggregate="count"/><filter><condition attribute="responsiblecontactid" operator="not-null"/></filter></entity></fetch>')}`);
      used = Number(r.value[0]?.n ?? 0);
    } catch (e) {
      if (/aggregate|50000|limit/i.test((e as Error).message)) used = 50_000;
      else throw e;
    }
    return {
      id: "responsible-contact",
      area: "alm",
      title: "Deprecated Responsible Contact on cases",
      rag: used ? "amber" : "green",
      summary: used ? `${used >= 50_000 ? "More than 50,000" : n(used)} case${used === 1 ? " uses" : "s use"} Responsible Contact (responsiblecontactid), which Microsoft has deprecated.` : "No cases use the deprecated Responsible Contact column.",
      criteria: "Amber: any case with Responsible Contact filled in.",
      recommendation: "Move the value to a custom lookup (or the case's Contacts), update forms, views, flows and reports that use it, then clear it.",
      effort: "M",
      evidence: used ? [{ label: "incident.responsiblecontactid", detail: `${used >= 50_000 ? "50,000+" : n(used)} cases` }] : []
    };
  },
  async (d) => {
    // Organisation settings Microsoft recommends for performance.
    const org = (await d.client.get<{ value: Record<string, unknown>[] }>("organizations?$select=quickfindrecordlimitenabled,orgdborgsettings")).value[0] ?? {};
    const xml = String(org.orgdborgsettings ?? "");
    const setting = (name: RegExp) => { const m = new RegExp(`<(${name.source})>([^<]*)</`, "i").exec(xml); return m ? m[2]!.trim() : undefined; };
    const lookupChars = setting(/LookupCharacterCountBeforeResolve/);
    const emptyAddress = setting(/CreateEmptyAddressRecordsForEmptyAddresses|DisableEmptyAddressRecordCreation|EnableEmptyAddressRecordCreation/);
    const issues: Evidence[] = [];
    if (org.quickfindrecordlimitenabled === false) issues.push({ label: "Quick Find record limit", detail: "off: searches over large tables can time out" });
    if (lookupChars !== undefined && Number(lookupChars) < 3) issues.push({ label: "Characters typed before a lookup searches", detail: `${lookupChars}: every keystroke searches; 3 or more is recommended` });
    const emptyOn = emptyAddress === undefined ? undefined : /^(true|1)$/i.test(emptyAddress) === /Create|Enable/i.test(xml.match(/<(CreateEmptyAddressRecordsForEmptyAddresses|DisableEmptyAddressRecordCreation|EnableEmptyAddressRecordCreation)>/i)?.[1] ?? "");
    if (emptyOn) issues.push({ label: "Empty address records", detail: "created for every account and contact; turn it off to save storage and speed up saves" });
    const known: Evidence[] = [
      { label: "Quick Find record limit", detail: org.quickfindrecordlimitenabled === false ? "off" : org.quickfindrecordlimitenabled === true ? "on" : "unknown" },
      { label: "Characters before a lookup searches", detail: lookupChars ?? "default" },
      { label: "Empty address records", detail: emptyOn === undefined ? "not set (Dynamics 365 creates them by default; check in the Power Platform admin centre)" : emptyOn ? "created" : "not created" }
    ];
    return {
      id: "org-settings",
      area: "design",
      title: "Performance settings",
      rag: issues.some((i) => /Quick Find/.test(i.label)) ? "red" : issues.length ? "amber" : "green",
      summary: issues.length ? `${plural(issues.length, "setting")} not as Microsoft recommends: ${issues.map((i) => i.label.toLowerCase()).join(", ")}.` : "The Quick Find limit, lookup search and address settings are as Microsoft recommends (or at their defaults).",
      criteria: "Red: the Quick Find record limit is off. Amber: lookups search on fewer than 3 characters, or empty address records are created.",
      recommendation: "Power Platform admin centre › the environment › Settings › Product › Features (Quick Find record limit) and Behavior; the address setting is an OrgDBOrgSetting.",
      effort: "S",
      quickWin: true,
      evidence: [...issues, ...known.filter((k) => !issues.some((i) => i.label === k.label))]
    };
  },
  async (d) => {
    // Solution imports that failed in the period (repeated failures stall releases).
    const since = new Date(d.now.getTime() - 30 * 86_400_000).toISOString();
    const jobs = await d.client.getAll<{ solutionname?: string; progress?: number; startedon?: string; completedon?: string; createdon?: string }>(`importjobs?$select=solutionname,progress,startedon,completedon,createdon&$filter=createdon ge ${since}&$orderby=createdon desc`, 2000);
    const failed = jobs.filter((j) => j.completedon && Number(j.progress ?? 0) < 100);
    const bySolution = countBy(failed, (j) => j.solutionname || "(unknown)");
    const repeated = bySolution.filter(([, c]) => c >= 2);
    return {
      id: "import-failures",
      area: "alm",
      title: "Solution import failures",
      rag: repeated.length ? "red" : failed.length ? "amber" : "green",
      summary: failed.length ? `${plural(failed.length, "solution import")} failed in the last 30 days${repeated.length ? `, ${plural(repeated.length, "solution")} more than once` : ""} (of ${n(jobs.length)}).` : `No solution imports failed in the last 30 days (${n(jobs.length)} run).`,
      criteria: "Red: the same solution failed to import twice or more in 30 days. Amber: any failed import.",
      recommendation: "Open the import's log (Solutions › History in the maker portal), fix the cause (missing dependencies, a component changed outside the solution), and import through a pipeline so failures are caught before production.",
      effort: "M",
      evidence: bySolution.map(([sol, c]) => ({ label: sol, detail: `${plural(c, "failed import")}` }))
    };
  },
  async (d) => {
    // Custom relationships that delete child records when the parent is deleted, into very large tables.
    const rels = await d.client.getAll<{ SchemaName: string; ReferencedEntity: string; ReferencingEntity: string; IsCustomRelationship?: boolean; CascadeConfiguration?: { Delete?: string } }>("RelationshipDefinitions/Microsoft.Dynamics.CRM.OneToManyRelationshipMetadata?$select=SchemaName,ReferencedEntity,ReferencingEntity,IsCustomRelationship,CascadeConfiguration");
    const cascading = rels.filter((r) => r.IsCustomRelationship && r.CascadeConfiguration?.Delete === "Cascade" && r.ReferencingEntity !== r.ReferencedEntity);
    const children = [...new Set(cascading.map((r) => r.ReferencingEntity))].slice(0, 200);
    const counts = await d.recordCounts(children).catch(() => ({}) as Record<string, number>);
    const big = cascading.filter((r) => (counts[r.ReferencingEntity] ?? 0) >= 1_000_000).sort((a, b) => (counts[b.ReferencingEntity] ?? 0) - (counts[a.ReferencingEntity] ?? 0));
    return {
      id: "cascade-large",
      area: "data",
      title: "Cascade deletes into very large tables",
      rag: big.some((r) => (counts[r.ReferencingEntity] ?? 0) >= 5_000_000) ? "red" : big.length ? "amber" : "green",
      summary: big.length ? `${plural(big.length, "custom relationship")} delete${big.length === 1 ? "s" : ""} child records in a table of a million records or more when the parent is deleted, so one delete can run for a long time or time out.` : `None of the ${plural(cascading.length, "custom cascade-delete relationship")} goes into a very large table.`,
      criteria: "Red: into a table of 5 million records or more. Amber: 1 million or more.",
      recommendation: "Change the relationship to Remove Link or Restrict, and clear up children with a bulk delete job; check what a delete would do first with the Delete & update check.",
      effort: "M",
      evidence: big.map((r) => ({ label: r.SchemaName, detail: `${r.ReferencedEntity} → ${r.ReferencingEntity} (${n(counts[r.ReferencingEntity] ?? 0)} records)`, group: r.ReferencedEntity }))
    };
  },
  async (d) => {
    // Views written in ways that make queries slow (what the portal's query warnings look for).
    const views = await d.client.getAll<{ name: string; returnedtypecode: string; fetchxml?: string; iscustomizable?: { Value?: boolean }; ismanaged?: boolean; querytype?: number }>("savedqueries?$select=name,returnedtypecode,fetchxml,querytype,ismanaged&$filter=statecode eq 0", 20000);
    const userViews = await d.client.getAll<{ name: string; returnedtypecode: string; fetchxml?: string }>("userqueries?$select=name,returnedtypecode,fetchxml", 20000).catch(() => []);
    const issues: Evidence[] = [];
    for (const vw of [...views.map((x) => ({ ...x, kind: "view" })), ...userViews.map((x) => ({ ...x, kind: "personal view" }))]) {
      const fx = vw.fetchxml ?? "";
      if (!fx) continue;
      const why: string[] = [];
      if (/operator="(not-)?like"\s+value="%/i.test(fx) || /value="%[^"]*"\s+operator="(not-)?like"/i.test(fx)) why.push("leading wildcard (%…)");
      if ((fx.match(/<attribute\s/gi) ?? []).length > 100) why.push("over 100 columns");
      if (/<link-entity[^>]*>[\s\S]*?<order\s/i.test(fx)) why.push("sorted by a linked table's column");
      if (why.length) issues.push({ label: `${vw.returnedtypecode}: ${vw.name}`, detail: `${vw.kind} · ${why.join(", ")}`, group: vw.returnedtypecode });
    }
    return {
      id: "view-queries",
      area: "design",
      title: "Views that make slow queries",
      rag: issues.length ? "amber" : "green",
      summary: issues.length ? `${plural(issues.length, "view")} ${v(issues.length, "uses", "use")} a query pattern that can't use indexes: a leading wildcard, over 100 columns, or sorting on a linked table.` : "No views use a leading wildcard, over 100 columns, or sorting on a linked table.",
      criteria: "Amber: any active system or personal view with one of these patterns.",
      recommendation: "Search with 'begins with' rather than 'contains', show fewer columns, and sort on the view's own table.",
      effort: "S",
      evidence: issues
    };
  },
  ...MORE_CHECKS.map((c) => (d: Loader) => c.run(d))
];

// ------------------------------------------------------------------ JavaScript rules

interface JsRule {
  id: string;
  title: string;
  rag: Rag;
  what: string;
  fix: string;
  effort: "S" | "M" | "L";
  test: (code: string, s: Script) => boolean;
}

/** Removes comments roughly (keeps "//" inside URLs), so commented-out code isn't flagged. */
export function stripComments(code: string): string {
  // Block comments first (an unclosed one is left as it is), then line comments. Plain loops rather
  // than regular expressions, which are slow on long scripts.
  let noBlocks = "";
  let at = 0;
  for (;;) {
    const open = code.indexOf("/*", at);
    const close = open < 0 ? -1 : code.indexOf("*/", open + 2);
    if (close < 0) break;
    noBlocks += code.slice(at, open);
    at = close + 2;
  }
  noBlocks += code.slice(at);
  return noBlocks.split("\n").map(withoutLineComment).join("\n");
}

/** One line without its "//" comment; a "//" straight after : " ' or \ (a URL or a string) isn't a comment. */
function withoutLineComment(line: string): string {
  for (let from = 0; ; ) {
    const i = line.indexOf("//", from);
    if (i < 0) return line;
    if (i === 0 || !`:"'\\`.includes(line[i - 1]!)) {
      // A comment runs to the end of the line; a lone "\r" also ends a line.
      const cr = line.indexOf("\r", i);
      return line.slice(0, i) + (cr < 0 ? "" : `\r${withoutLineComment(line.slice(cr + 1))}`);
    }
    from = i + 1;
  }
}

/** The rules web resources (JavaScript) are checked against: deprecated APIs, retired endpoints, synchronous requests, secrets and so on, each with its rating and fix. */
export const JS_RULES: JsRule[] = [
  { id: "xrm-page", title: "Deprecated Xrm.Page", rag: "amber", what: "Xrm.Page, deprecated since version 9.", fix: "Use the formContext passed to the event handler (executionContext.getFormContext()).", effort: "M", test: (c) => /\bXrm\.Page\b/.test(c) },
  { id: "parent-xrm", title: "parent.Xrm from HTML web resources", rag: "amber", what: "reaching into the form through parent.Xrm, which is unsupported.", fix: "Pass the form context to the web resource, or use a custom page.", effort: "M", test: (c) => /\bparent\.Xrm\b/.test(c) },
  { id: "server-url", title: "getServerUrl", rag: "amber", what: "calls to getServerUrl, which was removed.", fix: "Use getClientUrl() or Xrm.WebApi.", effort: "S", test: (c) => /getServerUrl\s*\(/.test(c) },
  { id: "odata2011", title: "Retired 2011 endpoints", rag: "red", what: "calls to the retired 2011 OData or SOAP endpoint (OrganizationData.svc / XRMServices/2011).", fix: "Rewrite the calls with Xrm.WebApi or the Web API.", effort: "M", test: (c) => /OrganizationData\.svc|XRMServices\/2011/i.test(c) },
  { id: "sync-xhr", title: "Synchronous web requests", rag: "red", what: "synchronous requests, which freeze the form and are blocked in some browsers.", fix: "Use Xrm.WebApi with promises (async/await).", effort: "M", test: (c) => /\.open\(\s*["'][A-Za-z]+["']\s*,[^,)]+,\s*false\s*\)/.test(c) || /\basync\s*:\s*false\b/.test(c) },
  { id: "dom", title: "Direct page (DOM) changes", rag: "amber", what: "reading or changing the page's HTML directly, which is unsupported and breaks on updates.", fix: "Use the client API (formContext.getControl, setVisible, setNotification).", effort: "M", test: (c, s) => /\.html?$/i.test(s.name) ? false : /\bdocument\.(getElementById|getElementsBy\w+|querySelector(All)?)\s*\(/.test(c) },
  { id: "jquery", title: "jQuery on forms", rag: "info", what: "jQuery, which isn't supported in form scripts.", fix: "Use the client API and plain JavaScript.", effort: "M", test: (c) => /\bjQuery\s*\(|\$\s*\(\s*["'#.]|\$\.ajax\b/.test(c) },
  { id: "jquery-old", title: "Old jQuery versions", rag: "amber", what: "a copy of jQuery older than 3.5 (such as 2.1.1), which has known security flaws and is deprecated.", fix: "Remove the copy if nothing needs it, or update it to the latest 3.x.", effort: "S", test: (c) => { const m = /jQuery (?:JavaScript Library )?v?([0-9]+)\.([0-9]+)/i.exec(c); return !!m && (Number(m[1]) < 3 || (Number(m[1]) === 3 && Number(m[2]) < 5)); } },
  { id: "form-save", title: "Forms saved from script", rag: "amber", what: "the form being saved from script (data.save or data.refresh(true)), which slows forms down when it runs as they load.", fix: "Don't save in OnLoad or OnChange; let people save, or do the work in a plug-in or flow.", effort: "M", test: (c) => /\.data\.save\s*\(|\.data\.refresh\s*\(\s*true\s*\)|\bXrm\.Page\.data\.save\s*\(/.test(c) },
  { id: "eval", title: "eval or new Function", rag: "amber", what: "code run from strings (eval or new Function), a security risk.", fix: "Remove eval; call functions directly.", effort: "S", test: (c) => /\beval\s*\(|\bnew\s+Function\s*\(/.test(c) },
  { id: "secrets", title: "Secrets in scripts", rag: "red", what: "what looks like a key, password or signed URL. Anyone who can open a form can read it.", fix: "Remove the secret and rotate it; call the service from a plugin, custom API or Azure Function that holds the secret securely.", effort: "S", test: (c) => /(api[_-]?key|client[_-]?secret|password|access[_-]?token|subscription-key)\s*[:=]\s*["'][^"'\s]{8,}["']/i.test(c) || /[?&]sig=[A-Za-z0-9%]{20,}/.test(c) },
  { id: "hardcoded-url", title: "Hard-coded environment URLs", rag: "amber", what: "a hard-coded Dataverse address, which breaks when deployed to another environment.", fix: "Use Xrm.Utility.getGlobalContext().getClientUrl() or environment variables.", effort: "S", test: (c) => /https?:\/\/[a-z0-9-]+\.crm\d*\.dynamics\.com/i.test(c) },
  { id: "guids", title: "Hard-coded IDs", rag: "info", what: "five or more hard-coded GUIDs, which usually differ between environments.", fix: "Look records up by name or key, or use environment variables.", effort: "M", test: (c) => (c.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi) ?? []).length >= 5 },
  { id: "alert", title: "alert() and confirm()", rag: "info", what: "browser alert or confirm boxes.", fix: "Use Xrm.Navigation.openAlertDialog / openConfirmDialog or form notifications.", effort: "S", test: (c) => /\b(alert|confirm)\s*\(/.test(c) },
  { id: "console", title: "Debug logging left in", rag: "info", what: "debug output to the browser console.", fix: "Remove console.log/debug calls from production scripts.", effort: "S", test: (c) => /\bconsole\.(log|debug)\s*\(/.test(c) },
  { id: "unminified", title: "Large unminified scripts", rag: "info", what: "files over 100 KB that aren't minified, so forms load more slowly.", fix: "Minify scripts as part of the build.", effort: "S", test: (c, s) => s.size > 100_000 && s.text.split("\n").length > s.size / 300 }
];

// ------------------------------------------------------------------ running and summarising

const ORDER: Rag[] = ["red", "amber", "green", "info"];
const worst = (rs: Rag[]): Rag => (rs.includes("red") ? "red" : rs.includes("amber") ? "amber" : rs.includes("green") ? "green" : "info");

/** Where a health check has got, check by check, for the page's progress list. */
export interface HealthProgress {
  /** Steps finished out of all steps (the shared reads, the checks, then the summary of the environment). */
  done: number;
  total: number;
  /** The shared reads from the environment that the checks are built on. */
  reads: { name: string; state: "waiting" | "running" | "done" | "failed" }[];
  checks: { name: string; area: AreaId; state: "waiting" | "running" | "done" | "failed"; rag?: Rag; found?: number }[];
  /** What it's doing once the checks are finished. */
  phase: "checks" | "summary" | "finished";
}

/** The checks a health check runs, in order, with their area (for showing progress before it starts). */
export const healthCheckList = (): { id: string; name: string; area: AreaId; what: string; returns: string; rating: string }[] =>
  CHECKS.map((_, i) => ({ id: `c${i}`, name: CHECK_NAMES[i] ?? `Check ${i + 1}`, area: AREA_OF[i] ?? "processes", what: CHECK_ABOUT[i]?.what ?? "", returns: CHECK_ABOUT[i]?.returns ?? "", rating: CHECK_ABOUT[i]?.rating ?? "" }));

/** Runs the health check against one environment: every check (or the chosen ones), reading only, reporting progress as it goes. Returns the findings by area with ratings, plus a summary of the environment unless `quick`. */
export async function runHealthCheck(client: DataverseClient, env: EnvConfig, opts: { days?: number; now?: Date; graph?: GraphRead; permittedLayers?: PermittedLayer[]; quick?: boolean; onProgress?: (done: number, total: number) => void; onStep?: (p: HealthProgress) => void; only?: string[]; scoreModel?: ScoreModel } = {}): Promise<EnvHealthCheck> {
  const now = opts.now ?? new Date();
  const days = opts.days ?? 30;
  const d = new Loader(client, env, days, now);
  d.graph = opts.graph;
  d.permittedLayers = opts.permittedLayers;
  let done = 0;
  // The checks, then one step for the environment's summary (inventory and current state).
  const readKeys = Object.keys(HEALTH_READS);
  // Only the checks chosen (all of them unless some are named).
  const chosen = CHECKS.map((_, i) => i).filter((i) => !opts.only?.length || opts.only.includes(`c${i}`));
  const subset = chosen.length < CHECKS.length;
  const progress: HealthProgress = {
    done: 0,
    // With only some checks, not every shared read happens, so only the checks count towards progress.
    total: (subset ? 0 : readKeys.length) + chosen.length + 1,
    phase: "checks",
    reads: readKeys.map((k) => ({ name: HEALTH_READS[k]!, state: "waiting" })),
    checks: healthCheckList().filter((_, i) => chosen.includes(i)).map((c) => ({ ...c, state: "waiting" }))
  };
  const count = () => (progress.done = (subset ? 0 : progress.reads.filter((r) => r.state === "done" || r.state === "failed").length) + done);
  const tell = () => opts.onStep?.({ ...progress, reads: progress.reads.map((r) => ({ ...r })), checks: progress.checks.map((c) => ({ ...c })) });
  d.onRead = (key, state) => {
    const r = progress.reads[readKeys.indexOf(key)];
    if (!r) return;
    r.state = state;
    count();
    tell();
  };
  tell();
  const results = await mapLimit(chosen, 4, async (i, k) => {
    const check = CHECKS[i]!;
    const row = progress.checks[k]!;
    row.state = "running";
    tell();
    try {
      const r = await check(d);
      const list = (Array.isArray(r) ? r : [r]).map((f) => ({ ...f, check: `c${i}` }));
      Object.assign(row, { state: "done", rag: worst(list.map((f) => f.rag)), found: list.reduce((t, f) => t + f.evidence.length, 0) });
      return list;
    } catch (e) {
      row.state = "failed";
      return [{ id: `check-${i}`, check: `c${i}`, area: AREA_OF[i] ?? "processes", title: CHECK_NAMES[i] ?? "Check", rag: "info", summary: "This check couldn't run.", criteria: "", evidence: [], error: (e as Error).message } as Finding];
    } finally {
      opts.onProgress?.(++done, chosen.length);
      count();
      tell();
    }
  });
  progress.phase = "summary";
  tell();
  const findings = results.flat();
  const model = opts.scoreModel ?? DEFAULT_MODEL;
  const areas: AreaResult[] = AREAS.map((a) => {
    const fs = findings.filter((f) => f.area === a.id && !f.error);
    // Power Pages with no sites in the environment isn't scored (every finding is "no sites").
    const noSites = a.id === "powerpages" && !fs.some((f) => f.rag !== "info");
    return { ...((subset && !chosen.some((i) => AREA_OF[i] === a.id)) || noSites ? { notRun: true } : {}), id: a.id, name: a.name, rag: worst(fs.map((f) => f.rag)), red: fs.filter((f) => f.rag === "red").length, amber: fs.filter((f) => f.rag === "amber").length, green: fs.filter((f) => f.rag === "green").length };
  });
  // A quick run (some checks, looked at on their own) skips the environment's summary.
  if (opts.quick) {
    progress.done = progress.total;
    progress.phase = "finished";
    tell();
    return { ...(subset ? { checksRun: chosen.length, checksTotal: CHECKS.length } : {}), env: env.name, label: env.label ?? env.name, url: env.url, managed: env.managed, ranAt: now.toISOString(), days, overall: worst(areas.map((a) => a.rag)), score: healthScore(areas, model, findings), scoreModel: model, components: findingsByComponent(findings, model), areas, findings, inventory: [], excluded: { ...d.excluded } };
  }
  const inventory = await buildInventory(d).catch(() => []);
  const excluded = { ...d.excluded };
  const settle = <T>(p: Promise<T>) => p.then((v2) => v2, () => undefined);
  const [roles, sols, apps, ver, users, teams] = await Promise.all([settle(d.customRoles()), settle(d.solutionsDetailed()), settle(d.apps()), settle(client.get<{ Version?: string }>("RetrieveVersion")), settle(d.users()), settle(d.teams())]);
  // A role has the same name in every business unit, so people and teams are counted by the role's name.
  const holders = (list: { systemuserroles_association?: { name: string }[]; teamroles_association?: { name: string }[] }[] | undefined, name: string) =>
    (list ?? []).filter((x) => (x.systemuserroles_association ?? x.teamroles_association ?? []).some((r) => r.name === name)).length;
  const currentState: CurrentState = {
    version: ver?.Version,
    roles: (roles?.roles ?? []).map((r) => r.name).sort((a, b) => a.localeCompare(b)),
    roleDetails: (roles?.roles ?? [])
      .map((r) => ({ name: r.name, privileges: r.privileges.length, users: holders(users, r.name), teams: holders(teams, r.name) }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    solutions: (sols ?? [])
      .filter((x) => !isMicrosoftPublisher(x.publisher))
      .map((x) => ({ name: x.name, uniqueName: x.uniqueName, publisher: x.publisher.friendlyName || x.publisher.uniqueName, version: x.version, managed: x.managed, daysSinceUpdate: x.modifiedOn ? Math.floor((now.getTime() - new Date(x.modifiedOn).getTime()) / 86_400_000) : undefined })),
    apps: (apps ?? []).map((a) => ({ name: a.name, microsoft: MS_APP.test(a.uniquename) }))
  };
  progress.done = progress.total;
  progress.phase = "finished";
  tell();
  return {
    ...(subset ? { checksRun: chosen.length, checksTotal: CHECKS.length } : {}),
    env: env.name,
    label: env.label ?? env.name,
    url: env.url,
    managed: env.managed,
    ranAt: now.toISOString(),
    days,
    overall: worst(areas.map((a) => a.rag)),
    score: healthScore(areas, model, findings),
    scoreModel: model,
    components: findingsByComponent(findings, model),
    areas,
    findings,
    inventory,
    excluded,
    currentState
  };
}

// Names for checks that fail before producing a finding.
const AREA_OF: AreaId[] = ["processes", "processes", "processes", "processes", "processes", "processes", "design", "design", "design", "design", "design", "design", "design", "security", "security", "security", "security", "security", "security", "security", "security", "security", "alm", "alm", "alm", "alm", "alm", "data", "alm", "alm", "design", "data", "data", "security", "rulesets", "code", "data", "data", "alm", "design", "alm", "data", "design", ...MORE_CHECKS.map((c) => c.area)];
/** What each check reads, what it returns, and how it's rated, for choosing which to run. Same order as CHECKS. */
const CHECK_ABOUT: { what: string; returns: string; rating: string }[] = [
  {"what": "System jobs (asynchronous operations) that failed in the activity period.", "returns": "Each failed job type with how many failed and the latest error message.", "rating": "Red: 20 or more failed. Amber: any."},
  {"what": "System jobs that are suspended, waiting for more than an hour, or running for more than two hours.", "returns": "Each stuck job with its state and how long it has been like that.", "rating": "Red: 20 or more. Amber: any."},
  {"what": "How many system job, workflow log and plug-in trace records the database holds.", "returns": "Record counts for each of those tables.", "rating": "Red: 1,000,000 or more system jobs. Amber: 250,000 or more."},
  {"what": "Cloud flow runs in the period (Dataverse flow run history): how many failed.", "returns": "The failure rate, and each failing flow with its failures and latest error.", "rating": "Red: over 10% of runs fail. Amber: over 2%."},
  {"what": "Plug-in errors in the plug-in trace log for the last 7 days.", "returns": "Each plug-in and message with how many errors.", "rating": "Red: 50 or more. Amber: any. Needs plug-in trace logging on (Exceptions or All)."},
  {"what": "Synchronous plug-in runs in the plug-in trace log, and how long they took.", "returns": "Each slow plug-in with its slowest and average run.", "rating": "Red: any run of 60 seconds or more. Amber: 10 seconds or more. Needs plug-in trace logging."},
  {"what": "Classic (background) workflows that are switched on.", "returns": "Each workflow with its table.", "rating": "Red: 25 or more. Amber: any (Microsoft recommends Power Automate)."},
  {"what": "Real-time (synchronous) classic workflows that are switched on.", "returns": "Each workflow with its table.", "rating": "Red: 10 or more. Amber: any."},
  {"what": "Dialogs, which no longer work in the Unified Interface.", "returns": "Each dialog and whether it's on.", "rating": "Red: any."},
  {"what": "Cloud flows that ran 500 times or more in the period.", "returns": "Each busy flow with its run count.", "rating": "Amber: any."},
  {"what": "Cloud flows whose runs take a long time.", "returns": "Each slow flow with its average and longest run.", "rating": "Amber: average over 5 minutes, or any run over 30 minutes."},
  {"what": "Plug-in steps on Update that run whatever column changes (no filtering attributes).", "returns": "Each step with its table.", "rating": "Red: 10 or more. Amber: any."},
  {"what": "Synchronous plug-in steps on Retrieve or RetrieveMultiple, which run on every view and form load.", "returns": "Each step with its table.", "rating": "Amber: any."},
  {"what": "Enabled people with the System Administrator role.", "returns": "Each administrator, and the share of users they are.", "rating": "Red: more than 10, or more than 3 and over 5% of users. Amber: more than 3."},
  {"what": "Application users (integrations) with System Administrator.", "returns": "Each application user and its app ID.", "rating": "Amber: any."},
  {"what": "Teams, including Entra group teams, that give their members System Administrator.", "returns": "Each team and its Entra group, if any.", "rating": "Red: an Entra group team. Amber: any other team."},
  {"what": "Custom security roles compared with System Administrator, privilege by privilege.", "returns": "Each role that's nearly an administrator, with how many privileges it holds.", "rating": "Red: 80% or more of System Administrator's privileges, at least half at organisation level."},
  {"what": "Risky privileges in custom roles: impersonation, bulk delete, role management, customisation, deleting core tables organisation-wide.", "returns": "Each role with the risky privileges it grants.", "rating": "Red: impersonation. Amber: any of the others."},
  {"what": "How security roles are assigned to people.", "returns": "People with five or more roles, and people with none.", "rating": "Amber: anyone with five or more roles."},
  {"what": "The environment's audit settings.", "returns": "Whether auditing and sign-in logging are on, and how long logs are kept.", "rating": "Red: auditing off in a managed (test or production) environment. Amber: off elsewhere."},
  {"what": "The plug-in trace log setting.", "returns": "Off, Exceptions or All.", "rating": "Amber: All (every run recorded, filling storage)."},
  {"what": "Record sharing (principal object access) volume.", "returns": "How many share records there are.", "rating": "Red: 5,000,000 or more. Amber: 1,000,000 or more."},
  {"what": "Unmanaged solutions.", "returns": "Each unmanaged solution and its version.", "rating": "Red: any in a test or production environment."},
  {"what": "Solutions published with a default publisher (new_ or cr…_ prefix).", "returns": "Each solution and its prefix.", "rating": "Amber: any."},
  {"what": "Environment variables with neither a current nor a default value.", "returns": "Each variable and its type.", "rating": "Amber: any."},
  {"what": "Connection references without a connection.", "returns": "Each reference and its connector.", "rating": "Red: any in a managed environment. Amber: elsewhere."},
  {"what": "Who owns the cloud flows that are on.", "returns": "Flows owned by disabled users, and by people rather than service accounts.", "rating": "Red: owned by a disabled user. Amber: owned by a person."},
  {"what": "Custom tables and how many records they hold.", "returns": "Empty custom tables, and the largest ones.", "rating": "Amber: 10 or more empty custom tables."},
  {"what": "Installed solutions from products Microsoft has deprecated or retired (Fundraising and Engagement, Unified Service Desk, outbound marketing…).", "returns": "Each solution and what replaces the product.", "rating": "Amber: any."},
  {"what": "Solutions that aren't Microsoft's, by publisher, and when each last changed.", "returns": "Each solution with its publisher, version and type.", "rating": "For information; in a managed environment, solutions not changed for 30 days are listed."},
  {"what": "Model-driven apps.", "returns": "Each app, and whether it's custom or Microsoft's.", "rating": "For information."},
  {"what": "Custom tables with records whose primary name column is empty (shown as \"No name\" in lookups).", "returns": "Each table with how many records have no name.", "rating": "Amber: any."},
  {"what": "Knowledge articles and whether any is published.", "returns": "Counts of published and draft articles.", "rating": "Amber: articles exist but none is published."},
  {"what": "Custom security roles.", "returns": "Each role with how many privileges it holds.", "rating": "For information."},
  {"what": "The latest results of Microsoft's own rule sets (Solution Health Hub), if they've been run.", "returns": "Each failed or warning rule with its message.", "rating": "Amber: any failed rule. Needs the Solution Health Hub."},
  {"what": "Every custom JavaScript web resource, read for unsupported or risky code: Xrm.Page, retired 2011 endpoints, synchronous requests, DOM changes, old jQuery, forms saved from script, eval, secrets, hard-coded URLs and IDs, and more.", "returns": "For each rule, the scripts it was found in.", "rating": "Per rule: secrets, retired endpoints and synchronous requests are Red; most others Amber; some are for information."},
  {"what": "Record counts for tables that grow without limit (activities, cases, addresses, notes, feed posts and follows, notifications, flow runs, transcripts, the sync trace log), and whether long-term retention is on.", "returns": "Each table with its record count, and the retention setting for activities and cases.", "rating": "Activities: Red at 20 million, Amber at 5 million. Cases, addresses, notes: Red at 10 million, Amber at 2 million."},
  {"what": "Alternate keys on every table and the state of the index behind each.", "returns": "Each key whose index failed or is still building.", "rating": "Red: any failed. Amber: any pending."},
  {"what": "Cases that use the deprecated Responsible Contact column.", "returns": "How many cases use it.", "rating": "Amber: any."},
  {"what": "Organisation settings Microsoft recommends for performance: the Quick Find record limit, characters typed before a lookup searches, and empty address records.", "returns": "Each setting and its value.", "rating": "Red: Quick Find limit off. Amber: lookups on fewer than 3 characters, or empty addresses created."},
  {"what": "Solution imports in the last 30 days.", "returns": "Each solution with how many imports failed.", "rating": "Red: the same solution failed twice or more. Amber: any failure."},
  {"what": "Custom relationships that delete child records when the parent is deleted, and the size of the child table.", "returns": "Each relationship into a table of a million records or more.", "rating": "Red: into 5 million or more. Amber: 1 million or more."},
  {"what": "Active system and personal views, read for query patterns that can't use indexes: a leading wildcard, over 100 columns, sorting on a linked table.", "returns": "Each view and which pattern it uses.", "rating": "Amber: any."},
  ...MORE_CHECKS.map((c) => ({ what: c.what, returns: c.returns, rating: c.rating }))
];
const CHECK_NAMES = [
  "Failed system jobs", "Stuck system jobs", "System job history size", "Cloud flow failure rate", "Plugin errors", "Slow synchronous plugins",
  "Classic background workflows", "Real-time workflows", "Dialogs", "High-volume cloud flows", "Long-running cloud flows", "Plugin steps without filtering attributes", "Plugins on Retrieve",
  "System Administrators", "Application users with System Administrator", "Teams that grant System Administrator", "Admin-like custom roles", "High-risk privileges", "Role assignment hygiene", "Auditing", "Plugin trace log level", "Record sharing",
  "Unmanaged solutions", "Default publisher", "Environment variables", "Connection references", "Flow ownership",
  "Custom tables", "Deprecated Microsoft products", "Installed solutions", "Model-driven apps", "Records with no name", "Knowledge articles", "Custom security roles", "Microsoft health rule sets", "Web resources (JavaScript)",
  "Tables that grow without limit", "Alternate keys without a working index", "Deprecated Responsible Contact on cases", "Performance settings", "Solution import failures", "Cascade deletes into very large tables", "Views that make slow queries",
  ...MORE_CHECKS.map((c) => c.name)
];

async function buildInventory(d: Loader): Promise<{ label: string; value: string | number }[]> {
  const settle = async <T>(p: Promise<T>) => p.then((v) => v, () => undefined);
  const [users, sols, wf, steps, tables, scripts] = await Promise.all([settle(d.users()), settle(d.solutions()), settle(d.workflows()), settle(d.steps()), settle(d.customTables()), settle(d.scripts())]);
  const out: { label: string; value: string | number }[] = [];
  if (users) {
    const people = users.filter((u) => !u.applicationid && (u.accessmode ?? 0) === 0);
    out.push({ label: "Enabled users", value: people.length }, { label: "Application users", value: users.filter((u) => u.applicationid).length });
  }
  if (sols) out.push({ label: "Solutions (managed / unmanaged, excluding Microsoft)", value: `${sols.filter((s) => s.isManaged && !isMicrosoftPublisher(s.publisher)).length} / ${sols.filter((s) => !s.isManaged && !isMicrosoftPublisher(s.publisher)).length}` });
  if (wf) {
    const flows = wf.filter((w) => w.category === 5);
    out.push(
      { label: "Cloud flows (on / total)", value: `${flows.filter((w) => w.statecode === 1).length} / ${flows.length}` },
      { label: "Classic workflows (on / total)", value: `${wf.filter((w) => w.category === 0 && w.statecode === 1).length} / ${wf.filter((w) => w.category === 0).length}` },
      { label: "Business rules", value: wf.filter((w) => w.category === 2).length }
    );
  }
  if (steps) out.push({ label: "Custom plugin steps (on / total)", value: `${steps.filter((s) => s.statecode === 0).length} / ${steps.length}` });
  if (tables) out.push({ label: "Custom tables", value: tables.length });
  if (scripts) out.push({ label: "Custom JavaScript web resources", value: scripts.total });
  return out;
}

/** "12 cloud flows, 40 workflows…": what was left out as Microsoft's own, in words. */
export function excludedSummary(e?: EnvHealthCheck["excluded"]): string {
  if (!e) return "";
  const words: [number, string, string][] = [
    [e.flows, "cloud flow", "cloud flows"], [e.workflows, "workflow or business rule", "workflows and business rules"], [e.steps, "plugin step", "plugin steps"],
    [e.flowRuns, "flow run", "flow runs"], [e.pluginLogs, "plugin log", "plugin logs"], [e.jobs, "system job", "system jobs"],
    [e.variables, "environment variable", "environment variables"], [e.connections, "connection reference", "connection references"]
  ];
  return words.filter(([k]) => k > 0).map(([k, one, many]) => `${n(k)} ${k === 1 ? one : many}`).join(", ");
}

/** Recommendations to lead with: red before amber, quick wins and small efforts first. */
export function topRecommendations(checks: EnvHealthCheck[], max = 10): { env: string; finding: Finding }[] {
  const eff = { S: 0, M: 1, L: 2 };
  return checks
    .flatMap((c) => c.findings.filter((f) => (f.rag === "red" || f.rag === "amber") && f.recommendation && !f.error).map((f) => ({ env: c.label, finding: f })))
    .sort((a, b) => ORDER.indexOf(a.finding.rag) - ORDER.indexOf(b.finding.rag) || Number(!!b.finding.quickWin) - Number(!!a.finding.quickWin) || eff[a.finding.effort ?? "M"] - eff[b.finding.effort ?? "M"])
    .slice(0, max);
}

/** Replaces people's names with "Person 1", "Person 2"… (the same person gets the same number everywhere). */
export function pseudonymise(checks: EnvHealthCheck[]): EnvHealthCheck[] {
  const names = new Map<string, string>();
  const alias = (s: string) => {
    if (!names.has(s)) names.set(s, `Person ${names.size + 1}`);
    return names.get(s)!;
  };
  return checks.map((c) => ({
    ...c,
    findings: c.findings.map((f) => ({
      ...f,
      evidence: f.evidence.map((e) => (e.person ? { ...e, label: alias(e.label), detail: e.detail && /@/.test(e.detail) ? undefined : e.detail } : { ...e, people: undefined, detail: (e.people ?? []).filter(Boolean).reduce((d, who) => d?.split(who).join(alias(who)), e.detail?.replace(/owner (.+?)( is disabled)?$/, (_m, who: string, dis?: string) => `owner ${alias(who)}${dis ?? ""}`)) }))
    }))
  }));
}
