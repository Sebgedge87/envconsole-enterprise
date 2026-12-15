import type { DataverseClient } from "./dataverse.js";
import { appsAndFeatures, type AppsFeatures } from "./appsfeatures.js";
import { captureSnapshot, type EnvironmentSnapshot } from "./baselines.js";
import { compareSettings, settingsOf } from "./changes.js";
import { listConnectionRefs, listEnvVars, type ConnectionRef, type EnvVar } from "./configdata.js";
import { dataModelDrift, type DriftReport } from "./drift.js";
import { compareSites, readPowerPages, type PowerPagesSite } from "./powerpages.js";
import { listRoles, rolePrivileges, type PrivilegeEntry, type RoleInfo } from "./security.js";

/**
 * Compares two Dataverse environments on everything the console reads: settings, Microsoft apps, model-
 * driven apps, solutions, processes on or off, the data model, security roles and their privileges,
 * environment variables, connection references and Power Pages sites. Each section is read on its own; one
 * that can't be read says why and the rest still show. Reads only (GET).
 *
 * Solution components are compared one solution at a time on Solution compare (the page links there);
 * Business Central environments have their own compare page.
 */

/** One difference: only in A, only in B, or different in each. */
export interface EnvDifference {
  kind: "onlyA" | "onlyB" | "different";
  /** A grouping within the section (a setting group, a role, a table, a process type…). */
  group: string;
  name: string;
  a?: string;
  b?: string;
}

/** One part of the comparison. */
export interface CompareSection {
  id: string;
  name: string;
  /** How many items each environment has in this section. */
  counts?: { a: number; b: number };
  differences: EnvDifference[];
  /** How many items are the same in both. */
  same?: number;
  error?: string;
  note?: string;
}

/** The whole comparison. */
export interface EnvComparison {
  a: string;
  b: string;
  comparedAt: string;
  sections: CompareSection[];
  /** Differences across every section. */
  total: number;
}

/** How each section is read (tests stand them in). */
export interface CompareReaders {
  features: (c: DataverseClient) => Promise<AppsFeatures>;
  snapshot: (c: DataverseClient) => Promise<EnvironmentSnapshot>;
  model: (a: DataverseClient, b: DataverseClient) => Promise<DriftReport>;
  roles: (c: DataverseClient) => Promise<RoleInfo[]>;
  privileges: (c: DataverseClient, roleId: string) => Promise<PrivilegeEntry[]>;
  variables: (c: DataverseClient) => Promise<EnvVar[]>;
  connections: (c: DataverseClient) => Promise<ConnectionRef[]>;
  sites: (c: DataverseClient) => Promise<{ sites: PowerPagesSite[]; errors: string[] }>;
}

/** The real readers. */
export const READERS: CompareReaders = {
  features: (c) => appsAndFeatures(c, c.env),
  snapshot: (c) => captureSnapshot(c),
  model: (a, b) => dataModelDrift(a, b),
  roles: listRoles,
  privileges: rolePrivileges,
  variables: listEnvVars,
  connections: listConnectionRefs,
  sites: readPowerPages
};

/** The sections there are, in order (for choosing some). */
export const SECTIONS: { id: string; name: string }[] = [
  { id: "settings", name: "Environment settings" },
  { id: "products", name: "Microsoft apps" },
  { id: "apps", name: "Model-driven apps" },
  { id: "solutions", name: "Solutions" },
  { id: "processes", name: "Processes on or off" },
  { id: "model", name: "Data model" },
  { id: "roles", name: "Security roles" },
  { id: "variables", name: "Environment variables" },
  { id: "connections", name: "Connection references" },
  { id: "powerpages", name: "Power Pages sites" }
];

/** At most this many custom roles have their privileges compared (each is one read per environment). */
export const MAX_ROLES = 40;

const byName = (x: string, y: string) => x.localeCompare(y, undefined, { sensitivity: "base" });

