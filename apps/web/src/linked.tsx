/**
 * Linked records: find an account or contact, then see every record linked to it: what it points at,
 * what points at it, many-to-many links and activities. Linked accounts and contacts open in turn.
 * Reads only.
 */
import { Button, Checkbox, Field, Input } from "@fluentui/react-components";
import { ArrowDownload20Regular, Open16Regular, Search20Regular } from "@fluentui/react-icons";
import { useEffect, useState } from "react";
import { api, download } from "./api.js";
import { Choice } from "./choice.js";
import { DataTable, Section, useEnvironment } from "./kit.js";
import { Head, NeedClient, State, useAction, useData, type PageProps } from "./pages.js";

type Table = "account" | "contact";
interface Found { id: string; name: string; email?: string; state?: string; parent?: string; number?: string; city?: string }
interface LinkedRecord { id: string; name: string; state?: string; modified?: string; url: string }
interface Link { relationship: string; table: string; display: string; lookup?: string; count: number; atLeast: boolean; records: LinkedRecord[]; error?: string }
interface PointsTo { lookup: string; label: string; table: string; display: string; id: string; name: string; url: string }
interface Answer {
  environment: { id: string; name: string };
  record: { table: Table; display: string; id: string; name: string; state?: string; owner?: string; createdon?: string; modifiedon?: string; url: string };
  pointsTo: PointsTo[]; linkedHere: Link[]; manyToMany: Link[]; activities: Link[];
  empty: { group: string; relationship: string; table: string; display: string; lookup?: string }[];
  truncated: boolean;
}
/** One record in a group's table, with the relationship it came through. */
type Row = LinkedRecord & { via: string; table: string; display: string };

const day = (iso?: string) => (iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "");
const count = (l: Link) => (l.atLeast ? `${l.count.toLocaleString()}+` : l.count.toLocaleString());
const total = (ls: Link[]) => ls.reduce((n, l) => n + l.count, 0);
const isTable = (t: string | null): t is Table => t === "account" || t === "contact";

/** The record named in the address (#/linked?table=…&id=…), if any. */
function fromHash(): { table: Table; id: string } | undefined {
  const q = new URLSearchParams(location.hash.split("?")[1] ?? "");
  const table = q.get("table"), id = q.get("id");
  return isTable(table) && id ? { table, id } : undefined;
}

/** Opens a record in Dataverse in a new tab. */
const OpenLink = ({ url, name }: Readonly<{ url: string; name: string }>) =>
  <a href={url} target="_blank" rel="noreferrer" aria-label={`Open ${name} in Dataverse`}><Open16Regular /></a>;

/** One group (linked here, many-to-many or activities): its relationships with counts, then their records. */
function Group({ title, sub, links, open }: Readonly<{ title: string; sub: string; links: Link[]; open: (table: Table, id: string) => void }>) {
  const [pick, setPick] = useState("");
  if (!links.length) return null;
  const chosen = links.filter((l) => !pick || l.relationship === pick);
  const rows: Row[] = chosen.flatMap((l) => l.records.map((r) => ({ ...r, via: l.lookup ?? l.relationship, table: l.table, display: l.display })));
  const listed = chosen.reduce((n, l) => n + l.records.length, 0), all = total(chosen);
  return (
    <Section title={title} sub={sub}>
      <DataTable label={`${title}: relationships`} rows={links} rowKey={(l) => l.relationship} initialSort={{ key: "count", desc: true }} columns={[
        { key: "table", label: "Table", head: true, value: (l) => l.display, render: (l) => <Button size="small" appearance={pick === l.relationship ? "primary" : "subtle"} aria-pressed={pick === l.relationship} onClick={() => setPick(pick === l.relationship ? "" : l.relationship)}>{l.display}</Button> },
        { key: "lookup", label: "Through", mono: true, value: (l) => l.lookup ?? l.relationship },
        { key: "count", label: "Records", numeric: true, value: (l) => l.count, render: (l) => (l.error ? <span className="tile-sub">{l.error}</span> : count(l)) }
      ]} />
      <p className="tile-sub">{pick ? `${chosen[0]!.display}: ` : ""}{listed < all ? `Showing the ${listed.toLocaleString()} most recently changed of ${all.toLocaleString()}; the Excel download has the same. Open the record in Dataverse for the rest.` : `${listed.toLocaleString()} record${listed === 1 ? "" : "s"}.`}{pick && <> <Button size="small" appearance="subtle" onClick={() => setPick("")}>Show all</Button></>}</p>
      <DataTable label={title} rows={rows} rowKey={(r) => `${r.via}|${r.id}`} pageSize={25} columns={[
        { key: "name", label: "Name", head: true, value: (r) => r.name, render: (r) => <span>{r.name} <OpenLink url={r.url} name={r.name} /></span> },
        { key: "display", label: "Table", value: (r) => r.display },
        { key: "via", label: "Through", mono: true, value: (r) => r.via },
        { key: "state", label: "Status", value: (r) => r.state ?? "" },
        { key: "modified", label: "Changed", value: (r) => r.modified ?? "", render: (r) => <span style={{ whiteSpace: "nowrap" }}>{day(r.modified)}</span> },
        { key: "links", label: "", value: () => "", render: (r) => (isTable(r.table) ? <Button size="small" onClick={() => open(r.table as Table, r.id)}>Its links</Button> : null) }
      ]} />
    </Section>
  );
}

