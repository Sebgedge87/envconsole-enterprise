/**
 * Power Platform Advisor and Managed Environments governance recommendations (gap G).
 * Read-only: uses GET requests to the Power Platform Admin API (BAP) when connected,
 * with a Dataverse fallback for recommendation rows.
 */
import { adminReader, POWER_AUTOMATE } from "../../../connectors/power-automate/index.js";
import type { Reader } from "../../../platform/connect/contract.js";
import type { ConnectorHub } from "../../../platform/connect/hub.js";
import type { Environment } from "../../../platform/directory/directory.js";
import { result, source, unavailable } from "./source.js";

export interface AdvisorRecommendation {
  id: string;
  title: string;
  category: string;
  severity: "high" | "medium" | "low";
  status: string;
  detail: string;
}

export interface ManagedGovernance {
  managed: boolean;
  protectionLevel: string;
  weeklyDigest?: boolean;
  solutionCheckerMode?: string;
  sharingLimits?: string;
}

export interface AdvisorSnapshot {
  environment: string;
  governance?: ManagedGovernance;
  recommendations: AdvisorRecommendation[];
  sources: { bap: boolean; dataverse: boolean };
  notes: string[];
}

interface BapEnv {
  name?: string;
  properties?: {
    linkedEnvironmentMetadata?: { instanceUrl?: string };
    governanceConfiguration?: {
      protectionLevel?: string;
      settings?: { extendedSettings?: Record<string, unknown> };
    };
  };
}

interface BapRecommendation {
  id?: string;
  name?: string;
  properties?: {
    title?: string;
    category?: string;
    severity?: string;
    impact?: string;
    status?: string;
    description?: string;
    shortDescription?: { problem?: string; solution?: string };
  };
}

const normHost = (u?: string) => {
  try { return u ? new URL(u).hostname.toLowerCase() : ""; } catch { return ""; }
};

const normSeverity = (raw?: string): "high" | "medium" | "low" => {
  const s = (raw ?? "").toLowerCase();
  if (s.includes("high") || s.includes("critical") || s.includes("error")) return "high";
  if (s.includes("med") || s.includes("warn")) return "medium";
  return "low";
};

