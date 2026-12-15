/**
 * What a Dataverse request is reading, in words, for progress screens: "sdkmessageprocessingsteps?…"
 * becomes "plug-in steps". Unknown tables fall back to their own name, tidied up.
 */

const NAMES: Record<string, string> = {
  solutions: "solutions", solutioncomponents: "solution components", msdyn_solutioncomponentsummaries: "the solution component summary", msdyn_componentlayers: "component layers",
  workflows: "processes and flows", sdkmessageprocessingsteps: "plug-in steps", plugintypes: "plug-in types", pluginassemblies: "plug-in assemblies", plugintracelogs: "the plug-in trace log",
  asyncoperations: "system jobs", bulkdeleteoperations: "bulk delete jobs", importjobs: "solution imports", flowruns: "flow runs",
  systemusers: "users", teams: "teams", roles: "security roles", businessunits: "business units", fieldsecurityprofiles: "column security profiles",
  audits: "the audit log", organizations: "organisation settings", usersettingscollection: "user settings",
  environmentvariabledefinitions: "environment variables", environmentvariablevalues: "environment variable values", connectionreferences: "connection references",
  savedqueries: "views", userqueries: "personal views", systemforms: "forms", webresourceset: "web resources", appmodules: "model-driven apps",
  EntityDefinitions: "table definitions", RelationshipDefinitions: "relationships", GlobalOptionSetDefinitions: "choices",
  RetrieveTotalRecordCount: "record counts", RetrieveRolePrivilegesRole: "role privileges", RetrieveCurrentOrganization: "environment details", RetrieveVersion: "the version",
  WhoAmI: "who you are", msdyn_analysisresults: "Microsoft rule set results", annotations: "notes", incidents: "cases", activitypointers: "activities"
};

/** Turns a Dataverse request path into words for progress screens ("sdkmessageprocessingsteps?…" becomes "Reading plug-in steps"), with the rows read so far. */
export function describeRequest(path: string, rows?: number): string {
  const head = path.split(/[?(/]/)[0] ?? "";
  let what = NAMES[head];
  if (!what) {
    if (/Retrieve|Calculate|Remove|Set/.test(head)) what = head.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
    else what = head.replace(/^(msdyn|msdynce|mspp|adx)_/, "").replace(/_/g, " ").replace(/s$/, "") + " records";
  }
  return `Reading ${what}${rows !== undefined ? ` · ${rows.toLocaleString("en-GB")} so far` : ""}`;
}
