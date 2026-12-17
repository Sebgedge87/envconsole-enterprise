/**
 * Microsoft Security Response Center (MSRC) advisories and authorised disclosure tracking.
 * Public MSRC CVRF v3.0 data is read-only (GET only to api.msrc.microsoft.com).
 * Authorised disclosures are tracked inside the console's own store; nothing is written to client systems.
 */
import { randomUUID } from "node:crypto";
import { listMsrcUpdates, MSRC, msrcReader, readMsrcRelease, type AdvisoryPlatform, type MsrcAdvisory, type MsrcUpdate } from "../../../connectors/msrc/index.js";
import { writeAudit } from "../../../platform/audit/audit.js";
import type { Reader } from "../../../platform/connect/contract.js";
import { HttpError, type RouteCall, type RouteHandler } from "../../../platform/http/server.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";
import { can } from "../../../platform/identity/permissions.js";

const FEATURE = "vulnerabilities";

/** One authorised security disclosure tracked for a client inside the console. */
export interface AuthorisedDisclosure {
  id: string;
  cve: string;
  reference: string;
  title: string;
  platform: AdvisoryPlatform | "other";
  severity: "Critical" | "Important" | "Moderate" | "Low";
  status: "investigating" | "mitigated" | "patched" | "accepted" | "closed";
  authorisedBy: string;
  owner: string;
  dueDate: string;
  notes: string;
  updatedAt: string;
  updatedBy: string;
}

interface CachedRelease {
  releaseId: string;
  title: string;
  fetchedAt: string;
  advisories: MsrcAdvisory[];
}

/** Manifest for the MSRC advisories and authorised disclosures module. */
export const VULNERABILITIES_MANIFEST: ModuleManifest = {
  id: "vulnerabilities",
  name: "Security advisories (MSRC)",
  version: "1.0.0",
  dependsOn: [],
  permissions: [
    { id: "vulnerabilities.read", name: "Read security advisories", description: "Read Microsoft MSRC advisories and tracked client disclosures." },
    { id: "vulnerabilities.change", name: "Manage authorised disclosures", description: "Record, update or remove authorised security disclosures in the console (never changes client systems)." }
  ],
  features: [{ id: FEATURE, name: "Security advisories (MSRC)", plan: "essentials", useCases: ["vulnerabilities", "msrc", "disclosures"] }],
  routes: [
    { method: "GET", path: "/api/vulnerabilities/advisories", permission: "vulnerabilities.read", feature: FEATURE },
    { method: "GET", path: "/api/vulnerabilities/disclosures", permission: "vulnerabilities.read", feature: FEATURE },
    { method: "POST", path: "/api/vulnerabilities/disclosures", permission: "vulnerabilities.change", changesClientSystem: false, feature: FEATURE },
    { method: "DELETE", path: "/api/vulnerabilities/disclosures", permission: "vulnerabilities.change", changesClientSystem: false, feature: FEATURE }
  ],
  pages: [{ route: "#/vulnerabilities", title: "Security advisories (MSRC)", group: "Shared", permission: "vulnerabilities.read", feature: FEATURE }],
  tiles: [],
  jobs: [],
  reports: [],
  mcpTools: [],
  useCases: ["vulnerabilities", "msrc", "disclosures"]
};

const VALID_PLATFORMS = new Set<AuthorisedDisclosure["platform"]>(["dataverse", "business-central", "sharepoint", "azure", "tenant", "other"]);
const VALID_SEVERITIES = new Set<AuthorisedDisclosure["severity"]>(["Critical", "Important", "Moderate", "Low"]);
const VALID_STATUSES = new Set<AuthorisedDisclosure["status"]>(["investigating", "mitigated", "patched", "accepted", "closed"]);

async function readerFor(c: RouteCall): Promise<Reader> {
  try {
    const hub = await c.systems();
    const opts = hub.use(MSRC);
    return msrcReader({ ...(opts.fetch ? { fetch: opts.fetch } : {}), ...(opts.onRead ? { onRead: opts.onRead } : {}) });
  } catch {
    return msrcReader();
  }
}

async function clientPlatforms(c: RouteCall): Promise<AdvisoryPlatform[]> {
  if (!c.ctx.clientId) return ["tenant"];
  const envs = await c.directory.environments(c.ctx.clientId);
  const found = new Set<AdvisoryPlatform>(["tenant"]);
  for (const e of envs) {
    if (e.kind === "dataverse" || e.kind === "business-central" || e.kind === "sharepoint" || e.kind === "azure") {
      found.add(e.kind);
    }
  }
  return [...found];
}

const text = (v: unknown, max = 500): string => (typeof v === "string" ? v.trim().slice(0, max) : "");

function parseDisclosure(body: Record<string, unknown>, actor: string): AuthorisedDisclosure {
  const title = text(body.title, 200);
  if (!title) throw new HttpError(400, "Enter a title for the disclosure.");
  const authorisedBy = text(body.authorisedBy, 120);
  if (!authorisedBy) throw new HttpError(400, "Record who authorised tracking this disclosure.");
  const platform = text(body.platform, 40) as AuthorisedDisclosure["platform"];
  const severity = text(body.severity, 20) as AuthorisedDisclosure["severity"];
  const status = text(body.status, 30) as AuthorisedDisclosure["status"];
  const idRaw = text(body.id, 80);
  const id = idRaw && /^[A-Za-z0-9_-]{3,80}$/.test(idRaw) ? idRaw : `disc-${randomUUID().slice(0, 12)}`;
  const dueDate = text(body.dueDate, 20);
  if (dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) throw new HttpError(400, "Use YYYY-MM-DD for the target date.");
  return {
    id,
    cve: text(body.cve, 40).toUpperCase(),
    reference: text(body.reference, 80),
    title,
    platform: VALID_PLATFORMS.has(platform) ? platform : "other",
    severity: VALID_SEVERITIES.has(severity) ? severity : "Important",
    status: VALID_STATUSES.has(status) ? status : "investigating",
    authorisedBy,
    owner: text(body.owner, 120),
    dueDate,
    notes: text(body.notes, 2000),
    updatedAt: new Date().toISOString(),
    updatedBy: actor
  };
}

