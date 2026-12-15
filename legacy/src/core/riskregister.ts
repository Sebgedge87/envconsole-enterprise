import { AREAS, type EnvHealthCheck, type Finding } from "./health.js";
import { buildXlsx, col, type XCell, type XSheet } from "./xlsx.js";

/**
 * The health check as a risk workbook: findings and tech debt → technical risks (each a FAIR loss
 * scenario, in money) → client risks (in business language, the sum of the technical risks under them),
 * plus a RAID log. Everything is a live formula over the Inputs sheet, so the client's own figures
 * (staff cost, downtime cost, records held…) change every number up the chain.
 *
 * FAIR (Factor Analysis of Information Risk), simplified: Loss Event Frequency = Threat Event Frequency
 * × Vulnerability; Loss Magnitude = Primary loss + chance of secondary loss × Secondary loss; Annualised
 * Loss Exposure = LEF × LM. Each estimate is a range (minimum, most likely, maximum); the most likely
 * figure uses the PERT mean, (min + 4 × most likely + max) / 6. The ranges are starting points from the
 * findings, to be calibrated with the client.
 */

export interface RiskBookOptions {
  client?: string;
  preparedBy?: string;
  /** Currency symbol for the money cells. */
  currency?: string;
  /** The client's own figures, in place of the starting values (see riskModel). */
  inputs?: Partial<Record<string, number>>;
}

type ClientRiskId = "CR-01" | "CR-02" | "CR-03" | "CR-04" | "CR-05";

const CLIENT_RISKS: Record<ClientRiskId, { title: string; category: string; means: string }> = {
  "CR-01": { title: "Personal or sensitive data is exposed, or changed without trace", category: "Regulatory and reputational", means: "A data breach or unauthorised change: notification to the regulator and the people affected, possible fines, loss of trust, and time spent investigating." },
  "CR-02": { title: "Services are disrupted for the people who rely on the system", category: "Operational", means: "Staff can't work, or work slowly; processes stop or run late, and the people the organisation serves are affected." },
  "CR-03": { title: "The system can't be changed or supported safely", category: "Change and support", means: "Releases break things, and Microsoft's retirements force unplanned rework; changes become slow, risky and expensive." },
  "CR-04": { title: "Unplanned running costs", category: "Financial", means: "Extra Dataverse capacity and avoidable effort add cost that wasn't budgeted." },
  "CR-05": { title: "Decisions and reporting rely on poor data", category: "Data quality", means: "Records that can't be found or trusted lead to wasted effort and wrong decisions." }
};

/** A FAIR scenario: what can happen, who to, how often, and what it costs. Money is a formula over the Inputs sheet. */
interface Scenario {
  key: string;
  title: string;
  threat: string;
  asset: string;
  effect: string;
  client: ClientRiskId;
  /** Finding IDs that feed it (js-… are the JavaScript checks). */
  findings: string[];
  /** Threat events a year: min, most likely, max. */
  tef: [number, number, number];
  /** Chance a threat event becomes a loss: min, most likely, max (0-1). */
  vuln: [number, number, number];
  /** Primary loss per event (formulas). */
  pl: [string, string, string];
  /** Chance of secondary loss (fines, notification, complaints) after a loss event. */
  sp: number;
  /** Secondary loss per event (formulas). */
  sl: [string, string, string];
  /** Impact if it happens, 1-5, for scoring without FAIR (Impact × Likelihood). */
  impact: number;
}

const SCENARIOS: Scenario[] = [
  {
    key: "priv", impact: 5, title: "Privileged access is misused, or a privileged account is compromised", threat: "External attacker (phishing, password reuse) or a careless or malicious insider", asset: "All data and configuration in the environment", effect: "Confidentiality, integrity", client: "CR-01",
    findings: ["admins", "app-admins", "team-admins", "admin-like-roles", "risky-privileges", "user-roles"],
    tef: [0.2, 1, 4], vuln: [0.05, 0.15, 0.4],
    pl: ["IncidentCost*0.25", "IncidentCost", "IncidentCost*3"], sp: 0.4,
    sl: ["RecordCost*RecordsHeld*0.01", "RecordCost*RecordsHeld*0.05+FineEstimate*0.25", "RecordCost*RecordsHeld*0.25+FineEstimate"]
  },
  {
    key: "secret", impact: 5, title: "Credentials written into form scripts are found and misused", threat: "Anyone who can open a form (staff, guests, an attacker with any account)", asset: "The systems those credentials unlock, and their data", effect: "Confidentiality, integrity", client: "CR-01",
    findings: ["js-secrets"],
    tef: [0.1, 0.5, 2], vuln: [0.2, 0.5, 0.9],
    pl: ["IncidentCost*0.1", "IncidentCost*0.5", "IncidentCost*2"], sp: 0.3,
    sl: ["RecordCost*RecordsHeld*0.005", "RecordCost*RecordsHeld*0.02+FineEstimate*0.1", "RecordCost*RecordsHeld*0.1+FineEstimate*0.5"]
  },
  {
    key: "share", impact: 4, title: "Over-shared records are seen by people who shouldn't see them", threat: "Staff with access through sharing they don't need", asset: "Shared records (often personal data)", effect: "Confidentiality", client: "CR-01",
    findings: ["sharing"],
    tef: [1, 4, 12], vuln: [0.02, 0.05, 0.15],
    pl: ["StaffHourCost*8", "StaffHourCost*40", "IncidentCost*0.5"], sp: 0.2,
    sl: ["RecordCost*50", "RecordCost*500", "RecordCost*5000+FineEstimate*0.25"]
  },
  {
    key: "audit", impact: 3, title: "Harmful changes can't be traced or proved", threat: "Mistakes or deliberate changes by people with access", asset: "Evidence of who changed what (needed for investigations and compliance)", effect: "Integrity", client: "CR-01",
    findings: ["auditing"],
    tef: [1, 3, 8], vuln: [0.3, 0.6, 0.9],
    pl: ["StaffHourCost*8", "StaffHourCost*40", "StaffHourCost*160"], sp: 0.15,
    sl: ["FineEstimate*0.05", "FineEstimate*0.2", "FineEstimate*0.5"]
  },
  {
    key: "auto", impact: 4, title: "Business processes stop when automation fails", threat: "Expired connections, leavers who own flows, data errors and platform changes", asset: "Automated processes (system jobs, cloud flows, plug-ins)", effect: "Availability", client: "CR-02",
    findings: ["jobs-failed", "jobs-stuck", "flow-failures", "plugin-errors", "connection-refs", "flow-owners", "env-vars"],
    tef: [2, 6, 24], vuln: [0.3, 0.5, 0.8],
    pl: ["DowntimeHourCost*1+StaffHourCost*4", "DowntimeHourCost*4+StaffHourCost*16", "DowntimeHourCost*16+StaffHourCost*60"], sp: 0.1,
    sl: ["StaffHourCost*8", "StaffHourCost*40", "FineEstimate*0.1"]
  },
  {
    key: "perf", impact: 3, title: "A slow system costs staff time every day", threat: "Inefficient plug-ins, workflows, flows and scripts", asset: "Staff productivity", effect: "Availability (performance)", client: "CR-02",
    findings: ["plugin-slow", "steps-no-filter", "steps-retrieve", "realtime-workflows", "flow-slow", "flow-volume", "js-sync-xhr", "js-unminified", "js-form-save", "org-settings", "view-queries", "cascade-large"],
    tef: [1, 1, 1], vuln: [1, 1, 1],
    pl: ["EnabledUsers*WorkingDays*SlowMinutes/60*StaffHourCost*0.5", "EnabledUsers*WorkingDays*SlowMinutes/60*StaffHourCost", "EnabledUsers*WorkingDays*SlowMinutes/60*StaffHourCost*2"], sp: 0,
    sl: ["0", "0", "0"]
  },
  {
    key: "retire", impact: 3, title: "Microsoft retires a feature this environment still uses", threat: "Microsoft platform changes and retirements", asset: "Forms, processes and integrations built on retired features", effect: "Availability", client: "CR-03",
    findings: ["deprecated-products", "dialogs", "classic-workflows", "js-odata2011", "js-xrm-page", "js-parent-xrm", "js-server-url", "js-dom", "js-jquery-old", "responsible-contact", "ms-rulesets"],
    tef: [0.5, 1, 2], vuln: [0.3, 0.6, 0.9],
    pl: ["DowntimeHourCost*2+DayRate*2", "DowntimeHourCost*8+DayRate*10", "DowntimeHourCost*24+DayRate*30"], sp: 0.1,
    sl: ["StaffHourCost*8", "StaffHourCost*40", "StaffHourCost*160"]
  },
  {
    key: "release", impact: 4, title: "A release breaks or overwrites production", threat: "Changes made outside a controlled release process", asset: "Production configuration and processes", effect: "Integrity, availability", client: "CR-03",
    findings: ["unmanaged-solutions", "default-publisher", "js-hardcoded-url", "js-guids", "solutions-stale", "import-failures"],
    tef: [1, 3, 8], vuln: [0.1, 0.25, 0.5],
    pl: ["DowntimeHourCost*1+DayRate*1", "DowntimeHourCost*4+DayRate*3", "DowntimeHourCost*16+DayRate*10"], sp: 0.05,
    sl: ["StaffHourCost*8", "StaffHourCost*40", "FineEstimate*0.1"]
  },
  {
    key: "capacity", impact: 2, title: "System history fills the database, adding capacity cost", threat: "Logs and job history that are never cleaned up", asset: "Dataverse database capacity", effect: "Financial", client: "CR-04",
    findings: ["jobs-backlog", "trace-all", "large-tables"],
    tef: [1, 1, 1], vuln: [0.5, 0.8, 1],
    pl: ["ExcessStorageGB*StorageGBMonthCost*12*0.5", "ExcessStorageGB*StorageGBMonthCost*12", "ExcessStorageGB*StorageGBMonthCost*12*1.5"], sp: 0,
    sl: ["0", "0", "0"]
  },
  {
    key: "dataq", impact: 2, title: "Records that can't be found or trusted waste effort", threat: "Missing names, unused tables and unpublished content", asset: "Data used for daily work and reporting", effect: "Integrity", client: "CR-05",
    findings: ["no-name-records", "knowledge", "empty-tables", "key-indexes"],
    tef: [2, 6, 12], vuln: [0.1, 0.2, 0.4],
    pl: ["StaffHourCost*4", "StaffHourCost*16", "StaffHourCost*80"], sp: 0,
    sl: ["0", "0", "0"]
  }
];

