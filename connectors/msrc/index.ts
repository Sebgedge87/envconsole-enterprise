/**
 * Microsoft Security Response Center (MSRC) public CVRF v3.0 connector.
 * Strictly read-only (GET only) against api.msrc.microsoft.com; no client credentials are sent.
 */
import { createReader, type ConnectorManifest, type Reader, type ReaderOptions } from "../../platform/connect/contract.js";

/** The MSRC connector manifest. */
export const MSRC: ConnectorManifest = {
  id: "msrc",
  name: "Microsoft Security Response Center",
  hosts: [/^api\.msrc\.microsoft\.com$/i],
  tenantPermissions: ["None — public Microsoft Security Update Guide (CVRF v3.0, read-only)"],
  resource: () => "https://api.msrc.microsoft.com"
};

/** Platform tags matched against MSRC product names. */
export type AdvisoryPlatform = "dataverse" | "business-central" | "sharepoint" | "azure" | "tenant";

/** One monthly MSRC security update release. */
export interface MsrcUpdate {
  id: string;
  alias: string;
  title: string;
  severity: string;
  initialReleaseDate: string;
  currentReleaseDate: string;
}

/** One parsed CVE advisory from an MSRC CVRF document. */
export interface MsrcAdvisory {
  cve: string;
  title: string;
  severity: "Critical" | "Important" | "Moderate" | "Low" | "Unknown";
  impact: string;
  cvss: number | null;
  exploited: boolean;
  publiclyDisclosed: boolean;
  products: string[];
  platforms: AdvisoryPlatform[];
  remediationUrl: string;
  publishedAt: string;
}

const PLATFORM_PATTERNS: [AdvisoryPlatform, RegExp][] = [
  ["business-central", /business central|dynamics 365 business central|dynamics nav/i],
  ["dataverse", /dataverse|power platform|power apps|power automate|power pages|dynamics 365(?! business central)/i],
  ["sharepoint", /sharepoint/i],
  ["azure", /\bazure\b(?! active directory)/i],
  ["tenant", /microsoft 365|office 365|\bentra\b|azure active directory|exchange|microsoft teams|copilot/i]
];

const SEVERITY_RANK: Record<MsrcAdvisory["severity"], number> = {
  Critical: 4,
  Important: 3,
  Moderate: 2,
  Low: 1,
  Unknown: 0
};

const normSeverity = (raw?: string): MsrcAdvisory["severity"] => {
  const s = (raw ?? "").trim().toLowerCase();
  if (s === "critical") return "Critical";
  if (s === "important") return "Important";
  if (s === "moderate") return "Moderate";
  if (s === "low") return "Low";
  return "Unknown";
};

/** Match MSRC product names to console platforms. */
export function matchPlatforms(products: string[]): AdvisoryPlatform[] {
  const found = new Set<AdvisoryPlatform>();
  for (const name of products) {
    for (const [platform, re] of PLATFORM_PATTERNS) {
      if (re.test(name)) found.add(platform);
    }
  }
  return [...found];
}

/** A public GET-only reader for MSRC CVRF v3.0 (never sends an Authorization header). */
export function msrcReader(o: Omit<ReaderOptions, "base" | "tokens"> = {}): Reader {
  return createReader(MSRC, {
    ...o,
    base: "https://api.msrc.microsoft.com/cvrf/v3.0/",
    tokens: { token: async () => "" }
  });
}

interface RawUpdate {
  ID?: string;
  Alias?: string;
  DocumentTitle?: string;
  Severity?: string;
  InitialReleaseDate?: string;
  CurrentReleaseDate?: string;
}

/** List available MSRC monthly security update releases, newest first. */
export async function listMsrcUpdates(reader: Reader): Promise<MsrcUpdate[]> {
  const body = await reader.get<{ value?: RawUpdate[] }>("updates");
  return (body?.value ?? [])
    .filter((u): u is RawUpdate & { ID: string } => typeof u.ID === "string" && u.ID.length > 0)
    .map((u) => ({
      id: u.ID,
      alias: u.Alias ?? u.ID,
      title: u.DocumentTitle ?? u.ID,
      severity: u.Severity ?? "",
      initialReleaseDate: u.InitialReleaseDate ?? "",
      currentReleaseDate: u.CurrentReleaseDate ?? u.InitialReleaseDate ?? ""
    }))
    .sort((a, b) => (b.currentReleaseDate || b.id).localeCompare(a.currentReleaseDate || a.id));
}

