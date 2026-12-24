/**
 * Column security and sharing: field security profiles, the people and teams they cover and the
 * columns they open; secured columns no profile opens; and records shared directly with people or
 * teams, counted by table, as an access and storage risk. Reads only.
 */
import { DATAVERSE, dataverseReader } from "../../../connectors/dataverse/index.js";
import type { Reader } from "../../../platform/connect/contract.js";
import { tablesWorkbook } from "../../../platform/documents/tableexport.js";
import { HttpError, type RouteHandler } from "../../../platform/http/server.js";
import type { ModuleManifest } from "../../../platform/kernel/manifest.js";

const F = "colsecurity";
/** Shares on one table above which it's flagged as a warning, and as a problem. */
export const SHARE_WARN = 100_000, SHARE_BAD = 1_000_000;

/** The module's manifest. */
export const COLSECURITY_MANIFEST: ModuleManifest = {
  id: "colsecurity",
  version: "1.0.0",
  name: "Column security & sharing",
  dependsOn: [],
  permissions: [{ id: "colsecurity.read", name: "See column security and sharing", description: "See field security profiles, who they cover and what they open, and how many records are shared directly. Reads only." }],
  features: [{ id: F, name: "Column security & sharing", plan: "essentials", useCases: ["colsecurity"] }],
  routes: [{ method: "GET", path: "/api/colsecurity/report", permission: "colsecurity.read", feature: F }],
  pages: [{ route: "#/colsecurity", title: "Column security & sharing", group: "Access & security", permission: "colsecurity.read", feature: F }],
  jobs: [],
  reports: [{ id: "colsecurity.report", name: "Column security & sharing", audience: "internal", formats: ["xlsx"], feature: F, description: "Field security profiles, secured columns and direct sharing by table.", page: "#/colsecurity", route: "/api/colsecurity/report", ask: { environment: "environment" } }],
  mcpTools: [],
  useCases: ["colsecurity"]
};

const str = (v: unknown) => (typeof v === "string" ? v : "");
const ALLOWED = 4;

/** One field security profile. */
export interface Profile { id: string; name: string; description: string; system: boolean; people: string[]; disabledPeople: number; teams: string[]; columns: number }
/** One secured column and what each profile allows on it. */
export interface SecuredColumn { table: string; column: string; profiles: { name: string; read: boolean; create: boolean; update: boolean }[] }
/** Direct shares on one table. */
export interface Shares { table: string; people: number; teams: number; total: number; level: "good" | "amber" | "red" }

/** Shares by table from aggregate rows (table, principal type, count). Pure. */
export function sharesByTable(rows: { t?: string; p?: string; n?: number }[]): Shares[] {
  const out = new Map<string, Shares>();
  for (const r of rows) {
    const table = r.t ?? "";
    const s = out.get(table) ?? { table, people: 0, teams: 0, total: 0, level: "good" as const };
    const n = Number(r.n ?? 0);
    if (r.p === "team") s.teams += n; else s.people += n;
    s.total += n;
    out.set(table, s);
  }
  return [...out.values()].map((s) => {
    let level: Shares["level"] = "good";
    if (s.total >= SHARE_BAD) level = "red";
    else if (s.total >= SHARE_WARN) level = "amber";
    return { ...s, level };
  }).sort((a, b) => b.total - a.total);
}