const TYPE_OF_AREA: Record<string, string> = { security: "Security gap", processes: "Operational issue", design: "Tech debt", integration: "Security gap", alm: "Tech debt", code: "Tech debt", data: "Data and storage", powerpages: "Security gap", rulesets: "Platform (Microsoft rule set)" };
/** Findings that are failing now, so they're Issues in the RAID log as well as risks. */
const ISSUES = new Set(["jobs-failed", "jobs-stuck", "flow-failures", "plugin-errors", "connection-refs"]);

const areaName = (id: string) => AREAS.find((a) => a.id === id)?.name ?? id;
const ragStyle = (r: string) => (r === "red" ? "red" : r === "amber" ? "amber" : r === "green" ? "green" : "info") as "red" | "amber" | "green" | "info";
const RAG_WORD: Record<string, string> = { red: "Red", amber: "Amber", green: "Green", info: "Info" };
const H = (t: string): XCell => ({ v: t, s: "head" });

/** Rough size of history rows, to start the excess storage estimate (bytes per row). */
const ROW_BYTES: Record<string, number> = { asyncoperation: 5000, workflowlog: 2000, plugintracelog: 5000 };


export interface InputDef {
  name: string;
  label: string;
  value: number;
  kind: "money" | "number" | "percent";
  note: string;
}

/** A money estimate written over the inputs (e.g. "IncidentCost*0.25"), worked out. 0 if it isn't plain arithmetic. */
export function evalEstimate(expr: string, inputs: Record<string, number>): number {
  try {
    const v = arithmetic(expr.replace(/[A-Za-z][A-Za-z0-9]*/g, (n) => String(inputs[n] ?? 0)));
    return Number.isFinite(v) ? v : 0;
  } catch {
    return 0;
  }
}

/**
 * Works out numbers with + - * / and brackets (no code is run). Pure.
 * @throws Error if there's anything else in it.
 */
function arithmetic(text: string): number {
  const tokens = text.match(/\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|[-+*/()]|\S/g) ?? [];
  let i = 0;
  const peek = () => tokens[i];
  const take = () => tokens[i++];
  const sum = (): number => {
    let v = product();
    while (peek() === "+" || peek() === "-") v = take() === "+" ? v + product() : v - product();
    return v;
  };
  const product = (): number => {
    let v = unary();
    while (peek() === "*" || peek() === "/") v = take() === "*" ? v * unary() : v / unary();
    return v;
  };
  const unary = (): number => {
    if (peek() === "-" || peek() === "+") {
      const sign = take() === "-" ? -1 : 1;
      return sign * unary();
    }
    if (peek() === "(") {
      take();
      const v = sum();
      if (take() !== ")") throw new Error("Missing )");
      return v;
    }
    const t = take();
    if (t === undefined || !/^\d/.test(t)) throw new Error("Not a number");
    return Number(t);
  };
  const v = sum();
  if (i !== tokens.length) throw new Error("Not arithmetic");
  return v;
}

const pert = (a: number, b: number, c: number) => (a + 4 * b + c) / 6;

export interface ModelFinding { id: string; env: string; f: Finding; tr?: string; days: number; fixCost: number; share: number }
export interface ModelTech {
  id: string; env: string; s: Scenario; rows: ModelFinding[]; red: boolean;
  tef: [number, number, number]; vuln: [number, number, number]; pl: [number, number, number]; sp: number; sl: [number, number, number];
  lef: number; lossPerEvent: number; ale: number; low: number; high: number; rating: "Red" | "Amber" | "Green";
  /** Scored without FAIR: Impact (the scenario's) × Likelihood (from its findings), 1-25, and its rating. */
  il: { impact: number; likelihood: number; score: number; rating: "Red" | "Amber" | "Green" };
}
export interface ModelClient { id: ClientRiskId; title: string; category: string; means: string; techs: string[]; ale: number; low: number; high: number; rating: "Red" | "Amber" | "Green"; actions: string[];
  /** Without FAIR: the highest Impact × Likelihood score of its technical risks, and that rating. */
  il: { score: number; rating: "Red" | "Amber" | "Green" } }
export interface RaidItem { type: "Risk" | "Issue" | "Assumption" | "Dependency"; id: string; title: string; desc: string; impact?: string; likelihood?: string; rating?: string; linked: string; action: string; clientIndex?: number }
export interface RiskModel {
  raid: RaidItem[];
  inputs: InputDef[];
  values: Record<string, number>;
  findings: ModelFinding[];
  techs: ModelTech[];
  clients: ModelClient[];
  totals: { ale: number; low: number; high: number; fixCost: number; fixDays: number };
}

/**
 * Findings → technical risks (FAIR) → client risks, worked out with the given inputs (or the starting
 * values from the health check). The page shows this; the workbook writes the same as formulas.
 */
/**
 * Scoring without FAIR (the usual 5 × 5 matrix): Likelihood is 4 when a red finding feeds the risk, 3 when
 * only amber ones do, one more when three or more findings feed it (up to 5). The score is Impact × Likelihood;
 * 15 or more is Red, 7 or more Amber, otherwise Green (the register's Low / Medium / High bands).
 */
export function ilScore(impact: number, findings: { rag: string }[]): ModelTech["il"] {
  const likelihood = Math.min(5, (findings.some((f) => f.rag === "red") ? 4 : 3) + (findings.length >= 3 ? 1 : 0));
  const score = impact * likelihood;
  return { impact, likelihood, score, rating: score >= 15 ? "Red" : score >= 7 ? "Amber" : "Green" };
}