/** Differences between two keyed lists. `value` gives what's compared; items with the same value are the same. Pure. */
export function diffMaps(a: Map<string, { group: string; name: string; value: string }>, b: Map<string, { group: string; name: string; value: string }>): { differences: EnvDifference[]; same: number } {
  const differences: EnvDifference[] = [];
  let same = 0;
  for (const k of [...new Set([...a.keys(), ...b.keys()])]) {
    const x = a.get(k), y = b.get(k);
    if (x && !y) differences.push({ kind: "onlyA", group: x.group, name: x.name, a: x.value });
    else if (!x && y) differences.push({ kind: "onlyB", group: y.group, name: y.name, b: y.value });
    else if (x && y && x.value !== y.value) differences.push({ kind: "different", group: x.group, name: x.name, a: x.value, b: y.value });
    else same++;
  }
  differences.sort((p, q) => byName(p.group, q.group) || byName(p.name, q.name));
  return { differences, same };
}

const keyed = <T>(list: T[], f: (x: T) => [string, { group: string; name: string; value: string }]) => new Map(list.map(f));
const varValue = (v: EnvVar) => (v.secret ? "(secret: not compared)" : v.effective ?? v.currentValue ?? v.defaultValue ?? "(no value)");

/**
 * Compares environments A and B, section by section (all, or the ids in `only`). Reads only.
 *
 * Called by: GET /api/envcompare and `pcx compare`.
 */
