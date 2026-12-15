/**
 * Demo mode's SharePoint: made-up answers for the Graph calls about sites and drives, and for SharePoint's
 * own REST API on example.sharepoint.com, for Sample Housing Trust's three sites (Projects, HR, Board).
 * The shapes are the ones src/core/sharepoint.ts reads. Untidy on purpose: an "Anyone" link, a guest owner,
 * folders with their own permissions, a site near its storage limit and one nobody has used for months.
 *
 * Where it's used: src/demo/demofetch.ts.
 */

type Body = Record<string, unknown>;

const HOST = "example.sharepoint.com";
const GB = 1024 ** 3;
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

const SITES = [
  { key: "projects", path: "/sites/Projects", name: "Projects", id: `${HOST},1,w1`, group: "g-projects", usedGb: 92, quotaGb: 100, lastActive: -1, files: 18_400 },
  { key: "hr", path: "/sites/HR", name: "HR", id: `${HOST},2,w2`, group: "g-hr", usedGb: 41, quotaGb: 100, lastActive: -2, files: 6_200 },
  { key: "board", path: "/sites/Board", name: "Board", id: `${HOST},3,w3`, group: "", usedGb: 3, quotaGb: 25, lastActive: -140, files: 310 }
];
const siteOf = (s: string) => SITES.find((x) => s.toLowerCase().includes(x.path.toLowerCase()) || s.includes(x.id) || s.includes(x.group || "-none-"));
const person = (name: string, guest = false) => {
  const mail = guest ? `${name.split(" ")[0]!.toLowerCase()}@partner.example` : `${name.toLowerCase().replace(/[^a-z]+/g, ".")}@example.com`;
  return { Title: name, Email: mail, PrincipalType: 1, LoginName: guest ? `i:0#.f|membership|${mail.replace("@", "_")}#ext#@example.onmicrosoft.com` : `i:0#.f|membership|${mail}` };
};

/** The tenant's usage report (Graph returns CSV). */
function usageCsv(): string {
  const head = "Report Refresh Date,Site Id,Site URL,Owner Display Name,Is Deleted,Last Activity Date,File Count,Active File Count,Page View Count,Visited Page Count,Storage Used (Byte),Storage Allocated (Byte),Root Web Template,Owner Principal Name,Report Period";
  const rows = SITES.map((s, i) => [day(-1), `s${i}`, `https://${HOST}${s.path}`, "Sam Example", "False", day(s.lastActive), s.files, Math.round(s.files / 40), s.lastActive < -30 ? 0 : 900 - i * 200, s.lastActive < -30 ? 0 : 120, s.usedGb * GB, s.quotaGb * GB, s.group ? "Group" : "Team Site", "sam.example@example.com", 30].join(","));
  return [head, ...rows].join("\r\n");
}

/** Answers a Graph GET about SharePoint (path with query, decoded). A string is sent as CSV. Undefined when unknown. */
export function demoSpGraph(path: string): Body | string | undefined {
  if (path.startsWith("/v1.0/sites/root")) return { siteCollection: { hostname: HOST }, webUrl: `https://${HOST}` };
  if (path.startsWith("/v1.0/admin/sharepoint/settings")) return { sharingCapability: "externalUserAndGuestSharing", sharingAllowedDomainList: ["partner.example"], sharingBlockedDomainList: [], isResharingByExternalUsersEnabled: true };
  if (path.includes("getSharePointSiteUsageDetail")) return usageCsv();
  if (path.startsWith("/v1.0/sites?search=")) return { value: SITES.map((s) => ({ id: s.id, displayName: s.name, name: s.name, webUrl: `https://${HOST}${s.path}`, lastModifiedDateTime: day(s.lastActive) + "T09:00:00Z" })) };
  const m = /^\/v1\.0\/sites\/[^:/]+:(\/sites\/[^:]+):/.exec(path);
  if (m) {
    const s = siteOf(m[1]!);
    return s ? { id: s.id, displayName: s.name, name: s.name, webUrl: `https://${HOST}${s.path}`, createdDateTime: "2022-03-01T09:00:00Z", lastModifiedDateTime: day(s.lastActive) + "T09:00:00Z" } : undefined;
  }
  const drives = /^\/v1\.0\/sites\/([^/]+)\/drives/.exec(path);
  if (drives) {
    const s = siteOf(drives[1]!);
    return s ? { value: [{ id: `d-${s.key}`, name: "Documents", webUrl: `https://${HOST}${s.path}/Shared Documents`, driveType: "documentLibrary" }] } : { value: [] };
  }
  const drive = /^\/v1\.0\/drives\/d-(\w+)\/(.*)$/.exec(path);
  if (drive) {
    const s = SITES.find((x) => x.key === drive[1]);
    const rest = drive[2]!;
    if (!s) return undefined;
    if (rest.startsWith("root?") || rest === "root") return { size: s.usedGb * GB };
    if (rest.startsWith("root/children")) return { value: [
      { id: `${s.key}-f1`, name: s.key === "hr" ? "Payroll" : "Archive", size: Math.round(s.usedGb * 0.6 * GB), folder: { childCount: 14 } },
      { id: `${s.key}-f2`, name: s.key === "hr" ? "Policies" : "Current", size: Math.round(s.usedGb * 0.35 * GB), folder: { childCount: 6 } },
      { id: `${s.key}-x1`, name: "Read me.docx", size: 48_000, file: {} }
    ] };
    if (/^items\/[\w-]+\/children/.test(rest)) return { value: [{ id: `${s.key}-f11`, name: "2026", size: Math.round(s.usedGb * 0.3 * GB), folder: { childCount: 4 } }, { id: `${s.key}-f12`, name: "2025", size: Math.round(s.usedGb * 0.2 * GB), folder: { childCount: 9 } }] };
    if (/permissions/.test(rest)) {
      if (s.key === "hr" && /Payroll/.test(rest)) return { value: [
        { roles: ["read"], link: { scope: "anonymous", type: "view" } },
        { roles: ["write"], grantedToV2: { siteUser: { displayName: "Pat Partner", email: "pat@partner.example", loginName: "i:0#.f|membership|pat_partner.example#ext#@example.onmicrosoft.com" } } }
      ] };
      return { value: [{ roles: ["read"], link: { scope: "organization", type: "view" } }] };
    }
    return { value: [] };
  }
  const grp = /^\/v1\.0\/groups\/(g-\w+)\/(owners|members)/.exec(path);
  if (grp) {
    const owners = grp[2] === "owners";
    return { value: owners
      ? [{ id: "u1", displayName: "Sam Example", userPrincipalName: "sam.example@example.com", mail: "sam.example@example.com", userType: "Member" }]
      : ["Alex Sample", "Jo Placeholder", "Chris Demo", "Kim Fictional"].map((n, i) => ({ id: `u${i + 2}`, displayName: n, userPrincipalName: `${n.toLowerCase().replace(/[^a-z]+/g, ".")}@example.com`, userType: "Member" })) };
  }
  return undefined;
}

