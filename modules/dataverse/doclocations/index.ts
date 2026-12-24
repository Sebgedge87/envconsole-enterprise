/**
 * Document locations: the SharePoint folders Dataverse records point at, checked to see whether each
 * folder still exists, plus records with more than one active location and locations whose site is
 * gone. Each folder is checked through Graph's `shares` API with a GET. Reads only.
 */
import { DATAVERSE, dataverseReader } from "../../../connectors/dataverse/index.js";
import { GRAPH, graphReader } from "../../../connectors/graph/index.js";
import type { Reader } from "../../../platform/connect/contract.js";
import type { ConnectorHub } from "../../../platform/connect/hub.js";
import type { Environment } from "../../../platform/directory/directory.js";
import { tablesWorkbook } from "../../../platform/documents/tableexport.js";
import type { RouteHandler } from "../../../platform/http/server.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";

const F = "doclocations";

/** The module's manifest. */
export const DOCLOCATIONS_MANIFEST: ModuleManifest = {
  id: "doclocations",
  version: "1.0.0",
  name: "Document locations",
  dependsOn: [],
  permissions: [{ id: "doclocations.read", name: "Check document locations", description: "Check whether the SharePoint folders Dataverse records point at still exist. Reads only." }],
  features: [{ id: F, name: "Document locations", plan: "professional", useCases: ["doclocations"] }],
  routes: [{ method: "GET", path: "/api/doclocations/check", permission: "doclocations.read", feature: F }],
  pages: [{ route: "#/doclocations", title: "Document locations", group: "Data", permission: "doclocations.read", feature: F }],
  jobs: [],
  reports: [{ id: "doclocations.check", name: "Document locations", audience: "internal", formats: ["xlsx"], feature: F, description: "Dataverse document locations whose SharePoint folder is missing, and records with more than one.", page: "#/doclocations", route: "/api/doclocations/check", ask: { environment: "environment" } }],
  mcpTools: [],
  useCases: ["doclocations"]
};

/** The most folders checked in one run. */
export const MAX_CHECKS = 300;

interface Site { sharepointsiteid: string; name?: string; absoluteurl?: string | null; relativeurl?: string | null; _parentsite_value?: string | null; statecode?: number }
interface Location { sharepointdocumentlocationid: string; name?: string; relativeurl?: string | null; absoluteurl?: string | null; _parentsiteorlocation_value?: string | null; _regardingobjectid_value?: string | null; "_regardingobjectid_value@Microsoft.Dynamics.CRM.lookuplogicalname"?: string; "_regardingobjectid_value@OData.Community.Display.V1.FormattedValue"?: string; statecode?: number }

const join = (a: string, b: string) => `${a.replace(/\/+$/, "")}/${b.replace(/^\/+/, "")}`;

/** Each location's full folder address, worked out by walking up its parents to a site. Pure. */
export function addresses(sites: Site[], locations: Location[]): Map<string, string | null> {
  const siteById = new Map(sites.map((s) => [s.sharepointsiteid, s]));
  const locById = new Map(locations.map((l) => [l.sharepointdocumentlocationid, l]));
  const siteUrl = (id: string, depth = 0): string | null => {
    const s = siteById.get(id);
    if (!s || depth > 10) return null;
    if (s.absoluteurl) return s.absoluteurl;
    if (s._parentsite_value && s.relativeurl) { const p = siteUrl(s._parentsite_value, depth + 1); return p ? join(p, s.relativeurl) : null; }
    return null;
  };
  const out = new Map<string, string | null>();
  const locUrl = (l: Location, depth = 0): string | null => {
    if (out.has(l.sharepointdocumentlocationid)) return out.get(l.sharepointdocumentlocationid)!;
    if (l.absoluteurl) return l.absoluteurl;
    const parent = l._parentsiteorlocation_value;
    if (!parent || !l.relativeurl || depth > 10) return null;
    const p = locById.has(parent) ? locUrl(locById.get(parent)!, depth + 1) : siteUrl(parent);
    return p ? join(p, l.relativeurl) : null;
  };
  for (const l of locations) out.set(l.sharepointdocumentlocationid, locUrl(l));
  return out;
}

