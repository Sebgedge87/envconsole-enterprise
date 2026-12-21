/**
 * Delete & update check (function 5): before a bulk delete, owner change, share or re-parent, what
 * else it would delete, clear, block or set off, table by table, as a tree that folds; optionally with
 * the number of records each step would touch; and what else runs (plug-in steps, flows, workflows).
 * Content follows the original's public/pages/cascade.js; the layout uses the Fluent kit. Reads only.
 */
import { Button, Checkbox, Textarea } from "@fluentui/react-components";
import { ArrowDownload20Regular, NumberSymbol20Regular } from "@fluentui/react-icons";
import { useEffect, useState } from "react";
import { api, download } from "./api.js";
import { Choice } from "./choice.js";
import { Labelled } from "./dataversearea.js";
import { DataTable, Section, useEnvironment, type Column } from "./kit.js";
import { Head, NeedClient, State, useAction, useData, type PageProps } from "./pages.js";

const CRUMB = "Dataverse & Power Platform";

type Action = "delete" | "assign" | "share" | "reparent";
interface CNode { table: string; displayName: string; relationship?: string; lookup?: string; effect?: string; custom?: boolean; count?: number; countAtLeast?: boolean; countError?: string; loop?: boolean; stopped?: boolean; children: CNode[] }
interface Trigger { table: string; kind: string; name: string; detail?: string; microsoft: boolean }
interface Report {
  env: string; table: string; action: Action; depth: number; scope: "all" | "fetchxml" | "ids" | "none"; root: CNode;
  summary: { deleted: number; cleared: number; blocks: number; follows: number; tables: number; blockedNow: boolean };
  manyToMany: string[]; triggers: Trigger[]; triggersError?: string; truncated: boolean; notes: string[];
}

const ACTIONS: [Action, string][] = [["delete", "Delete"], ["assign", "Change owner"], ["share", "Share"], ["reparent", "Change parent"]];
const VERB: Record<Action, string> = { delete: "delete", assign: "change the owner of", share: "share", reparent: "change the parent of" };
const EFFECT: Record<string, [string, string]> = {
  deleted: ["Deleted too", "bad"], cleared: ["Lookup cleared", "warn"], blocks: ["Blocks the delete", "bad"],
  follows: ["Changes too", "info"], "follows-active": ["Active ones change too", "info"], "follows-owned": ["Same owner's change too", "info"]
};
const fmt = (n: number) => n.toLocaleString();
const TRIGGER_COLUMNS: Column<Trigger>[] = [
  { key: "table", label: "Table", value: (t) => t.table, render: (t) => <span className="mono">{t.table}</span> },
  { key: "kind", label: "Kind", value: (t) => t.kind },
  { key: "name", label: "Name", value: (t) => t.name, render: (t) => <>{t.name}{t.microsoft && <span className="chip">Microsoft</span>}</> },
  { key: "detail", label: "When", value: (t) => t.detail ?? "" }
];

/** The related tables as an indented tree: each row folds what's beneath it. */
function CascadeTree({ r, hideEmpty }: Readonly<{ r: Report; hideEmpty: boolean }>) {
  const [folded, setFolded] = useState<Set<string>>(new Set());
  const counted = r.scope !== "none";
  const keep = (n: CNode) => !(counted && hideEmpty && n.count === 0);
  const rows: JSX.Element[] = [];
  const all: string[] = [];
  const walk = (n: CNode, level: number, path: string) => {
    for (const c of n.children.filter(keep)) {
      const key = `${path}/${c.relationship}`;
      const kids = c.children.filter(keep);
      if (kids.length) all.push(key);
      const shut = folded.has(key);
      const [label, kind] = EFFECT[c.effect ?? ""] ?? [c.effect ?? "", ""];
      const content = () => {
        if (c.count === undefined) {
          if (c.countError) return <span className="tile-sub" title={c.countError}>couldn't count</span>;
          return null;
        }
        return <strong>{c.countAtLeast ? "50,000+" : fmt(c.count)}</strong>;
      };
      rows.push(
        <tr key={key} className={c.effect === "blocks" && c.count ? "row-bad" : ""}>
          <td style={{ paddingLeft: 12 + level * 20 }}>
            {kids.length
              ? <button type="button" className="fold" aria-expanded={!shut} aria-label={`${shut ? "Show" : "Hide"} what's under ${c.displayName}`} onClick={() => { const n2 = new Set(folded); if (shut) n2.delete(key); else { n2.add(key); } setFolded(n2); }}>{shut ? "▸" : "▾"}</button>
              : <span className="fold" aria-hidden="true">└</span>}
            <strong>{c.displayName}</strong> <span className="tile-sub mono">{c.table}</span>
            {shut && <span className="tile-sub"> · {kids.length} more beneath</span>}
            {c.loop && <div className="tile-sub">Already higher up this chain: not followed again.</div>}
            {c.stopped && <div className="tile-sub">More relationships below: follow more levels to see them.</div>}
          </td>
          <td><span className="mono">{c.lookup}</span><div className="tile-sub">{c.relationship}{c.custom ? " · custom" : ""}</div></td>
          <td><span className={`chip ${kind}`}>{label}</span></td>
          {counted && <td className="num">{content()}</td>}
        </tr>
      );
      if (!shut) walk(c, level + 1, key);
    }
  };
  walk(r.root, 0, "");
  if (!rows.length) return <p className="tile-sub pad">{r.root.children.length ? "No related records would be touched." : `Nothing cascades from ${r.root.displayName} when you ${VERB[r.action]} it.`}</p>;
  return (
    <>
      {all.length > 0 && <div className="row-form pad">
        <Button size="small" onClick={() => setFolded(new Set(all))}>Collapse all</Button>
        {folded.size > 0 && <Button size="small" onClick={() => setFolded(new Set())}>Expand all</Button>}
      </div>}
      <div className="scroll">
        <table className="tree-table">
          <thead><tr><th scope="col">Related table</th><th scope="col">Through</th><th scope="col">What happens</th>{counted && <th scope="col" className="num">Records</th>}</tr></thead>
          <tbody>{rows}</tbody>
        </table>
      </div>
    </>
  );
}

