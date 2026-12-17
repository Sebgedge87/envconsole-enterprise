/**
 * Read-only storage reduction suggestions and per-environment sign-in recency checks
 * for the Tenant capacity report. Never fabricates MB from record counts.
 */
import type { Reader } from "../../../platform/connect/contract.js";

/** Threshold (days) after which a non-production environment with no sign-ins is flagged for review. */
export const INACTIVE_DAYS = 180;

export interface SignInActivity {
  lastSignIn: string | null;
  signInSource: "signin" | "audit" | "unavailable";
  inactiveDays: number | null;
}

export interface EnvStorageInput {
  id: string;
  name: string;
  kind: string;
  database: number | null;
  file: number | null;
  log: number | null;
  total: number | null;
  lastSignIn: string | null;
  signInSource: "signin" | "audit" | "unavailable";
  inactiveDays: number | null;
}

export interface TableStorageInput {
  id: string;
  environment: string;
  table: string;
  name: string;
  database: number | null;
  file: number | null;
  log: number | null;
  records: number | null;
  measured: string;
}

export interface AllowanceMeter {
  used: number | null;
  total: number | null;
  remaining: number | null;
}

export interface TenantAllowance {
  database: AllowanceMeter;
  file: AllowanceMeter;
  log: AllowanceMeter;
  total: AllowanceMeter;
}

export interface CapacityRecommendation {
  id: string;
  priority: "high" | "medium" | "low";
  category: "Capacity overage" | "Unused environment" | "System jobs & logs" | "Attachments & files" | "Audit & log storage" | "Large tables" | "Non-production storage";
  environment: string;
  reclaimableMb: number | null;
  title: string;
  detail: string;
  action: string;
}

const NON_PROD_SKUS = new Set(["sandbox", "developer", "trial", "teams", "subscriptionbasedtrial"]);
const NON_PROD_NAME = /\b(dev|uat|test|tst|qa|sandbox|sbx|staging|stg|preprod|train|training|demo|poc)\b/i;

/** Whether an environment appears to be non-production (Dev, UAT, Sandbox, Trial, etc.). */
export function isNonProduction(kind: string, name: string): boolean {
  const k = kind.trim().toLowerCase();
  if (k === "production") return false;
  if (k && NON_PROD_SKUS.has(k)) return true;
  if (!k) return NON_PROD_NAME.test(name);
  return false;
}

/** Read the latest user sign-in (or audit activity fallback) for one Dataverse environment (GET only). */
export async function readLastSignIn(dataverse: Reader, now: Date = new Date()): Promise<SignInActivity> {
  const daysSince = (iso: string | null): number | null => {
    if (!iso) return null;
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return null;
    return Math.max(0, Math.floor((now.getTime() - ms) / 86_400_000));
  };

  try {
    // Dataverse Audit operation 4 = Access (User Access Audit sign-ins).
    const signIns = await dataverse.get<{ value?: { createdon?: string }[] }>(
      "audits?$select=createdon&$filter=operation eq 4&$orderby=createdon desc&$top=1"
    );
    const hit = signIns.value?.[0]?.createdon ?? null;
    if (hit) return { lastSignIn: hit, signInSource: "signin", inactiveDays: daysSince(hit) };
  } catch {
    return { lastSignIn: null, signInSource: "unavailable", inactiveDays: null };
  }

  // If no User Access Audit rows were returned, fall back to the latest audit row of any kind.
  try {
    const anyAudit = await dataverse.get<{ value?: { createdon?: string }[] }>(
      "audits?$select=createdon&$orderby=createdon desc&$top=1"
    );
    const hit = anyAudit.value?.[0]?.createdon ?? null;
    return { lastSignIn: hit, signInSource: hit ? "audit" : "signin", inactiveDays: daysSince(hit) };
  } catch {
    return { lastSignIn: null, signInSource: "unavailable", inactiveDays: null };
  }
}

const JOB_TABLES = new Set(["asyncoperation", "workflowlog", "plugintracelog", "processsession"]);
const ATTACHMENT_TABLES = new Set(["annotation", "activitymimeattachment", "fileattachment", "email", "activitypointer"]);
const PRIORITY_RANK: Record<CapacityRecommendation["priority"], number> = { high: 3, medium: 2, low: 1 };

