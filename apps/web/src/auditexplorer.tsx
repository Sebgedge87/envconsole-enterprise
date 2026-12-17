/**
 * Audit explorer (function 19): a record's whole history from a pasted link, with before, after and
 * now side by side; what one person, or everyone, did in the chosen environments; bulk delete and import
 * jobs; and what probably made a change. Reads only.
 * Content follows the original's public/pages/auditexplorer.js; the layout uses the Fluent kit.
 */
import { Button, Checkbox, Field, Input } from "@fluentui/react-components";
import { ArrowDownload20Regular, Search20Regular } from "@fluentui/react-icons";
import { useEffect, useMemo, useState } from "react";
import { api, download } from "./api.js";
import { Choice } from "./choice.js";
import { DataTable, Section, useEnvironment, type Column, type MatrixEnv } from "./kit.js";
import { Head, NeedClient, State, useAction, useData, type PageProps } from "./pages.js";

const CRUMB = "Dataverse & Power Platform";
type Category = "created" | "updated" | "deleted" | "assigned" | "shared" | "signin" | "security" | "other";
interface Entry { id: string; at: string; category: Category; action: string; table: string; record: string; recordId?: string; changes: { column: string; old: string; new: string }[]; callingUser?: string; by?: string }
interface Person { name: string; login: string; disabled: boolean; kind?: string; environments: string[] }
interface Activity { person?: { name: string; login: string }; entries: Entry[]; truncated: boolean; counts: Record<Category, number> }
interface Every<T> { environments: MatrixEnv[]; results: Record<string, T>; errors: Record<string, string> }
interface History { environment: MatrixEnv; table: string; id: string; name: string; entries: Entry[]; truncated: boolean; now?: Record<string, string>; deleted: boolean }
interface Job { kind: string; name: string; by?: string; byThisPerson: boolean; started?: string; completed?: string; status?: string; deleted?: number; failed?: number; recurring?: boolean }
interface Origin { candidates: { kind: string; name: string; likelihood: string; why: string; when?: string; microsoft?: boolean }[]; notes: string[] }

const CATS: [Category, string, string][] = [["created", "Created", "good"], ["updated", "Updated", "info"], ["deleted", "Deleted", "bad"], ["assigned", "Assigned", "info"], ["shared", "Shared", "warn"], ["signin", "Signed in", ""], ["security", "Security", "warn"], ["other", "Other", ""]];
const CAT = Object.fromEntries(CATS.map(([k, l, c]) => [k, { label: l, cls: c }])) as Record<Category, { label: string; cls: string }>;
const when = (s?: string) => (s ? s.slice(0, 16).replace("T", " ") : "");
const PERIODS = [{ value: "24h", label: "24 hours" }, { value: "7d", label: "7 days" }, { value: "30d", label: "30 days" }, { value: "90d", label: "90 days" }, { value: "dates", label: "Dates" }];
const TABS = [{ value: "record", label: "A record" }, { value: "person", label: "A person" }, { value: "everyone", label: "Everyone" }, { value: "purview", label: "Purview exports" }];
const kind = (e: Entry) => <span className={`chip ${CAT[e.category].cls}`} title={e.action}>{CAT[e.category].label}</span>;

/** What probably made one change, on request. */
function OriginOf({ env, e }: Readonly<{ env: string; e: Entry }>) {
  const [o, setO] = useState<Origin>();
  const look = useAction();
  if (!o) return <Button size="small" appearance="subtle" disabled={look.busy} onClick={() => look.run(async () => setO(await api<Origin>(`/api/auditexplorer/origin?environment=${env}&table=${e.table}&record=${e.recordId ?? ""}&at=${encodeURIComponent(e.at)}&category=${e.category}&columns=${e.changes.map((c) => c.column).join(",")}`)), "")}>{look.busy ? "Looking…" : "What made this?"}{look.note}</Button>;
  return <div className="origin">
    {o.candidates.length ? <ul className="plain-list">{o.candidates.slice(0, 6).map((x) => <li key={x.kind + x.name}><span className={`chip ${x.likelihood === "ran then" ? "warn" : ""}`}>{x.likelihood}</span> {x.kind}: <strong>{x.name}</strong>{x.microsoft ? " (Microsoft)" : ""}<div className="tile-sub">{x.why}{x.when ? ` · ${when(x.when)}` : ""}</div></li>)}</ul> : <p className="tile-sub">Nothing ran then on this table; a person most likely made it in the app.</p>}
    {o.notes.map((n) => <p key={n} className="tile-sub">{n}</p>)}
  </div>;
}

