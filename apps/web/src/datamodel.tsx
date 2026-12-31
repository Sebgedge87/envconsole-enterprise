/**
 * Data model (function 4): check a list of tables against an environment, see what each is and every
 * relationship it takes part in, and how the tables connect, drawn as a diagram with parents on the
 * left and their children to the right. Content follows the original's public/pages/datamodel.js; the
 * layout uses the Fluent kit. The list can be typed, pasted, or read from an Excel or CSV file (the
 * console reads the file and keeps nothing). Reads only.
 */
import { Button, Checkbox, Textarea } from "@fluentui/react-components";
import { ArrowDownload20Regular, DocumentTable20Regular, Search20Regular } from "@fluentui/react-icons";
import { useRef, useState } from "react";
import { api, download } from "./api.js";
import { Choice } from "./choice.js";
import { DataTable, Section, useEnvironment, type Column } from "./kit.js";
import { Head, NeedClient, State, useAction, type PageProps } from "./pages.js";
import { FromApps } from "./datamodelapps.js";

const CRUMB = "Dataverse & Power Platform";

/** One table in the check, as the page shows it. */
export interface ModelTable { requested: string; found: boolean; logicalName?: string; schemaName?: string; displayName?: string; collectionName?: string; custom?: boolean; managed?: boolean; ownership?: string; isActivity?: boolean; primaryId?: string; primaryName?: string; suggestions?: string[]; /** The diagram's second line, when not the logical name (the Dependency impact diagram). */ sub?: string }
/** One relationship, as the page shows it. */
export interface Rel { schemaName: string; type: "1:N" | "N:N"; from: string; to: string; via: string; cascade?: { delete?: string; assign?: string; share?: string; reparent?: string }; custom: boolean; managed?: boolean; withinList: boolean }
interface Model { tables: ModelTable[]; relationships: Rel[]; missing: string[]; env: string }
interface Sheet { name: string; rows: string[][] }

const CASCADE: Record<string, string> = { Cascade: "All", Active: "Active only", UserOwned: "Same owner", NoCascade: "None", RemoveLink: "Clear the lookup", Restrict: "Blocked" };
const cw = (v?: string) => (v ? CASCADE[v] ?? v : "–");
const namesOf = (text: string) => [...new Set(text.split(/[\r\n,;\t]+/).map((x) => x.trim()).filter(Boolean))];

/** The column most likely to hold table names: by its heading, else the first with text in it. */
function guessColumn(rows: string[][]): number {
  const head = (rows[0] ?? []).map((v) => v.toLowerCase());
  for (const re of [/logical/, /schema/, /^(table|entity)( name)?$/, /table|entity/, /^name$/, /name/]) { const i = head.findIndex((x) => re.test(x)); if (i >= 0) return i; }
  return Math.max(0, head.findIndex((x) => x));
}

/** The table names in one column, without its heading. */
function columnNames(rows: string[][], col: number): string {
  const vals = rows.map((r) => String(r[col] ?? "").trim());
  const head = vals[0] ?? "";
  const heading = /table|entity|name|logical|schema/i.test(head) && !/^[a-z0-9]+_[a-z0-9_]+$/.test(head);
  return (heading ? vals.slice(1) : vals).filter(Boolean).join("\n");
}

