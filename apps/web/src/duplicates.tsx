/**
 * Duplicate records: active accounts or contacts that share a name, email address or phone number,
 * one group per shared value, each record opening in Linked records. Reads only.
 */
import { Button } from "@fluentui/react-components";
import { ArrowDownload20Regular, Open16Regular } from "@fluentui/react-icons";
import { useState } from "react";
import { download } from "./api.js";
import { Choice } from "./choice.js";
import { DataTable, Section, useEnvironment } from "./kit.js";
import { Head, NeedClient, State, useAction, useData, type PageProps } from "./pages.js";

type Table = "account" | "contact";
type Match = "name" | "email" | "phone";
interface DupRecord { id: string; name: string; email?: string; phone?: string; modified?: string; url: string }
interface DupGroup { table: Table; match: Match; value: string; records: DupRecord[] }
interface Answer { environment: { id: string; name: string }; table: Table; read: number; partial: boolean; groups: DupGroup[] }
/** One record as the table lists it, with its group. */
type Row = DupRecord & { group: number; match: Match; value: string; size: number; first: string };

const MATCH: Record<Match, string> = { email: "Same email", phone: "Same phone", name: "Same name" };
const day = (iso?: string) => (iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "");

/** The Duplicate records page. */
export function DuplicatesPage({ me, client }: Readonly<PageProps>) {
  const { env, picker, loading, error } = useEnvironment(client);
  const [table, setTable] = useState<Table>("account");
  const [match, setMatch] = useState("all");
  const path = env ? `/api/records/duplicates?environment=${env.id}&table=${table}` : null;
  const dups = useData<Answer>(path);
  const dl = useAction();
  if (!client) return <NeedClient me={me} />;
  const a = dups.data;
  const groups = (a?.groups ?? []).filter((g) => match === "all" || g.match === match);
  const rows: Row[] = groups.flatMap((g, i) => g.records.map((r) => ({ ...r, group: i + 1, match: g.match, value: g.value, size: g.records.length, first: g.records[0]!.id })));
  const count = (m: Match) => (a?.groups ?? []).filter((g) => g.match === m).length;
  return (
    <section>
      <Head crumb="Dataverse & Power Platform" title="Duplicate records" lede="Active accounts or contacts that share a name, email address or phone number, grouped so you can check each group in Linked records before anything is merged. Reads only." />
      <State loading={loading} error={error} empty={!env && "This client has no Dataverse environments yet."}>
        {picker}
        <div className="row-form wrap">
          <Choice label="Table" value={table} onChange={(v) => setTable(v as Table)} options={[{ value: "account", label: "Accounts" }, { value: "contact", label: "Contacts" }]} />
          <Choice label="Match" value={match} onChange={setMatch} options={[{ value: "all", label: "Every match" }, ...(["email", "phone", "name"] as Match[]).map((m) => ({ value: m, label: `${MATCH[m]} (${count(m)})` }))]} />
        </div>
        <State loading={dups.loading && !a} error={dups.error}>
          {a && <Section title={`${a.groups.length.toLocaleString()} group${a.groups.length === 1 ? "" : "s"} of possible duplicates`}
            sub={`${a.read.toLocaleString()} active ${table}s compared in ${a.environment.name}. Email and phone matches are the strongest; a group already found by email isn't repeated for phone or name.`}
            actions={<Button icon={<ArrowDownload20Regular />} disabled={dl.busy || !a.groups.length} onClick={() => dl.run(() => download(path! + "&format=xlsx", `duplicate-${table}s.xlsx`), "Downloaded.")}>Download Excel</Button>}>
            {dl.note}
            {a.partial && <p className="banner warn">This environment has more active {table}s than one check reads; only the {a.read.toLocaleString()} most recently changed were compared.</p>}
            {rows.length ? <DataTable label={`Duplicate ${table}s`} noExport rows={rows} rowKey={(r) => `${r.group}|${r.id}`} pageSize={50} initialSort={{ key: "group" }} columns={[
              { key: "group", label: "Group", numeric: true, value: (r) => r.group },
              { key: "match", label: "Match", value: (r) => MATCH[r.match] },
              { key: "value", label: "Shared value", mono: true, value: (r) => r.value },
              { key: "name", label: "Name", head: true, value: (r) => r.name, render: (r) => <span>{r.name} <a href={r.url} target="_blank" rel="noreferrer" aria-label={`Open ${r.name} in Dataverse`}><Open16Regular /></a></span> },
              { key: "email", label: "Email", value: (r) => r.email ?? "" },
              { key: "phone", label: "Phone", value: (r) => r.phone ?? "" },
              { key: "modified", label: "Changed", value: (r) => r.modified ?? "", render: (r) => <span style={{ whiteSpace: "nowrap" }}>{day(r.modified)}</span> },
              { key: "links", label: "", value: () => "", render: (r) => <span className="row-form">
                <Button size="small" as="a" href={`#/linked?table=${table}&id=${r.id}`}>Its links</Button>
                {r.first !== r.id && <Button size="small" as="a" href={`#/merge?table=${table}&kept=${r.first}&merged=${r.id}`} aria-label={`Merge ${r.name} into the first record of group ${r.group}`}>Merge</Button>}
              </span> }
            ]} /> : <p className="tile-sub">No possible duplicates{match === "all" ? "" : ` with ${MATCH[match as Match].toLowerCase()}`}.</p>}
          </Section>}
        </State>
      </State>
    </section>
  );
}
