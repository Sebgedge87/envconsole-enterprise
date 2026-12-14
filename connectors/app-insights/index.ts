/** Application Insights: read-only KQL queries, by app id kept in the client's connection. */
import { createReader, type ConnectorManifest, type Reader, type ReaderOptions } from "../../platform/connect/contract.js";

/** The connector's manifest. */
export const APP_INSIGHTS: ConnectorManifest = {
  id: "app-insights",
  name: "Application Insights",
  hosts: [/^api\.applicationinsights\.io$/i],
  tenantPermissions: ["Reader (or Monitoring Reader) on each Application Insights resource"],
  resource: () => "https://api.applicationinsights.io"
};

/** A table answered by a query. */
export interface KqlTable {
  name: string;
  columns: { name: string; type: string }[];
  rows: unknown[][];
}

/** A reader for one Application Insights app. */
export function appInsightsReader(appId: string, o: Omit<ReaderOptions, "base">): Reader {
  if (!/^[0-9a-f-]{36}$/i.test(appId)) throw new Error("Not a valid Application Insights app id.");
  return createReader(APP_INSIGHTS, { ...o, base: `https://api.applicationinsights.io/v1/apps/${appId}/` });
}

/** Runs a KQL query (sent in the address, so it stays a GET) and returns rows as objects. */
export async function kql(r: Reader, query: string, timespan = "P90D"): Promise<Record<string, unknown>[]> {
  const body = await r.get<{ tables: KqlTable[] }>(`query?timespan=${encodeURIComponent(timespan)}&query=${encodeURIComponent(query)}`);
  const t = body.tables?.[0];
  if (!t) return [];
  return t.rows.map((row) => Object.fromEntries(t.columns.map((c, i) => [c.name, row[i]])));
}