/** From health check findings to technical risks to client risks, with a RAID log: scored Impact × Likelihood, and worked out in money with FAIR unless `fair` is false. The inputs are the client's own figures (or the starting values). The Risk & tech debt register page. */
export function riskModel(checks: EnvHealthCheck[], given: Partial<Record<string, number>> = {}, opts: { fair?: boolean } = {}): RiskModel {
  const fair = opts.fair !== false;
  const num = (s: string | undefined) => Number(String(s ?? "").replace(/[^0-9.]/g, "")) || 0;
  // ---- starting values for the inputs, from what the health check found
  const users = Math.max(0, ...checks.map((c) => num(String(c.inventory?.find((i) => i.label === "Enabled users")?.value ?? "")))) || 100;
  const excessGB = Math.max(
    1,
    Math.round(
      checks.reduce((t, c) => t + (c.findings.find((f) => f.id === "jobs-backlog")?.evidence ?? []).reduce((s, e) => s + num(e.detail) * (ROW_BYTES[e.label] ?? 3000), 0), 0) / 1e9
    )
  );

  // ---- Inputs
  const defs: [string, string, number, "inputMoney" | "inputNum" | "inputPct", string][] = [
    ["StaffHourCost", "Cost of an hour of staff time (salary and overheads)", 45, "inputMoney", "Use the client's own loaded rate."],
    ["DayRate", "Day rate for fixing work (consultant or developer)", 900, "inputMoney", "Used for the cost of fixing tech debt and for rework."],
    ["DowntimeHourCost", "Cost of an hour when the system or a key process is down", 2000, "inputMoney", "Staff unable to work, plus the effect on the people served. Agree with the client."],
    ["IncidentCost", "Cost of handling a security incident (investigation, legal, communications)", 50000, "inputMoney", "Most likely cost of one incident, before fines and notification."],
    ["RecordCost", "Cost per personal data record exposed", 170, "inputMoney", "Industry benchmarks put it at roughly 150 to 200 per record; set your own."],
    ["RecordsHeld", "Personal data records held in the environment", 50000, "inputNum", "Contacts, cases and so on. Count from the largest tables."],
    ["FineEstimate", "Likely regulatory fine for a serious data breach", 100000, "inputMoney", "For the client's regulator and size; used as the top of the range."],
    ["EnabledUsers", "Enabled users", users, "inputNum", "From the health check."],
    ["WorkingDays", "Working days a year", 225, "inputNum", ""],
    ["SlowMinutes", "Minutes a day each user loses to slowness", 3, "inputNum", "Ask users, or time common tasks."],
    ["StorageGBMonthCost", "Cost of 1 GB of extra Dataverse database capacity a month", 40, "inputMoney", "Microsoft's list price for additional database capacity; check the client's agreement."],
    ["ExcessStorageGB", "Database capacity used by history that could be cleaned up (GB)", excessGB, "inputNum", "Estimated from the system job, workflow log and plug-in trace counts."],
    ["EffortS", "Days for a small fix", 1, "inputNum", ""],
    ["EffortM", "Days for a medium fix", 5, "inputNum", ""],
    ["EffortL", "Days for a large fix", 15, "inputNum", ""],
    ["RedThreshold", "Annual loss exposure rated Red at or above", 100000, "inputMoney", "Set to the client's risk appetite."],
    ["AmberThreshold", "Annual loss exposure rated Amber at or above", 20000, "inputMoney", ""]
  ];
  const inputs: InputDef[] = defs.map(([name, label, v, k, note]) => {
    const g = given[name];
    return { name, label, value: typeof g === "number" && Number.isFinite(g) && g >= 0 ? g : v, kind: k === "inputMoney" ? "money" : k === "inputPct" ? "percent" : "number", note };
  });
  const values = Object.fromEntries(inputs.map((i) => [i.name, i.value]));
  // ---- Findings (red and amber), each linked to the technical risk it feeds
  type Row = ModelFinding;
  const findings: Row[] = [];
  let fi = 0;
  for (const c of checks)
    for (const f of c.findings)
      if (!f.error && (f.rag === "red" || f.rag === "amber")) {
        const days = f.effort === "S" ? values.EffortS! : f.effort === "M" ? values.EffortM! : f.effort === "L" ? values.EffortL! : 0;
        findings.push({ id: `TD-${String(++fi).padStart(2, "0")}`, env: c.label, f, days, fixCost: days * values.DayRate!, share: 0 });
      }

  // ---- Technical risks: one per scenario (and environment) that a finding feeds
  type Tech = ModelTech;
  const techs: Tech[] = [];
  for (const c of checks)
    for (const s of SCENARIOS) {
      const rows = findings.filter((r) => r.env === c.label && s.findings.includes(r.f.id));
      if (!rows.length) continue;
      const red = rows.some((r) => r.f.rag === "red");
      const vf = red ? 1 : 0.6;
      const tef = s.tef;
      const vuln: [number, number, number] = [+(s.vuln[0] * vf).toFixed(3), +(s.vuln[1] * vf).toFixed(3), +Math.min(1, s.vuln[2] * vf).toFixed(3)];
      const pl = s.pl.map((e) => evalEstimate(e, values)) as [number, number, number];
      const sl = s.sl.map((e) => evalEstimate(e, values)) as [number, number, number];
      const lef = pert(...tef) * pert(...vuln);
      const lossPerEvent = pert(...pl) + s.sp * pert(...sl);
      const ale = lef * lossPerEvent;
      const t: Tech = {
        id: `TR-${String(techs.length + 1).padStart(2, "0")}`, env: c.label, s, rows, red, tef, vuln, pl, sp: s.sp, sl, lef, lossPerEvent, ale,
        low: tef[0] * vuln[0] * (pl[0] + s.sp * sl[0]), high: tef[2] * vuln[2] * (pl[2] + s.sp * sl[2]), rating: rateOf(ale, values),
        il: ilScore(s.impact, rows.map((r) => r.f))
      };
      rows.forEach((r) => (r.tr = t.id));
      techs.push(t);
    }

  for (const t of techs) for (const r of t.rows) r.share = t.ale / t.rows.length;
  const clients: ModelClient[] = (Object.keys(CLIENT_RISKS) as ClientRiskId[])
    .filter((id) => techs.some((t) => t.s.client === id))
    .map((id) => {
      const ts = techs.filter((t) => t.s.client === id);
      const ale = ts.reduce((a, t) => a + t.ale, 0);
      return {
        id, ...CLIENT_RISKS[id], techs: ts.map((t) => t.id), ale, low: ts.reduce((a, t) => a + t.low, 0), high: ts.reduce((a, t) => a + t.high, 0), rating: rateOf(ale, values),
        il: ts.map((t) => t.il).sort((a, b) => b.score - a.score).map((x) => ({ score: x.score, rating: x.rating }))[0]!,
        actions: [...new Set(ts.flatMap((t) => t.rows.map((x) => x.f.recommendation ?? "").filter(Boolean)))].slice(0, 3)
      };
    });
  // ---- RAID log: the client risks are its Risks; things failing now are Issues
  
  const raid: RaidItem[] = [];
  clients.forEach((c, i) => { const rating = fair ? c.rating : c.il.rating; raid.push({ type: "Risk", id: `R-${String(i + 1).padStart(2, "0")}`, title: c.title, desc: c.means, impact: rating === "Red" ? "High" : rating === "Amber" ? "Medium" : "Low", likelihood: "", rating, linked: c.id, action: c.actions.join(" ") || "See Client risks.", clientIndex: i }); });
  let ii = 0;
  for (const r of findings.filter((x) => ISSUES.has(x.f.id)))
    raid.push({ type: "Issue", id: `I-${String(++ii).padStart(2, "0")}`, title: `${r.f.title}${checks.length > 1 ? ` (${r.env})` : ""}`, desc: r.f.summary, impact: r.f.rag === "red" ? "High" : "Medium", likelihood: "High", rating: r.f.rag === "red" ? "Red" : "Amber", linked: r.id, action: r.f.recommendation ?? "" });
  const assumptions = [
    "The review used read-only access; nothing was changed and customer records weren't read.",
    `Findings reflect the permissions of the account used and the activity in the period reviewed (${checks.map((c) => `${c.label}: ${c.days} days`).join("; ")}).`,
    "Microsoft's own components were left out of the findings, as the client can't change them.",
    "The money figures are estimates from industry ranges and the Inputs sheet, to be calibrated with the client before decisions are made on them.",
    "Threat frequencies assume the controls seen in the environment; controls outside it (for example conditional access, backups) may lower them."
  ];
  assumptions.forEach((a, i) => raid.push({ type: "Assumption", id: `A-${String(i + 1).padStart(2, "0")}`, title: a.split(";")[0]!.split(",")[0]!, desc: a, linked: "", action: "Confirm with the client." }));
  let di = 0;
  const dep = (title: string, desc: string, linked: string, action: string) => raid.push({ type: "Dependency", id: `D-${String(++di).padStart(2, "0")}`, title, desc, linked, action });
  if (techs.some((t) => t.s.key === "retire")) dep("Microsoft retirement dates", "Fixes must land before Microsoft removes the retired features this environment still uses.", techs.filter((t) => t.s.key === "retire").map((t) => t.id).join(", "), "Track Microsoft's retirement announcements; plan the work ahead of them.");
  const thirdParty = [...new Set(checks.flatMap((c) => (c.currentState?.solutions ?? []).map((s) => s.publisher)))].filter((p) => p && !/default publisher/i.test(p));
  if (thirdParty.length) dep("Third-party and partner solutions", `Solutions from ${thirdParty.slice(0, 8).join(", ")}${thirdParty.length > 8 ? "…" : ""} need their suppliers for fixes and upgrades.`, "", "Confirm support arrangements and upgrade paths with each supplier.");
  if (findings.some((r) => r.f.id === "team-admins")) dep("Entra ID groups", "Access through group teams depends on who is in the Entra groups, which is managed outside Dynamics 365.", findings.filter((r) => r.f.id === "team-admins").map((r) => r.id).join(", "), "Agree an owner for each group and review membership regularly.");
  if (findings.some((r) => ["flow-owners", "connection-refs"].includes(r.f.id))) dep("Connection and flow owners", "Automation depends on the accounts that own flows and connections; it stops when they leave or their password changes.", findings.filter((r) => ["flow-owners", "connection-refs"].includes(r.f.id)).map((r) => r.id).join(", "), "Move ownership to service accounts or application users.");
  dep("Client input on estimates", "The money figures depend on the client's own costs (staff time, downtime, records held, risk appetite).", "Inputs", "Review the Inputs sheet with the client.");

  return {
    inputs, values, findings, techs, clients, raid,
    totals: { ale: techs.reduce((a, t) => a + t.ale, 0), low: techs.reduce((a, t) => a + t.low, 0), high: techs.reduce((a, t) => a + t.high, 0), fixCost: findings.reduce((a, f) => a + f.fixCost, 0), fixDays: findings.reduce((a, f) => a + f.days, 0) }
  };
}

