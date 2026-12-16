import { Button, Field, Textarea } from "@fluentui/react-components";
import { useState } from "react";
import { api, download } from "./api.js";
import { ActionDialog } from "./dialog.js";
import { DataTable, Section } from "./kit.js";
import { State, useAction, useData } from "./pages.js";

interface Run {id:string;kind:string;solution:string;name:string;ranAt:string;status:string;by?:string}
interface Issue {severity:string;rule:string;message:string;component?:string;location?:string;howToFix?:string}
/** Read-only Solution Checker runs and issue details. */
export function Checker({id}:{id:string}) {
  const path="/api/health/checker?environment="+encodeURIComponent(id);
  const {data,loading,error,again}=useData<{runs:Run[];latest:Run[]}>(path);
  const [all,toggle]=useState(false);
  const [run,select]=useState<Run>();
  return <>
    <Section title="Solution Checker" sub="Read existing Microsoft results for each solution or rule set. No analysis job is started."
      actions={<Button onClick={()=>{select(undefined);again();}}>Refresh</Button>}>
      <State loading={loading} error={error}>
        <div className="pills">{["Latest per solution","All runs"].map((label,i)=>
          <Button key={label} aria-pressed={all===!!i} appearance={all===!!i?"primary":"secondary"} onClick={()=>{toggle(!!i);select(undefined);}}>{label}</Button>)}</div>
        <DataTable label="Analysis jobs" rows={(all?data?.runs:data?.latest)??[]} rowKey={r=>r.id} empty="No analysis jobs found." columns={[
          {key:"solution",label:"Solution or rule set",head:true,value:r=>r.solution||r.name||r.id,render:r=><Button aria-pressed={run?.id===r.id} onClick={()=>select(r)}>{r.solution||r.name||r.id}</Button>},
          {key:"kind",label:"Source",value:r=>r.kind==="checker"?"Solution Checker":"Health Hub"},
          {key:"date",label:"Run date",value:r=>r.ranAt},
          {key:"status",label:"Status",value:r=>r.status},
          {key:"by",label:"Started by",value:r=>r.by}
        ]}/>
      </State>
    </Section>
    {run && <Issues key={run.id} path={path+"&run="+encodeURIComponent(run.id)} run={run}/>}
  </>;
}

function Issues({path,run}:{path:string;run:Run}) {
  const {data,loading,error}=useData<{issues:Issue[];counts:Record<string,number>}>(path);
  return <Section title={run.solution||run.name||run.id} sub={run.ranAt}>
    <State loading={loading} error={error}>
      <p>{Object.entries(data?.counts??{}).map(([k,n])=>k+" "+n).join(" · ")}</p>
      <DataTable label="Checker issues" rows={(data?.issues??[]).map((r,i)=>({...r,i}))} rowKey={r=>String(r.i)} empty="No issues recorded for this run." columns={[
        {key:"severity",label:"Severity",value:r=>r.severity},
        {key:"rule",label:"Rule",head:true,value:r=>r.rule,render:r=>r.howToFix && /^https:\/\/(learn|docs)\.microsoft\.com\//i.test(r.howToFix)?
          <a href={r.howToFix} target="_blank" rel="noreferrer">{r.rule||"Guidance"}</a>:r.rule},
        {key:"message",label:"Finding",value:r=>r.message},
        {key:"component",label:"Component",value:r=>r.component},
        {key:"location",label:"Location",value:r=>r.location}
      ]}/>
    </State>
  </Section>;
}