/** A CSV file's rows, with quoted values. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') { quoted = false; }
      else { cell += ch; }
      continue;
    }
    if (ch === '"') { quoted = true; }
    else if (ch === "," || ch === ";" || ch === "\t") { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") { if (ch === "\r" && text[i + 1] === "\n") { i++; } row.push(cell); rows.push(row); row = []; cell = ""; }
    else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.slice(0, 2000);
}

/** How the tables connect: parents on the left, children to the right, many-to-many dashed. Click a table to pick out its links. */
export function ModelDiagram({ tables, rels, focus, onFocus, label: what = "tables", gap = 96 }: Readonly<{ tables: ModelTable[]; rels: Rel[]; focus: string; onFocus: (t: string) => void; label?: string; /** Space between columns, for longer line labels. */ gap?: number }>) {
  const ids = tables.map((t) => t.logicalName!);
  const level = new Map(ids.map((id) => [id, 0]));
  const oneMany = rels.filter((r) => r.type === "1:N");
  for (let pass = 0; pass < ids.length; pass++) {
    let moved = false;
    for (const r of oneMany) { const want = Math.min((level.get(r.from) ?? 0) + 1, 5); if ((level.get(r.to) ?? 0) < want) { level.set(r.to, want); moved = true; } }
    if (!moved) break;
  }
  const used = [...new Set(level.values())].sort((a, b) => a - b);
  const cols = used.map((l) => ids.filter((id) => level.get(id) === l));
  const row = new Map<string, number>();
  cols.forEach((col, ci) => {
    if (ci > 0) {
      const parentRow = (id: string) => { const p = oneMany.filter((r) => r.to === id && row.has(r.from)).map((r) => row.get(r.from)!); return p.length ? p.reduce((a, b) => a + b, 0) / p.length : 1e6; };
      col.sort((a, b) => parentRow(a) - parentRow(b) || a.localeCompare(b));
    } else col.sort((a, b) => a.localeCompare(b));
    col.forEach((id, i) => row.set(id, i));
  });
  const W = 176, H = 44, GX = gap, GY = 16, P = 12;
  const pos = new Map<string, { x: number; y: number }>();
  cols.forEach((col, ci) => col.forEach((id, i) => pos.set(id, { x: P + ci * (W + GX), y: P + i * (H + GY) })));
  const width = P * 2 + cols.length * W + (cols.length - 1) * GX;
  const height = P * 2 + Math.max(...cols.map((c) => c.length)) * (H + GY) - GY;
  const label = new Map(tables.map((t) => [t.logicalName!, t.displayName ?? t.logicalName!]));
  const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
  const showLabels = rels.length <= 40;
  return (
    <div className="model-scroll">
      <svg className="model-diagram" width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`Diagram of ${tables.length} ${what} and ${rels.length} links between them`}>
        <defs><marker id="dm-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" className="dm-arrowhead" /></marker></defs>
        {rels.map((r) => {
          const a = pos.get(r.from), b = pos.get(r.to);
          if (!a || !b) return null;
          const forward = b.x > a.x, same = b.x === a.x;
          // Forward: right side to left side. Same column: out of the right side and back, bowed by the distance. Backwards: left side to right side.
          const x1 = forward || same ? a.x + W : a.x, y1 = a.y + H / 2;
          const x2 = forward ? b.x : b.x + W, y2 = b.y + H / 2;
          const bow = Math.min(GX - 20, 30 + Math.abs(y2 - y1) / 4);
          let d;
          if (forward) d = `M${x1},${y1} C${x1 + GX / 2},${y1} ${x2 - GX / 2},${y2} ${x2},${y2}`;
          else if (same) d = `M${x1},${y1} C${x1 + bow},${y1} ${x2 + bow},${y2} ${x2},${y2}`;
          else d = `M${x1},${y1} C${x1 - GX / 2},${y1} ${x2 + GX / 2},${y2} ${x2},${y2}`;
          const lx = same ? x1 + bow * 0.75 : (x1 + x2) / 2;
          const on = !focus || r.from === focus || r.to === focus;
          return (
            <g key={r.schemaName} className={`dm-edge${r.type === "N:N" ? " nn" : ""}${on ? "" : " faded"}${focus && on ? " lit" : ""}`}>
              <title>{`${label.get(r.from)} → ${label.get(r.to)}: ${r.type === "N:N" ? ("many-to-many (" + r.via + ")") : ("lookup " + r.via)}`}</title>
              <path d={d} markerEnd={r.type === "1:N" ? "url(#dm-arrow)" : undefined} />
              {showLabels && on && <text x={lx} y={(y1 + y2) / 2 - 4} textAnchor="middle">{cut(r.type === "N:N" ? "N:N" : r.via, 22)}</text>}
            </g>
          );
        })}
        {tables.map((t) => {
          const p = pos.get(t.logicalName!)!;
          const on = !focus || focus === t.logicalName || rels.some((r) => (r.from === focus && r.to === t.logicalName) || (r.to === focus && r.from === t.logicalName));
          return (
            <g key={t.logicalName} className={`dm-node${t.custom ? " custom" : ""}${focus === t.logicalName ? " chosen" : ""}${on ? "" : " faded"}`} transform={`translate(${p.x},${p.y})`}
              tabIndex={0} role="button" aria-pressed={focus === t.logicalName} aria-label={`${t.displayName} (${t.sub ?? t.logicalName})`}
              onClick={() => onFocus(focus === t.logicalName ? "" : t.logicalName!)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onFocus(focus === t.logicalName ? "" : t.logicalName!); } }}>
              <rect width={W} height={H} rx={8} />
              <text x={10} y={18} className="dm-name">{cut(t.displayName ?? t.logicalName!, 22)}</text>
              <text x={10} y={34} className="dm-logical">{cut(t.sub ?? t.logicalName!, 26)}</text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

/** The Data model page. */
export function DataModel({ me, client }: Readonly<PageProps>) {
  const { env, picker, loading, error } = useEnvironment(client);
  const [text, setText] = useState("");
  const [file, setFile] = useState<{ name: string; sheets: Sheet[]; sheet: string; col: number }>();
  const [data, setData] = useState<Model>();
  const [within, setWithin] = useState(true);
  const [kind, setKind] = useState("");
  const [focus, setFocus] = useState("");
  const [mode, setMode] = useState<"list" | "apps">("list");
  const input = useRef<HTMLInputElement>(null);
  const checking = useAction();
  const reading = useAction();
  const dl = useAction();
  if (!client) return <NeedClient me={me} />;
  const names = namesOf(text);
  const pickSheet = (f: NonNullable<typeof file>, sheet: string, col?: number) => {
    const sh = f.sheets.find((s) => s.name === sheet) ?? f.sheets[0]!;
    const c = col ?? guessColumn(sh.rows);
    setFile({ ...f, sheet: sh.name, col: c });
    setText(columnNames(sh.rows, c));
  };
  const readFile = (f: File) => reading.run(async () => {
    const sheets = /\.csv$/i.test(f.name) ? [{ name: f.name, rows: parseCsv(await f.text()) }] : (await api<{ sheets: Sheet[] }>("/api/datamodel/sheets", { method: "POST", body: f })).sheets;
    if (!sheets.length || !sheets[0]!.rows.length) throw new Error("That file has no rows in it.");
    pickSheet({ name: f.name, sheets, sheet: sheets[0]!.name, col: 0 }, sheets[0]!.name);
  }, `Read ${f.name}. Check the column, then the list.`);
  const check = () => checking.run(async () => {
    setFocus("");
    setData({ ...(await api<Omit<Model, "env">>("/api/datamodel/check", { method: "POST", body: { environment: env!.id, tables: names } })), env: env!.name });
  }, `Checked ${names.length} ${names.length === 1 ? "table" : "tables"} against ${env?.name ?? "the environment"}.`);
  const sh = file?.sheets.find((s) => s.name === file.sheet);
  const found = data?.tables.filter((t) => t.found) ?? [];
  const missing = data?.tables.filter((t) => !t.found) ?? [];
  const label = new Map(found.map((t) => [t.logicalName!, t.displayName ?? t.logicalName!]));
  const between = data?.relationships.filter((r) => r.withinList) ?? [];
  const rels = (data?.relationships ?? []).filter((r) => (!within || r.withinList) && (!kind || r.type === kind) && (!focus || r.from === focus || r.to === focus));
  const nm = (n: string) => <>{label.get(n) ?? n}<div className="tile-sub mono">{n}</div></>;
  const body = { environment: env?.id, tables: data?.tables.map((t) => t.requested) ?? [] };
  const tableColumns: Column<ModelTable>[] = [
    { key: "requested", label: "In your list", value: (t) => t.requested, render: (t) => <span className="mono">{t.requested}</span> },
    { key: "table", label: "Table", value: (t) => t.displayName ?? "", render: (t) => (t.found ? nm(t.logicalName!) : <><span className="chip bad">Not found</span>{t.suggestions?.length ? <div className="tile-sub">Did you mean {t.suggestions.join(", ")}?</div> : null}</>) },
    { key: "plural", label: "Plural (Web API)", value: (t) => t.collectionName ?? "", render: (t) => <span className="mono">{t.collectionName ?? ""}</span> },
    { key: "type", label: "Type", value: (t) => {
      if (t.found) {
        if (t.custom) return "Custom";
        return "Standard";
      }
      return "";
    }, render: (t) => (t.found ? <><span className={`chip${t.custom ? " info" : ""}`}>{t.custom ? "Custom" : "Standard"}</span>{t.isActivity && <span className="chip">Activity</span>}{t.managed === false && <span className="chip warn" title="Not from a managed solution">Unmanaged</span>}</> : null) },
    { key: "ownership", label: "Ownership", value: (t) => t.ownership ?? "" },
    { key: "rels", label: "Relationships", value: (t) => (data?.relationships ?? []).filter((r) => r.from === t.logicalName || r.to === t.logicalName).length,
      render: (t) => (t.found ? `${(data?.relationships ?? []).filter((r) => r.from === t.logicalName || r.to === t.logicalName).length} (${between.filter((r) => r.from === t.logicalName || r.to === t.logicalName).length} with your tables)` : "") }
  ];
  const relColumns: Column<Rel>[] = [
    { key: "type", label: "Cardinality", value: (r) => r.type, render: (r) => <span className={`chip${r.type === "N:N" ? " info" : ""}`}>{r.type === "N:N" ? "Many-to-many" : "One-to-many"}</span> },
    { key: "from", label: "One (parent)", value: (r) => label.get(r.from) ?? r.from, render: (r) => nm(r.from) },
    { key: "to", label: "Many (child)", value: (r) => label.get(r.to) ?? r.to, render: (r) => nm(r.to) },
    { key: "via", label: "Lookup column", value: (r) => r.via, render: (r) => <span className="mono" title={r.type === "N:N" ? "Intersect table" : undefined}>{r.via}</span> },
    { key: "schema", label: "Relationship", value: (r) => r.schemaName, render: (r) => <><span className="mono">{r.schemaName}</span>{r.custom && <div className="tile-sub">custom</div>}</> },
    { key: "delete", label: "Delete", value: (r) => r.cascade?.delete ?? "", render: (r) => {
      if (!r.cascade) return "";
      if (r.cascade.delete === "Restrict") return <span className="chip warn" title="A parent with children can't be deleted">Blocked</span>;
      if (r.cascade.delete === "Cascade") return <span className="chip bad" title="Deleting the parent deletes its children">Deletes children</span>;
      return cw(r.cascade.delete);
    } },
    { key: "other", label: "Assign · Share · Reparent", value: (r) => [r.cascade?.assign, r.cascade?.share, r.cascade?.reparent].join(" "), render: (r) => (r.cascade ? <span className="tile-sub">{[r.cascade.assign, r.cascade.share, r.cascade.reparent].map(cw).join(" · ")}</span> : "") }
  ];
  const diagramRels = between.filter((r) => r.from !== r.to);
  return (
    <section>
      <Head crumb={CRUMB} title="Data model" lede="Check a list of tables against an environment, or model the tables an environment's apps use: which are there, what they are, record counts, and every relationship they take part in, with its cardinality, lookup column and what happens on delete. Download the model for the Data Model Explorer. Reads only." />
      <State loading={loading} error={error} empty={!env && "This client has no Dataverse environments yet."}>
        {picker}
        <div className="pills" role="group" aria-label="Choose the tables">
          {([["list", "Your list"], ["apps", "From apps"]] as const).map(([v, t]) => <Button key={v} aria-pressed={mode === v} appearance={mode === v ? "primary" : "secondary"} onClick={() => setMode(v)}>{t}</Button>)}
        </div>
        {mode === "apps" && env && <FromApps key={env.id} me={me} env={env} />}
        {mode === "list" && <>
        <Section title="Tables to check" sub="Type or paste one table per line (logical name, schema name or display name), or import a spreadsheet. The console reads the file and keeps nothing; only the table names are checked."
          actions={<>
            <Button icon={<DocumentTable20Regular />} disabled={reading.busy} onClick={() => input.current?.click()}>{reading.busy ? "Reading…" : "Import Excel or CSV…"}</Button>
            <input ref={input} type="file" accept=".xlsx,.xlsm,.csv" hidden aria-label="Import tables from Excel or CSV" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) readFile(f); }} />
          </>}>
          {reading.note}
          {file && sh && (
            <div className="row-form file-pick">
              <span className="tile-sub">From {file.name}:</span>
              {file.sheets.length > 1 && <Choice label="Sheet" value={file.sheet} list options={file.sheets.map((s) => ({ value: s.name, label: s.name }))} onChange={(v) => pickSheet(file, v)} />}
              <Choice label="Column with the table names" value={String(file.col)} list
                options={Array.from({ length: Math.min(40, Math.max(...sh.rows.slice(0, 50).map((r) => r.length))) }, (_, i) => ({ value: String(i), label: `Column ${String.fromCharCode(65 + (i % 26))}${sh.rows[0]?.[i]?.trim() ? (": " + sh.rows[0][i]!.slice(0, 30)) : ""}` }))}
                onChange={(v) => pickSheet(file, file.sheet, Number(v))} />
            </div>
          )}
          <Textarea className="table-list" value={text} onChange={(_, d) => setText(d.value)} rows={7} resize="vertical" aria-label="Tables to check" placeholder={"One table per line\naccount\ncontact\nex_project"} />
          <div className="row-form">
            <Button appearance="primary" icon={<Search20Regular />} disabled={!env || !names.length || checking.busy} onClick={check}>{checking.busy ? "Checking…" : "Check tables"}</Button>
            <span className="tile-sub">{names.length} {names.length === 1 ? "table" : "tables"}</span>
          </div>
          {checking.note}
        </Section>
        {data && (
          <>
            <div className="tiles cards" aria-label="Summary">
              <div className="tile"><div className="tile-label">Found</div><div className="tile-value">{found.length}</div><div className="tile-sub">of {data.tables.length} in your list · {found.filter((t) => t.custom).length} custom</div></div>
              <div className="tile"><div className="tile-label">Not found</div><div className={`tile-value${missing.length ? " bad" : ""}`}>{missing.length}</div><div className="tile-sub">{missing.length ? "see the list below" : "everything's there"}</div></div>
              <div className="tile"><div className="tile-label">Between your tables</div><div className="tile-value">{between.length}</div><div className="tile-sub">{between.filter((r) => r.type === "N:N").length} many-to-many</div></div>
              <div className="tile"><div className="tile-label">To other tables</div><div className="tile-value">{data.relationships.length - between.length}</div><div className="tile-sub">system and other tables</div></div>
            </div>
            <Section title="Tables" sub={`Checked against ${data.env}.`} flush
              actions={<>
                <Button size="small" appearance="primary" icon={<ArrowDownload20Regular />} disabled={dl.busy} onClick={() => dl.run(() => download("/api/datamodel/xlsx", "data-model.xlsx", body), "Downloaded.")}>Download Excel</Button>
                <Button size="small" disabled={dl.busy} title="A Mermaid ER diagram: paste it into draw.io (Arrange › Insert › Advanced › Mermaid), Azure DevOps or GitHub wikis, or mermaid.live" onClick={() => dl.run(() => download("/api/datamodel/mermaid", "data-model.mmd", { ...body, within }), "Downloaded.")}>Download diagram</Button>
              </>}>
              {dl.note}
              <DataTable rows={data.tables} columns={tableColumns} viewOwner={me} label="Data model tables" rowKey={(t) => t.requested} />
            </Section>
            {found.length > 1 && (
              <Section title="How your tables connect" sub={found.length > 60 ? "The diagram is drawn for up to 60 tables. Download it for a diagram tool to see the whole model." : "Parents on the left, the tables that look them up to the right; arrows point to the many side and are labelled with the lookup column, and many-to-many is dashed. Click a table to pick out its relationships."}>
                {found.length <= 60 && <ModelDiagram tables={found} rels={diagramRels} focus={focus} onFocus={setFocus} />}
                {focus && <p className="tile-sub">Showing {label.get(focus)}'s relationships. <Button size="small" appearance="subtle" onClick={() => setFocus("")}>Show all</Button></p>}
              </Section>
            )}
            <Section title={`Relationships (${rels.length})`} flush
              actions={<div className="pills" role="group" aria-label="Cardinality">
                {([["", "All"], ["1:N", "One-to-many"], ["N:N", "Many-to-many"]] as const).map(([v, t]) => <Button key={v} size="small" aria-pressed={kind === v} appearance={kind === v ? "primary" : "secondary"} onClick={() => setKind(v)}>{t}</Button>)}
              </div>}>
              <DataTable rows={rels} columns={relColumns} viewOwner={me} label="Data model relationships" rowKey={(r) => r.schemaName}
                toolbar={<Checkbox label="Only between tables in my list" checked={within} onChange={(_, d) => setWithin(!!d.checked)} />}
                empty={data.relationships.length ? "None match." : "No relationships."} />
            </Section>
          </>
        )}
        </>}
      </State>
    </section>
  );
}