const rateOf = (ale: number, v: Record<string, number>): "Red" | "Amber" | "Green" => (ale >= v.RedThreshold! ? "Red" : ale >= v.AmberThreshold! ? "Amber" : "Green");

/** The risk model as an Excel workbook with live formulas: findings, technical risks, client risks, RAID log, the register's Tech Debt sheet, inputs and method. */
export function renderRiskBook(checks: EnvHealthCheck[], opts: RiskBookOptions = {}): Buffer {
  const client = opts.client || "the client";
  const by = opts.preparedBy || "FormusPro";
  const date = new Date(checks[0]?.ranAt ?? Date.now());
  const ukDate = date.toLocaleDateString("en-GB");
  const model = riskModel(checks, opts.inputs);
  const { findings, techs } = model;
  const inputRows: XCell[][] = [
    [{ v: "Inputs", s: "title" }],
    [{ v: "The figures every estimate is built from. Change the yellow cells to the client's own; every sheet updates.", s: "muted" }],
    [],
    [H("Input"), H("Value"), H("Notes")],
    ...model.inputs.map((i) => [{ v: i.label, s: "wrap" }, { v: i.value, s: i.kind === "money" ? "inputMoney" : i.kind === "percent" ? "inputPct" : "inputNum", name: i.name }, { v: i.note, s: "muted" }] as XCell[])
  ];

  // Row numbers (1-based, as Excel shows them): headers on row 4, data from row 5.
  const FIRST = 5;
  const trLast = FIRST + Math.max(techs.length, 1) - 1;
  const fLast = FIRST + Math.max(findings.length, 1) - 1;
  const TR = "'Technical risks'";
  const range = (c: number, last: number) => `${TR}!$${col(c)}$${FIRST}:$${col(c)}$${last}`;

  // ---- Findings & tech debt sheet
  const findingRows: XCell[][] = [
    [{ v: "Findings and tech debt", s: "title" }],
    [{ v: "Every red and amber finding, what it would cost to fix, and the technical risk it feeds. 'Share of annual loss' is the technical risk's loss exposure split across its findings; 'Return on fixing' is that share for each unit spent fixing it.", s: "muted" }],
    [],
    ["ID", "Environment", "Area", "Type", "Finding", "Rating", "What was found", "Recommendation", "Effort", "Days", "Cost to fix", "Technical risk", "Share of annual loss", "Return on fixing", "Owner", "Target date", "Status"].map(H),
    ...findings.map((r, i) => {
      const row = FIRST + i;
      return [
        r.id, r.env, areaName(r.f.area), TYPE_OF_AREA[r.f.area] ?? "Other", { v: r.f.title, s: "bold" }, { v: RAG_WORD[r.f.rag], s: ragStyle(r.f.rag) },
        { v: r.f.summary, s: "wrap" }, { v: r.f.recommendation ?? "", s: "wrap" }, r.f.effort ?? "",
        { f: `IF(I${row}="S",EffortS,IF(I${row}="M",EffortM,IF(I${row}="L",EffortL,0)))`, s: "dec" },
        { f: `J${row}*DayRate`, s: "money" },
        r.tr ?? "",
        { f: `IF(L${row}="",0,IFERROR(SUMIF(${TR}!$A$${FIRST}:$A$${trLast},L${row},${TR}!$X$${FIRST}:$X$${trLast})/COUNTIF($L$${FIRST}:$L$${fLast},L${row}),0))`, s: "money" },
        { f: `IF(K${row}=0,"",M${row}/K${row})`, s: "dec" },
        { v: "", s: "input" }, { v: "", s: "input" }, { v: "Open", s: "input" }
      ] as XCell[];
    }),
    [],
    ["", "", "", "", { v: "Total", s: "bold" }, "", "", "", "", { f: `SUM(J${FIRST}:J${fLast})`, s: "dec" }, { f: `SUM(K${FIRST}:K${fLast})`, s: "moneyBold" }, "", { f: `SUM(M${FIRST}:M${fLast})`, s: "moneyBold" }]
  ];

  // ---- Technical risks (FAIR) sheet
  const trHead = ["ID", "Environment", "Technical risk", "Threat", "Asset", "Effect", "Findings", "Client risk",
    "Threat events/yr (min)", "Threat events/yr (likely)", "Threat events/yr (max)",
    "Vulnerability (min)", "Vulnerability (likely)", "Vulnerability (max)", "Loss events/yr (likely)",
    "Primary loss (min)", "Primary loss (likely)", "Primary loss (max)", "Chance of secondary loss",
    "Secondary loss (min)", "Secondary loss (likely)", "Secondary loss (max)", "Loss per event (likely)",
    "Annual loss exposure (likely)", "Annual loss exposure (low)", "Annual loss exposure (high)", "Rating"];
  const trRows: XCell[][] = [
    [{ v: "Technical risks (FAIR)", s: "title" }],
    [{ v: "Each technical risk is a FAIR loss scenario. Yellow cells are estimates to calibrate with the client: how often the threat happens a year, the chance it causes a loss, and what a loss costs (built from the Inputs sheet). Loss events a year = threat events × vulnerability; annual loss exposure = loss events × loss per event, using the PERT mean of each range.", s: "muted" }],
    [],
    trHead.map(H),
    ...techs.map((t, i) => {
      const r = FIRST + i;
      // Amber-only findings: a lower chance that a threat event becomes a loss.
      const vf = t.red ? 1 : 0.6;
      const pert = (a: string, b: string, c: string) => `((${a}${r}+4*${b}${r}+${c}${r})/6)`;
      return [
        t.id, t.env, { v: t.s.title, s: "bold" }, { v: t.s.threat, s: "wrap" }, { v: t.s.asset, s: "wrap" }, t.s.effect, { v: t.rows.map((x) => x.id).join(", "), s: "wrap" }, t.s.client,
        { v: t.s.tef[0], s: "inputNum" }, { v: t.s.tef[1], s: "inputNum" }, { v: t.s.tef[2], s: "inputNum" },
        { v: +(t.s.vuln[0] * vf).toFixed(3), s: "inputPct" }, { v: +(t.s.vuln[1] * vf).toFixed(3), s: "inputPct" }, { v: +Math.min(1, t.s.vuln[2] * vf).toFixed(3), s: "inputPct" },
        { f: `${pert("I", "J", "K")}*${pert("L", "M", "N")}`, s: "dec" },
        { f: t.s.pl[0], s: "inputMoney" }, { f: t.s.pl[1], s: "inputMoney" }, { f: t.s.pl[2], s: "inputMoney" },
        { v: t.s.sp, s: "inputPct" },
        { f: t.s.sl[0], s: "inputMoney" }, { f: t.s.sl[1], s: "inputMoney" }, { f: t.s.sl[2], s: "inputMoney" },
        { f: `${pert("P", "Q", "R")}+S${r}*${pert("T", "U", "V")}`, s: "money" },
        { f: `O${r}*W${r}`, s: "moneyBold" },
        { f: `I${r}*L${r}*(P${r}+S${r}*T${r})`, s: "money" },
        { f: `K${r}*N${r}*(R${r}+S${r}*V${r})`, s: "money" },
        { f: `IF(X${r}>=RedThreshold,"Red",IF(X${r}>=AmberThreshold,"Amber","Green"))`, s: "bold" }
      ] as XCell[];
    }),
    [],
    [...Array(22).fill(""), { v: "Total", s: "bold" }, { f: `SUM(X${FIRST}:X${trLast})`, s: "moneyBold", name: "TotalALE" }, { f: `SUM(Y${FIRST}:Y${trLast})`, s: "moneyBold", name: "TotalALELow" }, { f: `SUM(Z${FIRST}:Z${trLast})`, s: "moneyBold", name: "TotalALEHigh" }]
  ];

  // ---- Client risks sheet
  const crIds = model.clients.map((c) => c.id);
  const crLast = FIRST + Math.max(crIds.length, 1) - 1;
  const sumTr = (colIdx: number, r: number) => `SUMIF(${range(7, trLast)},A${r},${range(colIdx, trLast)})`;
  const crRows: XCell[][] = [
    [{ v: "Client risks", s: "title" }],
    [{ v: `The risks to ${client}, in business terms. Each one's annual loss exposure is the sum of the technical risks under it (Technical risks sheet), so it updates with every estimate.`, s: "muted" }],
    [],
    ["ID", "Client risk", "Category", "What it means for the client", "Technical risks", "Annual loss exposure (likely)", "Low", "High", "Rating", "Owner", "Treatment", "Actions", "Target date", "Status"].map(H),
    ...crIds.map((id, i) => {
      const r = FIRST + i;
      const cr = CLIENT_RISKS[id];
      return [
        id, { v: cr.title, s: "bold" }, cr.category, { v: cr.means, s: "wrap" }, { v: techs.filter((t) => t.s.client === id).map((t) => t.id).join(", "), s: "wrap" },
        { f: sumTr(23, r), s: "moneyBold" }, { f: sumTr(24, r), s: "money" }, { f: sumTr(25, r), s: "money" },
        { f: `IF(F${r}>=RedThreshold,"Red",IF(F${r}>=AmberThreshold,"Amber","Green"))`, s: "bold" },
        { v: "", s: "input" }, { v: "Reduce", s: "input" },
        { v: techs.filter((t) => t.s.client === id).flatMap((t) => t.rows.map((x) => x.f.recommendation).filter(Boolean)).slice(0, 3).join(" ") || "", s: "wrap" },
        { v: "", s: "input" }, { v: "Open", s: "input" }
      ] as XCell[];
    }),
    [],
    ["", "", "", "", { v: "Total", s: "bold" }, { f: `SUM(F${FIRST}:F${crLast})`, s: "moneyBold" }, { f: `SUM(G${FIRST}:G${crLast})`, s: "money" }, { f: `SUM(H${FIRST}:H${crLast})`, s: "money" }]
  ];

  // ---- RAID log
  const raid = model.raid.map((x) => ({ ...x, f: x.clientIndex === undefined ? undefined : `'Client risks'!I${FIRST + x.clientIndex}` }));
  const raidLast = FIRST + Math.max(raid.length, 1) - 1;
  const score = (c: string, r: number) => `IF(${c}${r}="High",3,IF(${c}${r}="Medium",2,IF(${c}${r}="Low",1,0)))`;
  const raidRows: XCell[][] = [
    [{ v: "RAID log", s: "title" }],
    [{ v: "Risks, assumptions, issues and dependencies. Risks are the client risks (their rating comes from the money figures); issues are things failing now.", s: "muted" }],
    [],
    ["Type", "ID", "Title", "Description", "Impact", "Likelihood", "Rating", "Linked to", "Owner", "Action", "Due", "Status", "Raised"].map(H),
    ...raid.map((x, i) => {
      const r = FIRST + i;
      return [
        x.type, x.id, { v: x.title, s: "bold" }, { v: x.desc, s: "wrap" },
        x.type === "Risk" || x.type === "Issue" ? { v: x.impact ?? "", s: "input" } : "",
        x.type === "Risk" || x.type === "Issue" ? { v: x.likelihood ?? "", s: "input" } : "",
        x.f ? { f: x.f, s: "bold" } : x.type === "Issue" ? { f: `IF(${score("E", r)}*${score("F", r)}>=6,"Red",IF(${score("E", r)}*${score("F", r)}>=3,"Amber","Green"))`, s: "bold" } : "",
        x.linked, { v: "", s: "input" }, { v: x.action, s: "wrap" }, { v: "", s: "input" }, { v: "Open", s: "input" }, { v: ukDate, s: "text" }
      ] as XCell[];
    })
  ];

  // ---- Summary and the flow between the sheets
  const summary: XCell[][] = [
    [{ v: "Risk and tech debt register", s: "title" }],
    [{ v: `${client} · ${checks.map((c) => c.label).join(", ")}`, s: "subtitle" }],
    [],
    [{ v: "Prepared by", s: "bold" }, by],
    [{ v: "Health check run", s: "bold" }, ukDate],
    [{ v: "Currency", s: "bold" }, opts.currency ?? "$"],
    [],
    [H("Measure"), H("Value")],
    [{ v: "Annual loss exposure, most likely", s: "bold" }, { f: "TotalALE", s: "moneyBold" }],
    [{ v: "Annual loss exposure, low to high", s: "wrap" }, { f: `TEXT(TotalALELow,"#,##0")&" to "&TEXT(TotalALEHigh,"#,##0")`, s: "text" }],
    [{ v: "Findings (red and amber)", s: "wrap" }, findings.length],
    [{ v: "Cost to fix them all", s: "wrap" }, { f: `'Findings & tech debt'!K${fLast + 2}`, s: "money" }],
    [{ v: "Technical risks", s: "wrap" }, techs.length],
    [{ v: "Client risks", s: "wrap" }, crIds.length],
    [],
    [H("Client risk"), H("Annual loss exposure"), H("Rating")],
    ...crIds.map((id, i) => [{ v: `${id} ${CLIENT_RISKS[id].title}`, s: "wrap" }, { f: `'Client risks'!F${FIRST + i}`, s: "money" }, { f: `'Client risks'!I${FIRST + i}`, s: "bold" }] as XCell[]),
    [],
    [{ v: "How the sheets connect", s: "subtitle" }],
    [{ v: "1. Findings & tech debt", s: "bold" }, { v: "Each red or amber finding from the health check, with its cost to fix, linked to a technical risk (column L).", s: "wrap" }],
    [{ v: "2. Technical risks (FAIR)", s: "bold" }, { v: "Each technical risk is a loss scenario worked out in money with FAIR, linked to a client risk (column H).", s: "wrap" }],
    [{ v: "3. Client risks", s: "bold" }, { v: "The risks to the client in business terms; each one adds up the technical risks under it.", s: "wrap" }],
    [{ v: "4. RAID log", s: "bold" }, { v: "The client risks become the Risks; issues failing now, assumptions and dependencies are listed with them.", s: "wrap" }],
    [{ v: "Inputs", s: "bold" }, { v: "The client's own figures. Change them and every sheet updates.", s: "wrap" }]
  ];

  const method: XCell[][] = [
    [{ v: "Method: FAIR", s: "title" }],
    [{ v: "Factor Analysis of Information Risk, as used in this workbook", s: "subtitle" }],
    [],
    ...[
      ["Threat event frequency (TEF)", "How many times a year the threat acts against the asset (an attacker tries, a connection expires, Microsoft retires a feature). A range: minimum, most likely, maximum."],
      ["Vulnerability", "The chance that a threat event turns into a loss, given the controls in place. Findings rated amber (not red) start with a lower chance."],
      ["Loss event frequency (LEF)", "TEF × Vulnerability: how many losses to expect a year."],
      ["Primary loss", "What each loss costs directly: staff time, downtime, incident response, rework."],
      ["Secondary loss", "What may follow from others' reactions: regulatory fines, notifying people, complaints. Weighted by the chance it happens."],
      ["Loss magnitude", "Primary loss + chance of secondary loss × secondary loss, per event."],
      ["Annual loss exposure (ALE)", "LEF × loss magnitude: the expected loss a year. 'Likely' uses the PERT mean of each range, (min + 4 × most likely + max) ÷ 6. 'Low' and 'High' combine the minimums and the maximums, so they're wide by design."],
      ["Calibrating", "The ranges are starting points from what the health check found and industry experience. Review them with the client (IT, security, finance and the service owners), especially the Inputs, before using the figures for decisions. A full FAIR analysis would run a Monte Carlo simulation over the same ranges."],
      ["Rating", "Annual loss exposure at or above the Red threshold is Red, at or above the Amber threshold is Amber (Inputs sheet), so the rating follows the client's risk appetite."]
    ].map(([k, v]) => [{ v: k, s: "bold" }, { v, s: "wrap" }] as XCell[])
  ];

  const sheets: XSheet[] = [
    { name: "Summary", rows: summary, widths: [46, 70, 14], tab: "0A4873" },
    { name: "Findings & tech debt", rows: findingRows, widths: [8, 16, 22, 16, 30, 9, 50, 50, 8, 7, 12, 11, 14, 11, 16, 13, 12], freezeRow: FIRST, filter: `A4:Q${fLast}`, lists: [{ range: `I${FIRST}:I${fLast + 50}`, values: ["S", "M", "L"] }, { range: `Q${FIRST}:Q${fLast + 50}`, values: ["Open", "In progress", "Done", "Accepted"] }] },
    { name: "Technical risks", rows: trRows, widths: [8, 16, 36, 30, 28, 18, 16, 10, 11, 11, 11, 11, 11, 11, 11, 13, 13, 13, 11, 13, 13, 13, 13, 15, 13, 13, 9], freezeRow: FIRST, filter: `A4:AA${trLast}`, tab: "BB1C73" },
    { name: "Client risks", rows: crRows, widths: [8, 40, 22, 50, 16, 16, 13, 13, 9, 16, 12, 50, 13, 12], freezeRow: FIRST, lists: [{ range: `K${FIRST}:K${crLast + 20}`, values: ["Reduce", "Accept", "Transfer", "Avoid"] }, { range: `N${FIRST}:N${crLast + 20}`, values: ["Open", "In progress", "Closed"] }], tab: "BB1C73" },
    { name: "RAID log", rows: raidRows, widths: [12, 8, 36, 56, 10, 11, 9, 14, 16, 46, 12, 12, 11], freezeRow: FIRST, filter: `A4:M${raidLast}`, lists: [{ range: `A${FIRST}:A${raidLast + 50}`, values: ["Risk", "Assumption", "Issue", "Dependency"] }, { range: `E${FIRST}:F${raidLast + 50}`, values: ["High", "Medium", "Low"] }, { range: `L${FIRST}:L${raidLast + 50}`, values: ["Open", "In progress", "Closed"] }] },
    { name: "Tech Debt", rows: techDebtRows(registerItems(checks, { preparedBy: opts.preparedBy, inputs: opts.inputs })), widths: [12, 14, 34, 30, 50, 30, 50, 12, 10, 9, 9, 8, 12, 16, 12, 30, 50, 9, 9, 9, 10, 12, 12, 12, 10, 12, 12, 12, 12], freezeRow: 3, filter: "A2:AC2" },
    { name: "Inputs", rows: inputRows, widths: [60, 16, 70], freezeRow: 5 },
    { name: "Method", rows: method, widths: [30, 110] }
  ];
  return buildXlsx(sheets, { title: `Risk and tech debt register — ${client}`, author: by, currency: opts.currency ?? "$" });
}

