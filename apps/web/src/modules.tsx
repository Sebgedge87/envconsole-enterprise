/**
 * The core functions' pages (pack 2b): Capacity, Licences, Flows & plug-ins, Environment variables,
 * the Role builder, and Admin › Approvals. Reads come straight from the client's systems through the
 * API; every change goes through the change route, so a page shows "applied" or "waiting for approval".
 */
import { Button, Checkbox, Field, Input, MessageBar, MessageBarBody, Table, TableBody, TableCell, TableHeader, TableHeaderCell, TableRow, Textarea } from "@fluentui/react-components";
import { ArrowDownload20Regular, ArrowUndo20Regular } from "@fluentui/react-icons";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { api, download, remember, remembered } from "./api.js";
import { Head, NeedClient, State, useAction, useData, type PageProps } from "./pages.js";
import { Choice } from "./choice.js";
import { DataTable, LineChart, Section, useEnvironment, type Column } from "./kit.js";

const num = (n: number) => n.toLocaleString();
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

type ChangeAnswer = { status: "applied"; results: { item: string; ok: boolean; error?: string }[] } | { status: "approval-needed"; approval: { id: string; summary: string } } | { status: "nothing-to-change" };

/** Sends a change, and keeps it so it can be sent again with its approval once someone approves it. */
function useChange(path: string, done: () => void) {
  const [answer, setAnswer] = useState<ChangeAnswer & { why?: string[] }>();
  const [last, setLast] = useState<Record<string, unknown>>();
  const { run, note, busy } = useAction();
  const send = (body: Record<string, unknown>) =>
    run(async () => {
      setLast(body);
      const a = await api<ChangeAnswer & { why?: string[] }>(path, { method: "POST", body });
      setAnswer(a);
      if (a.status === "applied") done();
    }, "Sent.");
  const outcome =
    answer?.status === "applied" ? (
      <MessageBar intent={answer.results.every((r) => r.ok) ? "success" : "warning"} className="note">
        <MessageBarBody>
          {answer.results.every((r) => r.ok) ? `Done: ${answer.results.length} change(s) made and logged.` : `Some didn't work: ${answer.results.filter((r) => !r.ok).map((r) => `${r.item}: ${r.error}`).join("; ")}`}
        </MessageBarBody>
      </MessageBar>
    ) : answer?.status === "approval-needed" ? (
      <MessageBar intent="info" className="note">
        <MessageBarBody>
          This needs someone else's approval first (Approvals in the menu). Nothing has changed yet.
          {answer.why?.length ? ` Why: ${answer.why.join(" ")}` : ""}{" "}
          <Button size="small" disabled={busy} onClick={() => last && send({ ...last, approvalId: answer.approval.id })}>
            Make the change now it's approved
          </Button>
        </MessageBarBody>
      </MessageBar>
    ) : answer?.status === "nothing-to-change" ? (
      <p className="empty">Nothing to change: the environment already matches.</p>
    ) : (
      note
    );
  return { send, outcome: answer ? outcome : note, busy };
}

function Reason({ value, onChange, production }: { value: string; onChange: (v: string) => void; production?: boolean }) {
  return (
    <Field label="Reason" hint={production ? "Needed in production, and kept in the audit log." : "Kept in the audit log."}>
      <Input value={value} onChange={(_, d) => onChange(d.value)} maxLength={500} />
    </Field>
  );
}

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

function Capacity({ me, client }: PageProps) {
  const { env, picker, loading, error } = useEnvironment(client);
  const report = useData<CapacityAnswer>(env ? `/api/capacity/report?environment=${env.id}` : null);
  if (!client) return <NeedClient me={me} />;
  const r = report.data;
  const g = r?.growth;
  const last = r?.current ?? r?.history.at(-1);
  return (
    <section>
      <Head crumb="Dataverse & Power Platform" title="Capacity" lede="How much database, file and log storage each environment uses, how fast it's growing, and where it would be at that rate. A reading is kept each day the page is opened (and on each daily run), so growth builds up over time. Read only: nothing is changed." />
      <State loading={loading} error={error} empty={!env && "This client has no Dataverse environments yet."}>
        {picker}
        <State loading={report.loading && !r} error={report.error}>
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
      </State>
    </section>
  );
}

