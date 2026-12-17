/**
 * Data checks: before a process runs (for example a membership renewal flow), check the records it
 * will use. Choose the process (its query is filled in where the console can read it), add rules
 * for fields, related records and expected outputs, then check now. Results show counts and
 * exceptions here, as an interactive HTML report or as Excel. Saved checks keep each run's counts;
 * "Keep as before" lets a check after the run say what changed.
 */
import { Button, Checkbox, Field, Input, Textarea } from "@fluentui/react-components";
import { Add20Regular, ArrowDownload20Regular, Delete20Regular, Play20Regular, Save20Regular } from "@fluentui/react-icons";
import { useEffect, useMemo, useState } from "react";
import { api, download } from "./api.js";
import { BarChart, MultiLineChart } from "./charts.js";
import { Choice } from "./choice.js";
import { Labelled } from "./dataversearea.js";
import { DataTable, Section, useEnvironment, type Column } from "./kit.js";
import { Head, NeedClient, State, useAction, useData, type PageProps } from "./pages.js";

type Sev = "error" | "warning";
type Kind = "required" | "format" | "allowed" | "range" | "days" | "order" | "unique" | "exists" | "count" | "formula";
interface RuleDraft { id: string; name: string; severity: Sev; kind: Kind; column?: string; format?: string; pattern?: string; values?: string; min?: string; max?: string; from?: string; to?: string; after?: string; columns?: string; relation?: string; active?: boolean; test?: string }
interface SetDraft { id: string; table: string; mode: "fetchXml" | "filter" | "all"; fetchXml: string; odataFilter: string; process?: { kind: string; id: string; name: string; step?: string } }
interface RelDraft { name: string; kind: "parent" | "children"; table: string; lookup: string; filter?: string }
interface DerivedDraft { name: string; formula: string; check: string; severity: Sev; expectIn: string }
interface Draft { id: string; name: string; description: string; sets: SetDraft[]; relations: RelDraft[]; rules: RuleDraft[]; derived: DerivedDraft[] }
interface Proc { kind: "flow" | "workflow" | "plugin" | "customapi"; id: string; name: string; on: boolean; table?: string; trigger?: string; queries: { step: string; table: string; fetchXml?: string; odataFilter?: string; columns?: string[]; dynamic?: boolean }[] }
interface Summary { at: string; by: string; environment: string; records: number; passed: number; withWarnings: number; withErrors: number }
interface Saved extends Draft { savedAt: string; savedBy: string; last: Summary | null; before: { at: string; records: number } | null }
interface Exc { set: string; id: string; name: string; rule: string; ruleName: string; severity: Sev; column?: string; value: string; detail: string }
interface Result {
  environment: string; at: string;
  sets: { id: string; label: string; display: string; total: number; capped: boolean; passed: number; withWarnings: number; withErrors: number; outputs: { id: string; name: string; values: Record<string, string> }[] }[];
  rules: { id: string; name: string; severity: Sev; count: number; describe: string }[];
  totals: { records: number; passed: number; withWarnings: number; withErrors: number; exceptions: number };
  exceptions: Exc[]; truncated: boolean; derivedNames: string[]; history: Summary[]; before?: { at: string; records: number };
}
interface Compare { environment: string; before: string; at: string; records: number; changed: number; unchanged: number; gone: number; stillMatched: number; expected: { name: string; column: string; met: number; missed: number }[]; rows: { id: string; name: string; status: string; missed: string[] }[] }

const CRUMB = "Dataverse & Power Platform";
const KIND_LABEL: Record<Proc["kind"], string> = { flow: "Cloud flow", workflow: "Classic workflow", plugin: "Plug-in step", customapi: "Custom API" };
const RULES: { value: Kind; label: string }[] = [
  { value: "required", label: "Filled in" }, { value: "format", label: "Format" }, { value: "allowed", label: "Allowed values" }, { value: "range", label: "Number range" },
  { value: "days", label: "Date from today" }, { value: "order", label: "Date order" }, { value: "unique", label: "No duplicates" },
  { value: "exists", label: "Related record exists" }, { value: "count", label: "Related records count" }, { value: "formula", label: "Formula" }
];
const SEV = [{ value: "error", label: "Error" }, { value: "warning", label: "Warning" }];
const when = (s: string) => s.slice(0, 16).replace("T", " ");
let counter = 0;
const nid = (p: string) => `${p}${Date.now().toString(36)}${++counter}`;
const empty = (): Draft => ({ id: "", name: "", description: "", sets: [], relations: [], rules: [], derived: [] });