const fmtMb = (mb: number) => (mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${Math.round(mb)} MB`);

type Recs = CapacityRecommendation[];

/** 0. Tenant capacity overages (when the Power Platform licensing allowance was read). */
function overageRecs(allowance: TenantAllowance, out: Recs): void {
  const checks: [keyof Pick<TenantAllowance, "database" | "file" | "log">, string, string][] = [
    ["database", "Database", "Clean up system job history, remove unused non-production sandboxes or archive large tables before buying database add-ons."],
    ["file", "File", "Offload old email and note attachments to SharePoint or Azure Blob Storage, or add file capacity add-ons."],
    ["log", "Log", "Delete old audit partitions in Power Platform Admin Center (after exporting any required retention copy) and disable auditing on noisy tables."]
  ];
  for (const [key, label, action] of checks) {
    const m = allowance[key];
    if (m.remaining !== null && m.remaining < 0 && m.used !== null && m.total !== null) {
      const over = Math.abs(m.remaining);
      out.push({
        id: `overage:${key}`,
        priority: "high",
        category: "Capacity overage",
        environment: "Tenant",
        reclaimableMb: over,
        title: `${label} capacity is over allowance by ${fmtMb(over)}`,
        detail: `Using ${fmtMb(m.used)} of ${fmtMb(m.total)} tenant ${label.toLowerCase()} allowance.`,
        action
      });
    }
  }
}

/** 1. Unused non-production environments (no sign-in or activity in over 6 months). */
function unusedEnvironmentRecs(environments: EnvStorageInput[], out: Recs): void {
  for (const e of environments) {
    if (!isNonProduction(e.kind, e.name)) continue;
    if (e.signInSource === "unavailable") continue;
    const unused = e.lastSignIn === null || (e.inactiveDays !== null && e.inactiveDays >= INACTIVE_DAYS);
    if (!unused) continue;
    const total = e.total;
    const ageText = e.lastSignIn
      ? `last sign-in ${e.lastSignIn.slice(0, 10)} (${e.inactiveDays} days ago)`
      : "no sign-ins or audit activity recorded";
    out.push({
      id: `unused-env:${e.id}`,
      priority: total !== null && total >= 1024 ? "high" : "medium",
      category: "Unused environment",
      environment: e.name,
      reclaimableMb: total,
      title: `Review unused ${e.kind || "non-production"} environment "${e.name}"`,
      detail: `${ageText}${total !== null ? (" · using " + fmtMb(total) + " total storage") : ""}.`,
      action: "Confirm with the environment owner, take a final backup if required, then delete or reset the environment in Power Platform Admin Center to reclaim capacity."
    });
  }
}

/** 2. A high non-production share of the tenant's database storage. */
function nonProductionShareRecs(environments: EnvStorageInput[], out: Recs): void {
  const totalDb = environments.reduce((s, e) => s + (e.database ?? 0), 0);
  const nonProdEnvs = environments.filter((e) => isNonProduction(e.kind, e.name));
  const nonProdDb = nonProdEnvs.reduce((s, e) => s + (e.database ?? 0), 0);
  if (totalDb > 2048 && nonProdDb / totalDb >= 0.5 && nonProdEnvs.length > 0) {
    const pct = Math.round((nonProdDb / totalDb) * 100);
    out.push({
      id: "nonprod-share",
      priority: "medium",
      category: "Non-production storage",
      environment: "Tenant",
      reclaimableMb: null,
      title: `Non-production environments use ${pct}% of tenant database storage`,
      detail: `${nonProdEnvs.length} non-production environment${nonProdEnvs.length === 1 ? "" : "s"} consume ${fmtMb(nonProdDb)} of ${fmtMb(totalDb)} reported database capacity.`,
      action: "Use minimal copies (customisations and schema only) when refreshing DEV/UAT sandboxes instead of full production copies, and remove retired sandboxes."
    });
  }
}

/** 3. High environment log storage (1 GB or more). */
function logStorageRecs(environments: EnvStorageInput[], out: Recs): void {
  for (const e of environments) {
    if (e.log !== null && e.log >= 1024) {
      out.push({
        id: `log-storage:${e.id}`,
        priority: e.log >= 5120 ? "high" : "medium",
        category: "Audit & log storage",
        environment: e.name,
        reclaimableMb: e.log,
        title: `Audit / log storage in "${e.name}" is ${fmtMb(e.log)}`,
        detail: "Dataverse log capacity stores audit history and plug-in trace logs.",
        action: "Delete older audit partitions in Power Platform Admin Center (after exporting any required compliance copy) and turn off auditing on high-churn tables in Health › Auditing."
      });
    }
  }
}

/** 4. One table's recommendation (system job history, attachments and files, audit). True when the table was dealt with here. */
function tableRec(t: TableStorageInput, out: Recs): boolean {
  const db = t.database ?? 0;
  const file = t.file ?? 0;
  const log = t.log ?? 0;
  const sumMb = t.measured ? db + file + log : null;
  const recs = t.records ?? 0;

  if (JOB_TABLES.has(t.table)) {
    if ((sumMb !== null && sumMb >= 100) || recs >= 100_000) {
      const isTrace = t.table === "plugintracelog";
      out.push({
        id: `jobs:${t.id}:${t.table}`,
        priority: (sumMb !== null && sumMb >= 1024) || recs >= 500_000 ? "high" : "medium",
        category: "System jobs & logs",
        environment: t.environment,
        reclaimableMb: sumMb,
        title: `Clean up ${t.name} (${t.table}) in "${t.environment}"`,
        detail: [sumMb !== null ? fmtMb(sumMb) + " measured" : null, recs ? `${recs.toLocaleString("en-GB")} records` : null].filter(Boolean).join(" · "),
        action: isTrace
          ? "Set Plug-in Trace Log to Exception or Off in System Settings and schedule a recurring bulk-deletion job for old trace logs."
          : "Schedule or tighten a recurring bulk-deletion job for completed system jobs and workflow logs older than 30 days."
      });
    }
    return true;
  }

  if (ATTACHMENT_TABLES.has(t.table)) {
    if ((sumMb !== null && sumMb >= 250) || recs >= 50_000) {
      out.push({
        id: `files:${t.id}:${t.table}`,
        priority: (sumMb !== null && sumMb >= 2048) || recs >= 250_000 ? "high" : "medium",
        category: "Attachments & files",
        environment: t.environment,
        reclaimableMb: sumMb,
        title: `Offload or archive ${t.name} (${t.table}) in "${t.environment}"`,
        detail: [sumMb !== null ? fmtMb(sumMb) + " measured" : null, recs ? `${recs.toLocaleString("en-GB")} records` : null].filter(Boolean).join(" · "),
        action: "Move historical email and note attachments to SharePoint or Azure Blob Storage and bulk-delete expired email attachments."
      });
    }
    return true;
  }

  if (t.table === "audit" && sumMb !== null && sumMb >= 250) {
    out.push({
      id: `audit:${t.id}`,
      priority: sumMb >= 2048 ? "high" : "medium",
      category: "Audit & log storage",
      environment: t.environment,
      reclaimableMb: sumMb,
      title: `Prune audit table in "${t.environment}" (${fmtMb(sumMb)})`,
      detail: "Audit logs grow continuously until old partitions are deleted.",
      action: "Archive old audit logs externally if required, then delete old audit partitions in Power Platform Admin Center."
    });
    return true;
  }

  return false;
}

/** 5. The five largest business tables (1 GB or more), to archive or retain. */
function largeTableRecs(tables: TableStorageInput[], out: Recs): void {
  [...tables]
    .filter((t) => t.database !== null && t.database >= 1024)
    .sort((a, b) => (b.database ?? 0) - (a.database ?? 0))
    .slice(0, 5)
    .forEach((t) => {
      out.push({
        id: `large:${t.id}:${t.table}`,
        priority: (t.database ?? 0) >= 5120 ? "high" : "low",
        category: "Large tables",
        environment: t.environment,
        reclaimableMb: t.database,
        title: `Archive or retain ${t.name} (${t.table}) in "${t.environment}"`,
        detail: `${fmtMb(t.database!)} database storage${t.records !== null ? (" · " + t.records.toLocaleString("en-GB") + " records") : ""}.`,
        action: "Configure Dataverse long-term data retention policies to move inactive historical records out of expensive active database storage."
      });
    });
}

/** Build actionable storage-reduction recommendations from measured storage, allowances, table counts and environment sign-ins. */
export function buildCapacityRecommendations(
  environments: EnvStorageInput[],
  tables: TableStorageInput[],
  allowance?: TenantAllowance | null
): CapacityRecommendation[] {
  const out: Recs = [];
  if (allowance) overageRecs(allowance, out);
  unusedEnvironmentRecs(environments, out);
  nonProductionShareRecs(environments, out);
  logStorageRecs(environments, out);
  largeTableRecs(tables.filter((t) => !tableRec(t, out)), out);
  return out.sort(
    (a, b) =>
      PRIORITY_RANK[b.priority] - PRIORITY_RANK[a.priority]
      || (b.reclaimableMb ?? -1) - (a.reclaimableMb ?? -1)
      || a.title.localeCompare(b.title)
  );
}
