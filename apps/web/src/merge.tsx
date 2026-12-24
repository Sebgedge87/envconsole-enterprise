/**
 * Merge records: choose the account or contact to keep and the one to merge into it, see what
 * differs and what Dataverse will move, tick the empty columns to fill from the merged record,
 * then ask to merge. The merge always needs a reason and approval.
 */
import { Button, Checkbox, Field, Input } from "@fluentui/react-components";
import { ArrowSwap20Regular, Search20Regular } from "@fluentui/react-icons";
import { useEffect, useState } from "react";
import { useReview } from "./dialog.js";
import { Choice } from "./choice.js";
import { DataTable, Section, useChange, useEnvironment } from "./kit.js";
import { Head, NeedClient, State, useData, type PageProps } from "./pages.js";

type Table = "account" | "contact";
interface Side { id: string; name: string; state: string; active: boolean }
interface Difference { column: string; kept: string; merged: string; keptEmpty: boolean; canCopy: boolean; lookup: boolean }
interface Check {
  table: Table; kept: Side; merged: Side; differences: Difference[];
  moves: { relationship: string; table: string; count: number }[];
  blockers: string[]; warnings: string[]; canMerge: boolean;
}
const GUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/** The pair named in the address (#/merge?table=…&kept=…&merged=…), if any. */
function fromHash(): { table: Table; kept: string; merged: string } {
  const q = new URLSearchParams(location.hash.split("?")[1] ?? "");
  const t = q.get("table");
  return { table: t === "contact" ? "contact" : "account", kept: q.get("kept") ?? "", merged: q.get("merged") ?? "" };
}

