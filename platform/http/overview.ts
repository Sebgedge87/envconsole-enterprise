import { listApprovals } from "../changes/approvals.js";
import type { Directory } from "../directory/directory.js";
import type { AccessModel } from "../identity/permissions.js";
import type { ModuleRegistry } from "../kernel/registry.js";
import type { OrgStore } from "../storage/store.js";
import type { TenantContext } from "../tenancy/context.js";

interface SavedHealth {
  at: string;
  incomplete: boolean;
  subset?: boolean;
  findings: { rating: string }[];
}

interface FlowSnapshot {
  at: string;
  counts: Record<string, number | null>;
  today?: Record<string, number>;
}

/** Summarise saved data only. Rebuild page permissions and entitlements for each visible client. */
export async function overview(base: TenantContext, clients: { id: string; name: string; isTest: boolean }[],
  directory: Directory, store: OrgStore, access: AccessModel, registry: ModuleRegistry) {
  const org = await directory.plan();
  const waiting = new Map<string, number>();
  const now = new Date();
  const dates = Array.from({ length: 7 }, (_, i) => new Date(now.getTime() - (6 - i) * 86400000).toISOString().slice(0, 10));
  const activity = new Map<string, number>();
  for (const request of await listApprovals(store)) {
    if (!request.clientId) continue;
    const key = request.clientId + "/" + request.requestedAt.slice(0, 10);
    activity.set(key, (activity.get(key) ?? 0) + 1);
    if (request.clientId && request.status === "pending") waiting.set(request.clientId, (waiting.get(request.clientId) ?? 0) + 1);
  }
  const rows = [];
  for (const client of clients) {
    const ctx = { ...base, clientId: client.id };
    const routes = registry.menu(ctx, access, { org, client: await directory.entitlement(client.id) }).map((p) => p.route);
    const approvals = routes.includes("#/admin/approvals");
    const health = routes.includes("#/health");
    const flows = routes.includes("#/components");
    const root = `client/${client.id}`;
    const snapshot = flows ? await store.getRecord<FlowSnapshot>(root, "flow-failures") : undefined;
    const environments = [];
    if (approvals || health || flows) {
      for (const env of await directory.environments(client.id)) {
        const dv = env.kind === "dataverse";
        const last = health && dv ? (await store.listRecords<SavedHealth>(`${root}/health/dataverse/${env.id}`, 30))
          .find((r) => !r.data.incomplete && !r.data.subset)?.data : undefined;
        environments.push({
          id: env.id, name: env.name, kind: env.kind, production: env.production,
          health: last && {
            at: last.at,
            red: last.findings.filter((f) => f.rating === "red").length,
            amber: last.findings.filter((f) => f.rating === "amber").length,
            missed: last.findings.filter((f) => f.rating === "not-run").length
          },
          newFailures: dv && snapshot?.at.slice(0, 10) === dates.at(-1) ? snapshot?.today?.[env.id] : undefined,
          failures: dv ? snapshot?.counts[env.id] : undefined
        });
      }
    }
    rows.push({ ...client, routes, environments, flowReadAt: snapshot?.at,
      requests: approvals ? dates.map((at) => ({ at, v: activity.get(client.id + "/" + at) ?? 0 })) : undefined,
      waiting: approvals ? waiting.get(client.id) ?? 0 : undefined });
  }
  return rows;
}