/** Graph's share id for an address: "u!" then the address in unpadded base64url. Pure. */
export function shareId(url: string): string {
  return "u!" + Buffer.from(url, "utf8").toString("base64").replace(/=+$/, "").replace(/\//g, "_").replace(/\+/g, "-");
}

/** One location checked. */
export interface Checked { id: string; name: string; table: string; record: string; recordId: string; url: string | null; state: "ok" | "missing" | "no-access" | "unknown" | "no-address"; detail: string }

/** An address with its path encoded once, whether or not it came encoded. Pure. */
export function encoded(url: string): string {
  try { return encodeURI(decodeURI(url)); } catch { return encodeURI(url); }
}

async function checkOne(graph: Reader, url: string): Promise<Pick<Checked, "state" | "detail">> {
  try {
    await graph.get(`shares/${shareId(encoded(url))}/driveItem?$select=id`);
    return { state: "ok", detail: "" };
  } catch (e) {
    const status = (e as { status?: number }).status;
    if (status === 404) return { state: "missing", detail: "The folder isn't there: deleted, moved or renamed." };
    if (status === 403 || status === 401) return { state: "no-access", detail: "The console can't see this folder (needs Sites.Read.All)." };
    return { state: "unknown", detail: (e as Error).message.slice(0, 160) };
  }
}

/** The whole check for one environment. Reads only. */
export async function checkLocations(hub: ConnectorHub, env: Environment) {
  const dv = dataverseReader(env.address, { ...hub.use(DATAVERSE), headers: { prefer: 'odata.include-annotations="*",odata.maxpagesize=500' } });
  const [sites, locations] = await Promise.all([
    dv.all<Site>("sharepointsites?$select=sharepointsiteid,name,absoluteurl,relativeurl,_parentsite_value,statecode", 500),
    dv.all<Location>("sharepointdocumentlocations?$select=sharepointdocumentlocationid,name,relativeurl,absoluteurl,_parentsiteorlocation_value,_regardingobjectid_value,statecode&$filter=statecode eq 0", 20000)
  ]);
  const urls = addresses(sites, locations);
  const records = locations.filter((l) => l._regardingobjectid_value);
  const byRecord = new Map<string, Location[]>();
  for (const l of records) byRecord.set(l._regardingobjectid_value!, [...(byRecord.get(l._regardingobjectid_value!) ?? []), l]);
  const duplicates = [...byRecord.values()].filter((ls) => ls.length > 1).map((ls) => ({
    table: ls[0]!["_regardingobjectid_value@Microsoft.Dynamics.CRM.lookuplogicalname"] ?? "",
    record: ls[0]!["_regardingobjectid_value@OData.Community.Display.V1.FormattedValue"] ?? ls[0]!._regardingobjectid_value!,
    recordId: ls[0]!._regardingobjectid_value!,
    locations: ls.map((l) => urls.get(l.sharepointdocumentlocationid) ?? l.name ?? "")
  }));
  const toCheck = records.slice(0, MAX_CHECKS);
  const graph = graphReader(hub.use(GRAPH));
  const checked: Checked[] = [];
  for (let i = 0; i < toCheck.length; i += 8) {
    checked.push(...await Promise.all(toCheck.slice(i, i + 8).map(async (l) => {
      const url = urls.get(l.sharepointdocumentlocationid) ?? null;
      const base = { id: l.sharepointdocumentlocationid, name: l.name ?? "", table: l["_regardingobjectid_value@Microsoft.Dynamics.CRM.lookuplogicalname"] ?? "", record: l["_regardingobjectid_value@OData.Community.Display.V1.FormattedValue"] ?? "", recordId: l._regardingobjectid_value ?? "", url };
      if (!url) return { ...base, state: "no-address" as const, detail: "Its parent site or location is missing, so the address can't be worked out." };
      return { ...base, ...await checkOne(graph, url) };
    })));
  }
  const count = (s: Checked["state"]) => checked.filter((c) => c.state === s).length;
  const inactiveSites = sites.filter((s) => s.statecode === 1).map((s) => s.absoluteurl ?? s.name ?? "");
  return {
    totals: { locations: locations.length, withRecord: records.length, checked: checked.length, ok: count("ok"), missing: count("missing"), noAccess: count("no-access"), unknown: count("unknown"), noAddress: count("no-address") },
    problems: checked.filter((c) => c.state !== "ok"),
    duplicates,
    sites: sites.map((s) => ({ name: s.name ?? "", url: s.absoluteurl ?? s.relativeurl ?? "", active: s.statecode !== 1 })),
    inactiveSites,
    capped: records.length > MAX_CHECKS
  };
}

/** The module's route handlers. */
export const DOCLOCATIONS_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/doclocations/check": async (c) => {
    const env = await c.environment(c.query.get("environment"));
    const r = await checkLocations(await c.systems(), env);
    if (c.query.get("format") === "xlsx") {
      const label: Record<Checked["state"], string> = { ok: "Found", missing: "Missing", "no-access": "No access", unknown: "Couldn't check", "no-address": "No address" };
      const file = tablesWorkbook("Document locations", [
        { sheet: "Problems", title: `Document locations with a problem in ${env.name}`, columns: ["State", "Table", "Record", "Record id", "Folder", "Detail"], rows: r.problems.map((p) => [label[p.state], p.table, p.record, p.recordId, p.url ?? "", p.detail]) },
        { sheet: "More than one", title: "Records with more than one active location", columns: ["Table", "Record", "Record id", "Locations"], rows: r.duplicates.map((d) => [d.table, d.record, d.recordId, d.locations.join("\n")]) },
        { sheet: "Sites", title: "SharePoint sites", columns: ["Site", "Address", "Active"], rows: r.sites.map((s) => [s.name, s.url, s.active ? "Yes" : "No"]) }
      ]);
      return { file, type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", name: `document-locations-${env.name}.xlsx` };
    }
    return r;
  }
};
