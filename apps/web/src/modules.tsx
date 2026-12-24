import { ServiceHealth } from "./serviceHealth.js";
import { VulnerabilitiesPage } from "./vulnerabilities.js";
import { TenantCapacity } from "./tenantCapacity.js";
import { Digest, Wave } from "./updates.js";
import { Value } from "./value.js";
import { Azure } from "./azure.js";
import { Registrations } from "./registrations.js";
import { LicenceActivity } from "./licenceactivity.js";
import { Governance } from "./governance.js";
import { BusinessCentral, SharePoint, Assistant, Mcp } from "./workspaces.js";
/**
 * The core functions' pages (pack 2b): Capacity, Licences, Flows & plug-ins, Connections & variables (in sidebyside.tsx),
 * the Role builder, and Admin › Approvals. Reads come straight from the client's systems through the
 * API; every change goes through the change route, so a page shows "applied" or "waiting for approval".
 */
import { Button, Field, Input, MessageBar, MessageBarBody, Table, TableBody, TableCell, TableHeader, TableHeaderCell, TableRow } from "@fluentui/react-components";
import { ArrowDownload20Regular, ArrowUndo20Regular } from "@fluentui/react-icons";
import { useState, type ReactNode } from "react";
import { api, download, remember, remembered } from "./api.js";
import { Head, NeedClient, State, useAction, useData, type PageProps } from "./pages.js";
import { Choice } from "./choice.js";
import { EnvMatrix, type MatrixEnv, DataTable, LineChart, Section, useChange, useEnvironment, type Column } from "./kit.js";
import { Components, Variables } from "./sidebyside.js";
import { useReview } from "./dialog.js";
import { Health, ScoreModel } from "./health.js";
import { Jobs } from "./jobs.js";
import { WhatChanged } from "./changesarea.js";
import { SupportView } from "./supportview.js";
import { DependencyImpact } from "./dependencies.js";
import { DataModel } from "./datamodel.js";
import { CascadeCheck } from "./cascade.js";
import { ForgetPage } from "./forget.js";
import { LinkedPage } from "./linked.js";
import { DuplicatesPage } from "./duplicates.js";
import { MergePage } from "./merge.js";
import { LifecyclePage } from "./lifecycle.js";
import { StoragePage } from "./storage.js";
import { AdminModePage } from "./adminmode.js";
import { MailboxesPage } from "./mailboxes.js";
import { PipelinesPage } from "./pipelines.js";
import { ClientScriptPage } from "./clientscript.js";
import { ColSecurityPage } from "./colsecurity.js";
import { AiUsagePage } from "./aiusage.js";
import { ManagedEnvPage } from "./managedenv.js";
import { CodeReviewPage } from "./codereview.js";
import { AdminSecurityPage } from "./adminsecurity.js";
import { DocLocationsPage } from "./doclocations.js";
import { AzureSpendPage } from "./azurespend.js";
import { DataCheckPage } from "./datacheck.js";
import { ConnectionHandover } from "./handover.js";
import { SecurityRoles } from "./security.js";
import { UserSettings } from "./usersettings.js";
import { AuditExplorer } from "./auditexplorer.js";
import { PowerPagesPage, UsagePage } from "./usage.js";
import { MonthlyPage } from "./monthly.js";
import { AlertsPage } from "./alerts.js";
import { DeliveryPage } from "./delivery.js";
import { RisksPage } from "./risks.js";
import { InvestigatePage } from "./investigate.js";
import { ExpiringPage } from "./expiring.js";
import { JourneysPage } from "./journeys.js";
import { QuotasPage } from "./quotas.js";
import { UpdatesPage } from "./hotfixes.js";
import { RoadmapPage } from "./roadmap.js";
import { VersionsPage } from "./versions.js";
import { ScheduleNote, SchedulesPage } from "./schedules.js";
import { AppsFeaturesPage, EnvCompare, ReadinessPage, SolutionCompare, Runs, Solutions } from "./dataversearea.js";

const num = (n: number) => n.toLocaleString();
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

// ---------------------------------------------------------------- Capacity

