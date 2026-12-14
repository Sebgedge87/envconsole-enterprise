/**
 * Shared pieces for the module pages, matching what the current console offers: environment buttons,
 * a table people can filter and sort, a small line chart with a hover readout, and section cards.
 */
import { Button, Checkbox, Input, Field, MessageBar, MessageBarBody } from "@fluentui/react-components";
import { Choice } from "./choice.js";
import { ArrowSortDown16Regular, ArrowSortUp16Regular } from "@fluentui/react-icons";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, remember, remembered } from "./api.js";
import { useAction, useData } from "./pages.js";

/** One of a client's environments, as the admin API lists it. */
export interface Env {
  id: string;
  name: string;
  kind: string;
  production: boolean;
}

/**
 * Picks one of the client's Dataverse environments, remembered per client in this browser. Shown as a
 * row of buttons (as in the current console); a drop-down when there are many.
 */
export function useEnvironment(client: string): { env: Env | undefined; picker: ReactNode; loading: boolean; error: string } {
  const { data, loading, error } = useData<Env[]>(client ? "/api/admin/environments" : null);
  const list = useMemo(() => (data ?? []).filter((e) => e.kind === "dataverse").sort((a, b) => a.name.localeCompare(b.name)), [data]);
  const key = `ece.env.${client}`;
  const [id, setId] = useState<string>(remembered(key) ?? "");
  const env = list.find((e) => e.id === id) ?? list[0];
  const choose = (v: string) => (setId(v), remember(key, v));
  // The go-to search (Ctrl+K) can choose an environment too.
  useEffect(() => {
    const on = () => setId(remembered(key) ?? "");
    addEventListener("ece-env", on);
    return () => removeEventListener("ece-env", on);
  }, [key]);
  const picker = !list.length ? null : list.length > 8 ? (
    <Field label="Environment" className="env-select">
      <Choice list label="Environment" value={env?.id ?? ""} onChange={choose} options={list.map((e) => ({ value: e.id, label: `${e.name}${e.production ? " (production)" : ""}` }))} />
    </Field>
  ) : (
    <div className="env-buttons" role="group" aria-label="Environment">
      {list.map((e) => (
        <Button key={e.id} appearance={e.id === env?.id ? "primary" : "secondary"} aria-pressed={e.id === env?.id} onClick={() => choose(e.id)}>
          {e.name}
          {e.production && <span className="prod-dot" title="Production" aria-label="(production)" />}
        </Button>
      ))}
    </div>
  );
  return { env, picker, loading, error };
}

