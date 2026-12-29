/**
 * Shared pieces for the module pages, matching what the current console offers: environment buttons,
 * a table people can filter and sort, a small line chart with a hover readout, and section cards.
 */
import { Button, Checkbox, Input, Field, MessageBar, MessageBarBody } from "@fluentui/react-components";
import { useTableViews } from "./tableViews.js";
import { ReadingChart, type SeriesProps } from "./charts.js";
export { BarChart, DonutChart, MultiLineChart, Sparkline, StackedColumns, type Tone } from "./charts.js";
import { Choice } from "./choice.js";
import { ArrowDownload16Regular, ArrowSortDown16Regular, ArrowSortUp16Regular } from "@fluentui/react-icons";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { api, exportTable, remember, remembered } from "./api.js";
import { useAction, useData } from "./pages.js";

/** One of a client's environments, as the admin API lists it. */
export interface Env {
  id: string;
  name: string;
  kind: string;
  production: boolean;
}

const ENV_TINTS = ["--env1", "--env2", "--env3", "--env4", "--env5", "--env6"];

/** Deterministic theme colour token for an environment, consistent across buttons, pills and tables. */
export function envTint(id: string): string {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return ENV_TINTS[h % ENV_TINTS.length]!;
}

/** A small environment badge showing its theme colour and optional production indicator. */
export function EnvBadge({ env }: Readonly<{ env: Pick<Env, "id" | "name" | "production"> }>) {
  return (
    <span className="env-badge">
      <span className="env-dot" style={{ background: `var(${envTint(env.id)})` }} aria-hidden="true" />
      {env.name}
      {env.production && <span className="prod-dot" role="img" title="Production" aria-label="(production)" />}
    </span>
  );
}

/**
 * Picks one of the client's Dataverse environments, remembered per client in this browser. Shown as a
 * row of buttons (as in the current console); a drop-down when there are many.
 */
export function useEnvironment(client: string): { env: Env | undefined; list: Env[]; picker: ReactNode; loading: boolean; error: string } {
  const { data, loading, error } = useData<Env[]>(client ? "/api/admin/environments" : null);
  const list = useMemo(() => (data ?? []).filter((e) => e.kind === "dataverse").sort((a, b) => a.name.localeCompare(b.name)), [data]);
  const key = `ece.env.${client}`;
  const [id, setId] = useState<string>(remembered(key) ?? "");
  const env = list.find((e) => e.id === id) ?? list[0];
  const [filter, setFilter] = useState("");
  const matching = list.filter((e) => e.name.toLowerCase().includes(filter.trim().toLowerCase()));
  const choose = (v: string) => (setId(v), setFilter(""), remember(key, v));
  // The go-to search (Ctrl+K) can choose an environment too.
  useEffect(() => {
    const on = () => setId(remembered(key) ?? "");
    // A different client: use the environment last chosen for that client.
    on();
    addEventListener("ece-env", on);
    return () => removeEventListener("ece-env", on);
  }, [key]);
  let options;
  if (!matching.length) options = <p>No matching environments.</p>;
  else if (matching.length > 8) options = <Field label="Environment" className="env-select">
      <Choice list label="Environment" value={env?.id ?? ""} onChange={choose} options={matching.map((e) => ({ value: e.id, label: `${e.name}${e.production ? " (production)" : ""}` }))} />
    </Field>;
  else options = <div className="env-buttons" role="group" aria-label="Environment">
      {matching.map((e) => (
        <Button key={e.id} appearance={e.id === env?.id ? "primary" : "secondary"} aria-pressed={e.id === env?.id} onClick={() => choose(e.id)}>
          <span className="env-dot" style={{ background: `var(${envTint(e.id)})` }} aria-hidden="true" />
          {e.name}
          {e.production && <span className="prod-dot" role="img" title="Production" aria-label="(production)" />}
        </Button>
      ))}
    </div>;
  let picker;
  if (list.length <= 1) {
    if (list.length) picker = options;
    else picker = null;
  }
  else picker = <details open className="env-picker">
      <summary>Environment · {env && <EnvBadge env={env} />}</summary>
      <Input type="search" size="small" aria-label="Search environments" placeholder="Search environments"
        value={filter} onChange={(_, d) => setFilter(d.value)} />
      {options}
    </details>;
  return { env, list, picker, loading, error };
}