/** The Merge records page. */
export function MergePage({ me, client }: Readonly<PageProps>) {
  const { env, picker, loading, error } = useEnvironment(client);
  const start = fromHash();
  const [table, setTable] = useState<Table>(start.table);
  const [kept, setKept] = useState(start.kept);
  const [merged, setMerged] = useState(start.merged);
  const [asked, setAsked] = useState<{ kept: string; merged: string } | null>(GUID.test(start.kept) && GUID.test(start.merged) ? { kept: start.kept, merged: start.merged } : null);
  const [copy, setCopy] = useState<Set<string>>(new Set());
  const path = env && asked ? `/api/records/merge/check?environment=${env.id}&table=${table}&kept=${asked.kept}&merged=${asked.merged}` : null;
  const check = useData<Check>(path);
  const review = useReview();
  const merge = useChange("/api/records/merge", check.again);
  const c = check.data;
  useEffect(() => setCopy(new Set((c?.differences ?? []).filter((d) => d.canCopy && d.keptEmpty).map((d) => d.column))), [c]);
  if (!client) return <NeedClient me={me} />;
  const id = (s: string) => GUID.exec(s)?.[0] ?? "";
  const ready = Boolean(id(kept) && id(merged));
  const swap = () => { setKept(merged); setMerged(kept); if (asked) setAsked({ kept: asked.merged, merged: asked.kept }); };
  const toggle = (col: string, on: boolean) => setCopy((s) => { const n = new Set(s); if (on) n.add(col); else n.delete(col); return n; });
  const ask = () => c && review.open({
    title: `Merge ${c.merged.name} into ${c.kept.name}`, action: "Ask to merge", field: "Reason", required: true,
    detail: <>
      <p><strong>{c.kept.name}</strong> is kept. <strong>{c.merged.name}</strong> is merged into it and deactivated; Dataverse moves its linked records ({c.moves.reduce((n, m) => n + m.count, 0).toLocaleString()} found) to the kept record.</p>
      <p>{copy.size ? `Copied to the kept record: ${[...copy].join(", ")}.` : "No columns are copied."} It waits for approval on Approvals. A merge can't be undone from the console.</p>
    </>,
    submit: (reason) => merge.send({ environment: env!.id, table, kept: c.kept.id, merged: c.merged.id, copy: [...copy], reason })
  });
  return (
    <section>
      <Head crumb="Dataverse & Power Platform" title="Merge records" lede="Merge one account or contact into another. Check first: see what differs, which empty columns to fill, and what Dataverse moves across. The merge always needs a reason and approval." />
      <State loading={loading} error={error} empty={!env && "This client has no Dataverse environments yet."}>
        {picker}
        <Section title="Choose the pair" sub="Paste each record's id or its link from Dataverse. Duplicate records and Linked records link here with both filled in.">
          <div className="row-form wrap">
            <Choice label="Table" value={table} onChange={(v) => { setTable(v as Table); setAsked(null); }} options={[{ value: "account", label: "Accounts" }, { value: "contact", label: "Contacts" }]} />
            <Field label="Keep" style={{ flex: "1 1 18rem" }}><Input value={kept} onChange={(_, d) => setKept(d.value)} placeholder="Record id or link to keep" /></Field>
            <Button icon={<ArrowSwap20Regular />} aria-label="Swap the records" onClick={swap} />
            <Field label="Merge into it" style={{ flex: "1 1 18rem" }}><Input value={merged} onChange={(_, d) => setMerged(d.value)} placeholder="Record id or link to merge" /></Field>
            <Button appearance="primary" icon={<Search20Regular />} disabled={!ready} onClick={() => setAsked({ kept: id(kept), merged: id(merged) })}>Check</Button>
          </div>
        </Section>
        <State loading={check.loading && !c} error={check.error}>
          {c && <>
            <Section title={`Keep ${c.kept.name}, merge ${c.merged.name}`} sub={`${c.table === "account" ? "Accounts" : "Contacts"} · kept: ${c.kept.state} · merged: ${c.merged.state}`}
              actions={c.canMerge && <Button appearance="primary" disabled={c.blockers.length > 0 || merge.busy} onClick={ask}>Ask to merge</Button>}>
              {c.blockers.map((b) => <p key={b} className="banner bad">{b}</p>)}
              {c.warnings.map((w) => <p key={w} className="banner warn">{w}</p>)}
              {!c.canMerge && <p className="tile-sub">You can check a merge; merging needs the Merge records permission.</p>}
              {merge.outcome}
            </Section>
            <Section title="What differs" sub="Ticked columns are copied from the merged record to the kept one. Empty columns on the kept record are ticked to start with. Lookups can't be copied here.">
              {c.differences.length ? <DataTable label="Differences" noExport rows={c.differences} rowKey={(d) => d.column} pageSize={50} columns={[
                { key: "copy", label: "Copy", value: (d) => (copy.has(d.column) ? "Yes" : ""), render: (d) => <Checkbox aria-label={`Copy ${d.column}`} disabled={!d.canCopy} checked={copy.has(d.column)} onChange={(_, v) => toggle(d.column, v.checked === true)} /> },
                { key: "column", label: "Column: kept, then merged", head: true, value: (d) => `${d.column} ${d.kept} ${d.merged}`, render: (d) => <div style={{ overflowWrap: "anywhere" }}>
                  <div className="mono">{d.column}</div>
                  <div style={{ fontWeight: 400 }}>{d.keptEmpty ? <span className="tile-sub">empty</span> : d.kept}</div>
                  <div className="tile-sub" style={{ fontWeight: 400 }}>{d.merged || "empty"}</div>
                </div> }
              ]} /> : <p className="tile-sub">The two records hold the same values.</p>}
            </Section>
            <Section title="What Dataverse moves" sub="Records linked to the merged record. Merge points them at the kept record.">
              {c.moves.length ? <DataTable label="Records moved" noExport rows={c.moves} rowKey={(m) => m.relationship} columns={[
                { key: "table", label: "Table and relationship", head: true, value: (m) => `${m.table} ${m.relationship}`, render: (m) => <div style={{ overflowWrap: "anywhere" }}>
                  <div>{m.table}</div>
                  <div className="tile-sub mono" style={{ fontWeight: 400 }}>{m.relationship}</div>
                </div> },
                { key: "count", label: "Records", numeric: true, value: (m) => m.count }
              ]} /> : <p className="tile-sub">Nothing links to the merged record.</p>}
            </Section>
          </>}
        </State>
      </State>
      {review.dialog}
    </section>
  );
}