interface Reading {
  date: string;
  databaseMb: number;
  fileMb: number;
  logMb: number;
  updatedOn?: string;
}
interface CapacityAnswer {
  current?: Reading;
  error?: string;
  history: Reading[];
  growth?: { basisDays: number; readings: number; perMonthMb: Record<"database" | "file" | "log", number>; projectedMb: { months: number; database: number; file: number; log: number }[] };
  tables: { table: string; name: string; records: number }[];
  tablesError?: string;
}
const size = (mb: number) => (Math.abs(mb) >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`);
const signed = (mb: number) => `${mb >= 0 ? "+" : "−"}${size(Math.abs(mb))}`;
const STORAGE = [
  ["database", "databaseMb", "Database"],
  ["file", "fileMb", "File"],
  ["log", "logMb", "Log"]
] as const;
const TABLE_COLUMNS: Column<{ table: string; name: string; records: number }>[] = [
  { key: "name", label: "Table", value: (t) => t.name, head: true },
  { key: "table", label: "Logical name", value: (t) => t.table, mono: true },
  { key: "records", label: "Records", value: (t) => t.records, numeric: true, width: "140px" }
];

function Capacity({ me, client }: Readonly<PageProps>) {
  const [mode, setMode] = useState(() => (remembered("capacity-scope") === "tenant" ? "tenant" : "environment"));
  const pickMode = (v: string) => { setMode(v); remember("capacity-scope", v); };
  const { env, picker, loading, error } = useEnvironment(client);
  const workbook = useAction();
  const report = useData<CapacityAnswer>(env && mode==="environment" ? `/api/capacity/report?environment=${env.id}` : null);
  if (!client) return <NeedClient me={me} />;
  const r = report.data;
  const g = r?.growth;
  const last = r?.current ?? r?.history.at(-1);
  const content5 = () => {
    if (mode==="tenant") return <TenantCapacity key={client}/>;
    return <State loading={loading} error={error} empty={!env && "This client has no Dataverse environments yet."}>
        <ScheduleNote client={client} jobKey="capacity/capacity.daily" what="A reading is taken" />
        {picker}
        <div className="pills">
          <Button disabled={!env || report.loading} onClick={report.again}>Refresh</Button>
          <Button icon={<ArrowDownload20Regular />} disabled={!env || workbook.busy}
            onClick={() => workbook.run(() => download(`/api/capacity/workbook?environment=${env!.id}`, "capacity.xlsx"), "Downloaded.")}>
            Download Excel
          </Button>
        </div>
        {workbook.note}
        <State loading={report.loading && !r} error={report.error}>
          {r && !last && !r.error && <p className="muted">No capacity readings are available for this environment.</p>}
          {r?.error && (
            <MessageBar intent="warning" className="note">
              <MessageBarBody>
                Capacity now couldn't be read: {r.error}
                {r.history.length ? " The saved readings are shown." : ""}
              </MessageBarBody>
            </MessageBar>
          )}
          {last && (
            <>
              <div className="tiles cards" aria-label="Capacity now">
                {STORAGE.map(([kind, key, label]) => (
                  <div className="tile" key={kind}>
                    <div className="tile-label">{label}</div>
                    <div className="tile-value">{size(last[key])}</div>
                    <div className="tile-sub">{g ? `${signed(g.perMonthMb[kind])} a month · ${size(g.projectedMb.find((p) => p.months === 12)?.[kind] ?? last[key])} in a year` : "growth: needs a week of readings"}</div>
                  </div>
                ))}
              </div>
              <p className="small muted fine">
                {r!.current ? "Read now" : `Latest saved reading: ${last.date}`}
                {last.updatedOn ? `; Microsoft last updated these figures ${new Date(last.updatedOn).toLocaleString()}` : ""}. Capacity is pooled across the tenant: compare with the tenant's entitlement in the Power Platform admin centre (Resources › Capacity).
              </p>
            </>
          )}
          {g && last && (
            <Section title="At this rate" sub={`A straight line through ${g.readings} readings over the last ${g.basisDays} days. A projection, not a promise: clean-ups, imports and new features change it.`} flush>
              <div className="scroll">
                <table className="dt-table" aria-label="Projected storage">
                  <thead>
                    <tr>
                      <th scope="col"></th>
                      {STORAGE.map(([k, , l]) => (
                        <th key={k} scope="col" className="num">
                          {l}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <th scope="row">Now</th>
                      {STORAGE.map(([k, key]) => (
                        <td key={k} className="num">
                          {size(last[key])}
                        </td>
                      ))}
                    </tr>
                    <tr>
                      <th scope="row">Growth a month</th>
                      {STORAGE.map(([k]) => (
                        <td key={k} className="num">
                          {signed(g.perMonthMb[k])}
                        </td>
                      ))}
                    </tr>
                    {g.projectedMb.map((p) => (
                      <tr key={p.months}>
                        <th scope="row">In {p.months} months</th>
                        {STORAGE.map(([k]) => (
                          <td key={k} className="num">
                            {size(p[k])}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Section>
          )}
          {!!r?.history.length && (
            <Section title="Over time">
              <div className="cap-charts">
                {STORAGE.map(([k, key, label]) => (
                  <figure className="cap-fig" key={k}>
                    <figcaption>{label}</figcaption>
                    <LineChart points={r.history.map((x) => ({ at: x.date, v: x[key] }))} label={`${label} use`} format={size} />
                  </figure>
                ))}
              </div>
              <details>
                <summary>Every saved reading ({r.history.length})</summary>
                <div className="scroll">
                  <table className="dt-table" aria-label="Saved readings">
                    <thead>
                      <tr>
                        <th scope="col">Date</th>
                        {STORAGE.map(([k, , l]) => (
                          <th key={k} scope="col" className="num">
                            {l}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {[...r.history].reverse().map((x) => (
                        <tr key={x.date}>
                          <th scope="row">{x.date}</th>
                          {STORAGE.map(([k, key]) => (
                            <td key={k} className="num">
                              {size(x[key])}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            </Section>
          )}
          {r && (
            <Section title="Tables with the most records" sub="Where database space is most likely going (record counts are Dataverse's daily figures). Notes and email attachments count towards file capacity; audit and plug-in trace logs towards log capacity.">
              {r.tablesError ? (
                <MessageBar intent="warning">
                  <MessageBarBody>Record counts couldn't be read: {r.tablesError}</MessageBarBody>
                </MessageBar>
              ) : (
                <DataTable rows={r.tables} columns={TABLE_COLUMNS} label="Tables with the most records" rowKey={(t) => t.table} initialSort={{ key: "records", desc: true }} empty="No record counts returned." />
              )}
            </Section>
          )}
        </State>
      </State>;
  };
  return (
    <section>
      <Head crumb="Tenant" title="Capacity" lede="How much database, file and log storage each environment uses, how fast it's growing, and where it would be at that rate. A reading is kept each day the page is opened (and on each daily run), so growth builds up over time. Read only: nothing is changed." />
      <div className="pills" role="group" aria-label="Capacity scope">
        {([["environment", "Environment history"], ["tenant", "Tenant capacity report"]] as const).map(([v, l]) => (
          <Button key={v} appearance={mode === v ? "primary" : "secondary"} aria-pressed={mode === v} onClick={() => pickMode(v)}>{l}</Button>
        ))}
      </div>
      {content5()}
    </section>
  );
}

// ---------------------------------------------------------------- Licences

function Licences(props: Readonly<PageProps>) {
  return <ClientLicences key={props.client} {...props} />;
}

function ClientLicences({ me, client }: Readonly<PageProps>) {
  const [tab,choose] = useState("subscriptions");
  const [all, setAll] = useState(false);
  const usage = useData<{ environments: (MatrixEnv & { counts?: Record<string, number>; typesAvailable?: boolean; error?: string })[] }>(client ? "/api/licences/environments" : null);
  const envs = usage.data?.environments ?? [];
  const metrics = [...new Set(envs.flatMap((e) => Object.keys(e.counts ?? {})))];
  const prefix = JSON.stringify([me.orgId, me.principal.id, client]);
  const [values, setValues] = useState<Record<string, string>>({});
  const value = (key: string) => values[key] ?? remembered(prefix + key) ?? "";
  const field = (key: string, label: string, decimal = false) => (
    <Input size="small" style={{ width: 100 }} aria-label={label} type="number" min={0} step={decimal ? "0.01" : "1"}
      value={value(key)} onChange={(_, { value: v }) => {
        if (v && (!Number.isFinite(+v) || +v < 0 || (!decimal && !Number.isSafeInteger(+v)))) return;
        setValues({ ...values, [key]: v });
        remember(prefix + key, v);
      }} />
  );
  const { data, loading, error, again } = useData<{ licences: { skuId: string; name: string; purchased: number; assigned: number; spare: number; warning: number; suspended: number; dynamics: boolean }[]; spare: number }>(client ? "/api/licences/summary" : null);
  const more = data?.licences.filter((l) => !l.dynamics).length ?? 0;
  const [sku, setSku] = useState("");
  const holders = useData<{ holders: { name: string; login: string; enabled: boolean }[] }>(sku ? `/api/licences/holders?sku=${sku}` : null);
  if (!client) return <NeedClient me={me} />;
  const content4 = () => {
    if (tab==="activity") return <LicenceActivity/>;
    return <>
      <Button onClick={() => { again(); usage.again(); holders.again(); }}>Refresh</Button>
      <State loading={loading} error={error} empty={data && !data.licences.length && "The tenant has no user licences."}>
        <div className="tiles cards">
          <div className="tile">
            <div className="tile-label">Dynamics 365 and Power Platform spare</div>
            <div className="tile-value">{num(data?.spare ?? 0)}</div>
            <div className="tile-sub">bought but not assigned</div>
          </div>
          <div className="tile">
            <div className="tile-label">Licence types</div>
            <div className="tile-value">{num(data?.licences.length ?? 0)}</div>
          </div>
          <div className="tile">
            <div className="tile-label">Expiring soon</div>
            <div className="tile-value">{num((data?.licences ?? []).reduce((n, l) => n + l.warning, 0))}</div>
            <div className="tile-sub">in warning state at Microsoft</div>
          </div>
        </div>
        <Section title="Licences in the tenant" sub="Enter extra people needing a licence and the cost per licence. These figures stay in this browser."
          actions={<Button onClick={() => choose("activity")}>Licences to reclaim</Button>}>
          {more > 0 && <Button onClick={() => { setAll(!all); setSku(""); }}>{all ? "Show Dynamics 365 and Power Platform only" : `Show all licences (${more} more)`}</Button>}
          <DataTable
            rows={(data?.licences ?? []).filter((l) => all || l.dynamics)}
            label="Licences"
            viewOwner={me}
            rowKey={(l) => l.skuId}
            columns={[
              { key: "name", label: "Licence", head: true, value: (l) => l.name, render: (l) => (<>{l.name}{l.dynamics && <span className="chip">Dynamics 365 / Power Platform</span>}{l.warning ? <span className="chip warn">{l.warning} in grace period</span> : null}{l.suspended ? <span className="chip warn">{l.suspended} suspended</span> : null}</>) },
              { key: "purchased", label: "Bought", numeric: true, value: (l) => l.purchased },
              { key: "assigned", label: "Assigned", numeric: true, value: (l) => l.assigned },
              { key: "spare", label: "Spare", numeric: true, value: (l) => l.spare },
              { key: "needed", label: "People needing it", numeric: true, value: (l) => +value(l.skuId),
                render: (l) => {
                  const n = value(l.skuId);
                  return <>{field(l.skuId, "People needing " + l.name)}{n && <div>{+n > l.spare ? "Short by " + num(+n - l.spare) : "Enough"}</div>}</>;
                } },
              { key: "cost", label: "Unit cost", numeric: true, value: (l) => +value("cost." + l.skuId),
                render: (l) => field("cost." + l.skuId, "Cost of " + l.name, true) },
              { key: "who", label: "Who has it", value: () => "", render: (l) => <Button size="small" appearance={sku === l.skuId ? "primary" : "subtle"} onClick={() => setSku(l.skuId)}>Show</Button>, width: "110px" }
            ]}
          />
        </Section>
        {sku && (
          <>
            <h2 className="h2">Who has {data?.licences.find((l) => l.skuId === sku)?.name}</h2>
            <State loading={holders.loading} error={holders.error} empty={holders.data && !holders.data.holders.length && "Nobody."}>
              <DataTable
                rows={holders.data?.holders ?? []}
                label="People with this licence"
                rowKey={(h) => h.login}
                initialSort={{ key: "name" }}
                columns={[
                  { key: "name", label: "Name", head: true, value: (h) => h.name },
                  { key: "login", label: "Sign-in", mono: true, value: (h) => h.login },
                  { key: "enabled", label: "Account", value: (h) => (h.enabled ? "On" : "Turned off"), render: (h) => (<><span className={`dot ${h.enabled ? "good" : "grey"}`} aria-hidden="true" />{h.enabled ? "On" : "Turned off"}</>) }
                ]}
              />
            </State>
          </>
        )}
      </State>
      <Section title="In each environment" sub="Enabled people have read/write access. Other accounts include application users and all other access modes.">
        <State loading={usage.loading} error={usage.error} empty={!envs.length && "No Dataverse environments."}>
          {envs.map((e) => e.error && <p key={e.id}>{e.name}: {e.error}</p>)}
          <EnvMatrix label="Licence use" envs={envs} rows={metrics} rowKey={(m) => m}
            columns={[{ key: "metric", label: "Accounts", value: (m) => m }]}
            cell={(m, e) => {
              const usage = envs.find((x) => x.id === e.id);
              if (m.startsWith("Licence: ") && !usage?.typesAvailable) return "—";
              const counts = usage?.counts;
              return counts ? num(counts[m] ?? 0) : "—";
            }} />
        </State>
      </Section>
      </>;
  };
  return (
    <section>
      <Head crumb="Tenant" title="Licences & activity" lede="What the tenant has bought, assigned and has spare, from Microsoft Graph. Dynamics 365 and Power Platform first." />
      <Choice label="View" value={tab} onChange={choose} options={[{value:"subscriptions",label:"Subscriptions"},{value:"activity",label:"Activity and reclaim"}]}/>
      {content4()}
    </section>
  );
}

// ---------------------------------------------------------------- Role builder

const LEVELS = ["None", "User", "Business unit", "Parent: child business units", "Organisation"];
const SHORT: Record<string, string> = { None: "None", User: "User", "Business unit": "Business unit", "Parent: child business units": "Parent: child units", Organisation: "Organisation" };
const LEVEL_OPTIONS = LEVELS.map((l) => ({ value: l, label: SHORT[l] ?? l }));
const ACTIONS = ["Create", "Read", "Write", "Delete", "Append", "AppendTo", "Assign", "Share"];
interface Spec {
  name: string;
  action: "Update" | "Create" | "Leave";
  mode: "listed" | "exact";
  tables: { table: string; levels: Record<string, string> }[];
  misc: { privilege: string; level: string }[];
}
interface Plan {
  managed: boolean;
  role: string;
  create: boolean;
  changes: { privilege: string; table?: string; action?: string; from: string; to: string }[];
  problems: string[];
  warnings: string[];
  highRisk: string[];
}

function RoleBuilder({ me, client }: Readonly<PageProps>) {
  const selection = useEnvironment(client);
  return <RoleEditor key={JSON.stringify([client, selection.env?.id])} me={me} client={client} {...selection} />;
}

function RoleEditor({ me, client, env, picker, loading, error }: Pick<PageProps, "me" | "client"> & ReturnType<typeof useEnvironment>) {
  const [typed, setTyped] = useState<Record<string, string>>({});
  const roles = useData<{ roles: { id: string; name: string; managed: boolean; users: number; teams: number }[] }>(env ? `/api/roles/list?environment=${env.id}` : null);
  const snaps = useData<{ id: string; at: string; actor: string; reason: string; roles: { role: string; ok: boolean }[]; undoneAt?: string }[]>(env ? `/api/roles/snapshots?environment=${env.id}` : null);
  const [from, setFrom] = useState("");
  const [spec, setSpec] = useState<Spec>();
  const [plans, setPlans] = useState<Plan[]>();
  const [planned, setPlanned] = useState<Spec[]>([]);
  const [problems, setProblems] = useState<{ role: string; message: string }[]>([]);
  const review = useReview();
  const load = useAction();
  const apply = useChange("/api/roles/apply", () => (roles.again(), snaps.again()));
  const undo = useChange("/api/roles/undo", () => (roles.again(), snaps.again()));
  if (!client) return <NeedClient me={me} />;
  const start = (f: string) =>
    load.run(async () => {
      setPlans(undefined);
      setSpec(await api<Spec>(`/api/roles/spec?environment=${env!.id}&from=${encodeURIComponent(f)}${f === "custom-tables" ? "&name=New%20role" : ""}`));
    }, "Loaded.");
  const plan = () =>
    load.run(async () => {
      setProblems([]);
      setTyped({});
      setPlanned([spec!]);
      setPlans((await api<{ plans: Plan[] }>("/api/roles/plan", { method: "POST", body: { environment: env!.id, specs: [spec] } })).plans);
    }, "Planned: nothing has changed yet.");
  const importFile = (f: File) =>
    load.run(async () => {
      if (f.size > 10_000_000) throw new Error("The file is larger than 10 MB.");
      const r = await api<{ specs: Spec[]; problems: { role: string; message: string }[]; plans: Plan[] }>(`/api/roles/import?environment=${env!.id}`, { method: "POST", body: f });
      setSpec(undefined);
      setProblems(r.problems);
      setTyped({});
      setPlanned(r.specs.filter((x) => x.action !== "Leave"));
      setPlans(r.plans);
    }, "Imported and planned: nothing has changed yet.");
  const managed = (plans ?? []).filter((p) => p.managed && p.changes.length).map((p) => p.role);
  const confirmed = managed.every((name) => typed[name] === name);
  const canApply = confirmed && !!plans?.length && !problems.length && plans.every((p) => !p.problems.length) && plans.some((p) => p.changes.length > 0);
  const setLevel = (table: string, action: string, level: string) => setSpec((s) => s && { ...s, tables: s.tables.map((t) => (t.table === table ? { ...t, levels: { ...t.levels, [action]: level } } : t)) });
  return (
    <section>
      <Head crumb="Dataverse & Power Platform" title="Role builder" lede="Start from a role, set a level for each table and action, see exactly what would change, then apply it. Every change needs a reason and is kept so it can be undone. Production, and high-risk privileges anywhere, need someone else's approval." />
      <State loading={loading} error={error} empty={!env && "This client has no Dataverse environments yet."}>
        {picker}
        <State loading={roles.loading} error={roles.error}>
          <div className="row-form">
            <Field label="Start from">
              <Choice value={from} onChange={setFrom} placeholder="Choose…" options={[{ value: "custom-tables", label: "A new role with every custom table" }, ...(roles.data?.roles ?? []).map((r) => ({ value: r.name, label: `${r.name} (${r.users} people, ${r.teams} teams${r.managed ? ", managed" : ""})`, group: "Start from a role" }))]} />
            </Field>
            <Button disabled={!from || load.busy} onClick={() => start(from)}>
              Open
            </Button>
            <Button appearance="subtle" icon={<ArrowDownload20Regular />} disabled={!from || load.busy} onClick={() => void load.run(() => download(`/api/roles/workbook?environment=${env!.id}&roles=${encodeURIComponent(from)}`, "security-roles.xlsx"), "Downloaded. Edit it in Excel, then import it here.")}>
              Download as Excel
            </Button>
            <label className="file-button">
              <input
                type="file"
                accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                disabled={load.busy}
                onChange={(e) => {
                  const f = e.currentTarget.files?.[0];
                  e.currentTarget.value = "";
                  if (f) void importFile(f);
                }}
              />
              <span>Import a workbook</span>
            </label>
          </div>
          {load.note}
          {spec && (
            <div className="stack-form">
              <div className="row-form">
                <Field label="Role name">
                  <Input value={spec.name} onChange={(_, d) => setSpec({ ...spec, name: d.value })} maxLength={100} />
                </Field>
                <Field label="Make">
                  <Choice value={spec.action} onChange={(v) => setSpec({ ...spec, action: v as Spec["action"] })} options={[{ value: "Update", label: "Changes to this role" }, { value: "Create", label: "A new role" }]} />
                </Field>
              </div>
              <div className="scroll">
                <Table size="small" aria-label="Levels by table and action" style={{ minWidth: 1180, tableLayout: "auto" }}>
                  <TableHeader>
                    <TableRow>
                      <TableHeaderCell>Table</TableHeaderCell>
                      {ACTIONS.map((a) => (
                        <TableHeaderCell key={a}>{a === "AppendTo" ? "Append To" : a}</TableHeaderCell>
                      ))}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {spec.tables.map((t) => (
                      <TableRow key={t.table}>
                        <TableCell className="mono" style={{ whiteSpace: "nowrap" }}>{t.table}</TableCell>
                        {ACTIONS.map((a) => (
                          <TableCell key={a}>
                            <Choice list size="small" className="level" label={`${t.table} ${a}`} value={t.levels[a] ?? "None"} onChange={(v) => setLevel(t.table, a, v)} options={LEVEL_OPTIONS} />
                          </TableCell>
                        ))}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              {spec.misc.length > 0 && <p className="lede">Plus {spec.misc.length} miscellaneous privilege(s), kept as they are.</p>}
              <div className="row-form">
                <Button appearance="primary" disabled={load.busy} onClick={plan}>
                  See what would change
                </Button>
              </div>
            </div>
          )}
          {plans?.map((p) => {
            const content3 = () => {
              if (p.changes.length) return `${p.create ? "Create" : "Change"} ${p.role}: ${p.changes.length} privilege(s)`;
              return `${p.role}: nothing to change`;
            };
            return (
            <div key={p.role} className="stack-form">
              <h2 className="h2">
                {content3()}
              </h2>
              {p.managed && p.changes.length > 0 && (
                <Field label={`Break-glass only. Type ${p.role} exactly to allow this change once.`}>
                  <Input value={typed[p.role] ?? ""} onChange={(_, d) => setTyped({ ...typed, [p.role]: d.value })} />
                </Field>
              )}
              {p.problems.map((x) => (
                <MessageBar key={x} intent="error">
                  <MessageBarBody>{x}</MessageBarBody>
                </MessageBar>
              ))}
              {[...p.highRisk, ...p.warnings.filter((w) => !p.highRisk.includes(w))].map((x) => (
                <MessageBar key={x} intent="warning">
                  <MessageBarBody>{x}</MessageBarBody>
                </MessageBar>
              ))}
              <ul className="wrap">
                {p.changes.map((c) => (
                  <li key={c.privilege}>
                    {c.table ? `${c.table}, ${c.action}` : c.privilege}: {c.from} → {c.to}
                  </li>
                ))}
              </ul>
            </div>
          );
          })}
          {problems.length > 0 && (
            <MessageBar intent="error">
              <MessageBarBody>
                The workbook has problems to fix before it can be applied:
                <ul className="wrap">
                  {problems.map((x, i) => (
                    <li key={i}>{x.role ? `${x.role}: ${x.message}` : x.message}</li>
                  ))}
                </ul>
              </MessageBarBody>
            </MessageBar>
          )}
          {managed.length > 0 && !canApply && (
            <Button disabled={!confirmed || load.busy || !!problems.length} onClick={() => load.run(async () => {
              const r = await api<{ plans: Plan[] }>("/api/roles/plan", { method: "POST", body: { environment: env!.id, specs: planned, allowManaged: managed } });
              setPlans(r.plans);
            }, "Review the warnings before asking for approval.")}>Review managed changes</Button>
          )}
          {canApply && (
            <div className="stack-form">
              <div className="row-form">
                <Button appearance="primary" disabled={apply.busy} onClick={() => review.open({
                  title: `Apply role changes to ${env!.name}`, detail: planned.map((x) => x.name).join(", "),
                  field: "Reason", required: true, action: managed.length || env!.production ? "Ask for approval" : "Apply",
                  submit: async (reason) => {
                    if (await apply.send({ environment: env!.id, specs: planned, reason, allowManaged: managed })) {
                      setTyped({}); setPlans(undefined);
                    }
                  }
                })}>
                  {managed.length ? "Ask for approval to apply" : "Apply"} {planned.length > 1 ? `${planned.length} roles ` : ""}to {env?.name}
                </Button>
              </div>
            </div>
          )}
        </State>
        {review.dialog}
        {apply.outcome}
        <Section title="Changes made here" sub="Every role change applied from this page, with its record and an undo." flush>
        <State loading={snaps.loading} error={snaps.error} empty={snaps.data && !snaps.data.length && "No role changes yet."}>
          <DataTable
            rows={snaps.data ?? []}
            label="Role changes"
            rowKey={(x) => x.id}
            initialSort={{ key: "when", desc: true }}
            columns={[
              { key: "when", label: "When", width: "190px", value: (x) => x.at, render: (x) => when(x.at) },
              { key: "who", label: "Who", value: (x) => x.actor },
              { key: "roles", label: "Roles", value: (x) => x.roles.map((r) => r.role).join(", ") },
              { key: "reason", label: "Reason", value: (x) => x.reason },
              {
                key: "actions",
                label: "Record and undo",
                value: () => "",
                render: (x) => (
                  <>
                    <Button size="small" appearance="subtle" icon={<ArrowDownload20Regular />} onClick={() => download(`/api/roles/record?environment=${env!.id}&snapshot=${x.id}`, "role-change.csv")}>
                      Record
                    </Button>
                    {x.undoneAt ? (
                      <span className="chip">Undone</span>
                    ) : (
                      <Button size="small" appearance="subtle" icon={<ArrowUndo20Regular />} disabled={undo.busy} onClick={() => review.open({
                        title: `Undo role changes in ${env!.name}`, detail: x.roles.map((r) => r.role).join(", "),
                        action: "Undo", field: "Reason", required: true,
                        submit: (reason) => undo.send({ environment: env!.id, snapshot: x.id, reason })
                      })}>
                        Undo
                      </Button>
                    )}
                  </>
                )
              }
            ]}
          />

          {undo.outcome}
        </State>
        </Section>
      </State>
    </section>
  );
}

// ---------------------------------------------------------------- Admin › Approvals

interface ApprovalRow {
  id: string;
  selfApproved?: boolean;
  approvalsNeeded?: number;
  approvals?: { by: string; at: string }[];
  kind: string;
  summary: string;
  reason?: string;
  requestedBy: string;
  requester?: { name?: string };
  requestedAt: string;
  status: string;
  decidedBy?: string;
  decidedAt?: string;
  note?: string;
  batch?: boolean;
  parts?: { environmentId: string; environmentName?: string; items: unknown[]; status?: string; results?: { item: string; ok: boolean; error?: string }[]; error?: string }[];
}
const STATUS_WORDS: Record<string, string> = { pending: "Waiting", approved: "Approved", rejected: "Turned down", used: "Used", cancelled: "Cancelled", applied: "Applied", failed: "Failed" };
const STATUS_DOT: Record<string, string> = { pending: "amber", approved: "good", applied: "good", failed: "red", rejected: "grey", cancelled: "grey", used: "grey" };

/** One line per environment of a request, with how it went once carried out. */
function Parts({ a }: Readonly<{ a: ApprovalRow }>) {
  if (!a.parts?.length || (a.parts.length === 1 && !a.parts[0]!.status)) return null;
  return (
    <ul className="plain-list parts">
      {a.parts.map((p) => {
        const failed = p.results?.filter((r) => !r.ok) ?? [];
        const content = () => {
          if (p.error) return `: ${p.error}`;
          if (failed.length) return `: ${failed.slice(0, 3).map((r) => String(r.item) + ": " + r.error).join("; ")}${failed.length > 3 ? (" and " + (failed.length - 3) + " more") : ""}`;
          return "";
        };
        return (
          <li key={p.environmentId}>
            <strong>{p.environmentName ?? p.environmentId}</strong>: {p.items.length} item{p.items.length === 1 ? "" : "s"}
            {p.status && (
              <>
                {" "}
                <span className={`dot ${p.status === "applied" ? "good" : "red"}`} aria-hidden="true" />
                {p.status === "applied" ? "Applied" : "Failed"}
                {content()}
              </>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function Approvals({ me, client }: Readonly<PageProps>) {
  const { data, loading, error, again } = useData<{ approvals: ApprovalRow[]; canDecide: boolean }>(client ? "/api/admin/approvals" : null);
  const { run, note, busy } = useAction();
  const review = useReview();
  if (!client) return <NeedClient me={me} />;
  const decide = (id: string, approve: boolean, decisionNote: string) =>
    run(async () => {
      const a = await api<ApprovalRow>("/api/admin/approvals/decide", { method: "POST", body: { id, approve, note: decisionNote } });
      again();
      dispatchEvent(new Event("ece-approvals"));
      if (a.status === "failed") throw new Error("Approved, but carrying it out failed: see the lines under the change.");
    }, approve ? "Approved." : "Turned down.");
  const cancel = (id: string) => run(async () => (await api("/api/admin/approvals/cancel", { method: "POST", body: { id } }), again(), dispatchEvent(new Event("ece-approvals"))), "Cancelled.");
  return (
    <section>
      <Head crumb="Home" title="Approvals" lede={me.selfApprove
        ? "Changes that need a go-ahead: role changes and medium-risk changes in production, high-risk changes anywhere, and every change across several environments or a whole environment at once. Only you use this console, so you approve your own changes. Each one is kept in the audit log as self-approved, and is carried out straight away."
        : "Changes waiting for someone else's go-ahead: role changes and medium-risk changes in production, high-risk changes anywhere, and every change across several environments or a whole environment at once. Approved changes are carried out straight away."} />
      {review.dialog}
      {note}
      <State loading={loading} error={error} empty={data && !data.approvals.length && "Nothing has been asked for."}>
        <DataTable
          rows={data?.approvals ?? []}
          label="Approval requests"
          rowKey={(a) => a.id}
          initialSort={{ key: "asked", desc: true }}
          columns={[
            {
              key: "change",
              label: "Change",
              head: true,
              value: (a) => a.summary,
              render: (a) => (
                <>
                  {a.summary}
                  {a.batch && <span className="chip">Batch</span>}
                  {a.reason ? <div className="tile-sub">Reason: {a.reason}</div> : null}
                  {a.note ? <div className="tile-sub">Approver's note: {a.note}</div> : null}
                  <Parts a={a} />
                </>
              )
            },
            { key: "by", label: "Asked by", value: (a) => a.requester?.name ?? a.requestedBy },
            { key: "asked", label: "Asked", width: "170px", value: (a) => a.requestedAt, render: (a) => when(a.requestedAt) },
            { key: "status", label: "Status", value: (a) => STATUS_WORDS[a.status] ?? a.status, render: (a) => {
              const content2 = () => {
                if (a.status === "pending" && a.approvalsNeeded) return <div className="tile-sub">Needs {a.approvalsNeeded} approvers, other than the person who asked; {a.approvals?.length ? `approved so far by ${a.approvals.map((x) => x.by).join(", ")}` : "none yet"}.</div>;
                if (a.decidedBy) return <div className="tile-sub">{a.selfApproved ? "self-approved" : `by ${a.decidedBy}`}{a.decidedAt ? `, ${when(a.decidedAt)}` : ""}</div>;
                return null;
              };
              return (<><span className={`dot ${STATUS_DOT[a.status] ?? "grey"}`} aria-hidden="true" />{STATUS_WORDS[a.status] ?? a.status}{content2()}</>);
            } },
            {
              key: "decide",
              label: "Decide",
              value: () => "",
              render: (a) =>
                {
                if (a.status !== "pending") return null;
                if (a.requestedBy === me.principal.id && me.selfApprove && data?.canDecide && !a.approvalsNeeded) return <div className="decide">
                    <Button size="small" appearance="primary" disabled={busy}
                      onClick={() => review.open({ title: "Approve and apply", action: "Approve and apply", field: "Note",
                        detail: <><p>{a.summary}</p><p>{a.reason}</p><p>Only you use this console, so you approve your own changes. It's kept in the audit log as self-approved.</p><strong>This change is carried out immediately.</strong></>,
                        submit: (text) => decide(a.id, true, text) })}>Approve and apply</Button>
                    <Button size="small" disabled={busy} onClick={() => review.open({ title: "Cancel my request", action: "Withdraw request", detail: a.summary, submit: () => cancel(a.id) })}>Cancel</Button>
                  </div>;
                if (a.requestedBy === me.principal.id) return <Button size="small" disabled={busy} onClick={() => review.open({ title: "Cancel my request", action: "Withdraw request", detail: a.summary, submit: () => cancel(a.id) })}>
                    Cancel my request
                  </Button>;
                if (data?.canDecide) return <div className="decide">
                    {["Approve", "Turn down"].map((label) => (
                      <Button key={label} size="small" appearance={label === "Approve" ? "primary" : "secondary"} disabled={busy}
                        onClick={() => review.open({ title: label + " request", action: label, field: "Note",
                          detail: <><p>{a.summary}</p><p>{a.reason}</p>{label === "Approve" && <strong>{a.approvalsNeeded && (a.approvals?.length ?? 0) + 1 < a.approvalsNeeded ? `This needs ${a.approvalsNeeded} approvers: it's carried out once the last one approves.` : "Approval carries out this change immediately."}</strong>}</>,
                          submit: (text) => decide(a.id, label === "Approve", text) })}>{label}</Button>
                    ))}
                  </div>;
                return null;
              }
            }
          ]}
        />
      </State>
    </section>
  );
}