/** The changed columns of an entry, before and after. */
function Changes({ e, now }: Readonly<{ e: Entry; now?: Record<string, string> }>) {
  if (!e.changes.length) return <span className="muted">{e.action}</span>;
  return <table className="changes"><tbody>{e.changes.slice(0, 40).map((c) => <tr key={c.column}>
    <th scope="row" className="mono">{c.column}</th><td className="old">{c.old || <span className="muted">empty</span>}</td><td aria-hidden="true">→</td><td className="new">{c.new || <span className="muted">empty</span>}</td>
    {now && <td className="tile-sub">{(() => {
      if (c.column in now) {
        if (now[c.column] === c.new) return "still";
        return `now ${now[c.column] || "empty"}`;
      }
      return "";
    })()}</td>}
  </tr>)}{e.changes.length > 40 && <tr><td colSpan={4} className="tile-sub">and {e.changes.length - 40} more columns (in the Excel download)</td></tr>}</tbody></table>;
}

function RecordTab({ me, client }: Readonly<Pick<PageProps, "me" | "client">>) {
  const { env, picker } = useEnvironment(client);
  const [link, setLink] = useState(() => new URLSearchParams(location.hash.split("?")[1] ?? "").get("link") ?? "");
  const [h, setH] = useState<History>();
  const show = useAction();
  const dl = useAction();
  const url = () => `/api/auditexplorer/record?environment=${env?.id ?? ""}&link=${encodeURIComponent(link.trim())}`;
  const read = () => show.run(async () => setH(await api<History>(url())), "");
  useEffect(() => { if (link && env && !h) void read(); }, [env?.id]);
  const cols: Column<Entry>[] = [
    { key: "at", label: "When", value: (e) => e.at, render: (e) => <span className="nowrap">{when(e.at)}</span> },
    { key: "by", label: "By", value: (e) => e.by ?? "", render: (e) => <>{e.by}{e.callingUser && <div className="tile-sub">through {e.callingUser}</div>}</> },
    { key: "kind", label: "Kind", value: (e) => e.category, render: kind },
    { key: "changes", label: "Before → after", value: (e) => e.changes.map((c) => `${c.column} ${c.old} ${c.new}`).join(" "), render: (e) => <Changes e={e} now={h?.now} /> },
    { key: "why", label: "", value: () => "", render: (e) => <OriginOf env={h!.environment.id} e={e} /> }
  ];
  return <>
    <Section title="A record's history" sub="Open the record in the app, copy the address and paste it here. The link picks the environment; for table:id, choose the environment below.">
      <div className="row-form wrap">
        <Field label="Record link" className="grow"><Input id="ax-link" value={link} onChange={(_, d) => setLink(d.value)} placeholder="https://example.crm11.dynamics.com/main.aspx?etn=account&id=…" /></Field>
        <Button appearance="primary" icon={<Search20Regular />} disabled={show.busy || !link.trim()} onClick={read}>{show.busy ? "Reading…" : "Show history"}</Button>
      </div>
      <details><summary>Environment for table:id</summary>{picker}</details>
      {show.note}
    </Section>
    {h && <Section title={h.name || h.id} sub={`${h.table} in ${h.environment.name}. ${h.entries.length}${h.truncated ? "+" : ""} audit entries, newest first.${h.deleted ? " The record has been deleted." : ""}`} flush>
      <div className="pad row-form">
        {h.deleted && <span className="chip bad">Deleted</span>}
        <Button size="small" icon={<ArrowDownload20Regular />} disabled={dl.busy} onClick={() => dl.run(() => download(url() + "&format=xlsx", "record-history.xlsx"), "Downloaded.")}>Download Excel</Button>
        {dl.note}
      </div>
      <DataTable rows={h.entries} columns={cols} viewOwner={me} label="Record history" rowKey={(e) => e.id} initialSort={{ key: "at", desc: true }} empty="The audit log has nothing for this record. Auditing may be off for the table." />
    </Section>}
  </>;
}

