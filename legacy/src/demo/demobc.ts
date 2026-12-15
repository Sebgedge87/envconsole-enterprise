/**
 * Demo mode's Business Central: made-up answers for api.businesscentral.dynamics.com (the admin center API
 * and each environment's own API), for Example Manufacturing's Production and Sandbox. The shapes are the
 * ones src/core/businesscentral.ts reads. Untidy on purpose: SUPER handed out, a development extension,
 * a failed job queue entry and an app update waiting, so the Business Central checks find something.
 *
 * Where it's used: src/demo/demofetch.ts.
 */

type Body = Record<string, unknown>;

const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();

const ENVS = [
  { name: "Production", type: "Production", countryCode: "GB", applicationVersion: "26.0.5", status: "Active", webClientLoginUrl: "https://businesscentral.dynamics.com/example.com/Production" },
  { name: "Sandbox", type: "Sandbox", countryCode: "GB", applicationVersion: "26.1.1", status: "Active", webClientLoginUrl: "https://businesscentral.dynamics.com/example.com/Sandbox" }
];

const COMPANIES = [{ id: "c1", displayName: "Example Manufacturing Ltd" }, { id: "c2", displayName: "Example Manufacturing (Test)" }];

function users(level: number): Body[] {
  const names = ["Sam Example", "Alex Sample", "Jo Placeholder", "Chris Demo", "Pat Testcase", "Robin Mock", "Lee Stand-in", "Kim Fictional"];
  const supers = level >= 0.5 ? 5 : level >= 0.25 ? 3 : 2;
  return [
    ...names.map((n, i) => ({
      userSecurityId: `u${i}`, userName: n.toUpperCase().replace(/[^A-Z]+/g, ".") + "@EXAMPLE.COM", displayName: n, state: "Enabled",
      userPermissions: i < supers ? [{ roleId: "SUPER", displayName: "This role has all permissions.", company: "" }] : [{ roleId: i % 2 ? "D365 BUS FULL ACCESS" : "D365 SALES", company: "Example Manufacturing Ltd" }]
    })),
    { userSecurityId: "left", userName: "DEE.DUMMY@EXAMPLE.COM", displayName: "Dee Dummy", state: "Disabled", userPermissions: [{ roleId: "SUPER", company: "" }] }
  ];
}

/** Answers one Business Central GET (the path with its query, already decoded). Undefined when unknown. */
export function demoBc(path: string, level: number): Body | undefined {
  const p = path.split("?")[0]!;
  if (p.endsWith("/applications/BusinessCentral/environments")) return { value: ENVS };
  if (p.endsWith("/environments/usedstorage")) return { value: [{ environmentName: "Production", databaseStorageInKilobytes: Math.round((62 + level * 20) * 1_048_576) }, { environmentName: "Sandbox", databaseStorageInKilobytes: 14 * 1_048_576 }] };
  if (p.endsWith("/admin/v2.24/capacity")) return { storageInKilobytes: 100 * 1_048_576 };
  if (/environments\/Production\/apps$/.test(p)) return { value: [
    { id: "a1", name: "Example Payments Connector", publisher: "Example Partner", version: "2.0.0.0", state: "Installed" },
    { id: "a2", name: "Example EDI", publisher: "Sample Software", version: "5.3.1.0", state: "Installed" }
  ] };
  if (/environments\/Sandbox\/apps$/.test(p)) return { value: [
    { id: "a1", name: "Example Payments Connector", publisher: "Example Partner", version: "2.1.0.0", state: "Installed" },
    { id: "a2", name: "Example EDI", publisher: "Sample Software", version: "5.3.1.0", state: "Installed" }
  ] };
  if (/Production\/apps\/availableUpdates$/.test(p)) return { value: level >= 0.2 ? [{ appId: "a1", name: "Example Payments Connector", publisher: "Example Partner", version: "2.1.0.0" }] : [] };
  if (/apps\/availableUpdates$/.test(p)) return { value: [] };
  if (/Production\/updates$/.test(p)) return { value: [{ targetVersion: "26.2", available: true, selected: true, scheduleDetails: { selectedDateTime: day(9), latestSelectableDateTime: day(30) } }] };
  if (/\/updates$/.test(p)) return { value: [] };
  if (/settings\/upgrade$/.test(p)) return { preferredStartTime: "22:00", preferredEndTime: "06:00", timeZoneId: "GMT Standard Time" };
  if (p.endsWith("/api/v2.0/companies")) return { value: COMPANIES };
  if (/companies\(c\d\)\/extensions$/.test(p)) return { value: [
    { id: "e1", displayName: "Base Application", publisher: "Microsoft", versionMajor: 26, versionMinor: 0, isInstalled: true, publishedAs: " Global" },
    { id: "e2", displayName: "Example Manufacturing Customisations", publisher: "Example Partner", versionMajor: 1, versionMinor: 8, versionBuild: 2, versionRevision: 0, isInstalled: true, publishedAs: " PTE" },
    ...(level >= 0.3 ? [{ id: "e3", displayName: "Quick fix for invoices", publisher: "Default publisher", versionMajor: 1, isInstalled: true, publishedAs: " Dev" }] : [])
  ] };
  if (/companies\(c\d\)\/users/.test(p)) return { value: users(level) };
  if (/companies\(c1\)\/scheduledJobs$/.test(p)) return { value: [
    { id: "j1", description: "Post sales invoices", objectTypeToRun: "Codeunit", objectIdToRun: 80, status: level >= 0.2 ? "Error" : "Ready" },
    { id: "j2", description: "Nightly EDI import", objectTypeToRun: "Codeunit", objectIdToRun: 50120, status: "Ready" },
    { id: "j3", description: "Old stock export", objectTypeToRun: "Report", objectIdToRun: 50100, status: "On Hold", lastReadyState: day(-70) }
  ] };
  if (/companies\(c\d\)\/scheduledJobs$/.test(p)) return { value: [{ id: "j4", description: "Adjust cost", objectTypeToRun: "Report", objectIdToRun: 795, status: "Ready" }] };
  return undefined;
}