// ------------------------------------------------------------------ hand-over to the tech debt and risk register page

/** One row in the tech debt and risk register's own columns (see public/register/register.js, COLS). */
export interface RegisterItem {
  id: string;
  area: string;
  title: string;
  relates: string;
  current: string;
  concerns: string;
  approach: string;
  golive: string;
  rag: string;
  impact: number;
  likelihood: number;
  dateRaised: string;
  raisedBy: string;
  status: string;
  resolution: string;
  scenario?: string;
  tefMin?: number; tefML?: number; tefMax?: number;
  vuln?: number;
  plMin?: number; plML?: number; plMax?: number;
  slp?: number;
  slMin?: number; slML?: number; slMax?: number;
}

const AREA_OF_CLIENT: Record<ClientRiskId, string> = { "CR-01": "Security", "CR-02": "Platform", "CR-03": "Architecture", "CR-04": "Platform", "CR-05": "Data" };
const AREA_OF_FINDING: Record<string, string> = { security: "Security", processes: "Platform", design: "Architecture", integration: "Integration", alm: "Platform", code: "Code", data: "Data", powerpages: "Security", rulesets: "Quality" };

/**
 * The health check as items for the tech debt and risk register: one per technical risk (with its
 * FAIR loss scenario and ranges), and one per red or amber finding that doesn't feed a technical risk.
 * IDs are stable (HC-TR-01, HC-TD-05; with the environment when there's more than one), so sending
 * again updates the same items.
 */