/** Answers a SharePoint REST GET on example.sharepoint.com (path with query, decoded). Undefined when unknown. */
export function demoSpRest(path: string): Body | undefined {
  const s = siteOf(path);
  if (!s) return undefined;
  const api = path.slice(path.toLowerCase().indexOf("/_api/"));
  if (api === "/_api/site") return { GroupId: s.group || "00000000-0000-0000-0000-000000000000", ReadOnly: false, LockIssue: null, ShareByLinkEnabled: true, SensitivityLabelInfo: s.key === "board" ? { Id: "lbl-1", DisplayName: "Confidential" } : { Id: "00000000-0000-0000-0000-000000000000", DisplayName: "" } };
  if (api === "/_api/site/usage") return { Storage: s.usedGb * GB, StoragePercentageUsed: s.usedGb / s.quotaGb };
  if (api.includes("AssociatedOwnerGroup/Users")) return { value: s.key === "hr" ? [person("Sam Example"), person("Pat Partner", true)] : [person("Sam Example"), { Title: "System Account", LoginName: "SHAREPOINT\\system", PrincipalType: 1 }] };
  if (api.includes("AssociatedMemberGroup/Users")) return { value: [person("Alex Sample"), person("Jo Placeholder"), person("Chris Demo")] };
  if (api.includes("AssociatedVisitorGroup/Users")) return { value: s.key === "projects" ? [{ Title: "Everyone except external users", LoginName: "c:0-.f|rolemanager|spo-grid-all-users/x", PrincipalType: 4 }] : [person("Kim Fictional")] };
  if (api.includes("SiteUsers?$filter=IsSiteAdmin")) return { value: [person("Sam Example")] };
  const listId = `1111111${SITES.indexOf(s)}-1111-1111-1111-111111111111`;
  if (api.startsWith("/_api/web/lists?")) return { value: [{ Id: listId, Title: "Documents", BaseTemplate: 101, Hidden: false, ItemCount: s.files, RootFolder: { ServerRelativeUrl: `${s.path}/Shared Documents` } }] };
  if (/\/items\?/.test(api)) return { value: [
    { Id: 1, FileRef: `${s.path}/Shared Documents/${s.key === "hr" ? "Payroll" : "Archive"}`, FSObjType: 1, HasUniqueRoleAssignments: s.key !== "board" },
    { Id: 2, FileRef: `${s.path}/Shared Documents/${s.key === "hr" ? "Policies" : "Current"}`, FSObjType: 1, HasUniqueRoleAssignments: false },
    { Id: 3, FileRef: `${s.path}/Shared Documents/Current/Old drafts`, FSObjType: 1, HasUniqueRoleAssignments: s.key === "projects" }
  ] };
  if (/\/items\(\d+\)\/RoleAssignments/.test(api)) return { value: [
    { Member: { Title: `${s.name} Owners`, LoginName: `${s.name} Owners`, PrincipalType: 8 }, RoleDefinitionBindings: [{ Name: "Full Control" }] },
    ...(s.key === "hr" ? [{ Member: { ...person("Pat Partner", true) }, RoleDefinitionBindings: [{ Name: "Edit" }] }] : []),
    { Member: person("Robin Mock"), RoleDefinitionBindings: [{ Name: "Read" }] }
  ] };
  return undefined;
}

/** True for the demo's SharePoint host. */
export const isDemoSpHost = (host: string) => host === HOST;