/** A titled section on a light surface, with an optional line under the title and actions on the right. */
export function Section({ title, sub, actions, children, flush }: { title: string; sub?: ReactNode; actions?: ReactNode; children: ReactNode; flush?: boolean }) {
  return (
    <section className={`card${flush ? " flush" : ""}`} aria-label={title}>
      <div className="card-head">
        <div>
          <h2 className="card-title">{title}</h2>
          {sub && <p className="card-sub">{sub}</p>}
        </div>
        {actions}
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

/**
 * A table people can filter (by any column's text) and sort (click a header). Numbers line up on
 * the right. The sort and filter are kept while the page is open.
 */
export function DataTable<T>({ rows, columns, label, rowKey, initialSort, empty = "Nothing to show.", toolbar }: { rows: T[]; columns: Column<T>[]; label: string; rowKey: (row: T) => string; initialSort?: { key: string; desc?: boolean }; empty?: string; toolbar?: ReactNode }) {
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
  const click = (key: string, numeric?: boolean) => setSort((s) => (s?.key === key ? { key, desc: !s.desc } : { key, desc: !!numeric }));
  return (
    <div className="dt">
      <div className="dt-bar">
        <Input className="dt-filter" size="small" value={filter} onChange={(_, d) => setFilter(d.value)} placeholder="Filter rows" aria-label={`Filter ${label}`} />
        <span className="dt-count">{shown.length === rows.length ? `${rows.length} ${rows.length === 1 ? "row" : "rows"}` : `${shown.length} of ${rows.length} rows`}</span>
        {toolbar}
      </div>
      <div className="scroll">
        <table className="dt-table" aria-label={label}>
          <thead>
            <tr>
              {columns.map((c) => (
                <th key={c.key} scope="col" className={c.numeric ? "num" : undefined} style={c.width ? { width: c.width } : undefined} aria-sort={sort?.key === c.key ? (sort.desc ? "descending" : "ascending") : "none"}>
                  <button type="button" className="dt-sort" onClick={() => click(c.key, c.numeric)}>
                    {c.label}
                    {sort?.key === c.key ? sort.desc ? <ArrowSortDown16Regular aria-hidden="true" /> : <ArrowSortUp16Regular aria-hidden="true" /> : null}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={rowKey(r)}>
                {columns.map((c) => {
                  const content = c.render ? c.render(r) : typeof c.value(r) === "number" ? (c.value(r) as number).toLocaleString() : String(c.value(r) ?? "");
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
      {!shown.length && <p className="empty">{rows.length ? "No rows match the filter." : empty}</p>}
    </div>
  );
}

/**
 * A small line chart of values over time, with a filled area and a readout that follows the pointer
 * (or the arrow keys). With fewer than two points it says so instead.
 */
export function LineChart({ points, label, format, height = 170 }: { points: { at: string; v: number }[]; label: string; format: (v: number) => string; height?: number }) {
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  if (points.length < 2) return <div className="chart-empty" style={{ height }}>The chart appears once there are two readings.</div>;
  const pad = { l: 8, r: 8, t: 22, b: 22 };
  const vs = points.map((p) => p.v);
  let lo = Math.min(...vs);
  let hi = Math.max(...vs);
  if (hi === lo) (hi += 1), (lo = Math.max(0, lo - 1));
  const span = hi - lo;
  lo = Math.max(0, lo - span * 0.1);
  hi += span * 0.1;
  const iw = Math.max(1, w - pad.l - pad.r);
  const ih = height - pad.t - pad.b;
  const x = (i: number) => pad.l + (i / (points.length - 1)) * iw;
  const y = (v: number) => pad.t + ih - ((v - lo) / (hi - lo)) * ih;
  const line = points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.v).toFixed(1)}`).join("");
  const area = `${line}L${x(points.length - 1).toFixed(1)},${pad.t + ih}L${x(0).toFixed(1)},${pad.t + ih}Z`;
  const h = hover ?? points.length - 1;
  const at = (clientX: number) => {
    const r = box.current!.getBoundingClientRect();
    setHover(Math.max(0, Math.min(points.length - 1, Math.round(((clientX - r.left - pad.l) / iw) * (points.length - 1)))));
  };
  const tipLeft = Math.min(Math.max(x(h), 60), Math.max(60, w - 60));
  return (
    <div
      ref={box}
      className="chart"
      style={{ height }}
      tabIndex={0}
      role="img"
      aria-label={`${label}: from ${format(points[0]!.v)} on ${points[0]!.at} to ${format(points.at(-1)!.v)} on ${points.at(-1)!.at}`}
      onPointerMove={(e) => at(e.clientX)}
      onPointerLeave={() => setHover(null)}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft") setHover(Math.max(0, h - 1));
        if (e.key === "ArrowRight") setHover(Math.min(points.length - 1, h + 1));
      }}
    >
      {w > 0 && (
        <svg width={w} height={height} aria-hidden="true">
          <line x1={pad.l} x2={w - pad.r} y1={pad.t + ih} y2={pad.t + ih} className="chart-axis" />
          <path d={area} className="chart-area" />
          <path d={line} className="chart-line" />
          <line x1={x(h)} x2={x(h)} y1={pad.t} y2={pad.t + ih} className="chart-cross" />
          <circle cx={x(h)} cy={y(points[h]!.v)} r={4} className="chart-dot" />
          <text x={pad.l} y={height - 6} className="chart-label">
            {points[0]!.at}
          </text>
          <text x={w - pad.r} y={height - 6} className="chart-label" textAnchor="end">
            {points.at(-1)!.at}
          </text>
        </svg>
      )}
      <div className="chart-tip" style={{ left: tipLeft }}>
        <strong>{format(points[h]!.v)}</strong> {points[h]!.at}
      </div>
    </div>
  );
}

/** What the change route answers. */
export type ChangeAnswer = { status: "applied"; results: { item: string; ok: boolean; error?: string }[] } | { status: "approval-needed"; approval: { id: string; summary: string } } | { status: "nothing-to-change" };

/**
 * Sends a change and says how it went. With `appliesOnApproval`, a change that needs approval is
 * carried out as soon as someone approves it; otherwise the person sends it again with the approval.
 */
export function useChange(path: string, done: () => void, o: { appliesOnApproval?: boolean } = {}) {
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
          {o.appliesOnApproval ? (
            <>
              Waiting for approval: nothing has changed yet. Once someone else approves it on <a href="#/admin/approvals">Approvals</a>, it's carried out straight away.
            </>
          ) : (
            <>
              This needs someone else's approval first (Approvals in the menu). Nothing has changed yet.
              {answer.why?.length ? ` Why: ${answer.why.join(" ")}` : ""}{" "}
              <Button size="small" disabled={busy} onClick={() => last && send({ ...last, approvalId: answer.approval.id })}>
                Make the change now it's approved
              </Button>
            </>
          )}
        </MessageBarBody>
      </MessageBar>
    ) : answer?.status === "nothing-to-change" ? (
      <p className="empty">Nothing to change: the environment already matches.</p>
    ) : (
      note
    );
  return { send, outcome: answer ? outcome : note, busy };
}

/** The reason box for a change, kept in the audit log. */
export function Reason({ value, onChange, production }: { value: string; onChange: (v: string) => void; production?: boolean }) {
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

const ENV_TINTS = ["--env1", "--env2", "--env3", "--env4", "--env5", "--env6"];

/**
 * Every environment side by side: one row per item, the fixed columns, then a column per
 * environment. The first column stays put while the rest scroll sideways (on a phone too). Rows
 * where environments differ are marked. Rows can be ticked; the filter searches the fixed columns.
 */
export function EnvMatrix<R>({ rows, envs, rowKey, label, columns, cell, differs, headSub, picked, onPick, toolbar, empty = "Nothing to show." }: {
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
}) {
  const [filter, setFilter] = useState("");
  const shown = useMemo(() => {
    const f = filter.trim().toLowerCase();
    const out = f ? rows.filter((r) => columns.some((c) => c.value(r).toLowerCase().includes(f))) : [...rows];
    return out.sort((a, b) => columns[0]!.value(a).localeCompare(columns[0]!.value(b), undefined, { numeric: true }));
  }, [rows, columns, filter]);
  const allPicked = !!picked && shown.length > 0 && shown.every((r) => picked.has(rowKey(r)));
  const toggle = (k: string, on: boolean) => {
    const n = new Set(picked);
    if (on) n.add(k);
    else n.delete(k);
    onPick?.(n);
  };
  return (
    <div className="dt">
      <div className="dt-bar">
        <Input className="dt-filter" size="small" value={filter} onChange={(_, d) => setFilter(d.value)} placeholder="Search" aria-label={`Search ${label}`} />
        <span className="dt-count">{shown.length === rows.length ? `${rows.length} ${rows.length === 1 ? "row" : "rows"}` : `${shown.length} of ${rows.length} rows`}</span>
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
              {envs.map((e, i) => (
                <th key={e.id} scope="col" className="envcol" style={{ borderTopColor: `var(${ENV_TINTS[i % ENV_TINTS.length]})` }}>
                  {e.name}
                  {e.production && <span className="prod-dot" title="Production" aria-label="(production)" />}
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
                    return i === 0 ? (
                      <th key={c.key} scope="row" className="sticky">
                        {content}
                        {diff && <span className="chip warn">Differs</span>}
                      </th>
                    ) : (
                      <td key={c.key} className={c.mono ? "mono" : undefined}>
                        {content}
                      </td>
                    );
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
export function EnvPills({ envs, chosen, onChange, label = "Environments" }: { envs: MatrixEnv[]; chosen: Set<string>; onChange: (next: Set<string>) => void; label?: string }) {
  return (
    <div className="env-buttons pills" role="group" aria-label={label}>
      {envs.map((e) => (
        <Button key={e.id} size="small" appearance={chosen.has(e.id) ? "primary" : "secondary"} aria-pressed={chosen.has(e.id)} onClick={() => { const n = new Set(chosen); if (n.has(e.id)) n.delete(e.id); else n.add(e.id); onChange(n); }}>
          {e.name}
          {e.production && <span className="prod-dot" title="Production" aria-label="(production)" />}
        </Button>
      ))}
    </div>
  );
}

/** Per-environment errors and notes from a side-by-side read. */
export function EnvNotices({ envs, errors, notes }: { envs: MatrixEnv[]; errors?: Record<string, string>; notes?: Record<string, string> }) {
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
