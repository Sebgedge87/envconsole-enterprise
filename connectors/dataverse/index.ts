/** Dataverse: the Web API of one environment, read only. Writes go through the change route. */
import { createReader, type ConnectorManifest, type Reader, type ReaderOptions } from "../../platform/connect/contract.js";

/** Dataverse hosts in the public cloud, GCC, China and the other sovereign clouds. */
export const DATAVERSE_HOSTS = [/^[a-z0-9-]+\.crm[0-9]*\.dynamics\.com$/i, /^[a-z0-9-]+\.crm[0-9]*\.dynamics\.cn$/i, /^[a-z0-9-]+\.crm[0-9]*\.microsoftdynamics\.(us|de)$/i, /^[a-z0-9-]+\.crm[0-9]*\.appsplatform\.us$/i];

/** The connector's manifest. */
export const DATAVERSE: ConnectorManifest = {
  id: "dataverse",
  name: "Dataverse",
  hosts: DATAVERSE_HOSTS,
  tenantPermissions: ["An application user (or your own account) in each environment with a read-only security role", "Dynamics CRM: user_impersonation (delegated)"],
  resource: (base) => new URL(base).origin
};

/** The Web API address of an environment URL. */
export const dataverseBase = (environmentUrl: string) => `${new URL(environmentUrl).origin}/api/data/v9.2/`;

/** A reader for one environment. */
export function dataverseReader(environmentUrl: string, o: Omit<ReaderOptions, "base">): Reader {
  return createReader(DATAVERSE, { ...o, base: dataverseBase(environmentUrl), headers: { "odata-maxversion": "4.0", "odata-version": "4.0", prefer: 'odata.include-annotations="OData.Community.Display.V1.FormattedValue",odata.maxpagesize=500', ...o.headers } });
}

/** Who the console is signed in as in an environment (a cheap read for the connection check). */
export function whoAmI(r: Reader): Promise<{ UserId: string; OrganizationId: string }> {
  return r.get("WhoAmI");
}
