/**
 * Demo mode's solution history (msdyn_solutionhistories): made-up imports, upgrades, updates and an
 * uninstall for each environment. Production has a failed import of the core solution and an Address
 * lookup upgrade whose previous version is still in dev and UAT, so Versions & changelog has a last good
 * version to show. Microsoft's own updates are there too, for Updates & hotfixes.
 *
 * Where it's used: src/demo/demofetch.ts.
 */

const FV = "@OData.Community.Display.V1.FormattedValue";
const ago = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();

/** The Address lookup version installed in an environment (production has been upgraded). */
export const addressLookupVersion = (kind: "dev" | "uat" | "prod") => (kind === "prod" ? "3.3.0" : "3.2.1");

/** Solution history rows for an environment. `day` is the demo clock's day (the solution list's versions follow it). */
export function demoSolutionHistory(kind: "dev" | "uat" | "prod", day: number): Record<string, unknown>[] {
  const core = 3 + Math.floor(day / 14), integrations = `2.1.${Math.floor(day / 30)}.0`;
  let n = 0;
  const row = (solution: string, version: string, daysAgo: number, op: "Import" | "Uninstall", sub: "New" | "Upgrade" | "Update" | "None", publisher: string, error?: string) => ({
    msdyn_solutionhistoryid: `${kind}-h${++n}`,
    msdyn_name: solution,
    msdyn_solutionversion: version,
    msdyn_operation: op === "Import" ? 0 : 1,
    [`msdyn_operation${FV}`]: op,
    msdyn_suboperation: ["None", "New", "Upgrade", "Update"].indexOf(sub),
    [`msdyn_suboperation${FV}`]: sub,
    msdyn_ismanaged: kind !== "dev" || publisher !== "Example Partner",
    msdyn_publishername: publisher,
    msdyn_starttime: ago(daysAgo),
    msdyn_endtime: ago(daysAgo - 0.01),
    msdyn_status: 1,
    [`msdyn_status${FV}`]: "Completed",
    msdyn_result: !error,
    ...(error ? { msdyn_errorcode: -2147188672, msdyn_exceptionmessage: error } : { msdyn_errorcode: 0 })
  });
  const ms = "Microsoft Dynamics 365";
  const rows = [
    row("ExampleCore", `1.4.${core - 2}.0`, 34, "Import", "Upgrade", "Example Partner"),
    row("ExampleCore", `1.4.${core - 1}.0`, 20, "Import", "Upgrade", "Example Partner"),
    row("ExampleCore", `1.4.${core}.0`, 8, "Import", "Upgrade", "Example Partner"),
    row("ExampleIntegrations", integrations, 45, "Import", "Update", "Example Partner"),
    row("AddressLookupConnector", "3.2.1", 90, "Import", "New", "Address Co (made up)"),
    row("msdynce_Sales", "9.2.26101.4", 11, "Import", "Update", ms),
    row("msdynce_CustomerService", "9.2.26101.1", 11, "Import", "Update", ms),
    row("msdyn_PowerAutomateCore", "1.0.2611.3", 6, "Import", "Update", "Microsoft Corporation"),
    row("msdyn_AppFrameworkInfraExtensions", "1.0.0.412", 3, "Import", "Update", "Microsoft Corporation")
  ];
  if (kind === "prod") rows.push(
    row("AddressLookupConnector", "3.3.0", 6, "Import", "Upgrade", "Address Co (made up)"),
    row("ExampleCore", "1.5.0.0", 1, "Import", "Upgrade", "Example Partner", "Solution import failed: the column ex_region is used by a form in an unmanaged layer and can't be deleted.")
  );
  if (kind === "uat") rows.push(row("OldThemeTweaks", "1.0", 4, "Uninstall", "None", "Default Publisher"));
  return rows.sort((a, b) => String(b.msdyn_starttime).localeCompare(String(a.msdyn_starttime)));
}
