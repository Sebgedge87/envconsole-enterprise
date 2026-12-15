import { buildDocx, type Block, type Cell, type Run } from "./docx.js";
import { healthScore } from "./healthscore.js";
import { areaScoresSvg, scoresSvg, svgToPng } from "./reportcharts.js";
import { AZURE_HOW, AZURE_PLANNED } from "./healthmore.js";
import { AREAS, excludedSummary, topRecommendations, type EnvHealthCheck, type Finding, type Rag } from "./health.js";

/**
 * The health check as a Word document in the shape of FormusPro's "Dynamics 365 CE Health Check":
 * cover and document control, Introduction, CE Current State (Environment Review, Solutions,
 * Health Check rule set output, Data), Assumptions and Suggestions. The console fills in what it can
 * find; the narrative parts are left as highlighted placeholders for the consultant.
 */

export interface DocOptions {
  client?: string;
  preparedBy?: string;
  version?: string;
  logo?: { data: Buffer; widthPx: number; heightPx: number };
  /** Charts as pictures in the executive summary (on unless false). */
  charts?: boolean;
}

const RAG_WORD: Record<Rag, string> = { red: "Red", amber: "Amber", green: "Green", info: "Info" };
const RAG_COLOR: Record<Rag, string> = { red: "C62828", amber: "B26A00", green: "16794C", info: "5B7086" };
const placeholder = (text: string): Block => ({ kind: "p", style: "Placeholder", runs: [`[${text}]`] });

/** Adds a chart as a picture with a caption above it; left out when the picture can't be made on this machine. */
function chart(b: Block[], name: string, svgText: string, widthCm: number, caption: string): void {
  const png = svgToPng(svgText);
  if (!png) return;
  b.push({ kind: "p", style: "Caption", runs: [caption] }, { kind: "image", name: `chart-${name}`, data: png.data, widthPx: png.widthPx, heightPx: png.heightPx, displayWidthCm: widthCm });
}

/** Most items listed for one finding in Appendix B, to keep the document a sensible size. */
const APPENDIX_MAX = 500;

/** Which findings go in which section of the written health check. */
const SECTIONS: Record<string, string[]> = {
  environment: ["unmanaged-solutions", "admins", "app-admins", "team-admins", "admin-like-roles", "risky-privileges", "user-roles", "auditing", "flow-owners"],
  solutions: ["deprecated-products", "responsible-contact", "solutions-stale", "default-publisher", "import-failures", "env-vars", "connection-refs", "apps"],
  rules: ["jobs-failed", "jobs-stuck", "flow-failures", "plugin-slow", "realtime-workflows", "dialogs", "flow-volume", "flow-slow", "steps-no-filter", "steps-retrieve", "org-settings", "view-queries"],
  data: ["large-tables", "key-indexes", "cascade-large", "no-name-records", "knowledge", "empty-tables", "trace-all", "plugin-errors", "classic-workflows", "jobs-backlog", "sharing"]
};

const RAG_FILL: Record<Rag, string> = { red: "FDECEC", amber: "FFF3DE", green: "E7F5EE", info: "EEF2F6" };
const EFFORT: Record<string, string> = { S: "Small", M: "Medium", L: "Large" };
/** A rating as a coloured table cell. */
const ragCell = (r: Rag, text = RAG_WORD[r]): Cell => ({ runs: [{ text, bold: true, color: RAG_COLOR[r] }], fill: RAG_FILL[r], center: true });
/** A highlighted note for the consultant to fill in, inside a table cell. */
const toFill = (text: string): Run => ({ text: `[${text}]`, italic: true, color: "8A6D00", highlight: "FFF4CC" });

/**
 * Findings as a table: the finding, what was found (with the first few items), the recommendation,
 * the effort and the rating. Items past the first five are in Appendix B.
 */
function findingsTable(fs: Finding[], caption: string, withEvidence = 5): Block {
  return {
    kind: "table",
    caption,
    header: ["Finding", "What was found", "Recommendation", "Effort", "Rating"],
    widths: [1700, 3100, 2500, 1000, 1000],
    rows: fs.map((f) => {
      const found: Run[] = [f.summary];
      const items = f.evidence.slice(0, withEvidence).map((e) => (e.detail ? `${e.label} (${e.detail})` : e.label));
      if (items.length) found.push({ text: `\n${items.map((i) => `• ${i}`).join("\n")}`, color: "3A5168" });
      if (f.evidence.length > withEvidence) found.push({ text: `\n…and ${f.evidence.length - withEvidence} more, listed in full in Appendix B`, italic: true, color: "5B7086" });
      const rec = f.recommendation && (f.rag === "red" || f.rag === "amber") ? f.recommendation : "—";
      return [[{ text: f.title, bold: true }], found, [rec], [f.effort ? `${EFFORT[f.effort]}${f.quickWin ? " (quick win)" : ""}` : "—"], ragCell(f.rag)];
    })
  };
}

