import { Button, Field, Input, Textarea } from "@fluentui/react-components";
import { useEffect, useState } from "react";
import { api, download } from "./api.js";
import { Choice } from "./choice.js";
import { ActionDialog, useReview } from "./dialog.js";
import { DataTable, Section, useChange } from "./kit.js";
import { State, useAction, useData } from "./pages.js";

interface Run {id:string;kind:string;solution:string;name:string;ranAt:string;status:string;by?:string}
interface Issue {severity:string;rule:string;message:string;component?:string;location?:string;howToFix?:string}
/** Read-only Solution Checker runs and issue details. */
export function Checker({id}: Readonly<{id:string}>) {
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

function Issues({path,run}: Readonly<{path:string;run:Run}>) {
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
const status=(value?:boolean)=>{
  if (value===undefined) return "Unknown";
  if (value) return "On";
  return "Off";
};
/** Environment, table and column auditing settings, with guarded changes through the change route. */
export function Auditing({id}: Readonly<{id:string}>) {
  const envQ="environment="+encodeURIComponent(id);
  const path="/api/health/auditing?"+envQ;
  const {data,loading,error,again}=useData<{system:System;tables:Entry[];canChange?:boolean}>(path);
  const [table,pick]=useState("");
  const [sysOpen,setSysOpen]=useState(false);
  const [auditOn,setAuditOn]=useState(false);
  const [userAuditOn,setUserAuditOn]=useState(false);
  const [sysReason,setSysReason]=useState("");
  const sysChange=useChange("/api/health/auditing/system?"+envQ,again);
  const targetChange=useChange("/api/health/auditing/targets?"+envQ,again);
  const review=useReview();
  const s=data?.system;
  const canChange=!!data?.canChange;
  const openSystem=()=>{
    if (!s) return;
    setAuditOn(s.auditEnabled);
    setUserAuditOn(s.userAccessAudit);
    setSysReason("");
    setSysOpen(true);
  };
  const submitSystem=async()=>{
    const ok=await sysChange.send({auditEnabled:auditOn,userAccessAudit:userAuditOn,reason:sysReason.trim()});
    if (ok) setSysOpen(false);
  };
  return <>
    <Section title="Auditing" sub="Table and column settings take effect only when environment auditing is on. Changes go through the change route and are audited."
      actions={<>
        {canChange && s && <Button onClick={openSystem}>Change environment auditing</Button>}
        <Button onClick={()=>{pick("");again();}}>Refresh</Button>
      </>}>
      {sysChange.outcome}
      {targetChange.outcome}
      <State loading={loading} error={error}>
        {s && <p>Environment {status(s.auditEnabled)} · Sign-ins {status(s.userAccessAudit)} · Reads {status(s.readAudit)} · Retention {(() => {
          if (s.retentionDays===undefined) return "unknown";
          if (s.retentionDays<0) return "forever";
          return s.retentionDays+" days";
        })()}</p>}
        <DataTable label="Table auditing" rows={data?.tables??[]} rowKey={r=>r.logicalName} columns={[
          {key:"name",label:"Table",head:true,value:r=>r.displayName,render:r=><Button onClick={()=>pick(r.logicalName)} aria-pressed={table===r.logicalName}>{r.displayName}</Button>},
          {key:"logical",label:"Logical name",mono:true,value:r=>r.logicalName},
          {key:"enabled",label:"Auditing",value:r=>status(r.auditEnabled)},
          {key:"editable",label:"Customisable",value:r=>r.canChange?"Yes":"No"},
          ...(canChange?[{
            key:"change",label:"Change",value:()=>"",render:(r:Entry)=>r.canChange?
              <Button size="small" style={{whiteSpace:"nowrap",minWidth:"max-content"}} disabled={targetChange.busy}
                onClick={()=>review.open({
                  title:`Turn auditing ${r.auditEnabled?"off":"on"} for ${r.displayName}`,
                  detail:`Updates auditing on table ${r.logicalName} and publishes the table metadata. In production, this waits for approval.`,
                  action:r.auditEnabled?"Turn off":"Turn on",
                  field:"Reason",
                  required:true,
                  submit:(reason)=>targetChange.send({items:[{table:r.logicalName,on:!r.auditEnabled}],reason})
                })}>{r.auditEnabled?"Turn off":"Turn on"}</Button>:null
          }]:[])
        ]}/>
      </State>
    </Section>
    {table && <Columns key={table} id={id} table={table} path={path+"&table="+encodeURIComponent(table)} canChange={canChange}/>}
    {review.dialog}
    {sysOpen && <ActionDialog title="Change environment auditing" busy={sysChange.busy} close={()=>setSysOpen(false)}
      actions={<Button appearance="primary" disabled={sysChange.busy||!sysReason.trim()} onClick={()=>void submitSystem()}>Request change</Button>}>
      <p className="muted small">Whole-environment auditing changes always require approval before Dataverse is updated.</p>
      <Field label="Environment auditing">
        <div className="pills" role="group" aria-label="Environment auditing">
          {([true,false] as const).map(v=><Button key={String(v)} size="small" aria-pressed={auditOn===v} appearance={auditOn===v?"primary":"secondary"} onClick={()=>setAuditOn(v)}>{v?"On":"Off"}</Button>)}
        </div>
      </Field>
      <Field label="Sign-in (user access) auditing">
        <div className="pills" role="group" aria-label="Sign-in auditing">
          {([true,false] as const).map(v=><Button key={String(v)} size="small" aria-pressed={userAuditOn===v} appearance={userAuditOn===v?"primary":"secondary"} onClick={()=>setUserAuditOn(v)}>{v?"On":"Off"}</Button>)}
        </div>
      </Field>
      <Field label="Reason" required hint="Required for environment-wide auditing changes.">
        <Input value={sysReason} maxLength={500} disabled={sysChange.busy} onChange={(_,d)=>setSysReason(d.value)}/>
      </Field>
    </ActionDialog>}
  </>;
}
function Columns({id,table,path,canChange}: Readonly<{id:string;table:string;path:string;canChange:boolean}>) {
  const {data,loading,error,again}=useData<Entry[]>(path);
  const colChange=useChange("/api/health/auditing/targets?environment="+encodeURIComponent(id),again);
  const review=useReview();
  return <>
    <Section title={"Columns in "+table} actions={<Button onClick={again}>Refresh</Button>}>
      {colChange.outcome}
      <State loading={loading} error={error}>
        <DataTable label="Column auditing" rows={data??[]} rowKey={r=>r.logicalName} columns={[
          {key:"name",label:"Column",head:true,value:r=>r.displayName},
          {key:"logical",label:"Logical name",mono:true,value:r=>r.logicalName},
          {key:"type",label:"Type",value:r=>r.type},
          {key:"enabled",label:"Auditing",value:r=>status(r.auditEnabled)},
          ...(canChange?[{
            key:"change",label:"Change",value:()=>"",render:(r:Entry)=>r.canChange?
              <Button size="small" style={{whiteSpace:"nowrap",minWidth:"max-content"}} disabled={colChange.busy}
                onClick={()=>review.open({
                  title:`Turn auditing ${r.auditEnabled?"off":"on"} for ${table}.${r.logicalName}`,
                  detail:`Updates auditing on column ${r.logicalName} of ${table} and publishes the table metadata. In production, this waits for approval.`,
                  action:r.auditEnabled?"Turn off":"Turn on",
                  field:"Reason",
                  required:true,
                  submit:(reason)=>colChange.send({items:[{table,column:r.logicalName,on:!r.auditEnabled}],reason})
                })}>{r.auditEnabled?"Turn off":"Turn on"}</Button>:null
          }]:[])
        ]}/>
      </State>
    </Section>
    {review.dialog}
  </>;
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
interface SolutionLayersRow {
  uniqueName: string;
  name: string;
  version?: string;
  publisher?: string;
  microsoft: boolean;
  checked: boolean;
  layers: number;
  open: number;
  error?: string;
}
interface LayerHistoryRow {
  solution: string;
  publisher?: string;
  order: number;
  managed: boolean;
  changed?: string;
}

const ALL = "";

/** What the solution table says about one solution. */
function solutionStatus(r: SolutionLayersRow): { text: string; tone: string } {
  if (r.error) return { text: "Couldn't check", tone: "bad" };
  if (!r.checked) return { text: "Not checked", tone: "" };
  if (r.open) return { text: `${r.open} to review`, tone: "warn" };
  return { text: r.layers ? "Permitted only" : "None", tone: "ok" };
}

/**
 * Unmanaged layers solution by solution: how many each managed solution has, the layers of the one
 * chosen (or all), each component's layer stack, and guarded layer removal through the change route.
 */
export function UnmanagedLayers({ id }: Readonly<{ id: string }>) {
  const envQ = "environment=" + encodeURIComponent(id);
  const [solution, choose] = useState(ALL);
  const path = "/api/health/layers?" + envQ + (solution ? "&solution=" + encodeURIComponent(solution) : "");
  const { data, loading, error, again } = useData<{ layers: UnmanagedLayerRow[]; solutions?: SolutionLayersRow[]; method: string; note?: string; canChange?: boolean }>(path);
  const [selected, pick] = useState<UnmanagedLayerRow>();
  const [known, keep] = useState<SolutionLayersRow[]>([]);
  const dl = useAction();
  const remove = useChange("/api/health/layers/remove?" + envQ, () => { pick(undefined); again(); });
  const review = useReview();
  const layers = data?.layers ?? [];
  const canChange = !!data?.canChange;
  // The full list of solutions comes from the all-solutions read; checking one solution keeps it.
  const solutions = !solution && data?.solutions ? data.solutions : known;
  useEffect(() => { if (!solution && data?.solutions) keep(data.solutions); }, [solution, data]);
  const shown = solutions.filter((s) => s.layers || !s.microsoft || s.error);
  const unlinked = solution ? 0 : layers.filter((l) => !l.solutions?.length).length;
  const choices = [{ value: ALL, label: "All solutions" }, ...solutions.map((s) => ({ value: s.uniqueName, label: s.name, group: s.microsoft ? "Microsoft" : "Other publishers" }))];
  const chosen = solutions.find((s) => s.uniqueName === solution);
  const open = (s: string) => { pick(undefined); choose(s); };
  return <>
    <Section title="Unmanaged layers by solution" sub="Each managed solution and how many of its components have been changed directly on top of it. Microsoft's own solutions are checked one at a time: choose one below."
      actions={<Button onClick={() => { pick(undefined); again(); }}>Refresh</Button>}>
      <State loading={loading && !solutions.length} error={solutions.length ? "" : error}>
        <Choice label="Solution" list value={solution} options={choices} onChange={open} />
        <DataTable label="Unmanaged layers by solution" rows={shown} rowKey={(r) => r.uniqueName} empty="No managed solutions found in this environment." columns={[
          { key: "solution", label: "Solution", head: true, value: (r) => r.name, render: (r) =>
            <Button aria-pressed={solution === r.uniqueName} onClick={() => open(r.uniqueName)}>{r.name}</Button> },
          { key: "publisher", label: "Publisher", value: (r) => r.publisher ?? "" },
          { key: "version", label: "Version", mono: true, value: (r) => r.version ?? "" },
          { key: "layers", label: "Layers", numeric: true, value: (r) => r.layers },
          { key: "open", label: "Not permitted", numeric: true, value: (r) => r.open },
          { key: "status", label: "Status", value: (r) => solutionStatus(r).text, render: (r) => {
            const st = solutionStatus(r);
            return <span className={`chip ${st.tone}`} {...(r.error ? { title: r.error } : {})}>{st.text}</span>;
          } }
        ]} />
        {unlinked > 0 && <p className="muted small">{unlinked} {unlinked === 1 ? "layer isn't" : "layers aren't"} on any of the solutions checked: {unlinked === 1 ? "it's" : "they're"} on a Microsoft solution, or on one that couldn't be read.</p>}
      </State>
    </Section>
    <Section title={chosen ? `Unmanaged layers: ${chosen.name}` : "Unmanaged layers"} sub="Direct customisations sitting on top of managed solutions. Choose a component to inspect the managed solution beneath it."
      actions={<>
        {solution && <Button onClick={() => open(ALL)}>All solutions</Button>}
        <Button disabled={dl.busy} onClick={() => dl.run(() => download(path + "&format=xlsx", "unmanaged-layers.xlsx"), "Downloaded.")}>Export Excel</Button>
      </>}>
      {dl.note}
      {remove.outcome}
      <State loading={loading} error={error}>
        {data?.note && <p className="muted small">{data.note}</p>}
        <DataTable label="Unmanaged layers" rows={layers} rowKey={(r) => r.id} empty={chosen ? `No unmanaged layers on ${chosen.name}.` : "No unmanaged layers found in this environment."} columns={[
          { key: "component", label: "Component", head: true, value: (r) => r.displayName || r.name, render: (r) =>
            <Button aria-pressed={selected?.id === r.id} onClick={() => pick(r)}>{r.displayName || r.name}</Button> },
          { key: "solutions", label: "Managed solution", value: (r) => (r.solutions ?? []).join(", ") || "Microsoft or not found" },
          { key: "type", label: "Type", value: (r) => r.typeLabel },
          { key: "table", label: "Table", mono: true, value: (r) => r.table ?? "" },
          { key: "name", label: "Logical name", mono: true, value: (r) => r.name },
          ...(canChange ? [{
            key: "remove", label: "Action", value: () => "", render: (r: UnmanagedLayerRow) =>
              <Button size="small" style={{ whiteSpace: "nowrap", minWidth: "max-content" }} disabled={remove.busy}
                onClick={() => review.open({
                  title: `Remove unmanaged layer: ${r.displayName || r.name}`,
                  detail: `Removes the active unmanaged layer (${r.typeName}) so the managed solution underneath takes effect again. Requires a reason; in production, waits for approval.`,
                  action: "Remove layer",
                  field: "Reason",
                  required: true,
                  submit: (reason) => remove.send({ items: [{ id: r.id, typeName: r.typeName, name: r.displayName || r.name }], reason })
                })}>Remove layer</Button>
          }] : [])
        ]} />
      </State>
    </Section>
    {selected && <ComponentStack key={selected.id} item={selected} path={`/api/health/layers?${envQ}&component=${encodeURIComponent(selected.id)}&type=${encodeURIComponent(selected.typeName)}`} />}
    {review.dialog}
  </>;
}

function ComponentStack({ item, path }: Readonly<{ item: UnmanagedLayerRow; path: string }>) {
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
interface ChecklistSummary { id: string; name: string; description?: string; version: string; builtIn: boolean; itemCount: number }
interface ChecklistItemRow {
  id: string;
  section: string;
  title: string;
  type: string;
  status: ChecklistStatus;
  detail: string;
  guidance?: string;
  fix?: string;
  answer?: ChecklistAnswer;
}
interface ChecklistData {
  checklist: string;
  checklistName: string;
  version: string;
  ranAt: string;
  canEdit: boolean;
  canChange?: boolean;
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

/** Standard and custom environment build checklists: automatic Dataverse reads, client-scoped manual answers and guarded fixes. */
export function BuildChecklist({ id }: Readonly<{ id: string }>) {
  const [templateId, setTemplateId] = useState("standard-build");
  const templates = useData<{ checklists: ChecklistSummary[]; canManage: boolean }>("/api/health/checklists");
  const query = `environment=${encodeURIComponent(id)}&checklist=${encodeURIComponent(templateId)}`;
  const path = `/api/health/checklist?${query}`;
  const { data, loading, error, again } = useData<ChecklistData>(path);
  const [filter, setFilter] = useState<"all" | "attention" | "manual" | "pass" | "skipped">("all");
  const [editing, setEditing] = useState<ChecklistItemRow | null>(null);
  const [choice, setChoice] = useState<"done" | "na" | "pending">("done");
  const [note, setNote] = useState("");
  const [uploadOpen, setUploadOpen] = useState(false);
  const [fileName, setFileName] = useState("custom-build.json");
  const [content, setContent] = useState("");
  const save = useAction();
  const tplAction = useAction();
  const dl = useAction();
  const fixChange = useChange(`/api/health/checklist/fix?${query}`, again);
  const review = useReview();

  const list = templates.data?.checklists ?? [];
  const activeTemplate = list.find((c) => c.id === templateId);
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

  const submitTemplate = async () => {
    const ok = await tplAction.run(async () => {
      const r = await api<{ checklist: ChecklistSummary }>("/api/health/checklists", { method: "POST", body: { fileName, content } });
      setTemplateId(r.checklist.id);
    }, "Custom checklist template saved.");
    if (ok) {
      setUploadOpen(false);
      setContent("");
      templates.again();
    }
  };

  const deleteTemplate = async () => {
    if (!activeTemplate || activeTemplate.builtIn) return;
    const ok = await tplAction.run(async () => {
      await api(`/api/health/checklists?id=${encodeURIComponent(activeTemplate.id)}`, { method: "DELETE" });
      setTemplateId("standard-build");
    }, "Custom checklist template deleted.");
    if (ok) templates.again();
  };

  const t = data?.totals;
  return <>
    <Section title={data?.checklistName ?? "Standard environment build"} sub={`Automatic checks read Dataverse only; fixes go through the change route and wait for approval. Manual confirmations are saved for this client, environment and checklist version${data?.version ? (" (v" + data.version + ")") : ""}.`}
      actions={<>
        <Button disabled={dl.busy} onClick={() => dl.run(() => download(path + "&format=html", `checklist-${templateId}.html`), "Downloaded.")}>Export HTML</Button>
        <Button disabled={dl.busy} onClick={() => dl.run(() => download(path + "&format=csv", `checklist-${templateId}.csv`), "Downloaded.")}>Export CSV</Button>
        {templates.data?.canManage && <Button onClick={() => { tplAction.clear(); setUploadOpen(true); }}>Add template</Button>}
        {templates.data?.canManage && activeTemplate && !activeTemplate.builtIn && <Button disabled={tplAction.busy} onClick={() => void deleteTemplate()}>Delete template</Button>}
        <Button onClick={again}>Refresh</Button>
      </>}>
      {dl.note}
      {save.note}
      {tplAction.note}
      {fixChange.outcome}
      {list.length > 1 && <div className="pills" role="group" aria-label="Choose checklist template">
        {list.map((c) => <Button key={c.id} size="small" aria-pressed={templateId === c.id} appearance={templateId === c.id ? "primary" : "secondary"} onClick={() => setTemplateId(c.id)}>{c.name} (v{c.version})</Button>)}
      </div>}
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
          ...((data?.canEdit || data?.canChange) ? [{
            key: "action", label: "Action", value: () => "", render: (r: ChecklistItemRow) =>
              {
              if (r.type === "manual" && data?.canEdit) return <Button size="small" style={{ whiteSpace: "nowrap", minWidth: "max-content" }} onClick={() => openEdit(r)}>{r.answer ? "Edit" : "Confirm"}</Button>;
              if (r.status === "fail" && r.fix && data?.canChange) return <Button size="small" style={{ whiteSpace: "nowrap", minWidth: "max-content" }} disabled={fixChange.busy}
                      onClick={() => review.open({
                        title: `Request fix: ${r.title}`,
                        detail: `${r.fix}. Checklist fixes always require approval before Dataverse is updated.`,
                        action: "Request fix",
                        field: "Reason",
                        required: true,
                        submit: (reason) => fixChange.send({ items: [r.id], reason })
                      })}>Fix</Button>;
              return null;
            }
          }] : [])
        ]} />
      </State>
    </Section>
    {review.dialog}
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
    {uploadOpen && <ActionDialog title="Add custom checklist template" busy={tplAction.busy} close={() => setUploadOpen(false)}
      actions={<Button appearance="primary" disabled={tplAction.busy || !content.trim()} onClick={() => void submitTemplate()}>Save template</Button>}>
      <p className="muted small">Upload or paste a JSON or CSV checklist template. Saved in your organisation's store and available to all clients.</p>
      <Field label="File name" hint="End with .json or .csv">
        <Input value={fileName} disabled={tplAction.busy} onChange={(_, d) => setFileName(d.value)} />
      </Field>
      <Field label="Template JSON or CSV" required>
        <Textarea rows={8} value={content} disabled={tplAction.busy} onChange={(_, d) => setContent(d.value)} placeholder='{"name":"Go-live checks","version":"1.0","sections":[{"title":"Checks","items":[{"id":"dns","title":"DNS updated","check":{"type":"manual"}}]}]}' />
      </Field>
      {tplAction.note}
    </ActionDialog>}
  </>;
}

interface AdvisorSnap {
  environment: string;
  governance?: { managed: boolean; protectionLevel: string; weeklyDigest?: boolean; solutionCheckerMode?: string; sharingLimits?: string };
  recommendations: { id: string; title: string; category: string; severity: "high" | "medium" | "low"; status: string; detail: string }[];
  sources: { bap: boolean; dataverse: boolean };
  notes: string[];
}

/** Read-only Power Platform Advisor recommendations and Managed Environments governance settings. */
export function Advisor({ id }: Readonly<{ id: string }>) {
  const { data, loading, error, again } = useData<AdvisorSnap>(`/api/health/advisor?environment=${encodeURIComponent(id)}`);
  return <Section title="Advisor and Managed Environments" sub="Read-only view of Managed Environments governance settings and Power Platform Advisor recommendations."
    actions={<Button disabled={loading} onClick={again}>Refresh</Button>}>
    <State loading={loading && !data} error={error}>
      {data && <>
        {data.governance && <div className="tiles">
          <div className="tile">
            <div className="tile-name">Managed Environment</div>
            <div className="tile-value">{data.governance.managed ? "Enabled" : "Not enabled"}</div>
            <div className="tile-sub">Protection level: {data.governance.protectionLevel}</div>
          </div>
          {data.governance.solutionCheckerMode && <div className="tile">
            <div className="tile-name">Solution Checker</div>
            <div className="tile-value">{data.governance.solutionCheckerMode}</div>
            <div className="tile-sub">Managed governance mode</div>
          </div>}
          {data.governance.sharingLimits && <div className="tile">
            <div className="tile-name">Sharing limits</div>
            <div className="tile-value">{data.governance.sharingLimits}</div>
            <div className="tile-sub">App sharing governance</div>
          </div>}
        </div>}
        {data.notes.map((n, i) => <p key={i} className="muted small">{n}</p>)}
        <DataTable label="Advisor recommendations" rows={data.recommendations} rowKey={(r) => r.id}
          empty="No active Power Platform Advisor recommendations returned for this environment."
          columns={[
            { key: "title", label: "Recommendation", head: true, value: (r) => r.title },
            { key: "category", label: "Category", value: (r) => r.category },
            { key: "severity", label: "Severity", value: (r) => r.severity, render: (r) =>
              <span className={`chip ${(() => {
                if (r.severity === "high") return "bad";
                if (r.severity === "medium") return "warn";
                return "ok";
              })()}`}>{r.severity}</span> },
            { key: "status", label: "Status", value: (r) => r.status },
            { key: "detail", label: "Detail", value: (r) => r.detail }
          ]} />
      </>}
    </State>
  </Section>;
}

/** How healthy a Synapse Link profile or table is. */
type SyncHealth = "healthy" | "warning" | "failed" | "inactive";

interface SynapseSnap {
  environment: string;
  checkedAt: string;
  profiles: { id: string; name: string; uniqueName: string; type: string; state: string; destinationSync: string; active: boolean; health: SyncHealth; updatedAt: string | null }[];
  tables: { id: string; table: string; profile: string; source: "synapse" | "external"; syncState: string; metadataState: string; lastSyncedAt: string | null; crmRecords: number | null; lakeRecords: number | null; health: SyncHealth; issue: string }[];
  summary: { profiles: number; activeProfiles: number; failedProfiles: number; suspendedProfiles: number; tables: number; failedTables: number; staleTables: number; pausedTables: number; lastSyncAt: string | null };
  sources: { profiles: boolean; entityStates: boolean; externalTables: boolean };
  notes: string[];
}

const synapseChip = (h: SyncHealth) =>
  {
  if (h === "failed") return "bad";
  if (h === "warning") return "warn";
  if (h === "healthy") return "ok";
  return "";
};

/** Read-only Azure Synapse Link and Fabric data export status, failures and last synchronisation. */
export function SynapseLink({ id }: Readonly<{ id: string }>) {
  const { data, loading, error, again } = useData<SynapseSnap>(`/api/health/synapse?environment=${encodeURIComponent(id)}`);
  return <Section title="Synapse Link and data export" sub="Read-only status of Azure Synapse Link and Fabric export profiles, table synchronisation, failures and last sync time. Failures and stale tables also raise alerts in the Alerts centre."
    actions={<Button disabled={loading} onClick={again}>Refresh</Button>}>
    <State loading={loading && !data} error={error}>
      {data && <>
        <div className="tiles">
          <div className="tile">
            <div className="tile-name">Profiles</div>
            <div className="tile-value">{data.summary.activeProfiles} / {data.summary.profiles}</div>
            <div className="tile-sub">Active of total</div>
          </div>
          <div className="tile">
            <div className="tile-name">Tables</div>
            <div className="tile-value">{data.summary.tables}</div>
            <div className="tile-sub">Tracked export tables</div>
          </div>
          <div className="tile">
            <div className="tile-name">Failures</div>
            <div className="tile-value">{data.summary.failedProfiles + data.summary.failedTables}</div>
            <div className="tile-sub">{data.summary.failedProfiles} profiles · {data.summary.failedTables} tables</div>
          </div>
          <div className="tile">
            <div className="tile-name">Stale or paused</div>
            <div className="tile-value">{data.summary.staleTables + data.summary.pausedTables + data.summary.suspendedProfiles}</div>
            <div className="tile-sub">{data.summary.staleTables} stale (&gt;24h) · {data.summary.pausedTables} paused</div>
          </div>
          <div className="tile">
            <div className="tile-name">Last synchronisation</div>
            <div className="tile-value">{data.summary.lastSyncAt ? data.summary.lastSyncAt.slice(0, 16).replace("T", " ") : "—"}</div>
            <div className="tile-sub">UTC across tracked tables</div>
          </div>
        </div>
        {data.notes.map((n, i) => <p key={i} className="muted small">{n}</p>)}
        <DataTable label="Synapse Link profiles" rows={data.profiles} rowKey={(r) => r.id}
          empty="No Azure Synapse Link profiles found in this environment."
          columns={[
            { key: "name", label: "Profile", head: true, value: (r) => r.name },
            { key: "uniqueName", label: "Unique name", mono: true, value: (r) => r.uniqueName },
            { key: "type", label: "Type", value: (r) => r.type },
            { key: "state", label: "State", value: (r) => r.state, render: (r) => <span className={`chip ${synapseChip(r.health)}`}>{r.state}</span> },
            { key: "destinationSync", label: "Destination sync", value: (r) => r.destinationSync },
            { key: "updatedAt", label: "Updated", value: (r) => r.updatedAt ? r.updatedAt.slice(0, 19).replace("T", " ") : "—" }
          ]} />
        <DataTable label="Synapse Link table synchronisation" rows={data.tables} rowKey={(r) => r.id}
          empty="No Synapse Link table sync states found in this environment."
          columns={[
            { key: "table", label: "Table", head: true, mono: true, value: (r) => r.table },
            { key: "profile", label: "Profile / Workspace", value: (r) => r.profile },
            { key: "syncState", label: "Sync state", value: (r) => r.syncState, render: (r) => <span className={`chip ${synapseChip(r.health)}`}>{r.syncState}</span> },
            { key: "metadataState", label: "Metadata / Table", value: (r) => r.metadataState },
            { key: "crmRecords", label: "Source records", numeric: true, value: (r) => r.crmRecords ?? undefined, render: (r) => r.crmRecords === null ? "—" : r.crmRecords.toLocaleString("en-GB") },
            { key: "lakeRecords", label: "Lake records", numeric: true, value: (r) => r.lakeRecords ?? undefined, render: (r) => r.lakeRecords === null ? "—" : r.lakeRecords.toLocaleString("en-GB") },
            { key: "lastSyncedAt", label: "Last synchronised", value: (r) => r.lastSyncedAt ? r.lastSyncedAt.slice(0, 19).replace("T", " ") : "—" },
            { key: "issue", label: "Issue", value: (r) => r.issue || "—" }
          ]} />
      </>}
    </State>
  </Section>;
}