/** A titled section on a light surface, with an optional line under the title and actions on the right. */
export function Section({ title, sub, actions, children, flush }: Readonly<{ title: string; sub?: ReactNode; actions?: ReactNode; children: ReactNode; flush?: boolean }>) {
  return (
    <section className={`card${flush ? " flush" : ""}`} aria-label={title}>
      <div className="card-head">
        <div>
          <h2 className="card-title">{title}</h2>
          {sub && <p className="card-sub">{sub}</p>}
        </div>
        {actions && <div className="card-actions">{actions}</div>}
      </div>
      {children}
    </section>
  );
}

/** One column of a DataTable. */
export interface Column<T> {
  key: string;
  label: string;
  /** What's shown (default: the value as text). */
  render?: (row: T) => ReactNode;
  /** What's sorted and filtered on. */
  value: (row: T) => string | number | boolean | undefined;
  numeric?: boolean;
  mono?: boolean;
  /** The row's heading cell. */
  head?: boolean;
  width?: string;
}

/** A cell value as the Excel export sends it. */
function exportCell(v: unknown): string | number | null {
  if (typeof v === "number" || typeof v === "string") return v;
  if (v === null || v === undefined) return null;
  return String(v);
}

/**
 * A table people can filter (by any column's text) and sort (click a header). Numbers line up on
 * the right. The sort and filter are kept while the page is open.
 */