/** Findings worth writing up in a section: anything red or amber, info that says something, and (for the environment) what's good. */
function pick(c: EnvHealthCheck, ids: string[], includeGreen: boolean): Finding[] {
  return ids
    .map((id) => c.findings.find((f) => f.id === id))
    .filter((f): f is Finding => !!f && !f.error && (f.rag === "red" || f.rag === "amber" || (f.rag === "info" && (f.evidence.length > 0 || f.id === "knowledge")) || (includeGreen && f.rag === "green")));
}

/** The health check as a Word document in the shape of FormusPro's CE Health Check, with the findings filled in and highlighted placeholders for what a consultant writes. */
export function renderHealthDocx(checks: EnvHealthCheck[], opts: DocOptions = {}): Buffer {
  const date = new Date(checks[0]?.ranAt ?? Date.now());
  const ukDate = date.toLocaleDateString("en-GB");
  const longDate = date.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
  const client = opts.client || "THE CLIENT";
  const by = opts.preparedBy || "FormusPro";
  const multi = checks.length > 1;
  const envNames = checks.map((c) => c.label).join(", ");
  const b: Block[] = [];
  const charts = opts.charts !== false;

  // ---- cover
  if (opts.logo) b.push({ kind: "image", name: "logo", data: opts.logo.data, widthPx: opts.logo.widthPx, heightPx: opts.logo.heightPx, displayWidthCm: 5.5 });
  b.push({ kind: "p", style: "Title", runs: ["Dynamics 365 CE Health Check"] });
  b.push({ kind: "p", style: "Subtitle", runs: [envNames] });
  b.push({ kind: "table", header: ["", ""], keyColumn: true, widths: [2600, 6700], rows: [[["Prepared for"], [{ text: client, bold: true }]], [["Prepared by"], [{ text: by, bold: true }]], [["Date"], [longDate]], [["Status"], [`Draft, version ${opts.version ?? "0.1"}`]]] });
  b.push({ kind: "pagebreak" });

  // ---- document control
  b.push({ kind: "p", runs: [{ text: "Document Distribution List", bold: true, color: "0A4873" }] });
  b.push({ kind: "table", header: ["Name", "Role", "Company"], widths: [3000, 3300, 3000], rows: [[[toFill("Name")], [toFill("Role")], [client]], [[toFill("Name")], [toFill("Role")], [client]], [[by], ["Consultant"], ["FormusPro"]]] });
  b.push({ kind: "p", runs: [{ text: "Document Information", bold: true, color: "0A4873" }] });
  b.push({ kind: "table", header: ["", ""], keyColumn: true, widths: [3000, 6300], rows: [[["Document name"], ["Dynamics 365 CE Health Check"]], [["Prepared by"], [by]], [["Date of last issue"], [ukDate]], [["Version"], [opts.version ?? "0.1"]]] });
  b.push({ kind: "p", runs: [{ text: "Document Control", bold: true, color: "0A4873" }] });
  b.push({ kind: "table", header: ["Status", "Version", "Date amended", "Reason", "Amended by"], widths: [1300, 1100, 1600, 3300, 2000], rows: [[["Draft"], [opts.version ?? "0.1"], [ukDate], ["Initial draft (findings from Env Console)"], [by]]] });
  b.push({ kind: "pagebreak" }, { kind: "toc" }, { kind: "pagebreak" });

  // ---- executive summary
  b.push({ kind: "h", level: 1, text: "Executive Summary" });
  b.push(placeholder(`Summarise the overall health of ${client}'s environment in two or three sentences, and the most important next steps.`));
  if (multi && charts) chart(b, "scores", scoresSvg(checks), 8.5, "Health score by environment");
  for (const [i, c] of checks.entries()) {
    const sc = c.score ?? healthScore(c.areas);
    if (sc.value !== null) b.push({ kind: "p", runs: [{ text: `Health score${multi ? ` (${c.label})` : ""}: `, bold: true }, { text: `${sc.value} out of 100, ${sc.label}`, bold: true, color: "0A4873" }, sc.capped ? ". Held at 69 because there is a red security finding." : "."], keepNext: true });
    if (sc.value !== null && charts) chart(b, `areas${i + 1}`, areaScoresSvg(c), 15, `Score by area${multi ? ` — ${c.label}` : ""}`);
    b.push({
      kind: "table",
      caption: `Overall ratings by area${multi ? ` — ${c.label}` : ""}`,
      header: ["Area", "Red", "Amber", "Green", "Overall"],
      widths: [4300, 1000, 1000, 1000, 2000],
      rows: c.areas.map((a) => (a.notRun ? [[a.name], { runs: ["—"], center: true }, { runs: ["—"], center: true }, { runs: ["—"], center: true }, { runs: [{ text: "Not run", italic: true, color: "5B7086" }], center: true }] : [[a.name], { runs: [String(a.red)], center: true }, { runs: [String(a.amber)], center: true }, { runs: [String(a.green)], center: true }, ragCell(a.rag)]))
    });    if (c.components?.length) b.push({
      kind: "table",
      caption: `Where the findings are${multi ? ` — ${c.label}` : ""} (by publisher prefix, plug-in namespace, table or package)`,
      header: ["Component", "Red", "Amber", "Findings"],
      widths: [2300, 800, 800, 5400],
      rows: c.components.slice(0, 15).map((x) => [[x.name], { runs: [String(x.red)], center: true }, { runs: [String(x.amber)], center: true }, [x.findings.map((f) => f.title).join("; ")]])
    });
    if (sc.turnedOff?.length) b.push({ kind: "p", runs: [`${sc.turnedOff.length} check${sc.turnedOff.length === 1 ? " was" : "s were"} turned off in the score settings, so ${sc.turnedOff.length === 1 ? "its" : "their"} findings are listed but not counted in the score.`] });
  }
  b.push({ kind: "p", runs: ["The health score starts each area at 100, takes off 15 for each red finding and 5 for each amber one, and weights the areas (security 25, failed processes 20, ALM 15, plugins and integrations 15, process design 10, data 10, Power Pages sites 10 where there are any, web resources 5). A red security finding holds it at 69 or below. 85 and over is Good, 70 to 84 Fair, 50 to 69 Needs attention, under 50 Poor."] });
  b.push({ kind: "p", runs: [{ text: "Red", bold: true, color: RAG_COLOR.red }, " needs attention soon (risk to security, data or operations). ", { text: "Amber", bold: true, color: RAG_COLOR.amber }, " should be planned in. ", { text: "Green", bold: true, color: RAG_COLOR.green }, " passed. ", { text: "Info", bold: true, color: RAG_COLOR.info }, " is for information."] });

  // ---- introduction
  b.push({ kind: "h", level: 1, text: "Introduction" });
  b.push(placeholder(`Describe the engagement: why FormusPro is reviewing ${client}'s Dynamics 365 environment, the client's goals for the programme, and anything agreed in the discovery sessions.`));
  b.push({ kind: "p", runs: [`The purpose of this document is to set out the current state of ${client}'s Dynamics 365 environment, call out specific areas of focus, and recommend next steps with an indication of effort.`] });

  // ---- current state
  b.push({ kind: "h", level: 1, text: "CE Current State" });
  b.push({ kind: "p", runs: [`This assessment is based on a review of ${envNames} on ${longDate}, using read-only access to the platform and avoiding customer data.`] });
  b.push(placeholder("Add the discussions held with the client (dates, people, sites) that this assessment also draws on."));

  for (const c of checks) {
    const head = (t: string) => (multi ? `${t} — ${c.label}` : t);
    const cs = c.currentState;

    b.push({ kind: "h", level: 2, text: head("Environment Review") });
    b.push({
      kind: "table",
      caption: `Environment${multi ? ` — ${c.label}` : ""}`,
      header: ["", ""],
      keyColumn: true,
      widths: [3000, 6300],
      rows: [
        [["Environment"], [c.label]],
        [["Address"], [c.url.replace("https://", "")]],
        [["Version"], [cs?.version ?? "—"]],
        [["Type"], [c.managed ? "Managed (test or production)" : "Development"]],
        [["Reviewed"], [`${longDate}, covering the last ${c.days} days of activity`]],
        [["Deployment and approvals"], [toFill("Describe the environment estate (Development, Test, UAT, Live…), the deployment pipelines in use and the approval steps")]]
      ]
    });
    const roles = cs?.roleDetails ?? (cs?.roles ?? []).map((name) => ({ name, privileges: undefined, users: undefined, teams: undefined }));
    b.push({ kind: "h", level: 3, text: "Security roles" });
    if (roles.length)
      b.push({
        kind: "table",
        caption: `Custom security roles${multi ? ` — ${c.label}` : ""}`,
        header: ["Role", "Privileges", "People", "Teams", "Purpose"],
        widths: [3000, 1200, 1000, 1000, 3100],
        rows: roles.map((r) => [[{ text: r.name, bold: true }], { runs: [r.privileges === undefined ? "—" : String(r.privileges)], center: true }, { runs: [r.users === undefined ? "—" : String(r.users)], center: true }, { runs: [r.teams === undefined ? "—" : String(r.teams)], center: true }, [toFill("What it's for")]])
      });
    else b.push({ kind: "p", runs: ["No custom security roles: everyone uses Microsoft's standard roles."] });
    const env = pick(c, SECTIONS.environment!, true);
    if (env.length) {
      b.push({ kind: "h", level: 3, text: "Security, access and governance" });
      b.push(findingsTable(env, `Security, access and governance findings${multi ? ` — ${c.label}` : ""}`));
    }

    b.push({ kind: "h", level: 2, text: head("Solutions") });
    const sols = cs?.solutions ?? [];
    if (sols.length)
      b.push({
        kind: "table",
        caption: `Installed solutions (excluding Microsoft's)${multi ? ` — ${c.label}` : ""}`,
        header: ["Solution", "Publisher", "Version", "Type", "Last changed", "Purpose"],
        widths: [2100, 1600, 950, 1400, 1250, 2000],
        rows: [...sols]
          .sort((x, y) => x.publisher.localeCompare(y.publisher) || x.name.localeCompare(y.name))
          .map((x) => [[{ text: x.name, bold: true }], [x.publisher], [x.version], [x.managed ? "Managed" : "Unmanaged"], [x.daysSinceUpdate === undefined ? "—" : `${x.daysSinceUpdate} days ago`], [toFill("What it's used for")]])
      });
    else b.push({ kind: "p", runs: ["No solutions other than Microsoft's were found."] });
    const customApps = (cs?.apps ?? []).filter((a) => !a.microsoft);
    if (customApps.length) b.push({ kind: "table", caption: `Custom model-driven apps${multi ? ` — ${c.label}` : ""}`, header: ["App", "Used by"], widths: [4300, 5000], rows: customApps.map((a) => [[a.name], [toFill("Which teams use it")]]) });
    const solFindings = pick(c, SECTIONS.solutions!, false);
    if (solFindings.length) b.push(findingsTable(solFindings, `Solution and configuration findings${multi ? ` — ${c.label}` : ""}`));

    b.push({ kind: "h", level: 2, text: head("Health Check rule set output") });
    b.push({ kind: "h", level: 3, text: "Microsoft rule sets (Solution Health Hub)" });
    const ms = c.findings.find((f) => f.id === "ms-rulesets");
    if (ms && !ms.error && ms.evidence.length)
      b.push({
        kind: "table",
        caption: `Microsoft rule set results${multi ? ` — ${c.label}` : ""}`,
        header: ["Rule set", "Rule", "Result", "Agreed action"],
        widths: [2000, 2800, 2500, 2000],
        rows: ms.evidence.map((e) => [[e.group ?? "Rule set"], [{ text: e.label, bold: true }], [e.detail ?? ""], [toFill("Check and agree action")]])
      });
    else b.push({ kind: "p", runs: [ms?.error ? `The rule sets couldn't be read: ${ms.error}` : ms?.summary ?? "Not available."] });
    b.push({ kind: "h", level: 3, text: "FormusPro rule set" });
    const ours = [...pick(c, SECTIONS.rules!, false), ...c.findings.filter((f) => f.area === "code" && (f.rag === "red" || f.rag === "amber") && !f.error)];
    if (ours.length) b.push(findingsTable(ours, `Processes, plug-ins and scripts${multi ? ` — ${c.label}` : ""}`));
    else b.push({ kind: "p", runs: ["No issues found with processes, plug-ins or scripts."] });

    b.push({ kind: "h", level: 2, text: head("Data") });
    const data = pick(c, SECTIONS.data!, false);
    if (data.length) b.push(findingsTable(data, `Data and storage${multi ? ` — ${c.label}` : ""}`));
    else b.push({ kind: "p", runs: ["No data issues found."] });
  }

  // ---- assumptions
  b.push({ kind: "h", level: 1, text: "Assumptions" });
  b.push({ kind: "bullet", runs: ["The review used read-only access to the platform; nothing was changed and customer records were not read."] });
  for (const c of checks) {
    const left = excludedSummary(c.excluded);
    if (left) b.push({ kind: "bullet", runs: [`Microsoft's own components can't be changed by ${client}, so they were left out of the findings${multi ? ` for ${c.label}` : ""} (${left}).`] });
  }
  for (const c of checks) if (c.checksRun) b.push({ kind: "bullet", runs: [`Only ${c.checksRun} of the ${c.checksTotal} health checks were run${multi ? ` for ${c.label}` : ""}; areas without findings weren't necessarily reviewed.`] });
  b.push({ kind: "bullet", runs: ["Findings reflect the permissions of the account used and the activity in the period reviewed; test environments may not show production behaviour."] });
  b.push(placeholder(`Add engagement assumptions, for example how FormusPro will work alongside ${client}'s team and any current partner.`));

  // ---- suggestions
  b.push({ kind: "h", level: 1, text: "Suggestions" });
  b.push({ kind: "h", level: 2, text: "Technical suggestions" });
  const top = topRecommendations(checks, 12);
  if (top.length)
    b.push({
      kind: "table",
      caption: "Recommended next steps, most important first",
      header: ["#", "Area", "Suggestion", "Effort", "Rating"],
      widths: [450, 2000, 4850, 1000, 1000],
      rows: top.map((t, i) => [{ runs: [String(i + 1)], center: true }, [{ text: t.finding.title, bold: true }, multi ? { text: `\n${t.env}`, color: "5B7086" } : ""], [t.finding.recommendation ?? ""], [t.finding.effort ? `${EFFORT[t.finding.effort]}${t.finding.quickWin ? " (quick win)" : ""}` : "—"], ragCell(t.finding.rag)])
    });
  else b.push({ kind: "p", runs: ["No red or amber findings."] });
  b.push({ kind: "h", level: 2, text: "Commercial suggestions" });
  b.push({
    kind: "table",
    caption: "Commercial suggestions",
    header: ["Suggestion", "Description", "Rating"],
    widths: [2600, 5400, 1300],
    rows: ["Support", "Continuous improvement", "Training", "Future projects"].map((t) => [[{ text: t, bold: true }], [toFill(`Describe the ${t.toLowerCase()} suggestion`)], [toFill("RAG")]])
  });

  b.push({ kind: "h", level: 2, text: "Not covered here: Azure" });
  b.push({ kind: "p", runs: [AZURE_HOW] });
  b.push({ kind: "table", caption: "Azure checks (run separately)", header: ["Area", "What can be checked"], widths: [2600, 6700], rows: AZURE_PLANNED.map((x) => [[{ text: x.name, bold: true }], [x.what]]) });

  // ---- appendix
  b.push({ kind: "h", level: 1, text: "Appendix A: all findings" });
  b.push({ kind: "p", runs: ["Every check that was run, with its rating."] });
  for (const c of checks) {
    b.push({
      kind: "table",
      caption: `All findings${multi ? ` — ${c.label}` : ""}`,
      header: ["Area", "Finding", "What was found", "Rating"],
      widths: [1800, 2200, 4300, 1000],
      rows: AREAS.flatMap((a) =>
        c.findings
          .filter((f) => f.area === a.id)
          .map((f) => [[a.name], [{ text: f.title, bold: true }], [f.error ? `Couldn't run: ${f.error}` : f.summary], f.error ? ragCell("info", "n/a") : ragCell(f.rag)])
      )
    });
  }
  // ---- every item behind the findings that were cut short in the sections above
  const long = checks.flatMap((c) => c.findings.filter((f) => f.evidence.length > 5).map((f) => ({ c, f })));
  if (long.length) {
    b.push({ kind: "pagebreak" }, { kind: "h", level: 1, text: "Appendix B: full evidence" });
    b.push({ kind: "p", runs: ["Every item found for the findings above that list more than five."] });
    for (const { c, f } of long) {
      b.push({ kind: "h", level: 2, text: `${f.title}${multi ? ` (${c.label})` : ""}` });
      const rows = f.evidence.slice(0, APPENDIX_MAX);
      const grouped = rows.some((e) => e.group);
      b.push({
        kind: "table",
        header: grouped ? ["Item", "Detail", "Group"] : ["Item", "Detail"],
        widths: grouped ? [3600, 4100, 1600] : [4300, 5000],
        rows: rows.map((e) => (grouped ? [[e.label], [e.detail ?? ""], [e.group ?? ""]] : [[e.label], [e.detail ?? ""]]))
      });
      if (f.evidence.length > APPENDIX_MAX) b.push({ kind: "p", runs: [{ text: `The first ${APPENDIX_MAX.toLocaleString("en-GB")} of ${f.evidence.length.toLocaleString("en-GB")} are shown; the rest are in the health check's CSV export.`, italic: true }] });
    }
  }
  return buildDocx(b, { title: `Dynamics 365 CE Health Check — ${client}`, author: by, footer: `${client} · Dynamics 365 CE Health Check · ${ukDate}` });
}
