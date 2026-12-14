import { microsoftPublisher, type Publisher } from "./deprecated.js";
import { list, result, source, unavailable } from "./source.js";

const info = (detail: string) => ({ rating: "info" as const, detail });
const MS_APP = /^(msdyn_|msdynce_|mscrm|AppForOutlook|FieldService|SalesHub|CustomerService|ChannelIntegration|Omnichannel|MarketingHub|Sales|ProjectService|ResourceScheduling|SalesInsights|D365App|PowerPlatform)/i;

const apps = source(["design.model-driven-apps"], "model-driven apps", async reader => {
  const rows = await list<{ uniquename: string }>(reader, "appmodules?$select=uniquename");
  if (rows.some(r => !r.uniquename)) return [unavailable("Some app names could not be read.")];
  const custom = rows.filter(r => !MS_APP.test(r.uniquename)).length;
  return [info(`${rows.length} model-driven apps, including ${custom} custom apps. Consider separate apps for teams with different tasks.`)];
});

const roles = source(["security.custom-security-roles"], "root security roles", async reader => {
  const rows = await list<{ _roletemplateid_value?: string | null }>(reader,
    "roles?$select=roleid,_roletemplateid_value&$filter=_parentroleid_value eq null");
  const custom = rows.filter(r => !r._roletemplateid_value).length;
  return [info(`${custom} of ${rows.length} root security roles have no standard role template.`)];
});

const knowledge = source(["storage.knowledge-articles"], "knowledge articles", async reader => {
  const rows = await list<{ statecode: number }>(reader, "knowledgearticles?$select=statecode");
  if (rows.some(r => !Number.isInteger(r.statecode))) return [unavailable("Some article states could not be read.")];
  const published = rows.filter(r => r.statecode === 3).length;
  const drafts = rows.filter(r => r.statecode === 0).length;
  const detail = `${rows.length} knowledge articles, ${published} published and ${drafts} in draft.`;
  return [rows.length && !published ? result(detail, "Review the drafts and publish approved articles.", true) : info(detail)];
});

interface Solution {
  uniquename: string;
  ismanaged: boolean;
  publisherid?: Publisher;
  modifiedon?: string;
  installedon?: string;
}
const solutions = source(["configuration.installed-solutions", "configuration.unmanaged-solutions"],
  "visible solutions and publishers", async (reader, _, context) => {
    const rows = await list<Solution>(reader,
      "solutions?$select=uniquename,ismanaged,modifiedon,installedon&$expand=publisherid($select=uniquename,friendlyname,customizationprefix)&$filter=isvisible eq true");
    const custom = rows.filter(r => !["Default", "Active", "Basic"].includes(r.uniquename) && !microsoftPublisher(r.publisherid));
    if (custom.some(r => !r.uniquename || typeof r.ismanaged !== "boolean" || !r.publisherid?.uniquename))
      throw new Error("Incomplete publisher or solution metadata");
    const unmanaged = custom.filter(r => !r.ismanaged).length;
    const publishers = new Set(custom.map(r => r.publisherid!.uniquename)).size;
    const stale = custom.filter(r => Date.now() - Date.parse(r.modifiedon ?? r.installedon ?? "") > 30 * 86400000).length;
    const summary = `${custom.length} non-Microsoft solutions from ${publishers} publishers. ${custom.length - unmanaged} managed and ${unmanaged} unmanaged.`;
    const detail = `${unmanaged} unmanaged solutions excluding Microsoft and default solutions.`;
    return [info(summary + (context.production ? ` ${stale} last changed over 30 days ago.` : "")),
      context.production ? result(detail, "Deploy managed solutions from source control or a pipeline. Move direct changes back to development.", false, unmanaged > 0) : info(detail)];
  });

interface AuditSettings { isauditenabled?: boolean; isuseraccessauditenabled?: boolean; auditretentionperiodv2?: number }
const auditing = source(["security.auditing"], "organisation audit settings", async (reader, _, context) => {
  const [row] = await list<AuditSettings>(reader, "organizations?$select=isauditenabled,isuseraccessauditenabled,auditretentionperiodv2");
  if (typeof row?.isauditenabled !== "boolean") return [unavailable("The organisation audit setting was not returned.")];
  const days = row.auditretentionperiodv2;
  const retention = days == null ? "unknown" : days < 0 ? "indefinite" : days + " days";
  const access = row.isuseraccessauditenabled == null ? "unknown" : row.isuseraccessauditenabled ? "on" : "off";
  return [result(`Auditing is ${row.isauditenabled ? "on" : "off"}. Sign-in logging: ${access}. Retention: ${retention}.`,
    "Enable auditing for important tables and agree a retention period.", !row.isauditenabled, !row.isauditenabled && !!context.production)];
});

// Dataverse can return translated labels or bare option numbers. Never infer a pass from an unknown status.
const rules = source(["microsoft.microsoft-health-rule-sets"], "Solution Health Hub analysis results", async reader => {
  const rows = await list<Record<string, unknown>>(reader, "msdyn_analysisresults?$orderby=createdon desc", 2000);
  if (!rows.length) return [unavailable("Run the rule sets in Solution Health Hub, then repeat this review.")];
  const seen = new Set<string>();
  let failed = 0, warnings = 0;
  for (const row of rows) {
    const formatted = (key: string) => row[key + "@OData.Community.Display.V1.FormattedValue"];
    const id = row._msdyn_solutionhealthruleid_value || formatted("_msdyn_solutionhealthruleid_value") || row.msdyn_name;
    if (typeof id !== "string" || !id) return [unavailable("A rule identifier is missing.")];
    if (seen.has(id)) continue;
    seen.add(id);
    const status = ["msdyn_resulttype", "msdyn_severity", "statuscode"]
      .map(k => formatted(k) || row[k]).find(v => typeof v === "string" && v);
    if (typeof status !== "string") return [unavailable("The rule result labels could not be read.")];
    if (/fail|error/i.test(status)) failed++;
    else if (/warn/i.test(status)) warnings++;
    else if (!/^(pass(ed)?|success(ful)?|succeeded|ok)$/i.test(status)) return [unavailable("An unrecognised rule result was returned.")];
  }
  const detail = `Latest results for ${seen.size} Microsoft rules. ${failed} failed and ${warnings} raised warnings.`;
  return [failed ? result(detail, "Review the failed rules in Solution Health Hub.", true) : warnings ? info(detail) : result(detail, "", false)];
});

export const inventorySources = [apps, roles, knowledge, solutions, auditing, rules];