/** Read Managed Environments governance settings and Power Platform Advisor recommendations (GET only). */
export async function readAdvisorSnapshot(hub: ConnectorHub | undefined, env: Environment | undefined, reader: Reader): Promise<AdvisorSnapshot> {
  const notes: string[] = [];
  let governance: ManagedGovernance | undefined;
  const recommendations: AdvisorRecommendation[] = [];
  let bapOk = false;
  let dvOk = false;

  if (hub && env) {
    try {
      const bap = adminReader(hub.use(POWER_AUTOMATE));
      const list = await bap.get<{ value?: BapEnv[] }>("environments?api-version=2023-06-01");
      const targetHost = normHost(env.address);
      const match = (list.value ?? []).find((e) =>
        targetHost && normHost(e.properties?.linkedEnvironmentMetadata?.instanceUrl) === targetHost
      );
      if (match) {
        bapOk = true;
        const gov = match.properties?.governanceConfiguration;
        const level = gov?.protectionLevel ?? "Basic";
        const ext = gov?.settings?.extendedSettings ?? {};
        governance = {
          managed: level.toLowerCase() === "standard",
          protectionLevel: level,
          ...(typeof ext.isWeeklyDigestEnabled === "boolean" ? { weeklyDigest: ext.isWeeklyDigestEnabled } : {}),
          ...(typeof ext.solutionCheckerMode === "string" ? { solutionCheckerMode: ext.solutionCheckerMode } : {}),
          ...(typeof ext.sharingLimit === "string" || typeof ext.sharingLimit === "number" ? { sharingLimits: String(ext.sharingLimit) } : {})
        };
        if (match.name) {
          try {
            const recs = await bap.get<{ value?: BapRecommendation[] }>(`environments/${encodeURIComponent(match.name)}/recommendations?api-version=2023-06-01`);
            for (const r of recs.value ?? []) {
              const p = r.properties ?? {};
              recommendations.push({
                id: r.id ?? r.name ?? `bap-${recommendations.length + 1}`,
                title: p.title ?? r.name ?? "Advisor recommendation",
                category: p.category ?? "Governance",
                severity: normSeverity(p.severity ?? p.impact),
                status: p.status ?? "Active",
                detail: p.description ?? [p.shortDescription?.problem, p.shortDescription?.solution].filter(Boolean).join(" ")
              });
            }
          } catch {
            notes.push("Power Platform Advisor recommendations endpoint was not readable for this environment.");
          }
        }
      } else {
        notes.push("This environment was not found in the Power Platform admin API response.");
      }
    } catch {
      notes.push("Power Platform admin API (BAP) is not connected or readable for this client.");
    }
  }

  // Dataverse fallback: read recommendation rows if present and BAP did not already supply them.
  if (!recommendations.length) {
    try {
      const rows = await reader.get<{ value?: { msdyn_recommendationid?: string; msdyn_name?: string; msdyn_category?: string; msdyn_severity?: string; msdyn_description?: string; statuscode?: number }[] }>(
        "msdyn_recommendations?$select=msdyn_recommendationid,msdyn_name,msdyn_category,msdyn_severity,msdyn_description,statuscode&$filter=statecode eq 0&$top=100"
      );
      dvOk = true;
      for (const r of rows.value ?? []) {
        recommendations.push({
          id: r.msdyn_recommendationid ?? `dv-${recommendations.length + 1}`,
          title: r.msdyn_name ?? "Recommendation",
          category: r.msdyn_category ?? "Advisor",
          severity: normSeverity(r.msdyn_severity),
          status: "Active",
          detail: r.msdyn_description ?? ""
        });
      }
    } catch {
      // Table is optional across environments; only note when BAP was also unavailable.
      if (!bapOk) notes.push("Dataverse recommendations table was not available.");
    }
  }

  return {
    environment: env?.name ?? "Environment",
    ...(governance ? { governance } : {}),
    recommendations,
    sources: { bap: bapOk, dataverse: dvOk },
    notes
  };
}

const advisor = source(["microsoft.advisor-and-managed-environments"], "Power Platform Advisor and Managed Environments", async (reader, _selected, context) => {
  const snap = await readAdvisorSnapshot(context.hub, context.env, reader);
  if (!snap.sources.bap && !snap.sources.dataverse) {
    return [unavailable("Connect the Power Platform admin API (read only) to check Managed Environments governance and Advisor recommendations.")];
  }
  const active = snap.recommendations.filter((r) => r.status.toLowerCase() !== "dismissed" && r.status.toLowerCase() !== "resolved");
  const high = active.filter((r) => r.severity === "high").length;
  const med = active.filter((r) => r.severity === "medium").length;
  const notManaged = snap.governance && !snap.governance.managed;
  const prodNotManaged = Boolean(notManaged && context.env?.production);
  let govSummary;
  if (snap.governance) {
    if (snap.governance.managed) govSummary = `Managed Environment enabled (${snap.governance.protectionLevel}${snap.governance.solutionCheckerMode ? (", Solution Checker: " + snap.governance.solutionCheckerMode) : ""}).`;
    else govSummary = `Managed Environment is not enabled (${snap.governance.protectionLevel}).`;
  }
  else govSummary = "Managed Environment status was not returned.";
  let recSummary;
  if (active.length) recSummary = `${active.length} active Advisor recommendation${active.length === 1 ? "" : "s"} (${high} high, ${med} medium).`;
  else recSummary = "No active Advisor recommendations.";
  return [result(
    `${govSummary} ${recSummary}`,
    "Review open recommendations in the Advisor tab and enable Managed Environments governance for production environments.",
    Boolean(notManaged || active.length > 0),
    Boolean(high > 0 || prodNotManaged)
  )];
});

/** Health check sources for Power Platform Advisor and Managed Environments (gap G). */
export const advisorSources = [advisor];