export function DataTable<T>({ pageSize, rows, columns: source, viewOwner, label, rowKey, initialSort, empty = "Nothing to show.", toolbar, noExport }: Readonly<{ rows: T[]; viewOwner?: import("./api.js").Me; columns: Column<T>[]; label: string; rowKey: (row: T) => string; initialSort?: { key: string; desc?: boolean }; empty?: string; toolbar?: ReactNode; pageSize?:number; /** Hide Download Excel, for a page with its own richer download. */ noExport?: boolean }>) {
  const { columns, controls, size } = useTableViews(viewOwner, label, source, rows);
  const [filter, setFilter] = useState("");
  const [sort, setSort] = useState<{ key: string; desc: boolean } | undefined>(initialSort ? { key: initialSort.key, desc: !!initialSort.desc } : undefined);
  const shown = useMemo(() => {
    const f = filter.trim().toLowerCase();
    let out = f ? rows.filter((r) => columns.some((c) => String(c.value(r) ?? "").toLowerCase().includes(f))) : [...rows];
    const col = sort && columns.find((c) => c.key === sort.key);
    if (col) {
      out.sort((a, b) => {
        const x = col.value(a);
        const y = col.value(b);
        const d = typeof x === "number" && typeof y === "number" ? x - y : String(x ?? "").localeCompare(String(y ?? ""), undefined, { numeric: true });
        return sort!.desc ? -d : d;
      });
    }
    return out;
  }, [rows, columns, filter, sort]);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState("");
  const [page,setPage]=useState(0);
  const pages=pageSize?Math.ceil(shown.length/pageSize):1;
  const current=Math.max(0,Math.min(page,pages-1));
  useEffect(()=>setPage(0),[filter,sort]);
  const click = (key: string, numeric?: boolean) => setSort((s) => (s?.key === key ? { key, desc: !s.desc } : { key, desc: !!numeric }));
  const content4 = () => {
    if (shown.length === rows.length) return `${rows.length} ${rows.length === 1 ? "row" : "rows"}`;
    return `${shown.length} of ${rows.length} rows`;
  };
  return (
    <div className="dt">
      <div className="dt-bar">
        <Input className="dt-filter" size="small" value={filter} onChange={(_, d) => setFilter(d.value)} placeholder="Filter rows" aria-label={`Filter ${label}`} />
        <span className="dt-count">{content4()}</span>
        {controls}
        {toolbar}
        {!noExport && shown.length > 0 && <Button size="small" appearance="subtle" icon={<ArrowDownload16Regular />} disabled={exporting} title="Download these rows, as filtered and sorted, as Excel"
          onClick={() => { setExporting(true); setExportError(""); exportTable(label, columns.map((c) => c.label || c.key), shown.map((r) => columns.map((c) => exportCell(c.value(r))))).catch((e: Error) => setExportError(e.message)).finally(() => setExporting(false)); }}>
          {exporting ? "Preparing…" : "Download Excel"}</Button>}
      </div>
      {exportError && <p className="tile-sub matrix-note" role="alert">{exportError}</p>}
      <div className="scroll">
        <table className="dt-table" style={size ? { minWidth: size, tableLayout: "fixed" } : undefined} aria-label={label}>
          <thead>
            <tr>
              {columns.map((c) => {
                const content2 = () => {
                  if (sort?.key === c.key) {
                    if (sort.desc) return <ArrowSortDown16Regular aria-hidden="true" />;
                    return <ArrowSortUp16Regular aria-hidden="true" />;
                  }
                  return null;
                };
                const ariasortValue = () => {
                  if (sort?.key === c.key) {
                    if (sort.desc) return "descending";
                    return "ascending";
                  }
                  return "none";
                };
                return (
                <th key={c.key} scope="col" className={c.numeric ? "num" : undefined} style={c.width ? { width: c.width } : undefined} aria-sort={ariasortValue()}>
                  <button type="button" className="dt-sort" aria-label={typeof c.label === "string" && !c.label.trim() ? `Sort by ${c.key}` : undefined} onClick={() => click(c.key, c.numeric)}>
                    {c.label}
                    {content2()}
                  </button>
                </th>
              );
              })}
            </tr>
          </thead>
          <tbody>
            {(pageSize?shown.slice(current*pageSize,(current+1)*pageSize):shown).map((r) => (
              <tr key={rowKey(r)}>
                {columns.map((c) => {
                  let content;
                  if (c.render) content = c.render(r);
                  else if (typeof c.value(r) === "number") content = (c.value(r) as number).toLocaleString();
                  else content = String(c.value(r) ?? "");
                  const cls = [c.numeric ? "num" : "", c.mono ? "mono" : ""].filter(Boolean).join(" ") || undefined;
                  return c.head ? (
                    <th key={c.key} scope="row" className={cls}>
                      {content}
                    </th>
                  ) : (
                    <td key={c.key} className={cls}>
                      {content}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {pages>1 && <div className="pills">
        <Button disabled={!current} onClick={()=>setPage(current-1)}>Previous</Button>
        <span aria-live="polite">Page {current+1} of {pages}</span>
        <Button disabled={current>=pages-1} onClick={()=>setPage(current+1)}>Next</Button>
      </div>}
      {!shown.length && <p className="empty">{rows.length ? "No rows match the filter." : empty}</p>}
    </div>
  );
}

/** Show a chart when there are enough readings to compare. */
export function LineChart(props: SeriesProps) {
  return props.points.length < 2
    ? <div className="chart-empty" style={{ height: props.height ?? 170 }}>The chart appears once there are two readings.</div>
    : <ReadingChart {...props} />;
}

/** What the change route answers. */
export type ChangeAnswer = { status: "applied"; results: { item: string; ok: boolean; error?: string }[] } | { status: "approval-needed"; approval: { id: string; summary: string } } | { status: "nothing-to-change" };

/** Sends a change and shows the result or a link to the waiting request. */
export function useChange(path: string, done: () => void) {
  const [answer, setAnswer] = useState<ChangeAnswer & { why?: string[] }>();
  const { run, note, busy } = useAction();
  const send = (body: Record<string, unknown>) =>
    run(async () => {
      const a = await api<ChangeAnswer & { why?: string[] }>(path, { method: "POST", body });
      setAnswer(a);
      if (a.status === "approval-needed") dispatchEvent(new Event("ece-approvals"));
      if (a.status === "applied") done();
    }, "Sent.");
  let outcome;
  if (answer?.status === "applied") outcome = <MessageBar intent={answer.results.every((r) => r.ok) ? "success" : "warning"} className="note">
        <MessageBarBody>
          {answer.results.every((r) => r.ok) ? `Done: ${answer.results.length} change(s) made and logged.` : `Some didn't work: ${answer.results.filter((r) => !r.ok).map((r) => String(r.item) + ": " + r.error).join("; ")}`}
        </MessageBarBody>
      </MessageBar>;
  else if (answer?.status === "approval-needed") outcome = <MessageBar intent="info" className="note">
        <MessageBarBody>
          Waiting for approval. Nothing has changed yet. Once someone else approves it on <a href="#/admin/approvals">Approvals</a>, it is carried out straight away.
          {answer.why?.length ? " " + answer.why.join(" ") : ""}
        </MessageBarBody>
      </MessageBar>;
  else if (answer?.status === "nothing-to-change") outcome = <p className="empty">Nothing to change: the environment already matches.</p>;
  else outcome = note;
  return { send, outcome: answer ? outcome : note, busy };
}

/** The reason box for a change, kept in the audit log. */
export function Reason({ value, onChange, production }: Readonly<{ value: string; onChange: (v: string) => void; production?: boolean }>) {
  return (
    <Field label="Reason" hint={production ? "Needed in production, and kept in the audit log." : "Kept in the audit log."}>
      <Input value={value} onChange={(_, d) => onChange(d.value)} maxLength={500} />
    </Field>
  );
}


/** An environment as a column of a side-by-side table. */
export interface MatrixEnv {
  id: string;
  name: string;
  production: boolean;
  reasonRequired?: boolean;
}

/** A fixed column of a side-by-side table (the first is the row's heading). */
export interface MatrixColumn<R> {
  key: string;
  label: string;
  value: (row: R) => string;
  render?: (row: R) => ReactNode;
  mono?: boolean;
  width?: string;
}

/**
 * Every environment side by side: one row per item, the fixed columns, then a column per
 * environment. The first column stays put while the rest scroll sideways (on a phone too). Rows
 * where environments differ are marked. Rows can be ticked; the filter searches the fixed columns.
 */
export function EnvMatrix<R>({ rows, envs, rowKey, label, columns, cell, differs, headSub, picked, onPick, toolbar, empty = "Nothing to show." }: Readonly<{
  rows: R[];
  envs: MatrixEnv[];
  rowKey: (row: R) => string;
  label: string;
  columns: MatrixColumn<R>[];
  cell: (row: R, env: MatrixEnv) => ReactNode;
  differs?: (row: R) => boolean;
  headSub?: (env: MatrixEnv) => ReactNode;
  picked?: Set<string>;
  onPick?: (next: Set<string>) => void;
  toolbar?: ReactNode;
  empty?: string;
}>) {
  const [filter, setFilter] = useState("");
  const shown = useMemo(() => {
    const f = filter.trim().toLowerCase();
    const out = f ? rows.filter((r) => columns.some((c) => String(c.value(r) ?? "").toLowerCase().includes(f))) : [...rows];
    return out.sort((a, b) => columns[0]!.value(a).localeCompare(columns[0]!.value(b), undefined, { numeric: true }));
  }, [rows, columns, filter]);
  const allPicked = !!picked && shown.length > 0 && shown.every((r) => picked.has(rowKey(r)));
  const toggle = (k: string, on: boolean) => {
    const n = new Set(picked);
    if (on) n.add(k);
    else n.delete(k);
    onPick?.(n);
  };
  const content3 = () => {
    if (shown.length === rows.length) return `${rows.length} ${rows.length === 1 ? "row" : "rows"}`;
    return `${shown.length} of ${rows.length} rows`;
  };
  return (
    <div className="dt">
      <div className="dt-bar">
        <Input className="dt-filter" size="small" value={filter} onChange={(_, d) => setFilter(d.value)} placeholder="Search" aria-label={`Search ${label}`} />
        <span className="dt-count">{content3()}</span>
        {toolbar}
      </div>
      <div className="scroll matrix-scroll">
        <table className="dt-table matrix" aria-label={label}>
          <thead>
            <tr>
              {picked && (
                <th scope="col" className="pick">
                  <Checkbox aria-label="Select all shown" checked={allPicked} onChange={(_, d) => onPick?.(d.checked ? new Set([...picked, ...shown.map(rowKey)]) : new Set([...picked].filter((k) => !shown.some((r) => rowKey(r) === k))))} />
                </th>
              )}
              {columns.map((c, i) => (
                <th key={c.key} scope="col" className={i === 0 ? "sticky" : undefined} style={c.width ? { width: c.width } : undefined}>
                  {c.label}
                </th>
              ))}
              {envs.map((e) => (
                <th key={e.id} scope="col" className="envcol" style={{ borderTopColor: `var(${envTint(e.id)})` }}>
                  <span className="env-dot" style={{ background: `var(${envTint(e.id)})` }} aria-hidden="true" />
                  {e.name}
                  {e.production && <span className="prod-dot" role="img" title="Production" aria-label="(production)" />}
                  {headSub && <div className="envcol-sub">{headSub(e)}</div>}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => {
              const k = rowKey(r);
              const diff = differs?.(r);
              return (
                <tr key={k} className={[diff ? "differs" : "", picked?.has(k) ? "sel" : ""].filter(Boolean).join(" ") || undefined}>
                  {picked && (
                    <td className="pick">
                      <Checkbox aria-label={`Select ${columns[0]!.value(r)}`} checked={picked.has(k)} onChange={(_, d) => toggle(k, !!d.checked)} />
                    </td>
                  )}
                  {columns.map((c, i) => {
                    const content = c.render ? c.render(r) : c.value(r);
                    if (i === 0) return <th key={c.key} scope="row" className="sticky">
                        {content}
                        {diff && <span className="chip warn">Differs</span>}
                      </th>;
                    return <td key={c.key} className={c.mono ? "mono" : undefined}>
                        {content}
                      </td>;
                  })}
                  {envs.map((e) => (
                    <td key={e.id} className="envcol">
                      {cell(r, e)}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {!shown.length && <p className="empty">{rows.length ? "No rows match the search." : empty}</p>}
    </div>
  );
}

/** Pills to choose some of the environments (several can be on). */
export function EnvPills({ envs, chosen, onChange, label = "Environments" }: Readonly<{ envs: MatrixEnv[]; chosen: Set<string>; onChange: (next: Set<string>) => void; label?: string }>) {
  return (
    <div className="env-buttons pills" role="group" aria-label={label}>
      {envs.map((e) => (
        <Button key={e.id} size="small" appearance={chosen.has(e.id) ? "primary" : "secondary"} aria-pressed={chosen.has(e.id)} onClick={() => { const n = new Set(chosen); if (n.has(e.id)) n.delete(e.id); else { n.add(e.id); } onChange(n); }}>
          <span className="env-dot" style={{ background: `var(${envTint(e.id)})` }} aria-hidden="true" />
          {e.name}
          {e.production && <span className="prod-dot" role="img" title="Production" aria-label="(production)" />}
        </Button>
      ))}
    </div>
  );
}

/** Per-environment errors and notes from a side-by-side read. */
export function EnvNotices({ envs, errors, notes }: Readonly<{ envs: MatrixEnv[]; errors?: Record<string, string>; notes?: Record<string, string> }>) {
  const name = (id: string) => envs.find((e) => e.id === id)?.name ?? id;
  return (
    <>
      {Object.entries(errors ?? {}).map(([id, m]) => (
        <MessageBar key={`e${id}`} intent="error" className="note">
          <MessageBarBody>{name(id)} couldn't be read: {m}</MessageBarBody>
        </MessageBar>
      ))}
      {Object.entries(notes ?? {}).map(([id, m]) => (
        <p key={`n${id}`} className="tile-sub matrix-note">
          {name(id)}: {m}
        </p>
      ))}
    </>
  );
}