/** The pages this file adds, by route. */
export const MODULE_PAGES: Record<string, { component: (p: PageProps) => ReactNode }> = {
  "#/admin/health-score": { component: ScoreModel },
  "#/health": { component: Health },
  "#/value": { component: Value },
  "#/capacity": { component: Capacity },
  "#/bc": { component: BusinessCentral },
  "#/azure": { component: Azure },
  "#/sharepoint": { component: SharePoint },
  "#/assistant": { component: Assistant },
  "#/mcp": { component: Mcp },
  "#/jobs": { component: Jobs },
  "#/runs": { component: Runs },
  "#/solutions": { component: Solutions },
  "#/appsfeatures": { component: AppsFeaturesPage },
  "#/envcompare": { component: EnvCompare },
  "#/solutioncompare": { component: SolutionCompare },
  "#/readiness": { component: ReadinessPage },
  "#/whatchanged": { component: WhatChanged },
  "#/monthly": { component: MonthlyPage },
  "#/alerts": { component: AlertsPage },
  "#/delivery": { component: DeliveryPage },
  "#/risks": { component: RisksPage },
  "#/investigate": { component: InvestigatePage },
  "#/supportview": { component: SupportView },
  "#/digest": { component: Digest },
  "#/releasewave": { component: Wave },
  "#/dependencies": { component: DependencyImpact },
  "#/datamodel": { component: DataModel },
  "#/cascade": { component: CascadeCheck },
  "#/forget": { component: ForgetPage },
  "#/linked": { component: LinkedPage },
  "#/duplicates": { component: DuplicatesPage },
  "#/merge": { component: MergePage },
  "#/lifecycle": { component: LifecyclePage },
  "#/storage": { component: StoragePage },
  "#/adminmode": { component: AdminModePage },
  "#/mailboxes": { component: MailboxesPage },
  "#/pipelines": { component: PipelinesPage },
  "#/clientscript": { component: ClientScriptPage },
  "#/colsecurity": { component: ColSecurityPage },
  "#/aiusage": { component: AiUsagePage },
  "#/managedenv": { component: ManagedEnvPage },
  "#/codereview": { component: CodeReviewPage },
  "#/adminsecurity": { component: AdminSecurityPage },
  "#/doclocations": { component: DocLocationsPage },
  "#/azurespend": { component: AzureSpendPage },
  "#/datacheck": { component: DataCheckPage },
  "#/handover": { component: ConnectionHandover },
  "#/security": { component: SecurityRoles },
  "#/usersettings": { component: UserSettings },
  "#/auditexplorer": { component: AuditExplorer },
  "#/usage": { component: UsagePage },
  "#/powerpages": { component: PowerPagesPage },
  "#/expiring": { component: ExpiringPage },
  "#/journeys": { component: JourneysPage },
  "#/quotas": { component: QuotasPage },
  "#/updates": { component: UpdatesPage },
  "#/roadmap": { component: RoadmapPage },
  "#/versions": { component: VersionsPage },
  "#/admin/schedules": { component: SchedulesPage },
  "#/servicehealth": { component: ServiceHealth },
  "#/vulnerabilities": { component: VulnerabilitiesPage },
  "#/governance": { component: Governance },
  "#/registrations": { component: Registrations },
  "#/licences": { component: Licences },
  "#/components": { component: Components },
  "#/variables": { component: Variables },
  "#/roles": { component: RoleBuilder },
  "#/admin/approvals": { component: Approvals }
};
