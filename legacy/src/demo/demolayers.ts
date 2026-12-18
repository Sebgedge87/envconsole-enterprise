/**
 * Demo mode's unmanaged layers: made-up components changed directly in UAT and production, on top of
 * the core and integration solutions and one Microsoft solution, so Health's unmanaged layers view has
 * something to show solution by solution. Development has none (it isn't a managed environment).
 *
 * Where it's used: src/demo/demofetch.ts, for msdyn_solutioncomponentsummaries with
 * msdyn_hasactivecustomization, and for the Default solution in the solution list that check reads.
 */

const id = (n: number) => `${String(n).padStart(8, "0")}-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** The Default solution (every component), which only the unmanaged layers check asks for. */
export const DEFAULT_SOLUTION = { solutionid: "s0", uniquename: "Default", friendlyname: "Default Solution", version: "1.0", ismanaged: false, isvisible: false, publisherid: { uniquename: "DefaultPublisher", friendlyname: "Default Publisher", customizationprefix: "new" } };

const ROWS: [n: number, type: number, typeName: string, name: string, display: string, table: string, solutions: string[]][] = [
  [1, 60, "Form", "Information", "Account main form", "account", ["s1", "ms2"]],
  [2, 26, "View", "ex_ActiveProjects", "Active projects", "ex_project", ["s1"]],
  [3, 2, "Attribute", "ex_region", "Region", "ex_project", ["s1"]],
  [4, 380, "Environment Variable Definition", "ex_ErpBaseUrl", "ERP base URL", "none", ["s2"]],
  [5, 29, "Workflow", "Send order to ERP", "Send order to ERP", "none", ["s2"]],
  [6, 26, "View", "My Open Opportunities", "My open opportunities", "opportunity", ["ms2"]]
];

/** Component summary rows with an active customisation, for one solution ("s0" is Default: all of them). */
export function demoLayers(kind: "dev" | "uat" | "prod", solutionId: string): Record<string, unknown>[] {
  if (kind === "dev") return [];
  const rows = kind === "prod" ? ROWS : ROWS.filter((r) => r[0] !== 5);
  return rows.filter((r) => solutionId === "s0" || r[6].includes(solutionId)).map(([n, type, typeName, name, display, table]) => ({
    msdyn_objectid: id(7000 + n), msdyn_componenttype: type, msdyn_componenttypename: typeName, msdyn_name: name, msdyn_displayname: display, msdyn_primaryentityname: table, msdyn_hasactivecustomization: true
  }));
}