const disclosureCollection = (clientId: string) => `client/${clientId}/vulnerabilities/disclosures`;

/** Route handlers for MSRC security advisories and authorised disclosure tracking. */
export const VULNERABILITIES_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/vulnerabilities/advisories": async (c) => {
    const reader = await readerFor(c);
    const refresh = c.query.get("refresh") === "1";
    const requested = c.query.get("release")?.trim() ?? "";

    let updates: MsrcUpdate[] = [];
    const notes: string[] = [];
    try {
      updates = (await listMsrcUpdates(reader)).slice(0, 24);
    } catch {
      notes.push("Could not reach the Microsoft Security Response Center (MSRC) updates feed.");
    }

    const releaseId = requested || updates[0]?.id || "";
    let release: CachedRelease | undefined;
    if (releaseId) {
      if (!refresh) {
        release = await c.store.getRecord<CachedRelease>("msrc/releases", releaseId);
      }
      if (!release) {
        try {
          const live = await readMsrcRelease(reader, releaseId);
          release = { ...live, fetchedAt: new Date().toISOString() };
          await c.store.putRecord("msrc/releases", releaseId, release);
        } catch {
          notes.push(`Could not read MSRC CVRF release ${releaseId}.`);
        }
      }
    }

    const platforms = await clientPlatforms(c);
    const platformSet = new Set(platforms);
    const advisories = (release?.advisories ?? []).map((a) => ({
      ...a,
      matched: a.platforms.some((p) => platformSet.has(p))
    }));
    const matched = advisories.filter((a) => a.matched);

    // Publish critical or actively exploited matched advisories to the client's shared Alerts centre.
    if (c.ctx.clientId && release) {
      const alertRows = matched
        .filter((a) => a.exploited || a.severity === "Critical")
        .slice(0, 25)
        .map((a) => ({
          id: `msrc:${release!.releaseId}:${a.cve}`,
          env: a.platforms.join(", ") || "Tenant",
          severity: a.exploited || a.severity === "Critical" ? "critical" : "warning",
          category: "Security · MSRC",
          title: `${a.cve} (${a.severity}${a.exploited ? ", exploited" : ""}): ${a.title}`,
          detail: `${a.impact}${a.cvss !== null ? (" · CVSS " + a.cvss.toFixed(1)) : ""}. ${a.remediationUrl}`,
          at: release!.fetchedAt
        }));
      await c.store.putRecord(`client/${c.ctx.clientId}/alerts/external`, "msrc-advisories", alertRows);
    }

    return {
      releaseId: release?.releaseId ?? releaseId,
      title: release?.title ?? (releaseId || "MSRC security updates"),
      fetchedAt: release?.fetchedAt ?? null,
      clientPlatforms: platforms,
      updates,
      advisories,
      summary: {
        total: advisories.length,
        matched: matched.length,
        critical: matched.filter((a) => a.severity === "Critical").length,
        important: matched.filter((a) => a.severity === "Important").length,
        exploited: matched.filter((a) => a.exploited).length
      },
      notes,
      canChange: can(c.ctx, c.access, "vulnerabilities.change")
    };
  },

  "GET /api/vulnerabilities/disclosures": async (c) => {
    if (!c.ctx.clientId) throw new HttpError(400, "Choose a client first.");
    const rows = (await c.store.listRecords<AuthorisedDisclosure>(disclosureCollection(c.ctx.clientId), 500))
      .map((r) => r.data)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return {
      disclosures: rows,
      canChange: can(c.ctx, c.access, "vulnerabilities.change")
    };
  },

  "POST /api/vulnerabilities/disclosures": async (c) => {
    if (!c.ctx.clientId) throw new HttpError(400, "Choose a client first.");
    const item = parseDisclosure((c.body ?? {}) as Record<string, unknown>, c.ctx.principal.id);
    await c.store.putRecord(disclosureCollection(c.ctx.clientId), item.id, item);
    await writeAudit(c.store, c.ctx, {
      what: "vulnerabilities.disclosure.save",
      clientId: c.ctx.clientId,
      result: "ok",
      detail: { id: item.id, cve: item.cve, status: item.status, severity: item.severity }
    });
    return { disclosure: item };
  },

  "DELETE /api/vulnerabilities/disclosures": async (c) => {
    if (!c.ctx.clientId) throw new HttpError(400, "Choose a client first.");
    const id = c.query.get("id")?.trim() ?? "";
    if (!id || !/^[A-Za-z0-9_-]{3,80}$/.test(id)) throw new HttpError(400, "Choose a valid disclosure.");
    await c.store.deleteRecord(disclosureCollection(c.ctx.clientId), id);
    await writeAudit(c.store, c.ctx, {
      what: "vulnerabilities.disclosure.delete",
      clientId: c.ctx.clientId,
      result: "ok",
      detail: { id }
    });
    return { deleted: id };
  }
};
