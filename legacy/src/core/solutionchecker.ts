import type { DataverseClient } from "./dataverse.js";

/**
 * Solution Checker results: the runs people have started from Power Apps (Solutions › Solution checker
 * › Run), which Microsoft saves in the environment, shown per solution with the issues the latest run
 * found by severity, so they can be reviewed before a deployment.
 *
 * Reads only, from Dataverse: the analysis job and analysis result tables that Microsoft's checker
 * solution adds. Microsoft doesn't document these tables column by column, so columns are found by
 * name pattern (see `pick`), reading the display value Dataverse returns for choices and lookups.
 * If a run shows blank fields in a real tenant, the patterns in JOB_FIELDS and RESULT_FIELDS are
 * where to look.
 * Where it's used: GET /api/checker and /api/checker/results (src/server/index.ts), the Solution
 * checker page (public/checker.js), `pcx checker` (src/cli/reviews.ts).
 */

/** Severities, worst first, as Solution Checker names them. */
export const SEVERITIES = ["Critical", "High", "Medium", "Low", "Informational"] as const;
export type Severity = (typeof SEVERITIES)[number];

/** One Solution Checker run of one solution. */
export interface CheckerRun {
  id: string;
  /** checker: a Solution Checker run of a solution; ruleset: a Solution Health Hub rule set run. */
  kind: "checker" | "ruleset";
  /** The solution checked (or, for a rule set run, the rule set), where Microsoft saved it. */
  solution: string;
  /** False when the run doesn't say which solution it checked (then `solution` is empty). */
  solutionKnown: boolean;
  /** The run's own name, as Microsoft saved it (for example "Analysis Job <id>"). */
  name: string;
  ranAt: string;
  /** For example Completed, Failed or In progress. */
  status: string;
  /** Who started it. */
  by?: string;
  /** Issues by severity, when the run saved its counts (otherwise read them with checkerResults). */
  counts?: Partial<Record<Severity, number>>;
}

/** One issue a run found. */
export interface CheckerIssue {
  severity: Severity | "Unknown";
  /** The rule that found it. */
  rule: string;
  message: string;
  /** The component it's in (a web resource, plug-in, flow and so on). */
  component?: string;
  /** Where in the component (file and line, where given). */
  location?: string;
  /** Microsoft's page about the rule. */
  howToFix?: string;
}

/** Thrown when the environment has no Solution Checker tables (the checker has never been set up). */
export class CheckerNotInstalledError extends Error {}

type Row = Record<string, unknown>;
const FV = "@OData.Community.Display.V1.FormattedValue";

/**
 * The first non-empty value in a row whose column name matches one of the patterns, in pattern order,
 * preferring Dataverse's display value (so choices and lookups read as text). Pure.
 *
 * Called by: runOf and issueOf, and the tests.
 */
export function pick(row: Row, patterns: RegExp[]): string {
  const keys = Object.keys(row).filter((k) => !k.includes("@"));
  for (const p of patterns)
    for (const k of keys) {
      if (!p.test(k)) continue;
      const v = (row[`${k}${FV}`] as string | undefined) ?? row[k];
      if (v !== null && v !== undefined && String(v).trim() !== "") return String(v);
    }
  return "";
}

/** Where each run field is looked for (column names, best match first). */
export const JOB_FIELDS = {
  id: [/^msdyn_analysisjobid$/],
  solution: [/^_msdyn_solution(?!health).*_value$/, /^msdyn_solution(display|unique|friendly)?name$/, /^msdyn_.*solution(?!health).*name/i],
  ruleset: [/^_msdyn_solutionhealthruleset.*_value$/],
  name: [/^msdyn_name$/],
  status: [/^msdyn_(job)?status$/, /^statuscode$/, /status/i],
  by: [/^_createdby_value$/],
  ranAt: [/^msdyn_(start|queued)/, /^createdon$/]
};
/** Where each issue field is looked for (column names, best match first). */
export const RESULT_FIELDS = {
  severity: [/^msdyn_severity$/, /severity/i],
  rule: [/^msdyn_rule(id|name)?$/, /^_msdyn_.*rule.*_value$/, /rule/i, /^msdyn_name$/],
  message: [/^msdyn_message/, /message/i, /^msdyn_description$/],
  component: [/^msdyn_component(name)?$/, /^_msdyn_.*component.*_value$/, /component/i],
  location: [/^msdyn_(filename|location|path)/, /location|file/i],
  howToFix: [/^msdyn_(howtofix|guidance|helpurl|ruleurl)/, /url|link/i]
};