function ActivityTab({ me, client, everyone }: Pick<PageProps, "me" | "client"> & { everyone: boolean }) {
  const { list } = useEnvironment(client);
  const [q, setQ] = useState("");
  const [found, setFound] = useState<Person[]>();
  const [person, setPerson] = useState<Person>();
  const [period, setPeriod] = useState("7d");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [table, setTable] = useState("");
  const [picked, setPicked] = useState<string[]>();
  const [cat, setCat] = useState("");
  const [data, setData] = useState<Every<Activity | null>>();
  const [jobs, setJobs] = useState<Every<Job[]>>();
  const chosen = picked ?? list.map((e) => e.id);
  const find = useAction();
  const go = useAction();
  const dl = useAction();
  const since = period === "dates" ? `${from}..${to}` : period;
  const query = () => `${everyone ? "everyone=1" : ("login=" + encodeURIComponent(person!.login))}&since=${encodeURIComponent(since)}&environments=${chosen.join(",")}${table.trim() ? ("&table=" + encodeURIComponent(table.trim())) : ""}`;
  const run = () => go.run(async () => {
    const [a, j] = await Promise.all([api<Every<Activity | null>>(`/api/auditexplorer/activity?${query()}`), api<Every<Job[]>>(`/api/auditexplorer/jobs?${everyone ? "" : ("login=" + encodeURIComponent(person!.login) + "&")}since=${encodeURIComponent(since)}&environments=${chosen.join(",")}`)]);
    setData(a); setJobs(j); setCat("");
  }, "");
  const envName = (id: string) => data?.environments.find((e) => e.id === id)?.name ?? id;
  const rows = useMemo(() => (data ? Object.entries(data.results).flatMap(([env, r]) => (r?.entries ?? []).map((e) => ({ ...e, env }))) : []), [data]);
  const counts = useMemo(() => { const c: Partial<Record<Category, number>> = {}; for (const r of rows) { c[r.category] = (c[r.category] ?? 0) + 1; } return c; }, [rows]);
  const shown = cat ? rows.filter((r) => r.category === cat) : rows;
  const cols: Column<Entry & { env: string }>[] = [
    { key: "at", label: "When", value: (e) => e.at, render: (e) => <span className="nowrap">{when(e.at)}</span> },
    { key: "env", label: "Environment", value: (e) => envName(e.env) },
    ...(everyone ? [{ key: "by", label: "By", value: (e: Entry) => e.by ?? "", render: (e: Entry) => <>{e.by}{e.callingUser && <div className="tile-sub">through {e.callingUser}</div>}</> }] : []),
    { key: "kind", label: "Kind", value: (e) => e.category, render: kind },
    { key: "record", label: "Record", value: (e) => `${e.record} ${e.table}`, render: (e) => <>{e.record || <span className="muted">—</span>}<div className="tile-sub mono">{e.table}</div></> },
    { key: "changes", label: "Before → after", value: (e) => e.changes.map((c) => `${c.column} ${c.old} ${c.new}`).join(" "), render: (e) => <Changes e={e} /> },
    { key: "why", label: "", value: () => "", render: (e) => (e.recordId && e.category !== "signin" ? <OriginOf env={e.env} e={e} /> : null) }
  ];
  const jobRows = jobs ? Object.entries(jobs.results).flatMap(([env, l]) => (l ?? []).map((j, i) => ({ ...j, env, key: `${env}${i}` }))) : [];
  const ready = (everyone || person) && chosen.length && (period !== "dates" || (from && to));
  return <>
    <Section title={everyone ? "Everyone in the chosen environments" : "Who and when"} sub={everyone ? "Everything the audit log has, from everyone, up to 5,000 entries per environment." : "Find a person, an application user or a built-in account by name or sign-in. Disabled people's history still counts."}>
      {!everyone && <div className="row-form wrap">
        <Field label="Name or sign-in" className="grow"><Input id="ax-q" value={q} onChange={(_, d) => setQ(d.value)} placeholder="sam@example.com" onKeyDown={(k) => { if (k.key === "Enter" && q.trim().length > 1) void find.run(async () => setFound((await api<{ people: Person[] }>(`/api/auditexplorer/people?q=${encodeURIComponent(q.trim())}`)).people), ""); }} /></Field>
        <Button icon={<Search20Regular />} disabled={find.busy || q.trim().length < 2} onClick={() => find.run(async () => setFound((await api<{ people: Person[] }>(`/api/auditexplorer/people?q=${encodeURIComponent(q.trim())}`)).people), "")}>{find.busy ? "Finding…" : "Find"}</Button>
      </div>}
      {find.note}
      {!everyone && found && (found.length ? <div className="pills" role="radiogroup" aria-label="People found">{found.map((p) => <Button key={p.login} role="radio" aria-checked={person?.login === p.login} appearance={person?.login === p.login ? "primary" : "secondary"} onClick={() => { setPerson(p); setData(undefined); }}>{p.name}{p.kind === "application" ? " (app)" : ""}{p.disabled ? " (disabled)" : ""}</Button>)}</div> : <p className="tile-sub">Nobody matches.</p>)}
      <div className="row-form wrap">
        <Choice label="Period" value={period} onChange={setPeriod} options={PERIODS} />
        {period === "dates" && <><Field label="From"><Input id="ax-from" type="date" value={from} onChange={(_, d) => setFrom(d.value)} /></Field><Field label="To"><Input id="ax-to" type="date" value={to} onChange={(_, d) => setTo(d.value)} /></Field></>}
        <Field label="Table (optional)"><Input id="ax-table" value={table} onChange={(_, d) => setTable(d.value)} placeholder="account" /></Field>
      </div>
      <div className="pills" role="group" aria-label="Environments">
        {list.map((e) => <Checkbox key={e.id} label={e.name} checked={chosen.includes(e.id)} onChange={(_, x) => setPicked(x.checked ? [...new Set([...chosen, e.id])] : chosen.filter((y) => y !== e.id))} />)}
      </div>
      <Button appearance="primary" icon={<Search20Regular />} disabled={go.busy || !ready} onClick={run}>{(() => {
        if (go.busy) return "Reading the audit log…";
        if (everyone) return "Show activity";
        if (person) return `Show what ${person.name} did`;
        return "Choose a person first";
      })()}</Button>
      {go.note}
    </Section>
    {data && <>
      {Object.keys(data.errors).length > 0 && <p className="banner warn" role="status">Couldn't read {Object.entries(data.errors).map(([id, m]) => `${envName(id)} (${m})`).join("; ")}.</p>}
      {Object.entries(data.results).some(([, r]) => r?.truncated) && <p className="banner warn" role="status">Over 5,000 entries in {Object.entries(data.results).filter(([, r]) => r?.truncated).map(([id]) => envName(id)).join(", ")}: only the newest are shown. Choose a shorter period or a table.</p>}
      <div className="tiles">
        {CATS.filter(([k]) => k !== "other" || counts.other).map(([k, label]) => <button key={k} type="button" className={`tile tile-button${cat === k ? " on" : ""}`} aria-pressed={cat === k} onClick={() => setCat(cat === k ? "" : k)}><div className="tile-label">{label}</div><div className="tile-value">{counts[k] ?? 0}</div></button>)}
      </div>
      <Section title={`${shown.length} entries${cat ? (": " + CAT[cat as Category].label.toLowerCase()) : ""}`} sub="Newest first. Choose a tile to show one kind. Through means a plug-in or integration acted for the person." flush>
        <div className="pad row-form"><Button size="small" icon={<ArrowDownload20Regular />} disabled={dl.busy} onClick={() => dl.run(() => download(`/api/auditexplorer/activity?${query()}&format=xlsx`, "audit.xlsx"), "Downloaded.")}>Download Excel</Button>{dl.note}</div>
        <DataTable rows={shown} columns={cols} viewOwner={me} label="Audit activity" rowKey={(e) => e.env + e.id} initialSort={{ key: "at", desc: true }} empty="Nothing in the audit log for this period. Auditing may be off in the environment or for the table." />
      </Section>
      <Section title={`Bulk delete and import jobs (${jobRows.length})`} sub="The usual cause of many deletes or changes nobody made by hand." flush>
        <DataTable rows={jobRows} label="Bulk jobs" rowKey={(j) => j.key} initialSort={{ key: "started", desc: true }} empty="No bulk delete or import jobs in this period."
          columns={[{ key: "started", label: "Started", value: (j) => j.started ?? "", render: (j) => <span className="nowrap">{when(j.started)}</span> }, { key: "env", label: "Environment", value: (j) => envName(j.env) }, { key: "kind", label: "Kind", value: (j) => j.kind },
            { key: "name", label: "Job", value: (j) => j.name, render: (j) => <>{j.name}{j.recurring && <span className="chip">Recurring</span>}{j.byThisPerson && <span className="chip warn">This person</span>}</> }, { key: "by", label: "By", value: (j) => j.by ?? "" },
            { key: "status", label: "Status", value: (j) => j.status ?? "" }, { key: "deleted", label: "Deleted", numeric: true, value: (j) => j.deleted ?? "" }]} />
      </Section>
    </>}
  </>;
}

function PurviewTab({ client }: Readonly<{ client: string }>) {
  const { env, picker } = useEnvironment(client);
  const list = useData<{ queries: { id: string; displayName?: string; status?: string; filterStartDateTime?: string; filterEndDateTime?: string; createdDateTime?: string }[]; canStart: boolean }>("/api/auditexplorer/purview");
  const dl = useAction();
  const [name, setName] = useState("Dataverse audit export");
  const [from, setFrom] = useState(() => new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10));
  const [to, setTo] = useState(() => new Date().toISOString().slice(0, 10));
  const [users, setUsers] = useState("");
  const [reason, setReason] = useState("");
  const start = useAction();
  const [msg, setMsg] = useState("");
  const requestStart = () => {
    if (!env) return;
    void start.run(async () => {
      const r = await api<{ status: string }>(`/api/auditexplorer/purview/start?environment=${encodeURIComponent(env.id)}`, {
        method: "POST",
        body: { displayName: name, from, to: `${to}T23:59:59Z`, ...(users.trim() ? { users: users.split(/[,;\s]+/).filter(Boolean) } : {}), reason: reason.trim() }
      });
      setMsg(r.status === "approval-needed" ? "Waiting for approval on Approvals. Once approved, the Purview search starts in the client's tenant." : "Purview search started.");
      setReason("");
      list.again();
    }, "");
  };
  return <>
    <Section title="Microsoft Purview audit searches" sub="Read existing Purview audit log queries and download completed results as CSV. Starting a new search goes through the change route and always requires approval."
      actions={<Button disabled={list.loading} onClick={list.again}>Refresh</Button>}>
      {dl.note}
      <State loading={list.loading && !list.data} error={list.error}>
        <DataTable label="Purview audit queries" rows={list.data?.queries ?? []} rowKey={(q) => q.id} empty="No Purview audit queries returned." columns={[
          { key: "name", label: "Query", head: true, value: (q) => q.displayName ?? q.id },
          { key: "status", label: "Status", value: (q) => q.status ?? "" },
          { key: "range", label: "Period", value: (q) => `${(q.filterStartDateTime ?? "").slice(0, 10)} – ${(q.filterEndDateTime ?? "").slice(0, 10)}` },
          { key: "created", label: "Created", value: (q) => (q.createdDateTime ?? "").slice(0, 16).replace("T", " ") },
          { key: "export", label: "Export", value: () => "", render: (q) => q.status?.toLowerCase() === "succeeded"
            ? <Button size="small" disabled={dl.busy} onClick={() => dl.run(() => download(`/api/auditexplorer/purview?query=${encodeURIComponent(q.id)}&format=csv`, `purview-${q.id.slice(0, 8)}.csv`), "Downloaded.")}>Download CSV</Button>
            : null }
        ]} />
      </State>
    </Section>
    {list.data?.canStart && (
      <Section title="Request a new Purview audit search" sub="Creates an audit search job in Microsoft Purview. Always requires a reason and approval.">
        {picker}
        <div className="row-form wrap">
          <Field label="Search name" required><Input value={name} onChange={(_, d) => setName(d.value)} /></Field>
          <Field label="From" required><Input type="date" value={from} onChange={(_, d) => setFrom(d.value)} /></Field>
          <Field label="To" required><Input type="date" value={to} onChange={(_, d) => setTo(d.value)} /></Field>
          <Field label="Users (optional, comma-separated)"><Input value={users} onChange={(_, d) => setUsers(d.value)} placeholder="sam@example.com" /></Field>
          <Field label="Reason" required><Input value={reason} onChange={(_, d) => setReason(d.value)} placeholder="Ticket or investigation reference" /></Field>
          <Button appearance="primary" disabled={start.busy || !env || !name.trim() || !reason.trim()} onClick={requestStart}>Request search</Button>
        </div>
        {msg && <p className="muted small" role="status">{msg}</p>}
        {start.note}
      </Section>
    )}
  </>;
}

/** The Audit explorer page. */
export function AuditExplorer({ me, client }: Readonly<PageProps>) {
  const [tab, setTab] = useState("record");
  if (!client) return <NeedClient me={me} />;
  return <section>
    <Head crumb={CRUMB} title="Audit explorer" lede="Who changed what, from Dataverse's audit log and Microsoft Purview: a record's whole history with before and after values, everything one person or everyone did, or Purview audit exports." />
    <Choice label="Look up" value={tab} onChange={setTab} options={TABS} />
    {(() => {
      if (tab === "record") return <RecordTab me={me} client={client} />;
      if (tab === "purview") return <PurviewTab client={client} />;
      return <ActivityTab key={tab} me={me} client={client} everyone={tab === "everyone"} />;
    })()}
  </section>;
}