interface Entry {logicalName:string;displayName:string;auditEnabled:boolean;canChange:boolean;type?:string}
interface System {auditEnabled:boolean;userAccessAudit:boolean;readAudit?:boolean;retentionDays?:number}
const status=(value?:boolean)=>value===undefined?"Unknown":value?"On":"Off";
/** Read-only environment, table and column auditing settings. */
export function Auditing({id}:{id:string}) {
  const path="/api/health/auditing?environment="+encodeURIComponent(id);
  const {data,loading,error,again}=useData<{system:System;tables:Entry[]}>(path);
  const [table,pick]=useState("");
  const s=data?.system;
  return <>
    <Section title="Auditing" sub="Table and column settings take effect only when environment auditing is on."
      actions={<Button onClick={()=>{pick("");again();}}>Refresh</Button>}>
      <State loading={loading} error={error}>
        {s && <p>Environment {status(s.auditEnabled)} · Sign-ins {status(s.userAccessAudit)} · Reads {status(s.readAudit)} · Retention {s.retentionDays===undefined?"unknown":s.retentionDays<0?"forever":s.retentionDays+" days"}</p>}
        <DataTable label="Table auditing" rows={data?.tables??[]} rowKey={r=>r.logicalName} columns={[
          {key:"name",label:"Table",head:true,value:r=>r.displayName,render:r=><Button onClick={()=>pick(r.logicalName)} aria-pressed={table===r.logicalName}>{r.displayName}</Button>},
          {key:"logical",label:"Logical name",mono:true,value:r=>r.logicalName},
          {key:"enabled",label:"Auditing",value:r=>status(r.auditEnabled)},
          {key:"editable",label:"Customisable",value:r=>r.canChange?"Yes":"No"}
        ]}/>
      </State>
    </Section>
    {table && <Columns key={table} table={table} path={path+"&table="+encodeURIComponent(table)}/>}
  </>;
}
function Columns({table,path}:{table:string;path:string}) {
  const {data,loading,error}=useData<Entry[]>(path);
  return <Section title={"Columns in "+table}>
    <State loading={loading} error={error}>
      <DataTable label="Column auditing" rows={data??[]} rowKey={r=>r.logicalName} columns={[
        {key:"name",label:"Column",head:true,value:r=>r.displayName},
        {key:"logical",label:"Logical name",mono:true,value:r=>r.logicalName},
        {key:"type",label:"Type",value:r=>r.type},
        {key:"enabled",label:"Auditing",value:r=>status(r.auditEnabled)}
      ]}/>
    </State>
  </Section>;
}

interface UnmanagedLayerRow {
  id: string;
  type: number;
  typeName: string;
  typeLabel: string;
  name: string;
  displayName?: string;
  table?: string;
  solutions?: string[];
}
interface LayerHistoryRow {
  solution: string;
  publisher?: string;
  order: number;
  managed: boolean;
  changed?: string;
}

/** Read-only unmanaged layers and per-component solution layer stack. */
export function UnmanagedLayers({ id }: { id: string }) {
  const path = "/api/health/layers?environment=" + encodeURIComponent(id);
  const { data, loading, error, again } = useData<{ layers: UnmanagedLayerRow[]; method: string; note?: string }>(path);
  const [selected, pick] = useState<UnmanagedLayerRow>();
  const dl = useAction();
  const layers = data?.layers ?? [];
  return <>
    <Section title="Unmanaged layers" sub="Direct customisations sitting on top of managed solutions. Choose a component to inspect the managed solution beneath it. Read only."
      actions={<>
        <Button disabled={dl.busy} onClick={() => dl.run(() => download(path + "&format=xlsx", "unmanaged-layers.xlsx"), "Downloaded.")}>Export Excel</Button>
        <Button onClick={() => { pick(undefined); again(); }}>Refresh</Button>
      </>}>
      {dl.note}
      <State loading={loading} error={error}>
        {data?.note && <p className="muted small">{data.note}</p>}
        <DataTable label="Unmanaged layers" rows={layers} rowKey={(r) => r.id} empty="No unmanaged layers found in this environment." columns={[
          { key: "component", label: "Component", head: true, value: (r) => r.displayName || r.name, render: (r) =>
            <Button aria-pressed={selected?.id === r.id} onClick={() => pick(r)}>{r.displayName || r.name}</Button> },
          { key: "type", label: "Type", value: (r) => r.typeLabel },
          { key: "table", label: "Table", mono: true, value: (r) => r.table ?? "" },
          { key: "solutions", label: "Managed solution", value: (r) => (r.solutions ?? []).join(", ") },
          { key: "name", label: "Logical name", mono: true, value: (r) => r.name }
        ]} />
      </State>
    </Section>
    {selected && <ComponentStack key={selected.id} item={selected} path={`${path}&component=${encodeURIComponent(selected.id)}&type=${encodeURIComponent(selected.typeName)}`} />}
  </>;
}