/** Severity text as one of SEVERITIES (Microsoft uses both names and numbers). Pure. */
function severityOf(text: string): Severity | "Unknown" {
  const t = text.trim().toLowerCase();
  const byNumber: Record<string, Severity> = { "0": "Informational", "1": "Low", "2": "Medium", "3": "High", "4": "Critical" };
  return SEVERITIES.find((s) => t.startsWith(s.toLowerCase()) || (s === "Informational" && t.startsWith("info"))) ?? byNumber[t] ?? "Unknown";
}

/** A run as the page shows it, from one analysis job row. Pure. */
export function runOf(row: Row): CheckerRun {
  // Counts, where the run saved them: a number column naming the severity and "count" or "issue".
  const counts: Partial<Record<Severity, number>> = {};
  for (const s of SEVERITIES) {
    const word = s === "Informational" ? "info" : s.toLowerCase();
    const k = Object.keys(row).find((key) => {
      const name = key.toLowerCase();
      return !name.includes("@") && name.includes(word) && /count|issue/.test(name) && typeof row[key] === "number";
    });
    if (k) counts[s] = row[k] as number;
  }
  // Solution Health Hub rule set runs share the table: "Analysis job for Rule Set: <name>", or a rule set link.
  const name = pick(row, JOB_FIELDS.name);
  const ruleset = pick(row, JOB_FIELDS.ruleset) || /^Analysis job for Rule Set:(.+)$/i.exec(name)?.[1]?.trim() || "";
  const solution = ruleset ? "" : pick(row, JOB_FIELDS.solution);
  return {
    id: pick(row, JOB_FIELDS.id),
    kind: ruleset ? "ruleset" : "checker",
    solution: ruleset || solution,
    solutionKnown: !!(ruleset || solution),
    name,
    ranAt: pick(row, JOB_FIELDS.ranAt) || String(row.createdon ?? ""),
    status: pick(row, JOB_FIELDS.status) || "Unknown",
    by: pick(row, JOB_FIELDS.by) || undefined,
    counts: Object.keys(counts).length ? counts : undefined
  };
}

/** An issue as the page shows it, from one analysis result row. Pure. */
export function issueOf(row: Row): CheckerIssue {
  const howToFix = pick(row, RESULT_FIELDS.howToFix);
  return {
    severity: severityOf(pick(row, RESULT_FIELDS.severity)),
    rule: pick(row, RESULT_FIELDS.rule) || "(rule not recorded)",
    message: pick(row, RESULT_FIELDS.message).split("\n")[0]!.slice(0, 500),
    component: pick(row, RESULT_FIELDS.component) || undefined,
    location: pick(row, RESULT_FIELDS.location) || undefined,
    howToFix: /^https:\/\//.test(howToFix) ? howToFix : undefined
  };
}

/** True when a Dataverse error means the table doesn't exist in this environment. */
const missingTable = (e: unknown) => /not found|does not exist|Resource not found|0x80060888|404/i.test((e as Error).message);

/**
 * Every Solution Checker run saved in the environment (newest first, up to 500), and the latest run of
 * each solution. Reads only.
 *
 * Called by: GET /api/checker and `pcx checker`.
 * @throws CheckerNotInstalledError when the environment has no checker tables.
 */