// ---------------------------------------------------------------- Licences

function Licences({ me, client }: PageProps) {
  const { data, loading, error } = useData<{ licences: { skuId: string; name: string; purchased: number; assigned: number; spare: number; warning: number; dynamics: boolean }[]; spare: number }>(client ? "/api/licences/summary" : null);
  const [sku, setSku] = useState("");
  const holders = useData<{ holders: { name: string; login: string; enabled: boolean }[] }>(sku ? `/api/licences/holders?sku=${sku}` : null);
  if (!client) return <NeedClient me={me} />;
  return (
    <section>
      <Head crumb="Tenant" title="Licences" lede="What the tenant has bought, assigned and has spare, from Microsoft Graph. Dynamics 365 and Power Platform first." />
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
        <Section title="Licences in the tenant" sub="Dynamics 365 and Power Platform first. Choose Show to see who has one.">
          <DataTable
            rows={[...(data?.licences ?? [])].sort((x, y) => Number(y.dynamics) - Number(x.dynamics))}
            label="Licences"
            rowKey={(l) => l.skuId}
            columns={[
              { key: "name", label: "Licence", head: true, value: (l) => l.name, render: (l) => (<>{l.name}{l.dynamics && <span className="chip">Dynamics 365 / Power Platform</span>}{l.warning ? <span className="chip warn">{l.warning} expiring</span> : null}</>) },
              { key: "purchased", label: "Bought", numeric: true, value: (l) => l.purchased },
              { key: "assigned", label: "Assigned", numeric: true, value: (l) => l.assigned },
              { key: "spare", label: "Spare", numeric: true, value: (l) => l.spare },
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
    </section>
  );
}

// ---------------------------------------------------------------- Flows & plug-ins

const KIND_NAMES: Record<string, string> = { flow: "Cloud flows", workflow: "Classic workflows", rule: "Business rules", plugin: "Plug-in steps" };

function Components({ me, client }: PageProps) {
  const { env, picker, loading, error } = useEnvironment(client);
  const [kind, setKind] = useState("flow");
  const list = useData<{ items: { id: string; name: string; on: boolean; target: string; solution?: string }[] }>(env ? `/api/components/list?environment=${env.id}&kind=${kind}` : null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [reason, setReason] = useState("");
  const change = useChange("/api/components/state", list.again);
  useEffect(() => setPicked(new Set()), [env?.id, kind]);
  if (!client) return <NeedClient me={me} />;
  const items = list.data?.items ?? [];
  const send = (on: boolean) => change.send({ environment: env!.id, kind, on, items: items.filter((i) => picked.has(i.id)).map((i) => ({ id: i.id, name: i.name })), ...(reason ? { reason } : {}) });
  return (
    <section>
      <Head crumb="Dataverse & Power Platform" title="Flows & plug-ins" lede="Your own flows, workflows, business rules and plug-in steps, and whether each is on. Turning them on or off is logged; in production it needs a reason and someone else's approval." />
      <State loading={loading} error={error} empty={!env && "This client has no Dataverse environments yet."}>
        {picker}
        <div className="seg" role="group" aria-label="Show">
          {Object.entries(KIND_NAMES).map(([k, v]) => (
            <Button key={k} size="small" appearance={kind === k ? "primary" : "subtle"} aria-pressed={kind === k} onClick={() => setKind(k)}>
              {v}
            </Button>
          ))}
        </div>
        <State loading={list.loading} error={list.error} empty={list.data && !items.length && `No ${KIND_NAMES[kind]?.toLowerCase()} of your own here.`}>
          <DataTable
            rows={items}
            label={KIND_NAMES[kind] ?? "Components"}
            rowKey={(i) => i.id}
            initialSort={{ key: "name" }}
            toolbar={<span className="dt-count">{items.filter((i) => i.on).length} on, {items.filter((i) => !i.on).length} off</span>}
            columns={[
              { key: "pick", label: "Choose", value: (i) => (picked.has(i.id) ? 1 : 0), width: "64px", render: (i) => <Checkbox aria-label={`Choose ${i.name}`} checked={picked.has(i.id)} onChange={(_, d) => setPicked((s) => { const n = new Set(s); if (d.checked) n.add(i.id); else n.delete(i.id); return n; })} /> },
              { key: "name", label: "Name", head: true, value: (i) => i.name },
              { key: "on", label: "State", value: (i) => (i.on ? "On" : "Off"), render: (i) => (<><span className={`dot ${i.on ? "good" : "grey"}`} aria-hidden="true" />{i.on ? "On" : "Off"}</>), width: "90px" },
              { key: "target", label: "Runs on", value: (i) => i.target },
              { key: "solution", label: "Solution", value: (i) => i.solution ?? "" }
            ]}
          />
          <div className="stack-form">
            <Reason value={reason} onChange={setReason} production={env?.production} />
            <div className="row-form">
              <Button appearance="primary" disabled={!picked.size || change.busy} onClick={() => send(true)}>
                Turn on ({picked.size})
              </Button>
              <Button disabled={!picked.size || change.busy} onClick={() => send(false)}>
                Turn off ({picked.size})
              </Button>
            </div>
            {change.outcome}
          </div>
        </State>
      </State>
    </section>
  );
}

// ---------------------------------------------------------------- Environment variables

function Variables({ me, client }: PageProps) {
  const { env, picker, loading, error } = useEnvironment(client);
  const vars = useData<{ variables: { definitionId: string; schemaName: string; displayName: string; type: string; secret: boolean; defaultValue?: string; currentValue?: string; missing: boolean }[] }>(env ? `/api/variables/list?environment=${env.id}` : null);
  const refs = useData<{ connections: { id: string; displayName: string; connector: string; connected: boolean }[] }>(env ? `/api/variables/connections?environment=${env.id}` : null);
  const [editing, setEditing] = useState<{ schemaName: string; value: string } | null>(null);
  const [reason, setReason] = useState("");
  const change = useChange("/api/variables/set", vars.again);
  if (!client) return <NeedClient me={me} />;
  const list = vars.data?.variables ?? [];
  return (
    <section>
      <Head crumb="Dataverse & Power Platform" title="Environment variables" lede="Each variable's value in this environment, and which are missing. Secrets show by name only: their values stay in Azure Key Vault." />
      <State loading={loading} error={error} empty={!env && "This client has no Dataverse environments yet."}>
        {picker}
        <State loading={vars.loading} error={vars.error} empty={vars.data && !list.length && "No environment variables here."}>
          <Section title="Variables" sub={`${list.filter((v) => v.missing).length} missing a value here.`} flush>
            <DataTable
              rows={list}
              label="Environment variables"
              rowKey={(v) => v.definitionId}
              initialSort={{ key: "name" }}
              columns={[
                { key: "name", label: "Variable", head: true, value: (v) => v.displayName, render: (v) => (<>{v.displayName}{v.missing ? <span className="chip warn">Missing</span> : null}</>) },
                { key: "schema", label: "Schema name", mono: true, value: (v) => v.schemaName },
                { key: "type", label: "Type", value: (v) => v.type },
                { key: "value", label: "Value here", mono: true, value: (v) => (v.secret ? "In Key Vault" : (v.currentValue ?? "")) },
                { key: "default", label: "Default", mono: true, value: (v) => (v.secret ? "" : (v.defaultValue ?? "")) },
                { key: "set", label: "Set", value: () => "", width: "80px", render: (v) => (!v.secret ? <Button size="small" appearance="subtle" onClick={() => setEditing({ schemaName: v.schemaName, value: v.currentValue ?? v.defaultValue ?? "" })}>Set</Button> : null) }
              ]}
            />
          </Section>
          {editing && (
            <div className="stack-form">
              <h2 className="h2">Set {editing.schemaName}</h2>
              <Field label="Value">
                <Textarea value={editing.value} onChange={(_, d) => setEditing({ ...editing, value: d.value })} resize="vertical" />
              </Field>
              <Reason value={reason} onChange={setReason} production={env?.production} />
              <div className="row-form">
                <Button appearance="primary" disabled={change.busy} onClick={() => change.send({ environment: env!.id, items: [editing], ...(reason ? { reason } : {}) })}>
                  Set the value
                </Button>
                <Button onClick={() => setEditing(null)}>Cancel</Button>
              </div>
            </div>
          )}
          {change.outcome}
        </State>
        <Section title="Connection references" sub="Which connections flows here use. One with no connection stops its flows running." flush>
        <State loading={refs.loading} error={refs.error} empty={refs.data && !refs.data.connections.length && "No connection references here."}>
          <DataTable
            rows={refs.data?.connections ?? []}
            label="Connection references"
            rowKey={(c) => c.id}
            initialSort={{ key: "connected" }}
            columns={[
              { key: "name", label: "Connection reference", head: true, value: (c) => c.displayName },
              { key: "connector", label: "Connector", mono: true, value: (c) => c.connector },
              { key: "connected", label: "Connection", value: (c) => (c.connected ? "Connected" : "None"), render: (c) => (<><span className={`dot ${c.connected ? "good" : "red"}`} aria-hidden="true" />{c.connected ? "Connected" : "No connection"}</>) }
            ]}
          />
        </State>
        </Section>
      </State>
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
  role: string;
  create: boolean;
  changes: { privilege: string; table?: string; action?: string; from: string; to: string }[];
  problems: string[];
  warnings: string[];
  highRisk: string[];
}

function RoleBuilder({ me, client }: PageProps) {
  const { env, picker, loading, error } = useEnvironment(client);
  const roles = useData<{ roles: { id: string; name: string; managed: boolean; users: number; teams: number }[] }>(env ? `/api/roles/list?environment=${env.id}` : null);
  const snaps = useData<{ id: string; at: string; actor: string; reason: string; roles: { role: string; ok: boolean }[]; undoneAt?: string }[]>(env ? `/api/roles/snapshots?environment=${env.id}` : null);
  const [from, setFrom] = useState("");
  const [spec, setSpec] = useState<Spec>();
  const [plans, setPlans] = useState<Plan[]>();
  const [planned, setPlanned] = useState<Spec[]>([]);
  const [problems, setProblems] = useState<{ role: string; message: string }[]>([]);
  const [reason, setReason] = useState("");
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
      setPlanned([spec!]);
      setPlans((await api<{ plans: Plan[] }>("/api/roles/plan", { method: "POST", body: { environment: env!.id, specs: [spec] } })).plans);
    }, "Planned: nothing has changed yet.");
  const importFile = (f: File) =>
    load.run(async () => {
      if (f.size > 10_000_000) throw new Error("The file is larger than 10 MB.");
      const r = await api<{ specs: Spec[]; problems: { role: string; message: string }[]; plans: Plan[] }>(`/api/roles/import?environment=${env!.id}`, { method: "POST", body: f });
      setSpec(undefined);
      setProblems(r.problems);
      setPlanned(r.specs.filter((x) => x.action !== "Leave"));
      setPlans(r.plans);
    }, "Imported and planned: nothing has changed yet.");
  const canApply = !!plans?.length && !problems.length && plans.every((p) => !p.problems.length) && plans.some((p) => p.changes.length > 0);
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
          {plans?.map((p) => (
            <div key={p.role} className="stack-form">
              <h2 className="h2">
                {p.changes.length ? `${p.create ? "Create" : "Change"} ${p.role}: ${p.changes.length} privilege(s)` : `${p.role}: nothing to change`}
              </h2>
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
          ))}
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
          {canApply && (
            <div className="stack-form">
              <Reason value={reason} onChange={setReason} production />
              <div className="row-form">
                <Button appearance="primary" disabled={apply.busy || reason.trim().length < 3} onClick={() => apply.send({ environment: env!.id, specs: planned, reason })}>
                  Apply {planned.length > 1 ? `${planned.length} roles ` : ""}to {env?.name}
                </Button>
              </div>
              {apply.outcome}
            </div>
          )}
        </State>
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
                      <Button size="small" appearance="subtle" icon={<ArrowUndo20Regular />} disabled={undo.busy || reason.trim().length < 3} title={reason.trim().length < 3 ? "Give a reason above first" : undefined} onClick={() => undo.send({ environment: env!.id, snapshot: x.id, reason })}>
                        Undo
                      </Button>
                    )}
                  </>
                )
              }
            ]}
          />
          {!plans && <Reason value={reason} onChange={setReason} production />}
          {undo.outcome}
        </State>
        </Section>
      </State>
    </section>
  );
}