export function registerItems(checks: EnvHealthCheck[], o: { preparedBy?: string; inputs?: Partial<Record<string, number>> } = {}): RegisterItem[] {
  const m = riskModel(checks, o.inputs);
  const multi = checks.length > 1;
  const day = (checks[0]?.ranAt ?? new Date().toISOString()).slice(0, 10);
  const by = o.preparedBy || "Env Console";
  const pre = (env: string) => (multi ? `HC-${env.replace(/[^A-Za-z0-9]+/g, "").slice(0, 12)}-` : "HC-");
  const round = (x: number) => Math.round(x);
  const items: RegisterItem[] = m.techs.map((t) => ({
    id: `${pre(t.env)}${t.id}`,
    area: AREA_OF_CLIENT[t.s.client],
    title: t.s.title,
    relates: `${t.env} · ${CLIENT_RISKS[t.s.client].title} · findings ${t.rows.map((r) => r.id).join(", ")}`,
    current: t.rows.map((r) => `${r.f.title}: ${r.f.summary}`).join("\n"),
    concerns: "",
    approach: [...new Set(t.rows.map((r) => r.f.recommendation).filter((x): x is string => !!x))].join("\n"),
    golive: "No",
    rag: t.red ? "Red" : "Amber",
    // Scored directly (the scenario's impact, likelihood from the findings), not worked back from money.
    impact: t.il.impact,
    likelihood: t.il.likelihood,
    dateRaised: day,
    raisedBy: by,
    status: "Open",
    resolution: "",
    scenario: `${t.s.asset} (asset) / ${t.s.threat} (threat) / ${t.s.effect.toLowerCase()} loss`,
    tefMin: t.tef[0], tefML: t.tef[1], tefMax: t.tef[2],
    vuln: t.vuln[1],
    plMin: round(t.pl[0]), plML: round(t.pl[1]), plMax: round(t.pl[2]),
    slp: t.sp,
    slMin: round(t.sl[0]), slML: round(t.sl[1]), slMax: round(t.sl[2])
  }));
  for (const r of m.findings.filter((x) => !x.tr))
    items.push({
      id: `${pre(r.env)}${r.id}`,
      area: AREA_OF_FINDING[r.f.area] ?? "Platform",
      title: r.f.title,
      relates: r.env,
      current: r.f.summary,
      concerns: "",
      approach: r.f.recommendation ?? "",
      golive: "No",
      rag: r.f.rag === "red" ? "Red" : "Amber",
      impact: r.f.rag === "red" ? 4 : 3,
      likelihood: r.f.rag === "red" ? 4 : 3,
      dateRaised: day,
      raisedBy: by,
      status: "Open",
      resolution: "",
      // No loss scenario: the register mustn't guess money from Impact × Likelihood, so both views agree.
      scenario: NOT_QUANTIFIED
    });
  return items;
}

