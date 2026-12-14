/** Business Central (add-on): the admin and environment APIs, read only. */
import { createReader, type ConnectorManifest, type Reader, type ReaderOptions } from "../../platform/connect/contract.js";

/** The connector's manifest. */
export const BUSINESS_CENTRAL: ConnectorManifest = {
  id: "business-central",
  name: "Business Central",
  hosts: [/^api\.businesscentral\.dynamics\.com$/i],
  tenantPermissions: ["Dynamics 365 Business Central: AdminCenter.ReadWrite.All (only read), API.ReadWrite.All (only read)", "The app added in Business Central with D365 READ"],
  addOn: "business-central",
  resource: () => "https://api.businesscentral.dynamics.com"
};

/** A reader for the Business Central admin center API of the client's tenant. */
export function bcAdminReader(o: Omit<ReaderOptions, "base">): Reader {
  return createReader(BUSINESS_CENTRAL, { ...o, base: "https://api.businesscentral.dynamics.com/admin/v2.21/" });
}

/** A reader for one Business Central environment's API. */
export function bcEnvironmentReader(tenantId: string, environmentName: string, o: Omit<ReaderOptions, "base">): Reader {
  if (!/^[A-Za-z0-9.-]{1,100}$/.test(tenantId) || !/^[A-Za-z0-9_-]{1,30}$/.test(environmentName)) throw new Error("Not a valid Business Central tenant or environment name.");
  return createReader(BUSINESS_CENTRAL, { ...o, base: `https://api.businesscentral.dynamics.com/v2.0/${tenantId}/${environmentName}/api/v2.0/` });
}