export async function checkerRuns(client: DataverseClient): Promise<{ runs: CheckerRun[]; latest: CheckerRun[] }> {
  let rows: Row[];
  try {
    rows = await client.getAll<Row>("msdyn_analysisjobs?$orderby=createdon desc", 500);
  } catch (e) {
    if (missingTable(e)) throw new CheckerNotInstalledError("Solution Checker hasn't been set up in this environment, so there are no results to read. Run it once from Power Apps (Solutions › choose a solution › Solution checker › Run).");
    throw e;
  }
  const runs = rows.map(runOf).filter((r) => r.id);
  // Runs are newest first, so the first run seen for each solution (or rule set) is its latest. A run
  // that doesn't say which solution it checked can't be grouped, so each one is listed.
  const latest: CheckerRun[] = [];
  const seen = new Set<string>();
  for (const r of runs) {
    const key = `${r.kind}|${r.solution}`;
    if (r.solutionKnown && seen.has(key)) continue;
    seen.add(key);
    latest.push(r);
  }
  return { runs, latest };
}

/**
 * The issues one run found, worst first, with a count per severity. Reads only.
 *
 * Called by: GET /api/checker/results and `pcx checker`.
 * @param runId The run's ID, from checkerRuns (checked to be a GUID before it goes in the query).
 */
export async function checkerResults(client: DataverseClient, runId: string): Promise<{ issues: CheckerIssue[]; counts: Record<Severity | "Unknown", number> }> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(runId)) throw new Error("Not a Solution Checker run ID");
  const rows = await client.getAll<Row>(`msdyn_analysisresults?$filter=_msdyn_analysisjobid_value eq ${runId}`, 5000);
  const rank = (s: CheckerIssue["severity"]) => (s === "Unknown" ? SEVERITIES.length : SEVERITIES.indexOf(s));
  const issues = rows.map(issueOf).sort((a, b) => rank(a.severity) - rank(b.severity) || a.rule.localeCompare(b.rule));
  const counts = Object.fromEntries([...SEVERITIES, "Unknown"].map((s) => [s, issues.filter((i) => i.severity === s).length])) as Record<Severity | "Unknown", number>;
  return { issues, counts };
}

/**
 * Every column Microsoft saved for one run (non-empty, shortened), with one of its results and one of
 * its analysed components: for working out which columns hold the solution's name in a tenant, since
 * Microsoft doesn't document these tables. Reads only.
 *
 * Called by: GET /api/checker/columns (the Solution checker page's "Saved columns").
 * @param runId The run's ID (checked to be a GUID before it goes in a request).
 */
export async function checkerColumns(client: DataverseClient, runId: string): Promise<{ job: [string, string][]; result: [string, string][]; component: [string, string][] }> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(runId)) throw new Error("Not a Solution Checker run ID");
  const columns = (row?: Row): [string, string][] =>
    Object.keys(row ?? {})
      .filter((k) => !k.includes("@") && row![k] !== null && row![k] !== undefined && String(row![k]).trim() !== "")
      .sort((a, b) => a.localeCompare(b))
      .map((k) => {
        const shown = row![`${k}${FV}`];
        const v = String(row![k]).slice(0, 120);
        return [k, shown !== undefined && String(shown) !== v ? `${v} (shown as ${String(shown).slice(0, 120)})` : v];
      });
  const job = await client.get<Row>(`msdyn_analysisjobs(${runId})`);
  const one = async (path: string) => (await client.get<{ value?: Row[] }>(path).catch(() => ({ value: [] }))).value?.[0];
  return {
    job: columns(job),
    result: columns(await one(`msdyn_analysisresults?$filter=_msdyn_analysisjobid_value eq ${runId}&$top=1`)),
    component: columns(await one(`msdyn_analysiscomponents?$filter=_msdyn_analysisjobid_value eq ${runId}&$top=1`))
  };
}