/** The Delete & update check page. */
export function CascadeCheck({ me, client }: Readonly<PageProps>) {
  const { env, picker, loading, error } = useEnvironment(client);
  const tables = useData<{ tables: { name: string; label: string }[] }>(env ? `/api/cascade/tables?env=${env.id}` : null);
  const [table, setTable] = useState("");
  const [action, setAction] = useState<Action>("delete");
  const [depth, setDepth] = useState("3");
  const [scopeKind, setScopeKind] = useState<"all" | "fetchxml" | "ids">("all");
  const [fetchXml, setFetchXml] = useState("");
  const [ids, setIds] = useState("");
  const [report, setReport] = useState<Report>();
  const [hideEmpty, setHideEmpty] = useState(true);
  const [showMs, setShowMs] = useState(false);
  const check = useAction();
  const dl = useAction();
  const list = tables.data?.tables ?? [];
  const chosen = list.some((t) => t.name === table) ? table : "";
  const run = (count: boolean) => check.run(async () => {
    setReport(undefined);
    let scope;
    if (!count) scope = { kind: "none" };
    else if (scopeKind === "fetchxml") scope = { kind: "fetchxml", fetchXml };
    else if (scopeKind === "ids") scope = { kind: "ids", ids };
    else scope = { kind: "all" };
    setReport(await api<Report>("/api/cascade/check", { method: "POST", body: { environment: env!.id, table: chosen, action, depth: Number(depth), scope } }));
  }, count ? "Counted." : "Checked.");
  // The rules show as soon as a table, action or depth is chosen; counting runs only when asked.
  useEffect(() => { if (env && chosen) void run(false); else setReport(undefined); }, [env?.id, chosen, action, depth]);
  if (!client) return <NeedClient me={me} />;
  const r = report;
  const counted = r && r.scope !== "none";
  const triggers = (r?.triggers ?? []).filter((t) => showMs || !t.microsoft);
  const msCount = (r?.triggers ?? []).filter((t) => t.microsoft).length;
  return (
    <section>
      <Head crumb={CRUMB} title="Delete & update check" lede="Before a bulk delete or update, see what else it would delete, clear, block or set off, table by table. This page only reads: it never deletes or changes anything." />
      <State loading={loading} error={error} empty={!env && "This client has no Dataverse environments yet."}>
        {picker}
        <Section title="What your job does">
          <State loading={tables.loading && !tables.data} error={tables.error}>
            <Labelled label="Table" value={chosen} onChange={setTable} list placeholder="Type to find a table" options={list.map((t) => ({ value: t.name, label: `${t.label} (${t.name})` }))} />
          </State>
          <Labelled label="Your job will" value={action} onChange={(v) => setAction(v as Action)} options={ACTIONS.map(([value, label]) => ({ value, label }))} />
          <Labelled label="Follow" value={depth} onChange={setDepth} options={[1, 2, 3, 4, 5].map((d) => ({ value: String(d), label: `${d} level${d === 1 ? "" : "s"}` }))} />
          <details className="count-box">
            <summary>Count the records your job would touch (optional)</summary>
            <Choice label="Which records" value={scopeKind} onChange={(v) => setScopeKind(v as typeof scopeKind)} options={[{ value: "all", label: "Every row" }, { value: "fetchxml", label: "FetchXML" }, { value: "ids", label: "Record IDs" }]} />
            {scopeKind === "fetchxml" && <label className="field-block">The FetchXML your job uses to choose its records (from modern advanced find’s Download FetchXML, XrmToolBox or your script). Only its filters are used; columns and sorting are ignored.
              <Textarea className="table-list" rows={6} value={fetchXml} onChange={(_, d) => setFetchXml(d.value)} placeholder={'<fetch><entity name="account"><filter><condition attribute="statecode" operator="eq" value="1"/></filter></entity></fetch>'} /></label>}
            {scopeKind === "ids" && <label className="field-block">Record IDs (GUIDs), one per line, up to 250
              <Textarea className="table-list" rows={4} value={ids} onChange={(_, d) => setIds(d.value)} placeholder="One record ID per line" /></label>}
            <div className="row-form">
              <Button icon={<NumberSymbol20Regular />} disabled={check.busy || !chosen} onClick={() => run(true)}>{check.busy ? "Counting…" : "Count"}</Button>
              <span className="tile-sub">Counts what each relationship would touch. Large tables can take a minute.</span>
            </div>
          </details>
          {!chosen && <p className="tile-sub">Choose a table to see what cascades from it.</p>}
        </Section>
        {check.busy && !r && <p className="tile-sub">Reading the relationships…</p>}
        {check.note}
        {r && (
          <>
            {r.summary.blockedNow && <p className="banner bad" role="alert">The {VERB[r.action]} will fail for some records: related records in a Restrict relationship still exist (highlighted below). Delete them, or point them elsewhere, first.</p>}
            {counted && (
              <div className="tiles cards" aria-label="Summary">
                <div className="tile"><div className="tile-label">{r.root.displayName} chosen</div><div className="tile-value">{r.root.countAtLeast ? "50,000+" : fmt(r.root.count ?? 0)}</div></div>
                {r.action === "delete"
                  ? <><div className="tile"><div className="tile-label">Also deleted</div><div className="tile-value">{fmt(r.summary.deleted)}</div></div>
                    <div className="tile"><div className="tile-label">Lookups cleared</div><div className="tile-value">{fmt(r.summary.cleared)}</div></div>
                    <div className="tile"><div className="tile-label">Blocking</div><div className={`tile-value${r.summary.blocks ? " bad" : ""}`}>{fmt(r.summary.blocks)}</div></div></>
                  : <div className="tile"><div className="tile-label">Also change</div><div className="tile-value">{fmt(r.summary.follows)}</div></div>}
                <div className="tile"><div className="tile-label">Tables affected</div><div className="tile-value">{fmt(r.summary.tables)}</div></div>
              </div>
            )}
            <Section title={`If you ${VERB[r.action]} ${r.root.displayName} records in ${r.env}`} flush
              sub={r.truncated ? "Stopped at 400 relationships. Follow fewer levels to see the rest." : undefined}
              actions={<>
                {counted && <Checkbox label="Hide relationships with no records" checked={hideEmpty} onChange={(_, d) => setHideEmpty(!!d.checked)} />}
                <Button size="small" icon={<ArrowDownload20Regular />} disabled={dl.busy} onClick={() => dl.run(() => download("/api/cascade/xlsx", `cascade-${r.table}.xlsx`, { report: r }), "Downloaded.")}>Download Excel</Button>
              </>}>
              {dl.note}
              <CascadeTree key={`${r.table}:${r.action}:${r.depth}:${r.scope}`} r={r} hideEmpty={hideEmpty} />
            </Section>
            <Section title="What else runs" flush
              sub={`Plug-in steps, cloud flows and classic workflows that start when records in these tables are ${r.action === "delete" ? "deleted" : "updated, assigned or shared"}. They run once for every record, including the ones deleted or changed by the cascade.`}
              actions={msCount ? <Checkbox label={`Show Microsoft's (${msCount})`} checked={showMs} onChange={(_, d) => setShowMs(!!d.checked)} /> : undefined}>
              {r.triggersError
                ? <p className="tile-sub pad">Couldn't list them: {r.triggersError}</p>
                : <DataTable rows={triggers} columns={TRIGGER_COLUMNS} viewOwner={me} label="What else runs" rowKey={(t) => `${t.table}:${t.kind}:${t.name}:${t.detail ?? ""}`} empty="None." />}
            </Section>
            {r.manyToMany.length > 0 && (
              <Section title="Links removed" sub="Deleting a record also removes its links in these many-to-many relationships; the related records themselves stay.">
                <ul className="plain-list">{r.manyToMany.map((m) => <li key={m} className="mono">{m}</li>)}</ul>
              </Section>
            )}
            {r.notes.length > 0 && (
              <Section title="Before you run your job"><ul>{r.notes.map((n) => <li key={n}>{n}</li>)}</ul></Section>
            )}
          </>
        )}
      </State>
    </section>
  );
}