function ComponentStack({ item, path }: { item: UnmanagedLayerRow; path: string }) {
  const { data, loading, error } = useData<{ layers: LayerHistoryRow[] }>(path);
  const rows = data?.layers ?? [];
  return <Section title={`Layer stack: ${item.displayName || item.name}`} sub="Top layer first. The active unmanaged layer sits above the managed solution shown below it.">
    <State loading={loading} error={error}>
      <DataTable label="Component layers" rows={rows.map((r, i) => ({ ...r, key: `${r.order}-${r.solution}-${i}` }))} rowKey={(r) => r.key} empty="No layer history returned for this component." columns={[
        { key: "order", label: "Order", numeric: true, value: (r) => r.order },
        { key: "solution", label: "Solution", head: true, value: (r) => r.solution },
        { key: "publisher", label: "Publisher", value: (r) => r.publisher ?? "" },
        { key: "kind", label: "Layer", value: (r) => r.managed ? "Managed" : "Unmanaged", render: (r) =>
          <span className={`chip ${r.managed ? "ok" : "warn"}`}>{r.managed ? "Managed" : "Unmanaged"}</span> },
        { key: "changed", label: "Changed", value: (r) => r.changed ?? "", render: (r) => r.changed ? new Date(r.changed).toLocaleString("en-GB") : "—" }
      ]} />
    </State>
  </Section>;
}

type ChecklistStatus = "pass" | "fail" | "manual" | "done" | "na" | "skipped";
interface ChecklistAnswer { status: "done" | "na" | "pending"; note?: string; by?: string; at: string }
interface ChecklistItemRow {
  id: string;
  section: string;
  title: string;
  type: string;
  status: ChecklistStatus;
  detail: string;
  guidance?: string;
  answer?: ChecklistAnswer;
}
interface ChecklistData {
  checklist: string;
  checklistName: string;
  version: string;
  ranAt: string;
  canEdit: boolean;
  items: ChecklistItemRow[];
  totals: Record<ChecklistStatus, number>;
}
const CHECKLIST_STATUS: Record<ChecklistStatus, { label: string; dot: string }> = {
  pass: { label: "Passed", dot: "good" },
  done: { label: "Done", dot: "good" },
  fail: { label: "Failed", dot: "red" },
  manual: { label: "To confirm", dot: "amber" },
  skipped: { label: "Skipped", dot: "grey" },
  na: { label: "Not applicable", dot: "grey" }
};
const MANUAL_CHOICES = [
  ["done", "Done"],
  ["na", "Not applicable"],
  ["pending", "To confirm"]
] as const;