/**
 * The risk register as an Excel workbook WITHOUT FAIR: no loss figures, risks scored on a 5 × 5
 * Impact × Likelihood matrix (see ilScore), with the score and rating as live formulas so changing an
 * Impact or Likelihood cell updates them. The only money is the cost to fix (days × day rate).
 *
 * Called by: GET /api/health/report?format=xlsx&fair=0 (the risk register page with FAIR off) and
 * `pcx health --format xlsx --no-fair`. Reads nothing: works from health check results already run.
 * Sheets: Summary, Client risks, Technical risks, Findings & tech debt, RAID log, Tech Debt (the
 * register's layout, for its Import Excel), Method.
 */
export function renderMatrixBook(checks: EnvHealthCheck[], opts: RiskBookOptions = {}): Buffer {
  const client = opts.client || "the client";
  const by = opts.preparedBy || "FormusPro";
  const ukDate = new Date(checks[0]?.ranAt ?? Date.now()).toLocaleDateString("en-GB");
  const model = riskModel(checks, opts.inputs, { fair: false });
  const { findings, techs, clients } = model;
  const FIRST = 5;
  const rating = (scoreCell: string) => `IF(${scoreCell}>=15,"Red",IF(${scoreCell}>=7,"Amber","Green"))`;
  const ratingStyle = (r: string) => (r === "Red" ? "red" : r === "Amber" ? "amber" : "green") as "red" | "amber" | "green";
  const trLast = FIRST + Math.max(techs.length, 1) - 1;
  const TR = "'Technical risks'";

  // ---- Technical risks: Impact (the kind of risk) × Likelihood (from its findings)
  const trRows: XCell[][] = [
    [{ v: "Technical risks", s: "title" }],
    [{ v: "Each is a risk scenario that one or more findings feed. Impact (1-5) is set by the kind of risk; Likelihood (1-5) is 4 when a red finding feeds it, 3 when only amber ones do, one more when three or more findings feed it. Change either (the yellow cells) and the score and rating update. 15 or more is Red, 7 or more Amber.", s: "muted" }],
    [],
    ["ID", "Environment", "Technical risk", "Threat", "Asset", "Findings", "Client risk", "Impact", "Likelihood", "Score", "Rating", "What to do"].map(H),
    ...techs.map((t, i) => {
      const r = FIRST + i;
      return [
        t.id, t.env, { v: t.s.title, s: "bold" }, { v: t.s.threat, s: "wrap" }, { v: t.s.asset, s: "wrap" }, t.rows.map((x) => x.id).join(", "), t.s.client,
        { v: t.il.impact, s: "inputNum" }, { v: t.il.likelihood, s: "inputNum" }, { f: `H${r}*I${r}`, s: "num" }, { f: rating(`J${r}`), s: "bold" },
        { v: [...new Set(t.rows.map((x) => x.f.recommendation ?? "").filter(Boolean))].slice(0, 3).join(" "), s: "wrap" }
      ] as XCell[];
    })
  ];

  // ---- Client risks: each takes the highest score of the technical risks under it
  const crLast = FIRST + Math.max(clients.length, 1) - 1;
  const crRows: XCell[][] = [
    [{ v: "Client risks", s: "title" }],
    [{ v: "The risks in business terms. Each takes the highest score of the technical risks under it (Technical risks sheet), so it updates when those change.", s: "muted" }],
    [],
    ["ID", "Client risk", "Category", "What it means", "Technical risks", "Score", "Rating", "Actions", "Owner", "Treatment", "Target date", "Status"].map(H),
    ...clients.map((c, i) => {
      const r = FIRST + i;
      return [
        c.id, { v: c.title, s: "bold" }, c.category, { v: c.means, s: "wrap" }, c.techs.join(", "),
        // SUMPRODUCT(MAX(...)) works in every Excel version and LibreOffice (MAXIFS needs a prefix older files lack).
        { f: `SUMPRODUCT(MAX((${TR}!$G$${FIRST}:$G$${trLast}=A${r})*${TR}!$J$${FIRST}:$J$${trLast}))`, s: "num" },
        { f: rating(`F${r}`), s: "bold" }, { v: c.actions.join(" "), s: "wrap" },
        { v: "", s: "input" }, { v: "Reduce", s: "input" }, { v: "", s: "input" }, { v: "Open", s: "input" }
      ] as XCell[];
    })
  ];

  // ---- Findings: what was found, and what fixing it costs
  const fLast = FIRST + Math.max(findings.length, 1) - 1;
  const findingRows: XCell[][] = [
    [{ v: "Findings and tech debt", s: "title" }],
    [{ v: `Every red and amber finding, the technical risk it feeds, and what fixing it costs: days × the day rate (${opts.currency ?? "$"}${(model.values.DayRate ?? 0).toLocaleString("en-GB")}).`, s: "muted" }],
    [],
    ["ID", "Environment", "Area", "Finding", "Rating", "What was found", "Recommendation", "Effort", "Days", "Cost to fix", "Technical risk", "Owner", "Target date", "Status"].map(H),
    ...findings.map((f) => [
      f.id, f.env, areaName(f.f.area), { v: f.f.title, s: "bold" }, { v: RAG_WORD[f.f.rag], s: ragStyle(f.f.rag) },
      { v: f.f.summary, s: "wrap" }, { v: f.f.recommendation ?? "", s: "wrap" }, f.f.effort ?? "", { v: f.days, s: "dec" }, { v: f.fixCost, s: "money" },
      f.tr ?? "", { v: "", s: "input" }, { v: "", s: "input" }, { v: "Open", s: "input" }
    ] as XCell[]),
    [],
    ["", "", "", { v: "Total", s: "bold" }, "", "", "", "", { f: `SUM(I${FIRST}:I${fLast})`, s: "dec" }, { f: `SUM(J${FIRST}:J${fLast})`, s: "moneyBold" }]
  ];

  // ---- RAID log, rated the same way
  const raidLast = FIRST + Math.max(model.raid.length, 1) - 1;
  const raidRows: XCell[][] = [
    [{ v: "RAID log", s: "title" }],
    [{ v: "Risks, assumptions, issues and dependencies. Risks are the client risks, rated by Impact × Likelihood; issues are things failing now.", s: "muted" }],
    [],
    ["Type", "ID", "Title", "Description", "Impact", "Likelihood", "Rating", "Linked to", "Owner", "Action", "Due", "Status", "Raised"].map(H),
    ...model.raid.map((x) => [
      x.type, x.id, { v: x.title, s: "bold" }, { v: x.desc, s: "wrap" }, x.impact ?? "", x.likelihood ?? "",
      x.rating ? { v: x.rating, s: ratingStyle(x.rating) } : "", x.linked, { v: "", s: "input" }, { v: x.action, s: "wrap" }, { v: "", s: "input" }, { v: "Open", s: "input" }, ukDate
    ] as XCell[])
  ];

  // ---- Summary
  const count = (r: string) => clients.filter((c) => c.il.rating === r).length;
  const summary: XCell[][] = [
    [{ v: "Risk and tech debt register", s: "title" }],
    [{ v: `${client} · ${checks.map((c) => c.label).join(", ")}`, s: "subtitle" }],
    [{ v: `Prepared by ${by} on ${ukDate}. Scored on a 5 × 5 Impact × Likelihood matrix (Method sheet); no loss figures.`, s: "muted" }],
    [],
    ["", "Count"].map(H),
    ["Client risks rated Red", count("Red")],
    ["Client risks rated Amber", count("Amber")],
    ["Client risks rated Green", count("Green")],
    ["Technical risks", techs.length],
    ["Findings (red and amber)", findings.length],
    ["Cost to fix them all", { f: `'Findings & tech debt'!J${fLast + 2}`, s: "moneyBold" }],
    [],
    ["Client risk", "Score", "Rating"].map(H),
    ...clients.map((c, i) => [c.title, { f: `'Client risks'!F${FIRST + i}`, s: "num" }, { f: `'Client risks'!G${FIRST + i}`, s: "bold" }] as XCell[])
  ];

  const method: XCell[][] = [
    [{ v: "Method: Impact × Likelihood", s: "title" }],
    [{ v: "A 5 × 5 risk matrix, without putting money on risks", s: "subtitle" }],
    [],
    ...[
      ["Impact (1-5)", "How bad it would be if the risk happened, set for each kind of risk: privileged access misused and secrets found, 5; over-shared records, failing automation and uncontrolled releases, 4; changes that can't be traced, a slow system and Microsoft retirements, 3; database growth and poor data, 2."],
      ["Likelihood (1-5)", "How likely it is, from what the health check found: 4 when a red finding feeds the risk, 3 when only amber findings do, one more when three or more findings feed it (up to 5)."],
      ["Score and rating", "Impact × Likelihood, 1-25. 15 or more is Red, 7 or more Amber, otherwise Green. A client risk takes the highest score of the technical risks under it."],
      ["Adjusting", "Change an Impact or Likelihood (yellow cells on the Technical risks sheet) to reflect what you know about the client; the scores and ratings update."],
      ["Cost to fix", "Days for the effort (small, medium, large) × the day rate. The only money in this workbook."]
    ].map(([k, v]) => [{ v: k, s: "bold" }, { v, s: "wrap" }] as XCell[])
  ];

  // The register's own sheet, with FAIR fields left empty (FAIR is off).
  const items = registerItems(checks, { preparedBy: opts.preparedBy, inputs: opts.inputs }).map((it) => ({ ...it, tefMin: undefined, tefML: undefined, tefMax: undefined, vuln: undefined, plMin: undefined, plML: undefined, plMax: undefined, slp: undefined, slMin: undefined, slML: undefined, slMax: undefined }));
  const sheets: XSheet[] = [
    { name: "Summary", rows: summary, widths: [46, 12, 12], tab: "0A4873" },
    { name: "Client risks", rows: crRows, widths: [8, 40, 22, 50, 16, 9, 10, 50, 16, 12, 12, 12], freezeRow: FIRST, lists: [{ range: `J${FIRST}:J${crLast + 20}`, values: ["Reduce", "Accept", "Transfer", "Avoid"] }, { range: `L${FIRST}:L${crLast + 20}`, values: ["Open", "In progress", "Closed"] }], tab: "BB1C73" },
    { name: "Technical risks", rows: trRows, widths: [8, 16, 36, 30, 28, 22, 10, 9, 10, 8, 10, 50], freezeRow: FIRST, filter: `A4:L${trLast}`, tab: "BB1C73" },
    { name: "Findings & tech debt", rows: findingRows, widths: [8, 16, 22, 30, 9, 50, 50, 8, 7, 12, 11, 16, 13, 12], freezeRow: FIRST, filter: `A4:N${fLast}`, lists: [{ range: `N${FIRST}:N${fLast + 50}`, values: ["Open", "In progress", "Done", "Accepted"] }] },
    { name: "RAID log", rows: raidRows, widths: [12, 8, 36, 56, 10, 11, 9, 14, 16, 46, 12, 12, 11], freezeRow: FIRST, filter: `A4:M${raidLast}`, lists: [{ range: `L${FIRST}:L${raidLast + 50}`, values: ["Open", "In progress", "Closed"] }] },
    { name: "Tech Debt", rows: techDebtRows(items as RegisterItem[]), widths: [12, 14, 34, 30, 50, 30, 50, 12, 10, 9, 9, 8, 12, 16, 12, 30, 50, 9, 9, 9, 10, 12, 12, 12, 10, 12, 12, 12, 12], freezeRow: 3, filter: "A2:AC2" },
    { name: "Method", rows: method, widths: [24, 110] }
  ];
  return buildXlsx(sheets, { title: `Risk and tech debt register — ${client}`, author: by, currency: opts.currency ?? "$" });
}

