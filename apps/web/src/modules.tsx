/**
 * The core functions' pages (pack 2b): Capacity, Licences, Flows & plug-ins, Environment variables,
 * the Role builder, and Admin › Approvals. Reads come straight from the client's systems through the
 * API; every change goes through the change route, so a page shows "applied" or "waiting for approval".
 */
import { Button, Checkbox, Field, Input, MessageBar, MessageBarBody, Select, Table, TableBody, TableCell, TableHeader, TableHeaderCell, TableRow, Textarea } from "@fluentui/react-components";
import { ArrowDownload20Regular, ArrowUndo20Regular } from "@fluentui/react-icons";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { api, download, remember, remembered } from "./api.js";
import { Head, NeedClient, State, useAction, useData, type PageProps } from "./pages.js";

interface Env {
  id: string;
  name: string;
  kind: string;
  production: boolean;
}

const gb = (mb: number) => (mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${Math.round(mb)} MB`);
const num = (n: number) => n.toLocaleString();
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

/** Picks one of the client's Dataverse environments, remembered per client in this browser. */
function useEnvironment(client: string): { env: Env | undefined; picker: ReactNode; loading: boolean; error: string } {
  const { data, loading, error } = useData<Env[]>(client ? "/api/admin/environments" : null);
  const list = useMemo(() => (data ?? []).filter((e) => e.kind === "dataverse"), [data]);
  const key = `ece.env.${client}`;
  const [id, setId] = useState<string>(remembered(key) ?? "");
  const env = list.find((e) => e.id === id) ?? list[0];
  const picker = list.length ? (
    <Field label="Environment">
      <Select value={env?.id ?? ""} onChange={(_, d) => (setId(d.value), remember(key, d.value))}>
        {list.map((e) => (
          <option key={e.id} value={e.id}>
            {e.name}
            {e.production ? " (production)" : ""}
          </option>
        ))}
      </Select>
    </Field>
  ) : null;
  return { env, picker, loading, error };
}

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
}

function Capacity({ me, client }: PageProps) {
  const { env, picker, loading, error } = useEnvironment(client);
  const report = useData<{ current?: Reading; error?: string; history: Reading[]; growth?: { perMonthMb: Record<string, number>; projectedMb: { months: number; database: number; file: number; log: number }[] }; tables: { table: string; name: string; records: number }[]; tablesError?: string }>(env ? `/api/capacity/report?environment=${env.id}` : null);
  if (!client) return <NeedClient me={me} />;
  const r = report.data;
  return (
    <section>
      <Head crumb="Usage" title="Capacity" lede="Database, file and log storage, how fast it's growing, and the tables with the most records. Read only: nothing is changed." />
      <State loading={loading} error={error} empty={!env && "This client has no Dataverse environments yet."}>
        {picker}
        <State loading={report.loading} error={report.error}>
          {r?.error && (
            <MessageBar intent="warning" className="note">
              <MessageBarBody>{r.error}</MessageBarBody>
            </MessageBar>
          )}
          {r?.current && (
            <div className="tiles">
              {(["databaseMb", "fileMb", "logMb"] as const).map((k) => (
                <div className="tile" key={k}>
                  <div className="tile-label">{{ databaseMb: "Database", fileMb: "File", logMb: "Log" }[k]}</div>
                  <div className="tile-value">{gb(r.current![k])}</div>
                  {r.growth && <div className="tile-sub">{`${r.growth.perMonthMb[k.replace("Mb", "")]! >= 0 ? "+" : ""}${gb(r.growth.perMonthMb[k.replace("Mb", "")]!)} a month`}</div>}
                </div>
              ))}
            </div>
          )}
          {r && !r.growth && <p className="empty">Growth shows once readings are a week apart ({r.history.length} kept so far, one a day).</p>}
          {r?.growth && (
            <>
              <h2 className="h2">If it keeps growing like this</h2>
              <Table size="small" aria-label="Projected storage">
                <TableHeader>
                  <TableRow>
                    <TableHeaderCell>In</TableHeaderCell>
                    <TableHeaderCell>Database</TableHeaderCell>
                    <TableHeaderCell>File</TableHeaderCell>
                    <TableHeaderCell>Log</TableHeaderCell>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {r.growth.projectedMb.map((p) => (
                    <TableRow key={p.months}>
                      <TableCell>{p.months} months</TableCell>
                      <TableCell>{gb(p.database)}</TableCell>
                      <TableCell>{gb(p.file)}</TableCell>
                      <TableCell>{gb(p.log)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </>
          )}
          <h2 className="h2">Tables with the most records</h2>
          <State loading={false} error={r?.tablesError ?? ""} empty={r && !r.tables.length && "No record counts yet."}>
            <Table size="small" aria-label="Largest tables">
              <TableHeader>
                <TableRow>
                  <TableHeaderCell>Table</TableHeaderCell>
                  <TableHeaderCell>Records</TableHeaderCell>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(r?.tables ?? []).map((t) => (
                  <TableRow key={t.table}>
                    <TableCell>
                      {t.name} <span className="mono">{t.table}</span>
                    </TableCell>
                    <TableCell>{num(t.records)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </State>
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
      <Head crumb="Usage" title="Licences" lede="What the tenant has bought, assigned and has spare, from Microsoft Graph. Dynamics 365 and Power Platform first." />
      <State loading={loading} error={error} empty={data && !data.licences.length && "The tenant has no user licences."}>
        <p className="lede">{data?.spare ? `${num(data.spare)} Dynamics 365 and Power Platform licence(s) spare.` : "No spare Dynamics 365 or Power Platform licences."}</p>
        <Table size="small" aria-label="Licences">
          <TableHeader>
            <TableRow>
              <TableHeaderCell>Licence</TableHeaderCell>
              <TableHeaderCell>Bought</TableHeaderCell>
              <TableHeaderCell>Assigned</TableHeaderCell>
              <TableHeaderCell>Spare</TableHeaderCell>
              <TableHeaderCell>Who has it</TableHeaderCell>
            </TableRow>
          </TableHeader>
          <TableBody>
            {(data?.licences ?? []).map((l) => (
              <TableRow key={l.skuId}>
                <TableCell>
                  {l.name}
                  {l.warning ? <span className="chip">{l.warning} expiring</span> : null}
                </TableCell>
                <TableCell>{num(l.purchased)}</TableCell>
                <TableCell>{num(l.assigned)}</TableCell>
                <TableCell>{num(l.spare)}</TableCell>
                <TableCell>
                  <Button size="small" appearance="subtle" onClick={() => setSku(l.skuId)}>
                    Show
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {sku && (
          <>
            <h2 className="h2">Who has {data?.licences.find((l) => l.skuId === sku)?.name}</h2>
            <State loading={holders.loading} error={holders.error} empty={holders.data && !holders.data.holders.length && "Nobody."}>
              <ul className="wrap">
                {(holders.data?.holders ?? []).map((h) => (
                  <li key={h.login}>
                    {h.name} <span className="mono">{h.login}</span>
                    {h.enabled ? "" : " (account turned off)"}
                  </li>
                ))}
              </ul>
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
      <Head crumb="Solutions" title="Flows & plug-ins" lede="Your own flows, workflows, business rules and plug-in steps, and whether each is on. Turning them on or off is logged; in production it needs a reason and someone else's approval." />
      <State loading={loading} error={error} empty={!env && "This client has no Dataverse environments yet."}>
        <div className="row-form">
          {picker}
          <Field label="Show">
            <Select value={kind} onChange={(_, d) => setKind(d.value)}>
              {Object.entries(KIND_NAMES).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <State loading={list.loading} error={list.error} empty={list.data && !items.length && `No ${KIND_NAMES[kind]?.toLowerCase()} of your own here.`}>
          <Table size="small" aria-label={KIND_NAMES[kind]}>
            <TableHeader>
              <TableRow>
                <TableHeaderCell style={{ width: 48 }}>
                  <span className="sr">Choose</span>
                </TableHeaderCell>
                <TableHeaderCell>Name</TableHeaderCell>
                <TableHeaderCell>On</TableHeaderCell>
                <TableHeaderCell>Runs on</TableHeaderCell>
                <TableHeaderCell>Solution</TableHeaderCell>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((i) => (
                <TableRow key={i.id}>
                  <TableCell>
                    <Checkbox aria-label={`Choose ${i.name}`} checked={picked.has(i.id)} onChange={(_, d) => setPicked((s) => { const n = new Set(s); if (d.checked) n.add(i.id); else n.delete(i.id); return n; })} />
                  </TableCell>
                  <TableCell>{i.name}</TableCell>
                  <TableCell>{i.on ? "On" : "Off"}</TableCell>
                  <TableCell className="wrap">{i.target}</TableCell>
                  <TableCell>{i.solution ?? ""}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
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
      <Head crumb="Solutions" title="Environment variables" lede="Each variable's value in this environment, and which are missing. Secrets show by name only: their values stay in Azure Key Vault." />
      <State loading={loading} error={error} empty={!env && "This client has no Dataverse environments yet."}>
        {picker}
        <State loading={vars.loading} error={vars.error} empty={vars.data && !list.length && "No environment variables here."}>
          <Table size="small" aria-label="Environment variables">
            <TableHeader>
              <TableRow>
                <TableHeaderCell>Variable</TableHeaderCell>
                <TableHeaderCell>Type</TableHeaderCell>
                <TableHeaderCell>Value here</TableHeaderCell>
                <TableHeaderCell>Default</TableHeaderCell>
                <TableHeaderCell>
                  <span className="sr">Set</span>
                </TableHeaderCell>
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.map((v) => (
                <TableRow key={v.definitionId}>
                  <TableCell>
                    {v.displayName} <span className="mono">{v.schemaName}</span>
                    {v.missing ? <span className="chip">Missing</span> : null}
                  </TableCell>
                  <TableCell>{v.type}</TableCell>
                  <TableCell className="mono wrap">{v.secret ? "In Key Vault" : (v.currentValue ?? "")}</TableCell>
                  <TableCell className="mono wrap">{v.secret ? "" : (v.defaultValue ?? "")}</TableCell>
                  <TableCell>
                    {!v.secret && (
                      <Button size="small" appearance="subtle" onClick={() => setEditing({ schemaName: v.schemaName, value: v.currentValue ?? v.defaultValue ?? "" })}>
                        Set
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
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
        <h2 className="h2">Connection references</h2>
        <State loading={refs.loading} error={refs.error} empty={refs.data && !refs.data.connections.length && "No connection references here."}>
          <ul className="wrap">
            {(refs.data?.connections ?? []).map((c) => (
              <li key={c.id}>
                {c.displayName} ({c.connector}): {c.connected ? "connected" : <strong>no connection</strong>}
              </li>
            ))}
          </ul>
        </State>
      </State>
    </section>
  );
}

// ---------------------------------------------------------------- Role builder

const LEVELS = ["None", "User", "Business unit", "Parent: child business units", "Organisation"];
const SHORT: Record<string, string> = { None: "None", User: "User", "Business unit": "Business unit", "Parent: child business units": "Parent: child units", Organisation: "Organisation" };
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
      <Head crumb="Security" title="Role builder" lede="Start from a role, set a level for each table and action, see exactly what would change, then apply it. Every change needs a reason and is kept so it can be undone. Production, and high-risk privileges anywhere, need someone else's approval." />
      <State loading={loading} error={error} empty={!env && "This client has no Dataverse environments yet."}>
        {picker}
        <State loading={roles.loading} error={roles.error}>
          <div className="row-form">
            <Field label="Start from">
              <Select value={from} onChange={(_, d) => setFrom(d.value)}>
                <option value="">Choose…</option>
                <option value="custom-tables">A new role with every custom table</option>
                {(roles.data?.roles ?? []).map((r) => (
                  <option key={r.id} value={r.name}>
                    {r.name} ({r.users} people, {r.teams} teams{r.managed ? ", managed" : ""})
                  </option>
                ))}
              </Select>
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
                  <Select value={spec.action} onChange={(_, d) => setSpec({ ...spec, action: d.value as Spec["action"] })}>
                    <option value="Update">Changes to this role</option>
                    <option value="Create">A new role</option>
                  </Select>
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
                            <Select size="small" aria-label={`${t.table} ${a}`} value={t.levels[a] ?? "None"} onChange={(_, d) => setLevel(t.table, a, d.value)}>
                              {LEVELS.map((l) => (
                                <option key={l} value={l}>
                                  {SHORT[l]}
                                </option>
                              ))}
                            </Select>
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
        <h2 className="h2">Changes made here</h2>
        <State loading={snaps.loading} error={snaps.error} empty={snaps.data && !snaps.data.length && "No role changes yet."}>
          <Table size="small" aria-label="Role changes">
            <TableHeader>
              <TableRow>
                <TableHeaderCell>When</TableHeaderCell>
                <TableHeaderCell>Who</TableHeaderCell>
                <TableHeaderCell>Roles</TableHeaderCell>
                <TableHeaderCell>Reason</TableHeaderCell>
                <TableHeaderCell>
                  <span className="sr">Actions</span>
                </TableHeaderCell>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(snaps.data ?? []).map((s) => (
                <TableRow key={s.id}>
                  <TableCell>{when(s.at)}</TableCell>
                  <TableCell>{s.actor}</TableCell>
                  <TableCell>{s.roles.map((r) => r.role).join(", ")}</TableCell>
                  <TableCell className="wrap">{s.reason}</TableCell>
                  <TableCell>
                    <Button size="small" appearance="subtle" icon={<ArrowDownload20Regular />} onClick={() => download(`/api/roles/record?environment=${env!.id}&snapshot=${s.id}`, "role-change.csv")}>
                      Record
                    </Button>
                    {s.undoneAt ? (
                      <span className="chip">Undone</span>
                    ) : (
                      <Button size="small" appearance="subtle" icon={<ArrowUndo20Regular />} disabled={undo.busy || reason.trim().length < 3} title={reason.trim().length < 3 ? "Give a reason above first" : undefined} onClick={() => undo.send({ environment: env!.id, snapshot: s.id, reason })}>
                        Undo
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {!plans && <Reason value={reason} onChange={setReason} production />}
          {undo.outcome}
        </State>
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
        <Table size="small" aria-label="Approval requests">
          <TableHeader>
            <TableRow>
              <TableHeaderCell>Change</TableHeaderCell>
              <TableHeaderCell>Asked by</TableHeaderCell>
              <TableHeaderCell>Status</TableHeaderCell>
              <TableHeaderCell>
                <span className="sr">Decide</span>
              </TableHeaderCell>
            </TableRow>
          </TableHeader>
          <TableBody>
            {(data ?? []).map((a) => (
              <TableRow key={a.id}>
                <TableCell className="wrap">
                  {a.summary}
                  {a.reason ? <div className="tile-sub">Reason: {a.reason}</div> : null}
                </TableCell>
                <TableCell>
                  {a.requestedBy}, {when(a.requestedAt)}
                </TableCell>
                <TableCell>{a.status}{a.decidedBy ? ` by ${a.decidedBy}` : ""}</TableCell>
                <TableCell>
                  {a.status === "pending" && a.requestedBy !== me.principal.id && (
                    <>
                      <Button size="small" appearance="primary" disabled={busy} onClick={() => decide(a.id, true)}>
                        Approve
                      </Button>{" "}
                      <Button size="small" disabled={busy} onClick={() => decide(a.id, false)}>
                        Turn down
                      </Button>
                    </>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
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