/** A draft as the API wants it. */
function toCheck(d: Draft) {
  const n = (v?: string) => (v === undefined || v.trim() === "" ? undefined : Number(v));
  return {
    id: d.id, name: d.name, description: d.description,
    sets: d.sets.map((s) => {
      const valueFor = () => {
        if (s.mode === "fetchXml") return { fetchXml: s.fetchXml };
        if (s.mode === "filter") return { odataFilter: s.odataFilter };
        return {};
      };
      return ({ id: s.id, table: s.table, ...valueFor(), ...(s.process ? { process: s.process } : {}) });
    }),
    relations: d.relations,
    rules: d.rules.map((r) => ({ ...r, min: n(r.min), max: n(r.max), from: n(r.from), to: n(r.to), values: r.values?.split("\n"), columns: r.columns?.split(",").map((c) => c.trim()).filter(Boolean) })),
    derived: d.derived.map((x) => ({ name: x.name, formula: x.formula, ...(x.check ? { check: x.check, severity: x.severity } : {}), ...(x.expectIn ? { expectIn: x.expectIn } : {}) }))
  };
}
/** A saved check as a draft. */
function fromCheck(c: Saved): Draft {
  const s = (v: unknown) => (v === undefined || v === null ? undefined : String(v));
  return {
    id: c.id, name: c.name, description: c.description ?? "",
    sets: c.sets.map((x) => {
      const modeValue3 = () => {
        if ((x as { fetchXml?: string }).fetchXml) return "fetchXml";
        if ((x as { odataFilter?: string }).odataFilter) return "filter";
        return "all";
      };
      return ({ ...x, mode: modeValue3(), fetchXml: (x as { fetchXml?: string }).fetchXml ?? "", odataFilter: (x as { odataFilter?: string }).odataFilter ?? "" });
    }),
    relations: c.relations,
    rules: (c.rules as unknown as Record<string, unknown>[]).map((r) => ({ ...(r as unknown as RuleDraft), min: s(r.min), max: s(r.max), from: s(r.from), to: s(r.to), values: Array.isArray(r.values) ? r.values.join("\n") : undefined, columns: Array.isArray(r.columns) ? r.columns.join(", ") : undefined })),
    derived: (c.derived as unknown as Record<string, string>[]).map((x) => ({ name: x.name ?? "", formula: x.formula ?? "", check: x.check ?? "", severity: (x.severity as Sev) ?? "error", expectIn: x.expectIn ?? "" }))
  };
}

/** Columns of the checked table and of each parent relation, for the pickers. */
function useColumns(envId: string | undefined, table: string | undefined, parents: RelDraft[]) {
  const main = useData<{ columns: { name: string; type: string; label: string }[]; parents: { lookup: string; table: string }[]; children: { table: string; lookup: string }[] }>(envId && table ? `/api/datacheck/columns?environment=${envId}&table=${encodeURIComponent(table)}` : null);
  const [rel, setRel] = useState<Record<string, { name: string; label: string }[]>>({});
  const key = parents.map((p) => `${p.name}:${p.table}`).join("|");
  useEffect(() => {
    let live = true;
    (async () => {
      const out: Record<string, { name: string; label: string }[]> = {};
      for (const p of parents) {
        try { out[p.name] = (await api<{ columns: { name: string; label: string }[] }>(`/api/datacheck/columns?environment=${envId}&table=${encodeURIComponent(p.table)}`)).columns; } catch { out[p.name] = []; }
      }
      if (live) setRel(out);
    })();
    return () => { live = false; };
  }, [envId, key]);
  const options = useMemo(() => [
    ...(main.data?.columns ?? []).map((c) => ({ value: c.name, label: `${c.label} (${c.name})` })),
    ...Object.entries(rel).flatMap(([r, cols]) => cols.map((c) => ({ value: `${r}.${c.name}`, label: `${r} › ${c.label} (${c.name})` })))
  ], [main.data, rel]);
  return { options, main: options.filter((o) => !o.value.includes(".")), parents: main.data?.parents ?? [], children: main.data?.children ?? [] };
}

