/**
 * Power Automate (flows and run history) and the Power Platform admin API (environments and
 * capacity), read only. Turning flows on or off, and the trace log setting, go through the change route.
 */
import { createReader, type ConnectorManifest, type Reader, type ReaderOptions } from "../../platform/connect/contract.js";

/** The connector's manifest. */
export const POWER_AUTOMATE: ConnectorManifest = {
  id: "power-automate",
  name: "Power Automate and Power Platform admin",
  hosts: [/^api\.flow\.microsoft\.com$/i, /^api\.bap\.microsoft\.com$/i, /^api\.powerapps\.com$/i, /^api\.powerplatform\.com$/i],
  tenantPermissions: ["Power Automate: Flows.Read.All (delegated)", "Power Platform administrator or Dynamics 365 administrator role, for capacity (read only)"],
  resource: (base) => {
    if (/api\.powerplatform\.com/i.test(base)) return "https://api.powerplatform.com";
    if (/api\.bap\.|api\.powerapps\./i.test(base)) return "https://service.powerapps.com/";
    return "https://service.flow.microsoft.com/";
  }
};

/** A reader for one environment's flows. */
export function flowReader(environmentId: string, o: Omit<ReaderOptions, "base">): Reader {
  if (!/^[A-Za-z0-9-]{1,80}$/.test(environmentId)) throw new Error("Not a valid Power Platform environment id.");
  return createReader(POWER_AUTOMATE, { ...o, base: `https://api.flow.microsoft.com/providers/Microsoft.ProcessSimple/environments/${environmentId}/` });
}

/** A reader for the Power Platform admin API (environments and capacity). */
export function adminReader(o: Omit<ReaderOptions, "base">): Reader {
  return createReader(POWER_AUTOMATE, { ...o, base: "https://api.bap.microsoft.com/providers/Microsoft.BusinessAppPlatform/scopes/admin/" });
}

/** A reader for the Power Platform API (tenant licensing and capacity allowances, GET only). */
export function powerPlatformReader(o: Omit<ReaderOptions, "base">): Reader {
  return createReader(POWER_AUTOMATE, { ...o, base: "https://api.powerplatform.com/" });
}

/** A reader for one environment's connections, through the Power Apps admin API (connection handover). */
export function connectionsReader(environmentId: string, o: Omit<ReaderOptions, "base">): Reader {
  if (!/^[A-Za-z0-9-]{1,80}$/.test(environmentId)) throw new Error("Not a valid Power Platform environment id.");
  return createReader(POWER_AUTOMATE, { ...o, base: `https://api.powerapps.com/providers/Microsoft.PowerApps/scopes/admin/environments/${environmentId}/` });
}
