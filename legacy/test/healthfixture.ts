import { fakeFetch } from "./helpers.js";
import { zipStore } from "../src/core/docx.js";

const ADMIN_T = "627090ff-40a3-4053-8790-584edc5be201";
const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");
export const NOW = new Date("2026-11-02T12:00:00Z");
const u16 = (t: string) => Buffer.from(t, "utf16le");
/** Stand-ins for compiled plugin files: the strings a real .NET assembly would carry. */
const DLL_SECRET = Buffer.concat([Buffer.from("MZ\0\0.NETFramework,Version=v4.6.2\0Example.Plugins\0"), u16("DefaultEndpointsProtocol=https;AccountName=examplestore;AccountKey=abcdefghijklmnopqrstuvwxyz0123456789ABCD==\0"), u16("https://api.example-erp.net/v1/orders\0https://org.crm11.dynamics.com/api/data\0http://schemas.microsoft.com/xrm/2011\0")]);
const DLL_OLD = Buffer.from("MZ\0\0.NETFramework,Version=v4.5.2\0Microsoft.IdentityModel.Clients.ActiveDirectory\0");
const DLL_PKG = Buffer.from("MZ\0\0.NETFramework,Version=v4.7.1\0Example.Packaged\0");
const FORM_XML = `<form>${"<tab name='t'></tab>".replace("<tab", "<tab ").repeat(12)}<events><event name="onload">${'<Handler functionName="f" />'.repeat(2)}</event></events></form>`;
const ago = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();