interface CvrfDoc {
  DocumentTitle?: { Value?: string };
  ProductTree?: {
    FullProductName?: { ProductID?: string; Value?: string }[];
    Branch?: CvrfBranch[];
  };
  Vulnerability?: {
    CVE?: string;
    Title?: { Value?: string };
    Threats?: { Type?: number; Description?: { Value?: string }; ProductID?: string[] }[];
    CVSSScoreSets?: { BaseScore?: number; ProductID?: string[] }[];
    ProductStatuses?: { Type?: number; ProductID?: string[] }[];
    Remediations?: { Type?: number; Description?: { Value?: string }; URL?: string; ProductID?: string[] }[];
    RevisionHistory?: { Date?: string }[];
  }[];
}

interface CvrfBranch {
  Items?: CvrfBranch[];
  Product?: { ProductID?: string; Value?: string };
}

function collectProducts(doc: CvrfDoc): Map<string, string> {
  const map = new Map<string, string>();
  for (const p of doc.ProductTree?.FullProductName ?? []) {
    if (p.ProductID && p.Value) map.set(p.ProductID, p.Value);
  }
  const walk = (branches?: CvrfBranch[]) => {
    for (const b of branches ?? []) {
      if (b.Product?.ProductID && b.Product?.Value) map.set(b.Product.ProductID, b.Product.Value);
      if (b.Items) walk(b.Items);
    }
  };
  walk(doc.ProductTree?.Branch);
  return map;
}

/** Read and parse one monthly MSRC CVRF document into structured CVE advisories (GET only). */
export async function readMsrcRelease(reader: Reader, releaseId: string): Promise<{ releaseId: string; title: string; advisories: MsrcAdvisory[] }> {
  if (!/^[A-Za-z0-9._-]{3,40}$/.test(releaseId)) throw new Error("Choose a valid MSRC release ID.");
  const doc = await reader.get<CvrfDoc>(`cvrf/${encodeURIComponent(releaseId)}`);
  const productNames = collectProducts(doc ?? {});
  const advisories = (doc?.Vulnerability ?? []).filter((v) => v.CVE).map((v) => advisoryOf(v, productNames));
  advisories.sort((a, b) =>
    Number(b.exploited) - Number(a.exploited)
    || SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]
    || (b.cvss ?? -1) - (a.cvss ?? -1)
    || a.cve.localeCompare(b.cve)
  );
  return { releaseId, title: doc?.DocumentTitle?.Value ?? releaseId, advisories };
}

type CvrfVulnerability = NonNullable<CvrfDoc["Vulnerability"]>[number];

/** What a vulnerability's threat entries say: the highest severity, the impact, and whether it is exploited or public. */
function threatSummary(v: CvrfVulnerability): Pick<MsrcAdvisory, "severity" | "impact" | "exploited" | "publiclyDisclosed"> {
  let severity: MsrcAdvisory["severity"] = "Unknown";
  let impact = "";
  let exploited = false;
  let publiclyDisclosed = false;
  for (const t of v.Threats ?? []) {
    const desc = t.Description?.Value ?? "";
    if (t.Type === 3) {
      const s = normSeverity(desc);
      if (SEVERITY_RANK[s] > SEVERITY_RANK[severity]) severity = s;
    } else if (t.Type === 0 && !impact && desc) impact = desc;
    else if (t.Type === 1) {
      exploited ||= /Exploited\s*:\s*Yes/i.test(desc);
      publiclyDisclosed ||= /Publicly Disclosed\s*:\s*Yes/i.test(desc);
    }
  }
  return { severity, impact: impact || "Security update", exploited, publiclyDisclosed };
}

/** Turn one CVRF vulnerability into an advisory row. */
function advisoryOf(v: CvrfVulnerability, productNames: Map<string, string>): MsrcAdvisory {
  const cve = v.CVE!;
  const productIds = new Set<string>();
  for (const s of v.ProductStatuses ?? []) for (const id of s.ProductID ?? []) productIds.add(id);
  for (const t of v.Threats ?? []) for (const id of t.ProductID ?? []) productIds.add(id);
  const products = [...new Set([...productIds].map((id) => productNames.get(id)).filter((n): n is string => Boolean(n)))];
  const scores = (v.CVSSScoreSets ?? []).map((s) => s.BaseScore).filter((n): n is number => typeof n === "number");
  return {
    cve,
    title: v.Title?.Value ?? cve,
    ...threatSummary(v),
    cvss: scores.length ? Math.max(...scores) : null,
    products: products.slice(0, 12),
    platforms: matchPlatforms(products),
    remediationUrl: v.Remediations?.find((r) => typeof r.URL === "string" && r.URL.startsWith("https://"))?.URL
      ?? `https://msrc.microsoft.com/update-guide/vulnerability/${encodeURIComponent(cve)}`,
    publishedAt: v.RevisionHistory?.map((r) => r.Date).filter((d): d is string => Boolean(d)).sort().at(-1) ?? ""
  };
}