/** Field security profiles, secured columns and direct sharing in one environment. Reads only. */
export async function readColumnSecurity(dv: Reader): Promise<{ profiles: Profile[]; columns: SecuredColumn[]; unopened: string[]; shares: Shares[]; sharesCounted: boolean; sharesTotal: number | null; columnShares: number | null }> {
  const fetch = encodeURIComponent("<fetch aggregate='true'><entity name='principalobjectaccess'><attribute name='principalobjectaccessid' alias='n' aggregate='count'/><attribute name='objecttypecode' alias='t' groupby='true'/><attribute name='principaltypecode' alias='p' groupby='true'/></entity></fetch>");
  const [profiles, perms, secured, shareRows, colShares] = await Promise.all([
    dv.all<Record<string, unknown>>("fieldsecurityprofiles?$select=fieldsecurityprofileid,name,description,ismanaged&$expand=systemuserprofiles_association($select=fullname,isdisabled),teamprofiles_association($select=name)", 500),
    dv.all<Record<string, unknown>>("fieldpermissions?$select=entityname,attributelogicalname,canread,cancreate,canupdate,_fieldsecurityprofileid_value", 20000),
    dv.get<{ value: { LogicalName: string; Attributes?: { LogicalName: string }[] }[] }>("EntityDefinitions?$select=LogicalName&$expand=Attributes($select=LogicalName;$filter=IsSecured eq true)").then((r) => r.value).catch(() => null),
    dv.get<{ value: { t?: string; p?: string; n?: number }[] }>(`principalobjectaccessset?fetchXml=${fetch}`).then((r) => r.value).catch(() => null),
    dv.get<{ EntityRecordCountCollection?: { Keys?: string[]; Values?: number[] } }>("RetrieveTotalRecordCount(EntityNames=@p)?@p=['principalobjectaccess','principalobjectattributeaccess']").then((r) => {
      const k = r.EntityRecordCountCollection?.Keys ?? [], v = r.EntityRecordCountCollection?.Values ?? [];
      return new Map(k.map((key, i) => [key, v[i] ?? 0]));
    }).catch(() => new Map<string, number>())
  ]);
  const nameOf = new Map(profiles.map((p) => [str(p.fieldsecurityprofileid), str(p.name)]));
  const byColumn = new Map<string, SecuredColumn>();
  const columnsPerProfile = new Map<string, Set<string>>();
  for (const p of perms) {
    const key = `${str(p.entityname)}.${str(p.attributelogicalname)}`;
    const c = byColumn.get(key) ?? { table: str(p.entityname), column: str(p.attributelogicalname), profiles: [] };
    const pid = str(p._fieldsecurityprofileid_value);
    c.profiles.push({ name: nameOf.get(pid) ?? pid, read: p.canread === ALLOWED, create: p.cancreate === ALLOWED, update: p.canupdate === ALLOWED });
    byColumn.set(key, c);
    if (p.canread === ALLOWED || p.cancreate === ALLOWED || p.canupdate === ALLOWED) {
      const set = columnsPerProfile.get(pid) ?? new Set<string>();
      set.add(key);
      columnsPerProfile.set(pid, set);
    }
  }
  const securedKeys = (secured ?? []).flatMap((e) => (e.Attributes ?? []).map((a) => `${e.LogicalName}.${a.LogicalName}`));
  for (const k of securedKeys) if (!byColumn.has(k)) { const [table, column] = k.split("."); byColumn.set(k, { table: table!, column: column!, profiles: [] }); }
  const columns = [...byColumn.values()].sort((a, b) => a.table.localeCompare(b.table) || a.column.localeCompare(b.column));
  return {
    profiles: profiles.map((p) => {
      const users = (p.systemuserprofiles_association as { fullname?: string; isdisabled?: boolean }[] | undefined) ?? [];
      const teams = (p.teamprofiles_association as { name?: string }[] | undefined) ?? [];
      const id = str(p.fieldsecurityprofileid);
      return {
        id, name: str(p.name), description: str(p.description), system: /^System Administrator$/i.test(str(p.name)),
        people: users.filter((u) => !u.isdisabled).map((u) => str(u.fullname)).sort((a, b) => a.localeCompare(b)), disabledPeople: users.filter((u) => u.isdisabled).length,
        teams: teams.map((t) => str(t.name)).sort((a, b) => a.localeCompare(b)), columns: columnsPerProfile.get(id)?.size ?? 0
      };
    }).sort((a, b) => Number(b.system) - Number(a.system) || a.name.localeCompare(b.name)),
    columns,
    unopened: columns.filter((c) => !c.profiles.some((p) => p.read || p.create || p.update)).map((c) => `${c.table}.${c.column}`),
    shares: sharesByTable(shareRows ?? []),
    sharesCounted: shareRows !== null,
    sharesTotal: colShares.get("principalobjectaccess") ?? null,
    columnShares: colShares.get("principalobjectattributeaccess") ?? null
  };
}

const yes = (b: boolean) => (b ? "Yes" : "");

/** The module's route handlers. */
export const COLSECURITY_HANDLERS: Record<string, RouteHandler> = {
  "GET /api/colsecurity/report": async (c) => {
    const env = await c.environment(c.query.get("environment"));
    if (env.kind !== "dataverse") throw new HttpError(400, "Column security is in Dataverse environments.");
    const r = await readColumnSecurity(dataverseReader(env.address, { ...(await c.systems()).use(DATAVERSE), headers: { prefer: 'odata.include-annotations="*",odata.maxpagesize=500' } }));
    if (c.query.get("format") === "xlsx") {
      const file = tablesWorkbook(`Column security & sharing · ${env.name}`, [
        { sheet: "Profiles", title: "Field security profiles", columns: ["Profile", "People", "Disabled people", "Teams", "Columns opened", "Description"], rows: r.profiles.map((p) => [p.name, p.people.join("; "), p.disabledPeople, p.teams.join("; "), p.columns, p.description]) },
        { sheet: "Columns", title: "Secured columns", columns: ["Table", "Column", "Profile", "Read", "Create", "Update"], rows: r.columns.flatMap((col) => (col.profiles.length ? col.profiles.map((p) => [col.table, col.column, p.name, yes(p.read), yes(p.create), yes(p.update)]) : [[col.table, col.column, "(none)", "", "", ""]])) },
        { sheet: "Sharing", title: "Records shared directly", columns: ["Table", "With people", "With teams", "Total"], rows: r.shares.map((s) => [s.table, s.people, s.teams, s.total]) }
      ]);
      return { file, type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", name: `column-security-${env.id}.xlsx` };
    }
    return { environment: { id: env.id, name: env.name }, shareWarn: SHARE_WARN, shareBad: SHARE_BAD, ...r };
  }
};