/** Standard environment build checklist: automatic Dataverse reads and client-scoped manual answers. */
export function BuildChecklist({ id }: { id: string }) {
  const path = "/api/health/checklist?environment=" + encodeURIComponent(id);
  const { data, loading, error, again } = useData<ChecklistData>(path);
  const [filter, setFilter] = useState<"all" | "attention" | "manual" | "pass" | "skipped">("all");
  const [editing, setEditing] = useState<ChecklistItemRow | null>(null);
  const [choice, setChoice] = useState<"done" | "na" | "pending">("done");
  const [note, setNote] = useState("");
  const save = useAction();

  const items = data?.items ?? [];
  const filtered = items.filter((i) => {
    if (filter === "attention") return i.status === "fail" || i.status === "manual";
    if (filter === "manual") return i.type === "manual";
    if (filter === "pass") return i.status === "pass" || i.status === "done";
    if (filter === "skipped") return i.status === "skipped" || i.status === "na";
    return true;
  });

  const openEdit = (row: ChecklistItemRow) => {
    save.clear();
    setChoice(row.answer?.status ?? "done");
    setNote(row.answer?.note ?? "");
    setEditing(row);
  };

  const submitAnswer = async () => {
    if (!editing) return;
    const ok = await save.run(async () => {
      await api(path, { method: "PUT", body: { item: editing.id, status: choice, note } });
    }, "Checklist answer saved.");
    if (ok) {
      setEditing(null);
      again();
    }
  };

  const t = data?.totals;
  return <>
    <Section title={data?.checklistName ?? "Standard environment build"} sub={`Automatic checks read Dataverse only; nothing in Dataverse is changed. Manual confirmations are saved for this client, environment and checklist version${data?.version ? ` (v${data.version})` : ""}.`}
      actions={<Button onClick={again}>Refresh</Button>}>
      {save.note}
      <State loading={loading} error={error}>
        {t && <div className="tiles cards">
          <div className="tile"><div className="tile-label">Passed</div><div className="tile-value tone-good">{t.pass + t.done}</div><div className="tile-sub">{t.pass} automatic · {t.done} by hand</div></div>
          <div className="tile"><div className="tile-label">Failed</div><div className={`tile-value ${t.fail ? "tone-bad" : ""}`}>{t.fail}</div><div className="tile-sub">Automatic checks</div></div>
          <div className="tile"><div className="tile-label">To confirm</div><div className={`tile-value ${t.manual ? "tone-warn" : ""}`}>{t.manual}</div><div className="tile-sub">Manual checks outstanding</div></div>
          <div className="tile"><div className="tile-label">Skipped or N/A</div><div className="tile-value">{t.skipped + t.na}</div><div className="tile-sub">{t.skipped} skipped · {t.na} N/A</div></div>
        </div>}
        <div className="pills" role="group" aria-label="Filter checklist items">
          {([
            ["all", `All (${items.length})`],
            ["attention", `Needs attention (${(t?.fail ?? 0) + (t?.manual ?? 0)})`],
            ["manual", `Manual (${items.filter((i) => i.type === "manual").length})`],
            ["pass", `Passed & done (${(t?.pass ?? 0) + (t?.done ?? 0)})`],
            ["skipped", `Skipped & N/A (${(t?.skipped ?? 0) + (t?.na ?? 0)})`]
          ] as const).map(([key, label]) =>
            <Button key={key} size="small" aria-pressed={filter === key} appearance={filter === key ? "primary" : "secondary"} onClick={() => setFilter(key)}>{label}</Button>)}
        </div>
        <DataTable label="Build checklist" rows={filtered} rowKey={(r) => r.id} empty="No checklist items match this filter." columns={[
          { key: "section", label: "Section", value: (r) => r.section },
          { key: "title", label: "Item", head: true, value: (r) => r.title, render: (r) =>
            <div><strong>{r.title}</strong>{r.guidance && <div className="tile-sub">{r.guidance}</div>}</div> },
          { key: "status", label: "Status", value: (r) => CHECKLIST_STATUS[r.status].label, render: (r) =>
            <span className="health-rating"><span className={`dot ${CHECKLIST_STATUS[r.status].dot}`} aria-hidden="true" />{CHECKLIST_STATUS[r.status].label}</span> },
          { key: "detail", label: "Found or note", value: (r) => r.detail, render: (r) =>
            <div>{r.detail}{r.answer?.by && <div className="tile-sub">{r.answer.by} · {new Date(r.answer.at).toLocaleDateString("en-GB")}</div>}</div> },
          ...(data?.canEdit ? [{
            key: "action", label: "Confirm", value: () => "", render: (r: ChecklistItemRow) =>
              r.type === "manual" ? <Button size="small" style={{ whiteSpace: "nowrap", minWidth: "max-content" }} onClick={() => openEdit(r)}>{r.answer ? "Edit" : "Confirm"}</Button> : null
          }] : [])
        ]} />
      </State>
    </Section>
    {editing && <ActionDialog title={editing.title} busy={save.busy} close={() => setEditing(null)}
      actions={<Button appearance="primary" disabled={save.busy} onClick={() => void submitAnswer()}>Save answer</Button>}>
      {editing.guidance && <p className="muted small">{editing.guidance}</p>}
      <div className="pills" role="group" aria-label="Checklist item status">
        {MANUAL_CHOICES.map(([val, label]) =>
          <Button key={val} size="small" aria-pressed={choice === val} appearance={choice === val ? "primary" : "secondary"} onClick={() => setChoice(val)}>{label}</Button>)}
      </div>
      <Field label="Note (optional)" hint="Saved in the console for this client, environment and checklist version. Never sent to Dataverse.">
        <Textarea value={note} onChange={(_, d) => setNote(d.value)} placeholder="How this was verified, or why it is not applicable" />
      </Field>
      {save.note}
    </ActionDialog>}
  </>;
}

