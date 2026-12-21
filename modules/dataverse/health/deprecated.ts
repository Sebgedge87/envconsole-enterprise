import { ConnectorError, type Reader } from "../../../platform/connect/contract.js";

/** Keep the shipped ID for history. The original c28 belongs to ALM and absorbs c8 and c38. */
export const deprecated = {
  id: "process-design.deprecated-microsoft-products",
  version: 3,
  legacy: ["c8", "c28", "c38"],
  name: "Deprecated Microsoft products",
  area: "configuration",
  probes: [
    {
      id: "dialogs", title: "Dialog definitions", permission: "Read access to processes",
      path: "workflows?$select=solutionid&$filter=category eq 1 and type eq 1",
      recommendation: "Rebuild dialogs as custom pages, canvas apps or model-driven forms before removing them."
    },
    {
      id: "responsible-contact", title: "Cases using Responsible Contact", permission: "Read access to cases",
      path: "incidents?$select=incidentid&$filter=_responsiblecontactid_value ne null&$top=1",
      recommendation: "Move the value to a custom lookup or the case contacts and update affected forms, views, flows and reports."
    },
    {
      id: "deprecated-products", title: "Retired products in installed solutions", permission: "Read access to solutions",
      path: "solutions?$select=uniquename,friendlyname&$filter=isvisible eq true",
      recommendation: "Review dependencies before removing unused solutions. Plan migration for products still in use."
    },
    {
      id: "classic-reports", title: "Classic (SSRS) reports", permission: "Read access to reports",
      path: "reports?$select=reportid&$filter=reporttypecode eq 1 and iscustomreport eq true",
      recommendation: "The classic report viewer no longer works now that Edge 159 and Chrome 158 have removed XSLT (Microsoft message MC1592704). Move these reports to Power BI or Power BI Report Server (PBIRS), or to documents made by Power Automate flows. Turning XSLT back on through the browser policy is a temporary workaround only, supported by Microsoft until August 2027: plan the move as soon as possible. Browser XSLT is a known attack target, so keeping it on works against Cyber Essentials and ISO 27001 obligations."
    }
  ]
} as const;

export interface Finding {
  id: string;
  title: string;
  rating: "red" | "amber" | "green" | "not-run";
  detail: string;
  support?: { observation: string; rule?: string; advice?: string; source?: string; count?: number; effort?: string }[];
  change?: "New" | "Still open" | "Fixed";
}

const MS_PUBLISHERS = new Set(["microsoftcorporation", "microsoftdynamics", "dynamics365", "msdynce", "microsoftfirstparty", "microsoftdynamicscrm"]);
const MS_PREFIXES = new Set(["msdyn", "msdynce", "mspp", "msfp", "adx", "msa", "mspcat", "msdynmkt", "mserp"]);


const DEPRECATED: [RegExp, string][] = [
  [/fundraising\s*(and|&)\s*engagement|^msnfp/i, "Fundraising and Engagement (deprecated by Microsoft)"],
  [/voice of the customer|^msdyn_?voc/i, "Voice of the Customer (retired, replaced by Customer Voice)"],
  [/project service automation|^msdyn_?psa/i, "Project Service Automation (replaced by Project Operations)"],
  [/outbound marketing|^msdyncrm_?marketing/i, "Outbound marketing (retired, replaced by Customer Insights – Journeys)"],
  [/social engagement/i, "Social Engagement (retired)"],
  [/unified service desk|^uii|dynamicsunifiedservicedesk|^msdyusd/i, "Unified Service Desk (deprecated, move to Customer Service workspace)"]
];
/** Retired or deprecated Microsoft products among installed solutions (their descriptions, once each). Pure. */
export function retiredProducts(solutions: { uniquename: string; friendlyname?: string }[]): string[] {
  const hits = new Set<string>();
  for (const s of solutions) {
    if (["Default", "Active", "Basic"].includes(s.uniquename)) continue;
    const match = DEPRECATED.find(([re]) => re.test(s.friendlyname ?? "") || re.test(s.uniquename));
    if (match) hits.add(match[1]);
  }
  return [...hits];
}

type Source = Pick<Reader, "get" | "all">;
async function rows<T>(reader: Source, path: string) {
  const records = await reader.all<T>(path, 20001);
  if (records.length > 20000) throw new Error("Incomplete reading");
  return records;
}

export interface Publisher { uniquename?: string; friendlyname?: string; customizationprefix?: string }

/** Identify first-party publishers consistently across the process and solution checks. */
export function microsoftPublisher(p?: Publisher): boolean {
  return MS_PUBLISHERS.has(p?.uniquename?.toLowerCase() ?? "") || MS_PREFIXES.has(p?.customizationprefix?.toLowerCase() ?? "") ||
    /^microsoft\b/i.test(p?.friendlyname ?? "");
}

/** Exclude processes belonging to Microsoft publishers from customer checks. */
export async function customerProcesses<T extends { solutionid?: string } = { solutionid?: string; mode?: number }>(reader: Source, path: string) {
  const processes = await rows<T>(reader, path);
  if (!processes.some((d) => d.solutionid)) return processes;
  const solutions = await rows<{ solutionid: string; publisherid?: Publisher }>(reader,
    "solutions?$select=solutionid&$expand=publisherid($select=uniquename,friendlyname,customizationprefix)");
  const microsoft = new Set(solutions.filter((s) => microsoftPublisher(s.publisherid)).map((s) => s.solutionid.toLowerCase()));
  return processes.filter((d) => !d.solutionid || !microsoft.has(d.solutionid.toLowerCase()));
}

/** Retain only fixed product descriptions and recommendations, never tenant solution names. */
export async function inspect(reader: Source, probe: typeof deprecated.probes[number]): Promise<Finding> {
  const { id, title } = probe;
  const clear: Finding = { id, title, rating: "green", detail: "No matching records visible to this account." };
  const found: Finding = { id, title, rating: "amber", detail: probe.recommendation };
  try {
    if (id === "dialogs") return (await customerProcesses(reader, probe.path)).length ? found : clear;
    if (id === "classic-reports") {
      const n = (await rows<unknown>(reader, probe.path)).length;
      return n ? { ...found, detail: `${n} custom classic report${n === 1 ? "" : "s"}. ${found.detail}` } : clear;
    }
    if (id === "deprecated-products") {
      const hits = retiredProducts(await rows<{ uniquename: string; friendlyname?: string }>(reader, probe.path));
      return hits.length ? { ...found, detail: hits.join(". ") + ". " + found.detail } : clear;
    }
    const response = await reader.get<{ value: unknown[] }>(probe.path);
    if (!Array.isArray(response.value)) throw new Error("Missing result");
    return response.value.length ? found : clear;
  } catch (e) {
    const reason = e instanceof ConnectorError && e.kind === "permission" ? "Access denied." : "Could not read this source.";
    return { id, title, rating: "not-run", detail: reason + " " + probe.permission + " is required. Check the connection and try again." };
  }
}