/** Marks a register item the health check deliberately doesn't put money on (the register reads this). */
export const NOT_QUANTIFIED = "Not quantified: tech debt with no loss scenario of its own";

/** The register page's own columns: its Import Excel reads this sheet as it is. */
const REGISTER_HEADERS: [keyof RegisterItem | "risk" | "ale", string, string][] = [
  ["id", "ID", "ID"], ["area", "Area", "Theme"], ["title", "Title", "Title"], ["relates", "Relates to", ""], ["current", "Current State", "Description"],
  ["concerns", "Questions/Concerns", "Detail 1"], ["approach", "Recommended approach", "Detail 2"], ["golive", "Needed before Go-Live", "Priority"], ["rag", "Current RAG", "RAG"],
  ["impact", "Impact score", "Impact"], ["likelihood", "likely hood", "Likelihood"], ["risk", "Risk", "IxLxP"], ["dateRaised", "Date Raised", ""], ["raisedBy", "Raised by", ""],
  ["status", "Status", ""], ["resolution", "Resolution", "proposed resolution"], ["scenario", "Loss Scenario (asset / threat / effect)", "FAIR (optional)"],
  ["tefMin", "TEF Min (/yr)", "FAIR – Threat Event Frequency"], ["tefML", "TEF Most Likely (/yr)", ""], ["tefMax", "TEF Max (/yr)", ""], ["vuln", "Vulnerability (%)", "FAIR – Vulnerability"],
  ["plMin", "Primary Loss Min", "FAIR – Primary Loss"], ["plML", "Primary Loss Most Likely", ""], ["plMax", "Primary Loss Max", ""], ["slp", "Secondary Loss Probability (%)", "FAIR – Secondary Loss"],
  ["slMin", "Secondary Loss Min", ""], ["slML", "Secondary Loss Most Likely", ""], ["slMax", "Secondary Loss Max", ""], ["ale", "ALE Most Likely", "FAIR – Result"]
];
function techDebtRows(items: RegisterItem[]): XCell[][] {
  return [
    REGISTER_HEADERS.map(([, , g]) => ({ v: g, s: "muted" }) as XCell),
    REGISTER_HEADERS.map(([, h]) => ({ v: h, s: "head" }) as XCell),
    ...items.map((it, i) => {
      const r = i + 3;
      return REGISTER_HEADERS.map(([k]) => {
        if (k === "risk") return { f: `IF(AND(ISNUMBER(J${r}),ISNUMBER(K${r})),J${r}*K${r}*IF(UPPER(TRIM(H${r}))="YES",2,1),"")`, s: "num" } as XCell;
        if (k === "ale") return it.tefML === undefined ? "" : ({ f: `S${r}*IF(ISNUMBER(U${r}),U${r},1)*(W${r}+IF(ISNUMBER(Y${r}),Y${r},0)*IF(ISNUMBER(AA${r}),AA${r},0))`, s: "money" } as XCell);
        const v = it[k as keyof RegisterItem];
        if (v === undefined || v === null) return "";
        if (k === "vuln" || k === "slp") return { v: v as number, s: "pct" } as XCell;
        if (typeof v === "number") return { v, s: /^(pl|sl)(Min|ML|Max)$/.test(k) ? "money" : "dec" } as XCell;
        return { v: String(v), s: k === "current" || k === "approach" || k === "scenario" || k === "relates" ? "wrap" : "text" } as XCell;
      });
    })
  ];
}