/** A small but untidy environment: something for most checks to find. */
export function messyEnvironment() {
  return fakeFetch((c) => {
    const u = decodeURIComponent(c.url);
    if (c.method !== "GET") return { status: 500, body: { error: { message: "health check must not write" } } };
    // ---- the checks in healthmore.ts
    if (u.includes("usersettingscollection?")) return { body: { value: [{ systemuserid: "u9", issendasallowed: true }, { systemuserid: "gone", issendasallowed: true }] } };
    if (u.includes("pluginassemblies?"))
      return { body: { value: [
        { pluginassemblyid: "pa1", name: "Example.Plugins", version: "1.0.0.0", isolationmode: 2, sourcetype: 0, ismanaged: false, publickeytoken: "1234567890abcdef", solutionid: "s1" }, // NOSONAR: a version number, not an IP address
        { pluginassemblyid: "pa2", name: "Example.Legacy", version: "2.0.0.0", isolationmode: 1, sourcetype: 0, ismanaged: true, publickeytoken: "1234567890abcdef" }, // NOSONAR: a version number, not an IP address
        { pluginassemblyid: "pa3", name: "Example.Packaged", version: "1.0.0", isolationmode: 2, sourcetype: 0, ismanaged: true, _packageid_value: "pk1" },
        { pluginassemblyid: "pam", name: "Microsoft.Crm.ObjectModel", isolationmode: 1, sourcetype: 0, publickeytoken: "31bf3856ad364e35" }
      ] } };
    if (u.includes("pluginassemblies(pa1)")) return { body: { content: DLL_SECRET.toString("base64") } };
    if (u.includes("pluginassemblies(pa2)")) return { body: { content: DLL_OLD.toString("base64") } };
    if (u.includes("pluginpackages(pk1)")) return { body: { uniquename: "fp_ExamplePackage", content: zipStore([["Example.Packaged.nuspec", "<package/>"], ["lib/net471/Example.Packaged.dll", DLL_PKG]]).toString("base64") } };
    if (u.includes("sdkmessageprocessingsteps?") && u.includes("asyncautodelete")) {
      const st = (id: string, name: string, msg: string, table: string, extra: Record<string, unknown>) => ({ sdkmessageprocessingstepid: id, name, mode: 0, stage: 40, statecode: 0, asyncautodelete: true, sdkmessageid: { name: msg }, sdkmessagefilterid: { primaryobjecttypecode: table }, plugintypeid: { typename: "Example.Plugins.Handler" }, ...extra });
      return { body: { value: [
        st("d1", "Notify ERP: Create of account", "Create", "account", { mode: 1, asyncautodelete: false, configuration: "Server=erp;User=svc;Password=hunter22;" }),
        st("d2", "Audit: Update of contact", "Update", "contact", { impersonatinguserid: { fullname: "Leaver Larry", isdisabled: true } }),
        st("d3", "Email stamp: Create of email", "Create", "email", {}),
        st("d4", "Twice: Update of lead", "Update", "lead", {}),
        st("d5", "Twice again: Update of lead", "Update", "lead", {}),
        st("d6", "Old step", "Update", "account", { statecode: 1 }),
        st("dm", "Microsoft step", "Update", "incident", { plugintypeid: { typename: "Microsoft.Dynamics.Thing" } })
      ] } };
    }
    if (u.includes("sdkmessageprocessingstepimages?")) return { body: { value: [{ name: "pre", attributes: "", _sdkmessageprocessingstepid_value: "d3" }, { name: "fine", attributes: "name", _sdkmessageprocessingstepid_value: "d2" }] } };
    if (u.includes("serviceendpoints?"))
      return { body: { value: [
        { name: "Order webhook", contract: 8, authtype: 6, url: "https://fn-example-orders.azurewebsites.net/api/orders" },
        { name: "Events queue", contract: 2, authtype: 2, namespaceaddress: "sb://example-bus.servicebus.windows.net/", path: "events" }
      ] } };
    if (u.includes("customapis?")) return { body: { value: [{ uniquename: "fp_Recalculate", displayname: "Recalculate", executeprivilegename: null, isprivate: false }, { uniquename: "fp_Secure", executeprivilegename: "prvWriteAccount" }, { uniquename: "msdyn_Thing", executeprivilegename: null }] } };
    if (u.includes("mailboxes?"))
      return { body: { value: [
        { name: "Sales inbox", emailaddress: "sales@example.com", emailrouteraccessapproval: 1, incomingemaildeliverymethod: 2, outgoingemaildeliverymethod: 2, incomingemailstatus: 2, outgoingemailstatus: 1 },
        { name: "New starter", emailaddress: "new@example.com", emailrouteraccessapproval: 2, incomingemaildeliverymethod: 2, outgoingemaildeliverymethod: 2, incomingemailstatus: 0, outgoingemailstatus: 0 },
        { name: "Fine", emailaddress: "fine@example.com", emailrouteraccessapproval: 1, incomingemaildeliverymethod: 2, outgoingemaildeliverymethod: 2, incomingemailstatus: 1, outgoingemailstatus: 1 }
      ] } };
    if (/\/organizations$/.test(u)) return { body: { value: [{ organizationid: "o", inactivitytimeoutenabled: false, sessiontimeoutenabled: true, sessiontimeoutinmins: 1440, enableipbasedfirewallrule: false, blockedattachments: "ade;adp;app;exe;bat;cmd", enabletdsendpoint: true }] } };
    if (u.includes("systemforms?")) return { body: { value: [{ formid: "f1", name: "Project main", objecttypecode: "fp_project", ismanaged: false }] } };
    if (u.includes("systemforms(f1)")) return { body: { formxml: FORM_XML } };
    if (u.includes("EntityDefinitions(LogicalName='fp_project')/Attributes")) return { body: { value: [...Array.from({ length: 420 }, () => ({ AttributeType: "String" })), ...Array.from({ length: 41 }, () => ({ AttributeType: "Lookup" }))] } };
    if (/EntityDefinitions\(LogicalName='[a-z_]+'\)\/Attributes/.test(u)) return { body: { value: [{ AttributeType: "String" }] } };
    if (u.includes("duplicaterules?")) return { body: { value: [{ name: "Accounts with the same name", baseentityname: "account", statecode: 1 }] } };
    if (u.includes("bulkdeleteoperations?")) return { body: { value: [{ name: "Clear completed jobs", isrecurring: true, failurecount: 12, successcount: 4000, nextrun: "2026-11-03T02:00:00Z" }] } };
    if (u.includes("systemusers?") && u.includes("islicensed eq true")) return { body: { value: [{ fullname: "Leaver Larry", domainname: "larry@example.com" }] } };
    if (u.includes("connectionreferences?") && u.includes("owninguser")) return { body: { value: [{ connectionreferencelogicalname: "fp_sap", connectionreferencedisplayname: "SAP", connectorid: "/providers/x/apis/shared_sap", owninguser: { fullname: "Leaver Larry", isdisabled: true } }, { connectionreferencelogicalname: "fp_mail", connectorid: "/x/shared_office365", owninguser: { fullname: "Sales Sam", isdisabled: false, applicationid: null } }] } };
    if (u.startsWith("https://graph.microsoft.com/v1.0/applications?$top=1")) return { body: { value: [{ appId: "x" }] } };
    if (u.startsWith("https://graph.microsoft.com/v1.0/applications?$filter=appId eq '11111111-2222-3333-4444-555555555555'"))
      return { body: { value: [{ displayName: "SAP integration", passwordCredentials: [{ displayName: "prod", startDateTime: "2024-11-20T00:00:00Z", endDateTime: "2026-11-20T00:00:00Z" }], keyCredentials: [] }] } };
    if (u.includes("RetrieveTotalRecordCount")) {
      const names = /\[([^\]]*)\]/.exec(u)![1]!.split(",").map((x) => x.replace(/'/g, ""));
      const counts: Record<string, number> = { asyncoperation: 1_200_000, workflowlog: 300_000, plugintracelog: 5_000, principalobjectaccess: 2_000_000, fp_project: 1200, fp_oldthing: 0, knowledgearticle: 3 };
      return { body: { EntityRecordCountCollection: { Keys: names, Values: names.map((n) => counts[n] ?? 0) } } };
    }
    if (u.includes("asyncoperations?"))
      return { body: { value: [
        { asyncoperationid: "a1", name: "Old notify", operationtype: 10, "operationtype@OData.Community.Display.V1.FormattedValue": "Workflow", statuscode: 31, statecode: 3, message: "Object reference not set", createdon: ago(30) },
        { asyncoperationid: "a3", name: "Calculate rollup", operationtype: 57, statuscode: 31, statecode: 3, createdon: ago(20) },
        { asyncoperationid: "a4", name: "Case routing (Microsoft)", operationtype: 10, statuscode: 31, statecode: 3, createdon: ago(21) },
        { asyncoperationid: "a2", name: "Import", operationtype: 5, "operationtype@OData.Community.Display.V1.FormattedValue": "Import", statuscode: 10, statecode: 1, createdon: ago(50) }
      ] } };
    if (u.includes("flowruns?"))
      return { body: { value: [
        ...Array.from({ length: 8 }, (_, i) => ({ flowrunid: `r${i}`, name: `r${i}`, status: "Succeeded", starttime: ago(i + 1), duration: 2_000_000, _workflow_value: "f1" })),
        ...Array.from({ length: 30 }, (_, i) => ({ flowrunid: `m${i}`, name: `m${i}`, status: "Failed", starttime: ago(i + 1), duration: 1000, errormessage: "Microsoft flow failed", _workflow_value: "msf1" })),
        { flowrunid: "rx", name: "rx", status: "Failed", starttime: ago(2), duration: 1000, errormessage: "Bad gateway", _workflow_value: "f1" },
        { flowrunid: "ry", name: "ry", status: "Failed", starttime: ago(3), duration: 1000, errormessage: "Bad gateway", _workflow_value: "f1" }
      ] } };
    if (u.includes("plugintracelogsetting")) return { body: { value: [{ organizationid: "o", plugintracelogsetting: 2 }] } };
    if (u.includes("plugintracelogs?"))
      return { body: { value: [
        { plugintracelogid: "pm", typename: "Microsoft.Dynamics.Service.Plugins.CaseRouting", messagename: "Create", primaryentity: "incident", exceptiondetails: "Boom", createdon: ago(4), performanceexecutionduration: 90_000, mode: 0 },
        { plugintracelogid: "p1", typename: "Example.Plugins.AccountSync", messagename: "Update", primaryentity: "account", exceptiondetails: "Timeout", createdon: ago(4), performanceexecutionduration: 75_000, mode: 0 }
      ] } };
    if (u.includes("isauditenabled")) return { body: { value: [{ organizationid: "o", isauditenabled: false, isuseraccessauditenabled: false, auditretentionperiodv2: -1 }] } };
    if (u.includes("workflows?"))
      return { body: { value: [
        { workflowid: "w1", name: "Old notify", category: 0, mode: 0, statecode: 1, primaryentity: "contact" },
        { workflowid: "w2", name: "Validate on save", category: 0, mode: 1, statecode: 1, primaryentity: "account" },
        { workflowid: "w3", name: "Ask a question", category: 1, statecode: 1 },
        { workflowid: "msf1", name: "Customer Service: route cases", category: 5, statecode: 1, solutionid: "ms1", owninguser: { fullname: "SYSTEM", isdisabled: true, applicationid: null } },
        { workflowid: "msw1", name: "Case routing (Microsoft)", category: 0, mode: 1, statecode: 1, primaryentity: "incident", solutionid: "ms1" },
        { workflowid: "f1", name: "Sync to SAP", category: 5, statecode: 1, owninguser: { fullname: "Leaver Larry", isdisabled: true, applicationid: null } }
      ] } };
    if (u.includes("sdkmessageprocessingsteps?"))
      return { body: { value: [
        { sdkmessageprocessingstepid: "s1", name: "AccountSync: Update of account", mode: 0, stage: 40, statecode: 0, filteringattributes: null, sdkmessageid: { name: "Update" }, sdkmessagefilterid: { primaryobjecttypecode: "account" }, plugintypeid: { typename: "Example.Plugins.AccountSync" } },
        { sdkmessageprocessingstepid: "sm", name: "Microsoft step", mode: 0, stage: 40, statecode: 0, filteringattributes: null, sdkmessageid: { name: "Update" }, sdkmessagefilterid: { primaryobjecttypecode: "incident" }, plugintypeid: { typename: "Microsoft.Dynamics.Service.Plugins.CaseUpdate" } },
        { sdkmessageprocessingstepid: "s2", name: "Mask: RetrieveMultiple of contact", mode: 0, stage: 40, statecode: 0, sdkmessageid: { name: "RetrieveMultiple" }, sdkmessagefilterid: { primaryobjecttypecode: "contact" } }
      ] } };
    if (/systemusers\([0-9a-f-]+\)\?\$select=fullname,domainname$/.test(u)) return { body: { fullname: "Admin", domainname: "admin@example.com" } };
    if (u.includes("systemusers?"))
      return { body: { value: [
        ...Array.from({ length: 5 }, (_, i) => ({ systemuserid: `u${i}`, fullname: `Admin ${i}`, domainname: `admin${i}@example.com`, accessmode: 0, systemuserroles_association: [{ name: "System Administrator", _roletemplateid_value: ADMIN_T }] })),
        { systemuserid: "u9", fullname: "Sales Sam", domainname: "alex@example.com", accessmode: 0, systemuserroles_association: [{ name: "Salesperson" }] },
        { systemuserid: "app", fullname: "# SAP integration", applicationid: "11111111-2222-3333-4444-555555555555", accessmode: 4, systemuserroles_association: [{ name: "System Administrator", _roletemplateid_value: ADMIN_T }] }
      ] } };
    if (u.includes("teams?")) return { body: { value: [{ teamid: "t1", name: "IT Admins (Entra)", teamtype: 2, teamroles_association: [{ name: "System Administrator", _roletemplateid_value: ADMIN_T }] }] } };
    if (u.includes("roles?"))
      return { body: { value: [
        { roleid: "aaaaaaaa-0000-0000-0000-000000000001", name: "System Administrator", _roletemplateid_value: ADMIN_T },
        { roleid: "aaaaaaaa-0000-0000-0000-000000000002", name: "Super Sales", _roletemplateid_value: null }
      ] } };
    if (u.includes("RetrieveRolePrivilegesRole(RoleId=aaaaaaaa-0000-0000-0000-000000000001)"))
      return { body: { RolePrivileges: Array.from({ length: 10 }, (_, i) => ({ PrivilegeName: `prvThing${i}`, PrivilegeId: `p${i}`, Depth: "Global" })) } };
    if (u.includes("RetrieveRolePrivilegesRole("))
      return { body: { RolePrivileges: [
        ...Array.from({ length: 8 }, (_, i) => ({ PrivilegeName: `prvThing${i}`, PrivilegeId: `p${i}`, Depth: "Global" })),
        { PrivilegeName: "prvActOnBehalfOfAnotherUser", PrivilegeId: "x1", Depth: "Global" },
        { PrivilegeName: "prvDeleteAccount", PrivilegeId: "x2", Depth: "Global" }
      ] } };
    if (u.includes("solutions?"))
      return { body: { value: [
        { solutionid: "ms1", uniquename: "msdynce_CustomerService", friendlyname: "Customer Service", version: "9.2", ismanaged: true, publisherid: { uniquename: "MicrosoftCorporation", friendlyname: "Microsoft Corporation", customizationprefix: "msdyn" } },
        { solutionid: "s1", uniquename: "CoreSolution", friendlyname: "Example Core", version: "1.0.0.0", ismanaged: false, publisherid: { uniquename: "example", friendlyname: "Example", customizationprefix: "fp" } }, // NOSONAR: a version number, not an IP address
        { solutionid: "s3", uniquename: "msnfp_FundraisingandEngagement", friendlyname: "Fundraising and Engagement", version: "1.3", ismanaged: true, modifiedon: "2025-01-01T00:00:00Z", publisherid: { uniquename: "msnfp", friendlyname: "Fundraising and Engagement", customizationprefix: "msnfp" } },
        { solutionid: "s4", uniquename: "LoqateDynamics365Integration", friendlyname: "Loqate Dynamics 365 Integration", version: "3.2.1", ismanaged: true, modifiedon: "2026-10-01T00:00:00Z", publisherid: { uniquename: "loqate", friendlyname: "Loqate", customizationprefix: "lqt" } },
        { solutionid: "s2", uniquename: "QuickFix", friendlyname: "Quick fix", version: "1.0", ismanaged: false, publisherid: { uniquename: "DefaultPublisher", friendlyname: "Default Publisher", customizationprefix: "new" } }
      ] } };
    if (u.includes("environmentvariabledefinitions"))
      return { body: { value: [{ environmentvariabledefinitionid: "dm", schemaname: "msdyn_CopilotEndpoint", type: 100000000, defaultvalue: null, environmentvariabledefinition_environmentvariablevalue: [] }, { environmentvariabledefinitionid: "d1", schemaname: "fp_ApiUrl", type: 100000000, defaultvalue: null, environmentvariabledefinition_environmentvariablevalue: [] }, { environmentvariabledefinitionid: "d2", schemaname: "fp_ErpApiKey", type: 100000000, defaultvalue: "Ocp-Apim-Subscription-Key: 0123456789abcdef0123456789abcdef", environmentvariabledefinition_environmentvariablevalue: [] }] } };
    if (u.includes("connectionreferences")) return { body: { value: [{ connectionreferenceid: "c1", connectionreferencelogicalname: "fp_sap", connectorid: "/x/shared_sap", connectionid: null }] } };
    if (u.includes("EntityDefinitions?")) return { body: { value: [{ LogicalName: "fp_project" }, { LogicalName: "fp_oldthing" }, { LogicalName: "msdyn_thing" }] } };
    if (u.includes("webresourceset?"))
      return { body: { value: [{ webresourceid: "aaaaaaaa-1111-0000-0000-000000000001", name: "fp_/scripts/account.js" }, { webresourceid: "aaaaaaaa-1111-0000-0000-000000000002", name: "msdyn_/core.js" }] } };
    if (u.includes("webresourceset("))
      return { body: { content: b64(`function onLoad() {\n  var name = Xrm.Page.getAttribute("name");\n  var req = new XMLHttpRequest();\n  req.open("GET", "https://example.crm11.dynamics.com/XRMServices/2011/OrganizationData.svc/AccountSet", false);\n  var apiKey = "abcd1234efgh5678";\n  // Xrm.Page in a comment only\n}`) } };
    if (u.includes("appmodules?")) return { body: { value: [{ name: "Sales app", uniquename: "fp_SalesApp" }, { name: "Sales Hub", uniquename: "msdynce_saleshub" }, { name: "Customer Service Hub", uniquename: "msdynce_CustomerServiceHub" }] } };
    if (u.includes("EntityDefinitions(LogicalName='fp_project')?$select=PrimaryNameAttribute")) return { body: { PrimaryNameAttribute: "fp_name", EntitySetName: "fp_projects", DisplayName: { UserLocalizedLabel: { Label: "Project" } } } };
    if (u.includes("fp_projects?$select=fp_name&$filter=fp_name eq null")) return { body: { "@odata.count": 37, value: [{}] } };
    if (u.includes("knowledgearticles?")) return { body: { value: [{ statecode: 0 }, { statecode: 0 }, { statecode: 0 }] } };
    if (u.includes("msdyn_analysisresults?"))
      return { body: { value: [
        { msdyn_name: "r1", "msdyn_resulttype@OData.Community.Display.V1.FormattedValue": "Failed", msdyn_resulttype: 2, "_msdyn_solutionhealthruleid_value@OData.Community.Display.V1.FormattedValue": "CheckIfSdkMessageProcessingStepsAreActive", "_msdyn_solutionhealthrulesetid_value@OData.Community.Display.V1.FormattedValue": "Marketing", msdyn_message: "36 SDK message processing steps are disabled" },
        { msdyn_name: "r2", "msdyn_resulttype@OData.Community.Display.V1.FormattedValue": "Warning", "_msdyn_solutionhealthruleid_value@OData.Community.Display.V1.FormattedValue": "SalesFormsInActiveLayer", "_msdyn_solutionhealthrulesetid_value@OData.Community.Display.V1.FormattedValue": "Sales Health", msdyn_message: "'Information' sales form found in active layer" },
        { msdyn_name: "r3", "msdyn_resulttype@OData.Community.Display.V1.FormattedValue": "Passed", "_msdyn_solutionhealthruleid_value@OData.Community.Display.V1.FormattedValue": "SomethingFine", msdyn_message: "ok" },
        { msdyn_name: "r1-old", "msdyn_resulttype@OData.Community.Display.V1.FormattedValue": "Failed", "_msdyn_solutionhealthruleid_value@OData.Community.Display.V1.FormattedValue": "CheckIfSdkMessageProcessingStepsAreActive", msdyn_message: "older run" }
      ] } };
    if (u.includes("RetrieveCurrentOrganization")) return { body: { Detail: { EnvironmentId: "e" } } };
    return undefined;
  });
}