/** The Data checks page. */
export function DataCheckPage({ me, client }: Readonly<PageProps>) {
  const { env, picker, loading, error } = useEnvironment(client);
  const saved = useData<{ checks: Saved[]; canManage: boolean }>(client ? "/api/datacheck/checks" : null);
  const procs = useData<{ processes: Proc[]; errors: string[] }>(env ? `/api/datacheck/processes?environment=${env.id}` : null);
  const [d, setD] = useState<Draft>(empty);
  const [dirty, setDirty] = useState(false);
  const [keepBefore, setKeepBefore] = useState(false);
  const [result, setResult] = useState<Result>();
  const [compare, setCompare] = useState<Compare>();
  const act = useAction();
  const dl = useAction();
  const canManage = !!saved.data?.canManage;
  const cols = useColumns(env?.id, d.sets[0]?.table, d.relations.filter((r) => r.kind === "parent"));
  const set = (f: (x: Draft) => Draft) => { setD(f); setDirty(true); };
  const current = saved.data?.checks.find((c) => c.id === d.id);
  if (!client) return <NeedClient me={me} />;

  const body = (extra: Record<string, unknown> = {}) => ({ environment: env?.id, ...(d.id && !dirty ? { id: d.id } : { check: toCheck(d) }), ...extra });
  const ready = !!env && d.sets.length > 0 && d.sets.every((s) => s.table);
  const addProcess = (pid: string) => {
    const p = procs.data?.processes.find((x) => `${x.kind}:${x.id}` === pid);
    if (!p) return;
    const q = p.queries.find((x) => x.fetchXml || x.odataFilter) ?? p.queries[0];
    set((x) => {
      const modeValue2 = () => {
        if (q?.fetchXml) return "fetchXml";
        if (q?.odataFilter) return "filter";
        return "fetchXml";
      };
      return ({ ...x, name: x.name || p.name, sets: [...x.sets, { id: nid("s"), table: q?.table ?? p.table ?? "", mode: modeValue2(), fetchXml: q?.fetchXml ?? (p.table ? `<fetch><entity name="${p.table}"><filter><condition attribute="statecode" operator="eq" value="0"/></filter></entity></fetch>` : ""), odataFilter: q?.odataFilter ?? "", process: { kind: p.kind, id: p.id, name: p.name, ...(q ? { step: q.step } : {}) } }] });
    });
  };
  const procOptions = (procs.data?.processes ?? []).map((p) => ({ value: `${p.kind}:${p.id}`, label: `${KIND_LABEL[p.kind]} · ${p.name}${p.table ? (" · " + p.table) : ""}${p.on ? "" : " (off)"}` }));

  const titleValue = () => {
    if (d.id) return `Check: ${d.name}${dirty ? " (changed)" : ""}`;
    return "New check";
  };
  return <section>
    <Head crumb={CRUMB} title="Data checks" lede="Before a process runs, such as a membership renewal, check the records it will use: fields, related records and what it should produce. See the counts and exceptions here, or download an interactive HTML report or Excel. It only reads." />
    <State loading={loading} error={error} empty={!env && "This client has no Dataverse environments yet."}>
      {picker}
      <Section title="Saved checks" sub="Run one again before each run of its process. Each run keeps its counts, never the records." flush>
        <State loading={saved.loading} error={saved.error}>
          <DataTable rows={saved.data?.checks ?? []} label="Saved checks" rowKey={(c) => c.id} empty="No saved checks yet. Build one below and choose Save check."
            columns={[
              { key: "name", label: "Check", value: (c) => c.name, render: (c) => <Button appearance="transparent" size="small" className="link-button" onClick={() => { setD(fromCheck(c)); setDirty(false); setResult(undefined); setCompare(undefined); }}>{c.name}</Button> },
              { key: "sets", label: "Processes", value: (c) => c.sets.map((s) => s.process?.name ?? s.table).join(", ") },
              { key: "last", label: "Last run", value: (c) => c.last?.at ?? "", render: (c) => {
                if (c.last) return <span>{when(c.last.at)} · {c.last.environment} · {c.last.records.toLocaleString()} records, <b className={c.last.withErrors ? "tone-bad" : "tone-good"}>{c.last.withErrors.toLocaleString()} with errors</b></span>;
                return <span className="tile-sub">Not run</span>;
              } },
              { key: "before", label: "Before kept", value: (c) => c.before?.at ?? "", render: (c) => c.before ? `${when(c.before.at)} (${c.before.records.toLocaleString()})` : "" },
              ...(canManage ? [{ key: "del", label: "", value: () => "", render: (c: Saved) => <Button size="small" icon={<Delete20Regular />} onClick={() => act.run(async () => { await api("/api/datacheck/checks/delete", { method: "POST", body: { id: c.id } }); if (d.id === c.id) { setD(empty()); } saved.again(); }, "Deleted.")}>Delete</Button> }] : [])
            ] as Column<Saved>[]} />
        </State>
      </Section>

      <Section title={titleValue()} sub="1. Choose the process and its records. 2. Add rules. 3. Check now." actions={d.id || d.sets.length ? <Button size="small" onClick={() => { setD(empty()); setDirty(false); setResult(undefined); setCompare(undefined); }}>Start again</Button> : undefined}>
        <div className="row-form wrap">
          <Field label="Name" className="grow"><Input value={d.name} onChange={(_, v) => set((x) => ({ ...x, name: v.value }))} placeholder="Membership renewal" /></Field>
          <Field label="What it's for" className="grow"><Input value={d.description} onChange={(_, v) => set((x) => ({ ...x, description: v.value }))} placeholder="Run before the monthly renewal flow" /></Field>
        </div>

        <h3 className="sub-head">Records to check</h3>
        <State loading={procs.loading} error={procs.error}>
          <Labelled label="Add a process" value="" list placeholder={procOptions.length ? "Type to find a flow, workflow, plug-in or custom API" : "No processes found"} options={procOptions} onChange={addProcess} />
          {!!procs.data?.errors.length && <p className="tile-sub">Not read: {procs.data.errors.join("; ")}</p>}
        </State>
        <Button size="small" icon={<Add20Regular />} onClick={() => set((x) => ({ ...x, sets: [...x.sets, { id: nid("s"), table: "", mode: "fetchXml", fetchXml: "", odataFilter: "" }] }))}>Add records without a process</Button>
        {d.sets.map((s, i) => {
          const p = s.process && procs.data?.processes.find((x) => x.id === s.process!.id);
          const up = (f: (x: SetDraft) => SetDraft) => set((x) => ({ ...x, sets: x.sets.map((y) => (y.id === s.id ? f(y) : y)) }));
          return <div key={s.id} className="dc-card">
            <div className="dc-card-head"><b>{s.process ? `${KIND_LABEL[s.process.kind as Proc["kind"]] ?? s.process.kind}: ${s.process.name}` : `Records ${i + 1}`}</b>{p?.trigger && <span className="tile-sub"> · {p.trigger}</span>}
              <Button size="small" appearance="subtle" icon={<Delete20Regular />} aria-label="Remove" onClick={() => set((x) => ({ ...x, sets: x.sets.filter((y) => y.id !== s.id) }))} /></div>
            {p && p.queries.length > 1 && <Choice label="Query" value={s.process?.step ?? ""} onChange={(v) => { const q = p.queries.find((x) => x.step === v)!; up((y) => {
              const modeValue = () => {
                if (q.fetchXml) return "fetchXml";
                if (q.odataFilter) return "filter";
                return y.mode;
              };
              return ({ ...y, table: q.table, mode: modeValue(), fetchXml: q.fetchXml ?? y.fetchXml, odataFilter: q.odataFilter ?? "", process: { ...y.process!, step: q.step } });
            }); }} options={p.queries.map((q) => ({ value: q.step, label: q.step }))} />}
            {p && !p.queries.some((q) => q.fetchXml || q.odataFilter) && <p className="tile-sub">{p.kind === "flow" ? "This flow has no List rows query the console can read." : `A ${KIND_LABEL[p.kind].toLowerCase()} has no query to read.`} Give the FetchXML for the records it will work on.{p.queries[0]?.columns ? ` It watches ${p.queries[0].columns.join(", ")}.` : ""}</p>}
            {p?.queries.find((q) => q.step === s.process?.step)?.dynamic && <p className="tile-sub tone-warn">The flow fills parts of this query in as it runs (@{"{"}…{"}"}). Replace them with real values before checking.</p>}
            <div className="row-form wrap">
              <Field label="Table (logical name)"><Input value={s.table} onChange={(_, v) => up((y) => ({ ...y, table: v.value.trim().toLowerCase() }))} placeholder="ex_membership" /></Field>
              <Choice label="Which records" value={s.mode} onChange={(v) => up((y) => ({ ...y, mode: v as SetDraft["mode"] }))} options={[{ value: "fetchXml", label: "FetchXML" }, { value: "filter", label: "Filter" }, { value: "all", label: "Every record" }]} />
            </div>
            {s.mode === "fetchXml" && <Field label="FetchXML" hint="Its filters and links choose the records; columns and sorting are ignored. Up to 5,000 records."><Textarea className="table-list" rows={5} value={s.fetchXml} onChange={(_, v) => up((y) => ({ ...y, fetchXml: v.value }))} /></Field>}
            {s.mode === "filter" && <Field label="Filter (OData)" hint="For example statecode eq 0 and ex_enddate le 2027-01-31"><Input value={s.odataFilter} onChange={(_, v) => up((y) => ({ ...y, odataFilter: v.value }))} /></Field>}
          </div>;
        })}

        {d.sets.length > 0 && <>
          <h3 className="sub-head">Related records</h3>
          <p className="tile-sub">Bring in a record each one points at (for rules such as "has an active contact"), or count the records that point at each one (such as "no open renewal already").</p>
          <div className="row-form wrap">
            <Labelled label="Add a record it points at" value="" list placeholder="Lookup" options={cols.parents.map((r) => ({ value: `${r.lookup}|${r.table}`, label: `${r.lookup} → ${r.table}` }))}
              onChange={(v) => { const [lookup, table] = v.split("|") as [string, string]; const name = lookup.replace(/^[a-z]+_/, "").replace(/id$/, "") || table; set((x) => ({ ...x, relations: [...x.relations.filter((r) => r.name !== name), { name, kind: "parent", table, lookup }] })); }} />
            <Labelled label="Add records that point at it" value="" list placeholder="Related table" options={cols.children.map((r) => ({ value: `${r.table}|${r.lookup}`, label: `${r.table} (${r.lookup})` }))}
              onChange={(v) => { const [table, lookup] = v.split("|") as [string, string]; const name = table.replace(/^[a-z]+_/, "") + "s"; set((x) => ({ ...x, relations: [...x.relations.filter((r) => r.name !== name), { name, kind: "children", table, lookup, filter: "statecode eq 0" }] })); }} />
          </div>
          {d.relations.map((r) => <div key={r.name} className="row-form wrap dc-rel">
            <Field label="Name"><Input value={r.name} onChange={(_, v) => set((x) => ({ ...x, relations: x.relations.map((y) => (y === r ? { ...y, name: v.value.toLowerCase().replace(/[^a-z0-9_]/g, "") } : y)) }))} /></Field>
            <span className="tile-sub">{r.kind === "parent" ? `${r.lookup} → ${r.table}` : `${r.table} pointing here through ${r.lookup}`}</span>
            {r.kind === "children" && <Field label="Only where (OData filter)" className="grow"><Input value={r.filter ?? ""} onChange={(_, v) => set((x) => ({ ...x, relations: x.relations.map((y) => (y === r ? { ...y, filter: v.value } : y)) }))} /></Field>}
            <Button size="small" appearance="subtle" icon={<Delete20Regular />} aria-label="Remove" onClick={() => set((x) => ({ ...x, relations: x.relations.filter((y) => y !== r) }))} />
          </div>)}

          <h3 className="sub-head">Rules</h3>
          <Labelled label="Add a rule" value="" list placeholder="What to check" options={RULES} onChange={(k) => set((x) => ({ ...x, rules: [...x.rules, { id: nid("r"), name: RULES.find((r) => r.value === k)!.label, severity: "error", kind: k as Kind, ...(k === "format" ? { format: "email" } : {}), ...(k === "exists" ? { active: true, relation: x.relations.find((r) => r.kind === "parent")?.name ?? "" } : {}), ...(k === "count" ? { relation: x.relations.find((r) => r.kind === "children")?.name ?? "", max: "0" } : {}) }] }))} />
          {d.rules.map((r) => <RuleRow key={r.id} r={r} cols={cols.options} relations={d.relations} onChange={(n) => set((x) => ({ ...x, rules: x.rules.map((y) => (y.id === r.id ? n : y)) }))} onRemove={() => set((x) => ({ ...x, rules: x.rules.filter((y) => y.id !== r.id) }))} />)}

          <h3 className="sub-head">Expected output</h3>
          <p className="tile-sub">Work out what the run should produce for each record, for example <code>addYears(ex_enddate, 1)</code> or <code>round(ex_amount * 1.05, 2)</code>, and check it with a formula using <code>value</code>, such as <code>value &gt; today()</code>. Functions: today, addDays, addMonths, addYears, daysBetween, if, isBlank, round, len, lower, coalesce, min, max.</p>
          <Button size="small" icon={<Add20Regular />} onClick={() => set((x) => ({ ...x, derived: [...x.derived, { name: "", formula: "", check: "", severity: "error", expectIn: "" }] }))}>Add an expected output</Button>
          {d.derived.map((o, i) => {
            const up = (p: Partial<DerivedDraft>) => set((x) => ({ ...x, derived: x.derived.map((y, j) => (j === i ? { ...y, ...p } : y)) }));
            return <div key={i} className="dc-card"><div className="row-form wrap">
              <Field label="Name"><Input value={o.name} onChange={(_, v) => up({ name: v.value })} placeholder="newend" /></Field>
              <Field label="Formula" className="grow"><Input className="mono" value={o.formula} onChange={(_, v) => up({ formula: v.value })} placeholder="addYears(ex_enddate, 1)" /></Field>
              <Field label="Check (optional)" className="grow"><Input className="mono" value={o.check} onChange={(_, v) => up({ check: v.value })} placeholder="value > today()" /></Field>
              {o.check && <Choice label="If not" value={o.severity} onChange={(v) => up({ severity: v as Sev })} options={SEV} />}
              <Labelled label="After the run, it should be in" value={o.expectIn} list placeholder="Column (optional)" options={[{ value: "", label: "Nothing to compare" }, ...cols.main]} onChange={(v) => up({ expectIn: v })} />
              <Button size="small" appearance="subtle" icon={<Delete20Regular />} aria-label="Remove" onClick={() => set((x) => ({ ...x, derived: x.derived.filter((_, j) => j !== i) }))} />
            </div></div>;
          })}
        </>}

        <div className="row-form dc-actions">
          <Button appearance="primary" icon={<Play20Regular />} disabled={!ready || act.busy} onClick={() => act.run(async () => { const r = await api<Result>("/api/datacheck/run", { method: "POST", body: body({ keepBefore: keepBefore && !!d.id && !dirty }) }); setResult(r); setCompare(undefined); if (d.id && !dirty) saved.again(); }, "Checked.")}>{act.busy ? "Checking…" : "Check now"}</Button>
          {canManage && <Button icon={<Save20Regular />} disabled={!d.name.trim() || !d.sets.length || act.busy} onClick={() => act.run(async () => { const r = await api<{ check: Saved }>("/api/datacheck/checks", { method: "POST", body: toCheck(d) }); setD(fromCheck({ ...r.check, last: null, before: null })); setDirty(false); saved.again(); }, "Saved.")}>Save check</Button>}
          <Button icon={<ArrowDownload20Regular />} disabled={!ready || dl.busy} onClick={() => dl.run(() => download("/api/datacheck/run", "data-check.html", body({ format: "html" })), "Downloaded.")}>HTML report</Button>
          <Button icon={<ArrowDownload20Regular />} disabled={!ready || dl.busy} onClick={() => dl.run(() => download("/api/datacheck/run", "data-check.xlsx", body({ format: "xlsx" })), "Downloaded.")}>Excel</Button>
          {d.id && !dirty && <Checkbox label="Keep as before, to compare after the run (record ids and hashes only, for 14 days)" checked={keepBefore} onChange={(_, v) => setKeepBefore(!!v.checked)} />}
          {d.id && !dirty && current?.before && <Button disabled={act.busy} onClick={() => act.run(async () => setCompare(await api<Compare>("/api/datacheck/compare", { method: "POST", body: { id: d.id } })), "Compared.")}>Check after the run</Button>}
        </div>
        {dirty && d.id && <p className="tile-sub">Save the check to keep a "before" or compare after the run.</p>}
        {act.note}{dl.note}
      </Section>

      {result && <Results r={result} />}
      {compare && <CompareView c={compare} id={d.id} />}
    </State>
  </section>;
}