/** The Linked records page. */
export function LinkedPage({ me, client }: Readonly<PageProps>) {
  const { env, picker, loading, error } = useEnvironment(client);
  const start = fromHash();
  const [table, setTable] = useState<Table>(start?.table ?? "account");
  const [q, setQ] = useState(start?.id ?? "");
  const [found, setFound] = useState<Found[]>();
  const [target, setTarget] = useState(start);
  const [showEmpty, setShowEmpty] = useState(false);
  const find = useAction();
  const dl = useAction();
  useEffect(() => { const on = () => { const t = fromHash(); if (t) { setTarget(t); setTable(t.table); } }; addEventListener("hashchange", on); return () => removeEventListener("hashchange", on); }, []);
  const path = env && target ? `/api/records/linked?environment=${env.id}&table=${target.table}&id=${encodeURIComponent(target.id)}` : null;
  const linked = useData<Answer>(path);
  if (!client) return <NeedClient me={me} />;
  const open = (t: Table, id: string) => { location.hash = `#/linked?table=${t}&id=${id}`; setTarget({ table: t, id }); setTable(t); setFound(undefined); scrollTo(0, 0); };
  const search = () => find.run(async () => setFound((await api<{ results: Found[] }>(`/api/records/find?environment=${env!.id}&table=${table}&q=${encodeURIComponent(q.trim())}`)).results), "");
  const a = linked.data;
  return (
    <section>
      <Head crumb="Dataverse & Power Platform" title="Linked records" lede="Find an account or contact and see every record linked to it: what it points at, the records that point at it, many-to-many links such as marketing lists, and its activities. Reads only." />
      <State loading={loading} error={error} empty={!env && "This client has no Dataverse environments yet."}>
        {picker}
        <Section title="Find the record">
          <div className="row-form wrap">
            <Choice label="Table" value={table} onChange={(v) => { setTable(v as Table); setFound(undefined); }} options={[{ value: "account", label: "Account" }, { value: "contact", label: "Contact" }]} />
            <Field label="Name, email address, record id or link" className="grow">
              <Input value={q} onChange={(_, d) => setQ(d.value)} onKeyDown={(e) => e.key === "Enter" && q.trim() && search()} placeholder={table === "account" ? "Example Manufacturing, info@example.com or a record link" : "Sam Example, sam@example.com or a record link"} />
            </Field>
            <Button appearance="primary" icon={<Search20Regular />} disabled={!q.trim() || find.busy} onClick={search}>{find.busy ? "Finding…" : "Find"}</Button>
          </div>
          {find.note}
          {found && (found.length ? <DataTable label="Records found" rows={found} rowKey={(r) => r.id} columns={[
            { key: "name", label: "Name", head: true, value: (r) => r.name },
            { key: "email", label: "Email", value: (r) => r.email ?? "" },
            { key: "more", label: table === "account" ? "Number · town" : "Account · town", value: (r) => [r.number ?? r.parent, r.city].filter(Boolean).join(" · ") },
            { key: "state", label: "Status", value: (r) => r.state ?? "" },
            { key: "go", label: "", value: () => "", render: (r) => <Button size="small" appearance="primary" onClick={() => open(table, r.id)}>Show links</Button> }
          ]} /> : <p className="tile-sub">Nothing matches “{q.trim()}”.</p>)}
        </Section>
        {target && <State loading={linked.loading && !a} error={linked.error}>
          {a && <>
            <Section title={a.record.name} sub={[a.record.display, a.record.state, a.record.owner && `owned by ${a.record.owner}`, a.record.modifiedon && `changed ${day(a.record.modifiedon)}`].filter(Boolean).join(" · ")}
              actions={<>
                <Button as="a" href={a.record.url} target="_blank" rel="noreferrer" icon={<Open16Regular />}>Open in Dataverse</Button>
                <Button icon={<ArrowDownload20Regular />} disabled={dl.busy} onClick={() => dl.run(() => download(path! + "&format=xlsx", `linked-${a.record.table}.xlsx`), "Downloaded.")}>Download Excel</Button>
              </>}>
              {dl.note}
              <div className="tiles cards">
                <div className="tile"><div className="tile-label">Linked here</div><div className="tile-value">{total(a.linkedHere).toLocaleString()}</div><div className="tile-sub">{a.linkedHere.length} relationship{a.linkedHere.length === 1 ? "" : "s"}</div></div>
                <div className="tile"><div className="tile-label">Points to</div><div className="tile-value">{a.pointsTo.length}</div><div className="tile-sub">Lookups filled in</div></div>
                <div className="tile"><div className="tile-label">Many-to-many</div><div className="tile-value">{total(a.manyToMany).toLocaleString()}</div><div className="tile-sub">Lists and other links</div></div>
                <div className="tile"><div className="tile-label">Activities</div><div className="tile-value">{total(a.activities).toLocaleString()}</div><div className="tile-sub">Regarding it or with it</div></div>
              </div>
              {a.truncated && <p className="banner warn">This table has more relationships than one read covers; not every relationship was read.</p>}
            </Section>
            {a.pointsTo.length > 0 && <Section title="Points to" sub="The lookups filled in on this record.">
              <DataTable label="Points to" rows={a.pointsTo} rowKey={(p) => p.lookup} columns={[
                { key: "label", label: "Lookup", head: true, value: (p) => p.label },
                { key: "lookup", label: "Column", mono: true, value: (p) => p.lookup },
                { key: "display", label: "Table", value: (p) => p.display },
                { key: "name", label: "Record", value: (p) => p.name, render: (p) => <span>{p.name} <OpenLink url={p.url} name={p.name} /></span> },
                { key: "links", label: "", value: () => "", render: (p) => (isTable(p.table) ? <Button size="small" onClick={() => open(p.table as Table, p.id)}>Its links</Button> : null) }
              ]} />
            </Section>}
            <Group title="Linked here" sub="Records whose lookup points at this one. Choose a table to see only its records." links={a.linkedHere} open={open} />
            <Group title="Many-to-many" sub="Marketing lists and other many-to-many links." links={a.manyToMany} open={open} />
            <Group title="Activities" sub="Activities regarding this record, and emails, appointments and calls it's on." links={a.activities} open={open} />
            {!a.linkedHere.length && !a.manyToMany.length && !a.activities.length && <p className="tile-sub">Nothing is linked to this record.</p>}
            {a.empty.length > 0 && <Section title="Relationships with nothing linked" sub={`${a.empty.length} relationship${a.empty.length === 1 ? "" : "s"} where no record points at this one.`}>
              <Checkbox label="Show them" checked={showEmpty} onChange={(_, d) => setShowEmpty(!!d.checked)} />
              {showEmpty && <DataTable label="Relationships with nothing linked" rows={a.empty} rowKey={(e) => e.relationship} columns={[
                { key: "display", label: "Table", head: true, value: (e) => e.display },
                { key: "lookup", label: "Through", mono: true, value: (e) => e.lookup ?? e.relationship },
                { key: "group", label: "Kind", value: (e) => (e.group === "manyToMany" ? "Many-to-many" : "Lookup") }
              ]} />}
            </Section>}
          </>}
        </State>}
      </State>
    </section>
  );
}
