/** Azure Resource Manager, read only, for one subscription chosen per client. */
import { createReader, type ConnectorManifest, type Reader, type ReaderOptions } from "../../platform/connect/contract.js";

/** The connector's manifest. */
export const AZURE: ConnectorManifest = {
  id: "azure",
  name: "Azure",
  hosts: [/^management\.azure\.com$/i],
  tenantPermissions: ["Reader on the subscription (or the resource groups to check)"],
  resource: () => "https://management.azure.com/"
};

/** A reader for one subscription. */
export function azureReader(subscriptionId: string, o: Omit<ReaderOptions, "base">): Reader {
  if (!/^[0-9a-f-]{36}$/i.test(subscriptionId)) throw new Error("Not a valid subscription id.");
  return createReader(AZURE, { ...o, base: `https://management.azure.com/subscriptions/${subscriptionId}/` });
}