function RuleRow({ r, cols, relations, onChange, onRemove }: Readonly<{ r: RuleDraft; cols: { value: string; label: string }[]; relations: RelDraft[]; onChange: (r: RuleDraft) => void; onRemove: () => void }>) {
  const up = (p: Partial<RuleDraft>) => onChange({ ...r, ...p });
  const col = (k: "column" | "after", label: string) => <Labelled label={label} value={r[k] ?? ""} list placeholder="Column" options={cols} onChange={(v) => up({ [k]: v })} />;
  const num = (k: "min" | "max" | "from" | "to", label: string) => <Field label={label}><Input type="number" value={r[k] ?? ""} onChange={(_, v) => up({ [k]: v.value })} className="dc-num" /></Field>;
  const rels = (kind: RelDraft["kind"]) => relations.filter((x) => x.kind === kind).map((x) => ({ value: x.name, label: x.name }));
  return <div className="dc-card">
    <div className="row-form wrap">
      <Field label={RULES.find((x) => x.value === r.kind)?.label ?? r.kind}><Input value={r.name} onChange={(_, v) => up({ name: v.value })} /></Field>
      <Choice label="If broken" value={r.severity} onChange={(v) => up({ severity: v as Sev })} options={SEV} />
      {["required", "format", "allowed", "range", "days", "order"].includes(r.kind) && col("column", "Column")}
      {r.kind === "format" && <Choice label="Format" value={r.format ?? "email"} onChange={(v) => up({ format: v })} options={[{ value: "email", label: "Email" }, { value: "phone", label: "Phone" }, { value: "postcode", label: "UK postcode" }, { value: "regex", label: "Pattern" }]} />}
      {r.kind === "format" && r.format === "regex" && <Field label="Pattern (regular expression)"><Input className="mono" value={r.pattern ?? ""} onChange={(_, v) => up({ pattern: v.value })} /></Field>}
      {r.kind === "range" && <>{num("min", "Lowest")}{num("max", "Highest")}</>}
      {r.kind === "days" && <>{num("from", "From (days from today)")}{num("to", "To (days from today)")}</>}
      {r.kind === "order" && col("after", "Must be after")}
      {r.kind === "unique" && <Field label="Columns (comma separated)" className="grow"><Input value={r.columns ?? ""} onChange={(_, v) => up({ columns: v.value })} placeholder="emailaddress1" /></Field>}
      {r.kind === "exists" && <><Choice label="Record" value={r.relation ?? ""} onChange={(v) => up({ relation: v })} options={rels("parent")} /><Checkbox label="and active" checked={r.active !== false} onChange={(_, v) => up({ active: !!v.checked })} /></>}
      {r.kind === "count" && <><Choice label="Records" value={r.relation ?? ""} onChange={(v) => up({ relation: v })} options={rels("children")} />{num("min", "Fewest")}{num("max", "Most")}</>}
      {r.kind === "formula" && <Field label="Must be true" className="grow"><Input className="mono" value={r.test ?? ""} onChange={(_, v) => up({ test: v.value })} placeholder="ex_amount > 0 or ex_type = 3" /></Field>}
      <Button size="small" appearance="subtle" icon={<Delete20Regular />} aria-label="Remove rule" onClick={onRemove} />
    </div>
    {r.kind === "allowed" && <Field label="Allowed values, one per line (the value or its label)"><Textarea rows={3} value={r.values ?? ""} onChange={(_, v) => up({ values: v.value })} /></Field>}
    {(r.kind === "exists" || r.kind === "count") && !rels(r.kind === "exists" ? "parent" : "children").length && <p className="tile-sub tone-warn">Add a related record above first.</p>}
  </div>;
}