// ---------------------------------------------------------------- Admin › Approvals

function Approvals({ me, client }: PageProps) {
  const { data, loading, error, again } = useData<{ id: string; summary: string; reason?: string; requestedBy: string; requestedAt: string; status: string; decidedBy?: string }[]>(client ? "/api/admin/approvals" : null);
  const { run, note, busy } = useAction();
  if (!client) return <NeedClient me={me} />;
  const decide = (id: string, approve: boolean) => run(async () => (await api("/api/admin/approvals/decide", { method: "POST", body: { id, approve } }), again()), approve ? "Approved. The person who asked can now make the change." : "Turned down.");
  return (
    <section>
      <Head crumb="Home" title="Approvals" lede="Changes waiting for someone else's go-ahead: role changes and medium-risk changes in production, and high-risk changes anywhere. Approvals last 24 hours and work once." />
      {note}
      <State loading={loading} error={error} empty={data && !data.length && "Nothing has been asked for."}>
        <DataTable
          rows={data ?? []}
          label="Approval requests"
          rowKey={(a) => a.id}
          initialSort={{ key: "asked", desc: true }}
          columns={[
            { key: "change", label: "Change", head: true, value: (a) => a.summary, render: (a) => (<>{a.summary}{a.reason ? <div className="tile-sub">Reason: {a.reason}</div> : null}</>) },
            { key: "by", label: "Asked by", value: (a) => a.requestedBy },
            { key: "asked", label: "Asked", width: "180px", value: (a) => a.requestedAt, render: (a) => when(a.requestedAt) },
            { key: "status", label: "Status", value: (a) => a.status, render: (a) => (<><span className={`dot ${a.status === "pending" ? "amber" : a.status === "approved" ? "good" : "grey"}`} aria-hidden="true" />{a.status}{a.decidedBy ? ` by ${a.decidedBy}` : ""}</>) },
            {
              key: "decide",
              label: "Decide",
              value: () => "",
              render: (a) =>
                a.status === "pending" && a.requestedBy !== me.principal.id ? (
                  <>
                    <Button size="small" appearance="primary" disabled={busy} onClick={() => decide(a.id, true)}>
                      Approve
                    </Button>{" "}
                    <Button size="small" disabled={busy} onClick={() => decide(a.id, false)}>
                      Turn down
                    </Button>
                  </>
                ) : null
            }
          ]}
        />
      </State>
    </section>
  );
}

/** The pages this file adds, by route. */
export const MODULE_PAGES: Record<string, { component: (p: PageProps) => ReactNode }> = {
  "#/capacity": { component: Capacity },
  "#/licences": { component: Licences },
  "#/components": { component: Components },
  "#/variables": { component: Variables },
  "#/roles": { component: RoleBuilder },
  "#/admin/approvals": { component: Approvals }
};