export async function compareEnvironments(a: DataverseClient, b: DataverseClient, o: { only?: string[]; readers?: Partial<CompareReaders>; now?: Date } = {}): Promise<EnvComparison> {
  const R = { ...READERS, ...o.readers };
  const want = (id: string) => !o.only?.length || o.only.includes(id);
  const sections: CompareSection[] = [];
  const section = async (id: string, work: (s: CompareSection) => Promise<void>) => {
    if (!want(id)) return;
    const s: CompareSection = { id, name: SECTIONS.find((x) => x.id === id)!.name, differences: [] };
    try { await work(s); } catch (e) { s.error = ((e as Error).message ?? String(e)).split("\n")[0]!.slice(0, 300); }
    sections.push(s);
  };
  const both = <T>(f: (c: DataverseClient) => Promise<T>) => Promise.all([f(a), f(b)]);
  // Read once for the sections that share them.
  const featuresP = want("settings") || want("products") || want("apps") ? both(R.features) : undefined;
  const snapP = want("solutions") || want("processes") ? both(R.snapshot) : undefined;
  featuresP?.catch(() => undefined);
  snapP?.catch(() => undefined);

  // Readers that keep their failures in `errors`: nothing read and errors means the section wasn't read.
  const unread = (x: { errors: string[] }, empty: boolean, who: DataverseClient) => {
    if (empty && x.errors.length) throw new Error(`${who.env.label ?? who.env.name}: ${x.errors.join("; ")}`);
  };
  await section("settings", async (s) => {
    const [fa, fb] = await featuresP!;
    unread(fa, !fa.features.length, a); unread(fb, !fb.features.length, b);
    const changes = compareSettings(settingsOf(fa.features), settingsOf(fb.features));
    s.counts = { a: fa.features.length, b: fb.features.length };
    s.differences = changes.map((c) => ({ kind: c.change === "Added" ? "onlyB" : c.change === "Removed" ? "onlyA" : "different", group: c.type, name: c.name, a: c.before, b: c.after }));
    s.same = Math.max(0, fa.features.filter((f) => fb.features.some((g) => g.key === f.key)).length - s.differences.filter((d) => d.kind === "different").length);
  });
  await section("products", async (s) => {
    const [fa, fb] = await featuresP!;
    unread(fa, !fa.products.length && !fa.microsoftSolutions, a); unread(fb, !fb.products.length && !fb.microsoftSolutions, b);
    s.counts = { a: fa.products.length, b: fb.products.length };
    Object.assign(s, diffMaps(keyed(fa.products, (p) => [p.name, { group: "Microsoft app", name: p.name, value: p.version }]), keyed(fb.products, (p) => [p.name, { group: "Microsoft app", name: p.name, value: p.version }])));
  });
  await section("apps", async (s) => {
    const [fa, fb] = await featuresP!;
    unread(fa, !fa.apps.length, a); unread(fb, !fb.apps.length, b);
    s.counts = { a: fa.apps.length, b: fb.apps.length };
    const k = (x: AppsFeatures["apps"][number]): [string, { group: string; name: string; value: string }] => [x.uniqueName, { group: x.managed ? "Managed" : "Unmanaged", name: x.name, value: x.managed ? "Managed" : "Unmanaged" }];
    Object.assign(s, diffMaps(keyed(fa.apps, k), keyed(fb.apps, k)));
  });
  await section("solutions", async (s) => {
    const [sa, sb] = await snapP!;
    s.counts = { a: sa.solutions.length, b: sb.solutions.length };
    const k = (x: EnvironmentSnapshot["solutions"][number]): [string, { group: string; name: string; value: string }] => [x.name, { group: x.managed ? "Managed" : "Unmanaged", name: x.name, value: `${x.version}${x.managed ? "" : " (unmanaged)"}` }];
    Object.assign(s, diffMaps(keyed(sa.solutions, k), keyed(sb.solutions, k)));
    s.note = "Open Solution compare to see each solution's components side by side.";
  });
  await section("processes", async (s) => {
    const [sa, sb] = await snapP!;
    s.counts = { a: sa.components.length, b: sb.components.length };
    const kind: Record<string, string> = { flow: "Cloud flow", workflow: "Classic workflow", rule: "Business rule", plugin: "Plug-in step" };
    const k = (x: EnvironmentSnapshot["components"][number]): [string, { group: string; name: string; value: string }] => [`${x.kind}:${x.name.toLowerCase()}`, { group: kind[x.kind] ?? x.kind, name: x.name, value: x.enabled ? "On" : "Off" }];
    Object.assign(s, diffMaps(keyed(sa.components, k), keyed(sb.components, k)));
  });
  await section("model", async (s) => {
    const d = await R.model(a, b);
    s.counts = { a: d.counts.a.columns, b: d.counts.b.columns };
    s.differences = [
      ...d.tablesOnlyInA.map((t): EnvDifference => ({ kind: "onlyA", group: "Table", name: t.name ? `${t.name} (${t.table})` : t.table })),
      ...d.tablesOnlyInB.map((t): EnvDifference => ({ kind: "onlyB", group: "Table", name: t.name ? `${t.name} (${t.table})` : t.table })),
      ...d.columnsOnlyInA.map((c): EnvDifference => ({ kind: "onlyA", group: `Column on ${c.table}`, name: c.column, a: c.type })),
      ...d.columnsOnlyInB.map((c): EnvDifference => ({ kind: "onlyB", group: `Column on ${c.table}`, name: c.column, b: c.type })),
      ...d.different.map((c): EnvDifference => ({ kind: "different", group: `Column on ${c.table}`, name: c.column, a: c.changes.map((x) => `${x.what}: ${x.a}`).join("; "), b: c.changes.map((x) => `${x.what}: ${x.b}`).join("; ") }))
    ];
    s.note = d.prefixes.length ? `Custom tables and columns with your publisher prefixes (${d.prefixes.join(", ")}).` : undefined;
  });
  await section("roles", async (s) => {
    const [ra, rb] = await both(R.roles);
    s.counts = { a: ra.length, b: rb.length };
    const k = (r: RoleInfo): [string, { group: string; name: string; value: string }] => [r.name.toLowerCase(), { group: "Role", name: r.name, value: "" }];
    const roles = diffMaps(keyed(ra, k), keyed(rb, k));
    s.differences = roles.differences;
    // Privileges of the custom roles in both (Microsoft's managed roles are the same everywhere).
    const inB = new Map(rb.map((r) => [r.name.toLowerCase(), r]));
    const pairs = ra.filter((r) => !r.managed && inB.has(r.name.toLowerCase())).sort((x, y) => byName(x.name, y.name));
    let same = roles.same;
    for (const r of pairs.slice(0, MAX_ROLES)) {
      const [pa, pb] = await Promise.all([R.privileges(a, r.id), R.privileges(b, inB.get(r.name.toLowerCase())!.id)]);
      const kp = (p: PrivilegeEntry): [string, { group: string; name: string; value: string }] => [p.name, { group: `Role: ${r.name}`, name: p.name, value: p.depth }];
      const d = diffMaps(keyed(pa, kp), keyed(pb, kp));
      if (d.differences.length) same--;
      s.differences.push(...d.differences);
    }
    s.same = Math.max(0, same);
    s.note = `Privileges compared for custom roles in both${pairs.length > MAX_ROLES ? ` (the first ${MAX_ROLES} of ${pairs.length})` : ""}; Microsoft's own roles are compared by name only.`;
  });
  await section("variables", async (s) => {
    const [va, vb] = await both(R.variables);
    s.counts = { a: va.length, b: vb.length };
    const k = (v: EnvVar): [string, { group: string; name: string; value: string }] => [v.schemaName.toLowerCase(), { group: v.type, name: v.displayName && v.displayName !== v.schemaName ? `${v.displayName} (${v.schemaName})` : v.schemaName, value: varValue(v) }];
    Object.assign(s, diffMaps(keyed(va, k), keyed(vb, k)));
    s.note = "Values are expected to differ between environments (that's what variables are for); secret values are never read.";
  });
  await section("connections", async (s) => {
    const [ca, cb] = await both(R.connections);
    s.counts = { a: ca.length, b: cb.length };
    const k = (c: ConnectionRef): [string, { group: string; name: string; value: string }] => [c.logicalName.toLowerCase(), { group: c.connector || "Connector", name: c.displayName, value: c.connected ? "Connected" : "Not connected" }];
    Object.assign(s, diffMaps(keyed(ca, k), keyed(cb, k)));
  });
  await section("powerpages", async (s) => {
    const [pa, pb] = await both(R.sites);
    unread(pa, !pa.sites.length, a); unread(pb, !pb.sites.length, b);
    s.counts = { a: pa.sites.length, b: pb.sites.length };
    if (!pa.sites.length && !pb.sites.length) { s.note = "Neither environment has a Power Pages site."; s.same = 0; return; }
    const inB = new Map(pb.sites.map((x) => [x.name.toLowerCase(), x]));
    const inA = new Set(pa.sites.map((x) => x.name.toLowerCase()));
    let same = 0;
    for (const site of pa.sites) {
      const other = inB.get(site.name.toLowerCase());
      if (!other) { s.differences.push({ kind: "onlyA", group: "Site", name: site.name }); continue; }
      const d = compareSites(site, other);
      if (!d.length) same++;
      s.differences.push(...d.map((x): EnvDifference => ({ kind: x.a === undefined ? "onlyB" : x.b === undefined ? "onlyA" : "different", group: `${site.name}: ${x.kind}`, name: x.name, a: x.a, b: x.b })));
    }
    for (const site of pb.sites) if (!inA.has(site.name.toLowerCase())) s.differences.push({ kind: "onlyB", group: "Site", name: site.name });
    s.same = same;
    const errs = [...pa.errors, ...pb.errors];
    if (errs.length) s.note = `Not everything was read: ${errs.join("; ")}`;
  });
  sections.sort((x, y) => SECTIONS.findIndex((s) => s.id === x.id) - SECTIONS.findIndex((s) => s.id === y.id));
  return { a: a.env.label ?? a.env.name, b: b.env.label ?? b.env.name, comparedAt: (o.now ?? new Date()).toISOString(), sections, total: sections.reduce((n, s) => n + s.differences.length, 0) };
}

/** The comparison as rows for Excel. */
export function envCompareCsv(r: EnvComparison): string {
  const cell = (v: unknown) => { const s = String(v ?? ""); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const what = { onlyA: `Only in ${r.a}`, onlyB: `Only in ${r.b}`, different: "Different" };
  const rows: unknown[][] = [["Section", "Group", "Name", "Difference", r.a, r.b]];
  for (const s of r.sections) {
    if (s.error) rows.push([s.name, "", "", `Not read: ${s.error}`, "", ""]);
    for (const d of s.differences) rows.push([s.name, d.group, d.name, what[d.kind], d.a ?? "", d.b ?? ""]);
  }
  return rows.map((row) => row.map(cell).join(",")).join("\r\n");
}