function Results({ r }: Readonly<{ r: Result }>) {
  const [rule, setRule] = useState("");
  const [sev, setSev] = useState("");
  const rows = r.exceptions.filter((x) => (!rule || x.rule === rule) && (!sev || x.severity === sev));
  const setName = new Map(r.sets.map((s) => [s.id, s.label]));
  const cols: Column<Exc>[] = [
    { key: "sev", label: "Severity", value: (x) => x.severity, render: (x) => <span className={`chip ${x.severity === "error" ? "bad" : "warn"}`}>{x.severity === "error" ? "Error" : "Warning"}</span> },
    { key: "rule", label: "Rule", value: (x) => x.ruleName },
    { key: "name", label: "Record", value: (x) => x.name, render: (x) => <span>{x.name || "—"} <span className="tile-sub mono">{x.id}</span></span> },
    { key: "col", label: "Column", value: (x) => x.column ?? "", mono: true },
    { key: "value", label: "Value", value: (x) => x.value },
    { key: "detail", label: "Detail", value: (x) => x.detail },
    ...(r.sets.length > 1 ? [{ key: "set", label: "Records from", value: (x: Exc) => setName.get(x.set) ?? "" }] : [])
  ];
  const outCols: Column<{ id: string; name: string; values: Record<string, string> }>[] = [{ key: "name", label: "Record", value: (o) => o.name }, ...r.derivedNames.map((n) => ({ key: n, label: n, value: (o: { values: Record<string, string> }) => o.values[n] ?? "" }))];
  const hist = [...r.history].reverse();
  return <>
    <Section title={`Checked ${r.totals.records.toLocaleString()} records in ${r.environment}`} sub={`${when(r.at)} UTC${r.before ? (" · kept as before (" + r.before.records.toLocaleString() + " records)") : ""}${r.sets.some((s) => s.capped) ? " · some data sets stopped at 5,000 records" : ""}`}>
      <div className="tiles cards">
        <div className="tile"><div className="tile-label">Passed</div><div className="tile-value tone-good">{r.totals.passed.toLocaleString()}</div><div className="tile-sub">No exceptions</div></div>
        <div className="tile"><div className="tile-label">Warnings only</div><div className={`tile-value tone-${r.totals.withWarnings ? "warn" : "good"}`}>{r.totals.withWarnings.toLocaleString()}</div><div className="tile-sub">Records to look at</div></div>
        <div className="tile"><div className="tile-label">With errors</div><div className={`tile-value tone-${r.totals.withErrors ? "bad" : "good"}`}>{r.totals.withErrors.toLocaleString()}</div><div className="tile-sub">Fix before the run</div></div>
        <div className="tile"><div className="tile-label">Exceptions</div><div className="tile-value">{r.totals.exceptions.toLocaleString()}</div><div className="tile-sub">Across {r.rules.length} rules</div></div>
      </div>
      {r.rules.some((x) => x.count) && <BarChart label="Exceptions by rule" rows={r.rules.map((x) => ({ name: x.name, v: x.count, tone: x.severity === "error" ? "bad" : "warn" }))} />}
      {hist.length > 1 && <MultiLineChart label="Earlier runs" series={[{ name: "With errors", points: hist.map((h) => ({ at: h.at, v: h.withErrors })) }, { name: "Warnings only", points: hist.map((h) => ({ at: h.at, v: h.withWarnings })) }, { name: "Passed", points: hist.map((h) => ({ at: h.at, v: h.passed })) }]} />}
      {r.sets.length > 1 && <p className="tile-sub">{r.sets.map((s) => `${s.label}: ${s.total.toLocaleString()} records, ${s.withErrors.toLocaleString()} with errors`).join(" · ")}</p>}
    </Section>
    <Section title="Exceptions" sub={r.truncated ? `The first ${r.exceptions.length.toLocaleString()}; the downloads have the same.` : "Each broken rule on each record."} flush>
      <div className="row-form wrap dc-filter">
        <Labelled label="Rule" value={rule} list placeholder="Every rule" options={[{ value: "", label: "Every rule" }, ...r.rules.map((x) => ({ value: x.id, label: `${x.name} (${x.count})` }))]} onChange={setRule} />
        <Choice label="Severity" value={sev} onChange={setSev} options={[{ value: "", label: "Both" }, { value: "error", label: "Errors" }, { value: "warning", label: "Warnings" }]} />
      </div>
      <DataTable rows={rows} columns={cols} label="Exceptions" rowKey={(x) => `${x.set}|${x.id}|${x.rule}`} pageSize={50} empty="No exceptions. Every record passed." />
    </Section>
    {r.derivedNames.length > 0 && r.sets.map((s) => <Section key={s.id} title={`Expected output: ${s.label}`} sub={`The first ${s.outputs.length.toLocaleString()} records and what the run should produce.`} flush>
      <DataTable rows={s.outputs} columns={outCols} label="Expected output" rowKey={(o) => o.id} pageSize={25} />
    </Section>)}
  </>;
}

