/** Microsoft Graph v1.0, read only. */
import { createReader, type ConnectorManifest, type Reader, type ReaderOptions } from "../../platform/connect/contract.js";

/** The connector's manifest. */
export const GRAPH: ConnectorManifest = {
  id: "graph",
  name: "Microsoft Graph",
  hosts: [/^graph\.microsoft\.com$/i],
  tenantPermissions: ["Organization.Read.All", "User.Read.All", "Directory.Read.All", "Application.Read.All", "ServiceMessage.Read.All", "ServiceHealth.Read.All", "Reports.Read.All", "Policy.Read.All", "AuditLog.Read.All", "Sites.Read.All"],
  resource: () => "https://graph.microsoft.com"
};

/** A Graph reader. */
export function graphReader(o: Omit<ReaderOptions, "base">): Reader {
  return createReader(GRAPH, { ...o, base: "https://graph.microsoft.com/v1.0/" });
}