function CompareView({ c, id }: Readonly<{ c: Compare; id: string }>) {
  const dl = useAction();
  const [only, setOnly] = useState("");
  const rows = c.rows.filter((x) => !only || (only === "missed" ? x.missed.length : x.status === only));
  return <Section title="Before and after" sub={`${c.environment} · before ${when(c.before)} UTC · now ${when(c.at)} UTC`} actions={<>
    <Button size="small" icon={<ArrowDownload20Regular />} disabled={dl.busy} onClick={() => dl.run(() => download("/api/datacheck/compare", "before-after.html", { id, format: "html" }), "Downloaded.")}>HTML</Button>
    <Button size="small" icon={<ArrowDownload20Regular />} disabled={dl.busy} onClick={() => dl.run(() => download("/api/datacheck/compare", "before-after.xlsx", { id, format: "xlsx" }), "Downloaded.")}>Excel</Button></>}>
    {dl.note}
    <div className="tiles cards">
      <div className="tile"><div className="tile-label">Changed</div><div className="tile-value tone-good">{c.changed.toLocaleString()}</div><div className="tile-sub">of {c.records.toLocaleString()} records</div></div>
      <div className="tile"><div className="tile-label">Not changed</div><div className={`tile-value tone-${c.unchanged ? "warn" : "good"}`}>{c.unchanged.toLocaleString()}</div><div className="tile-sub">The run may have missed these</div></div>
      <div className="tile"><div className="tile-label">Gone</div><div className="tile-value">{c.gone.toLocaleString()}</div><div className="tile-sub">Deleted since</div></div>
      <div className="tile"><div className="tile-label">Still picked up</div><div className={`tile-value tone-${c.stillMatched ? "warn" : "good"}`}>{c.stillMatched.toLocaleString()}</div><div className="tile-sub">The query would find them again</div></div>
    </div>
    {c.expected.map((e) => <p key={e.name} className="tile-sub"><b>{e.name}</b> in {e.column}: {e.met.toLocaleString()} as expected, <span className={e.missed ? "tone-bad" : ""}>{e.missed.toLocaleString()} not</span>.</p>)}
    <Choice label="Show" value={only} onChange={setOnly} options={[{ value: "", label: "Every record" }, { value: "missed", label: "Expected output missed" }, { value: "unchanged", label: "Not changed" }, { value: "changed", label: "Changed" }, { value: "gone", label: "Gone" }]} />
    <DataTable rows={rows} label="Before and after" rowKey={(x) => x.id} pageSize={50} columns={[
      { key: "name", label: "Record", value: (x) => x.name, render: (x) => <span>{x.name || "—"} <span className="tile-sub mono">{x.id}</span></span> },
      { key: "status", label: "Status", value: (x) => {
        if (x.status === "changed") return "Changed";
        if (x.status === "unchanged") return "Not changed";
        return "Gone";
      } },
      { key: "missed", label: "Not as expected", value: (x) => x.missed.join("; ") }
    ]} />
  </Section>;
}
