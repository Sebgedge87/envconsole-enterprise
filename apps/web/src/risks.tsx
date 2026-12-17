/**
 * Risk and technical debt register: a 5 × 5 impact and likelihood matrix, the items, and their status,
 * owner and resolution. Refreshed from the health check; people own the status and scoring.
 */
import { Button, Field, Input, Textarea } from "@fluentui/react-components";
import { Add20Regular, ArrowDownload20Regular, ArrowSync20Regular, Edit20Regular } from "@fluentui/react-icons";
import { useState, type FormEvent } from "react";
import { api, download } from "./api.js";
import { Choice } from "./choice.js";
import { ActionDialog } from "./dialog.js";
import { DataTable, Section } from "./kit.js";
import { Head, NeedClient, State, useAction, useData, type PageProps } from "./pages.js";

interface Item { id: string; area: string; title: string; relates: string; current: string; concerns: string; approach: string; golive: string; rag: string; impact: number; likelihood: number; dateRaised: string; raisedBy: string; status: string; resolution: string; scenario?: string; source: "health" | "manual"; owner?: string; gone?: boolean; updatedAt: string; updatedBy: string }
interface Data { items: Item[]; refreshed: { refreshedAt: string; environments: string[] } | null; statuses: string[]; areas: string[] }

const TONE: Record<string, string> = { Red: "bad", Amber: "warn", Green: "good" };
const LEVELS = ["1", "2", "3", "4", "5"].map((v) => ({ value: v, label: v }));
const cellTone = (i: number, l: number) => {
  if (i * l >= 15) return "bad";
  if (i * l >= 6) return "warn";
  return "good";
};

/** The Risk register page. */
export function RisksPage(p: PageProps) {
  return p.me.client ? <Risks {...p} /> : <NeedClient me={p.me} />;
}

function Risks({ me }: Readonly<PageProps>) {
  const d = useData<Data>("/api/risks/list");
  const a = useAction();
  const [show, setShow] = useState("open");
  const [cell, setCell] = useState<[number, number] | null>(null);
  const [edit, setEdit] = useState<Partial<Item> | null>(null);
  const items = d.data?.items ?? [];
  const isOpen = (i: Item) => !["Closed", "Mitigated"].includes(i.status);
  const open = items.filter(isOpen);
  const rows = items.filter((i) => {
    if (show === "open") return isOpen(i);
    if (show === "closed") return !isOpen(i);
    return true;
  }).filter((i) => !cell || (i.impact === cell[0] && i.likelihood === cell[1]));
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!edit) return;
    const body = { ...edit, impact: Number(edit.impact ?? 3), likelihood: Number(edit.likelihood ?? 3) };
    if (await a.run(() => api("/api/risks/item", { method: edit.id ? "PATCH" : "POST", body }), "Saved.")) { setEdit(null); d.again(); }
  };
  return <section>
    <Head crumb="Health & monitoring" title="Risk register" lede="Technical risks and tech debt from the health check, with items you add yourself. Refresh reads every Dataverse environment and adds or updates items; status, owner, scoring and resolution stay yours. Reads only; every change is kept in the audit log." />
    <div className="row-form">
      <Button appearance="primary" icon={<ArrowSync20Regular />} disabled={a.busy} onClick={() => a.run(async () => { const r = await api<{ added: number; updated: number; gone: number }>("/api/risks/refresh", { method: "POST" }); d.again(); return r; }, "Refreshed from the health check.")}>{a.busy ? "Reading…" : "Refresh from health check"}</Button>
      <Button icon={<Add20Regular />} onClick={() => { a.clear(); setEdit({ impact: 3, likelihood: 3, area: "Platform" }); }}>Add item</Button>
      <Button icon={<ArrowDownload20Regular />} disabled={a.busy} onClick={() => a.run(() => download("/api/risks/workbook", "risk-register.xlsx"), "Downloaded.")}>Register (Excel)</Button>
      <Button appearance="subtle" icon={<ArrowDownload20Regular />} disabled={a.busy} onClick={() => a.run(() => download("/api/risks/workbook?fair=1", "risk-register-fair.xlsx"), "Downloaded.")}>With loss ranges (FAIR)</Button>
    </div>
    {a.note}
    <State loading={d.loading} error={d.error}>
      {!items.length ? <Section title="Nothing in the register yet" sub="Refresh from the health check, or add an item."><p className="empty">No items.</p></Section> : <>
        <div className="split risk-top">
          <Section title="Impact × likelihood" sub={cell ? <>Showing impact {cell[0]}, likelihood {cell[1]}. <a href="#/risks" onClick={(e) => { e.preventDefault(); setCell(null); }}>Show all</a></> : "Open items. Choose a square to list its items."}>
            <div className="risk-matrix" role="grid" aria-label="Open items by impact and likelihood">
              {[5, 4, 3, 2, 1].map((imp) => <div key={imp} className="risk-row" role="row">
                <span className="risk-axis">{imp}</span>
                {[1, 2, 3, 4, 5].map((lik) => { const n = open.filter((i) => i.impact === imp && i.likelihood === lik).length; const on = cell?.[0] === imp && cell?.[1] === lik;
                  return <button key={lik} role="gridcell" className={`risk-cell tone-${cellTone(imp, lik)}${n ? " has" : ""}${on ? " on" : ""}`} aria-label={`Impact ${imp}, likelihood ${lik}: ${n} item${n === 1 ? "" : "s"}`} onClick={() => setCell(on ? null : [imp, lik])}>{n || ""}</button>; })}
              </div>)}
              <div className="risk-row"><span className="risk-axis" />{[1, 2, 3, 4, 5].map((l) => <span key={l} className="risk-axis">{l}</span>)}</div>
              <div className="tile-sub risk-legend">Impact up, likelihood across. 15 or more is red, 6 or more amber.</div>
            </div>
          </Section>
          <div className="tiles cards risk-tiles">
            {["Red", "Amber", "Green"].map((r) => <div key={r} className="tile"><div className="tile-label">{r}, open</div><div className={`tile-value tone-${TONE[r]}`}>{open.filter((i) => i.rag === r).length}</div><div className="tile-sub">{open.filter((i) => i.rag === r && i.golive === "Yes").length} block go-live</div></div>)}
            <div className="tile"><div className="tile-label">Closed or mitigated</div><div className="tile-value">{items.length - open.length}</div><div className="tile-sub">{items.filter((i) => i.gone && isOpen(i)).length} open but no longer found</div></div>
          </div>
        </div>
        <Section title="Items" sub={d.data?.refreshed ? `Last refreshed ${new Date(d.data.refreshed.refreshedAt).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })} from ${d.data.refreshed.environments.join(", ")}.` : "Not refreshed from the health check yet."} flush>
          <div className="pad"><Choice value={show} onChange={setShow} options={[{ value: "open", label: `Open (${open.length})` }, { value: "closed", label: `Closed (${items.length - open.length})` }, { value: "all", label: `All (${items.length})` }]} /></div>
          <DataTable viewOwner={me} label="Risk register" rows={rows} rowKey={(i) => i.id} initialSort={{ key: "score", desc: true }} empty="No items here." columns={[
            { key: "id", label: "Id", mono: true, value: (i) => i.id, width: "110px" },
            { key: "rag", label: "Rating", value: (i) => i.rag, render: (i) => <span className={`chip ${TONE[i.rag]}`}>{i.rag}</span>, width: "90px" },
            { key: "score", label: "Score", numeric: true, value: (i) => i.impact * i.likelihood, render: (i) => `${i.impact} × ${i.likelihood}`, width: "80px" },
            { key: "title", label: "Item", head: true, value: (i) => i.title, render: (i) => <>{i.title}{i.gone && isOpen(i) && <span className="chip good">No longer found</span>}<div className="tile-sub">{i.relates}</div></> },
            { key: "area", label: "Area", value: (i) => i.area },
            { key: "status", label: "Status", value: (i) => i.status },
            { key: "owner", label: "Owner", value: (i) => i.owner ?? "" },
            { key: "edit", label: "", width: "60px", value: () => "", render: (i) => <Button size="small" icon={<Edit20Regular />} aria-label={`Edit ${i.id}`} onClick={() => { a.clear(); setEdit({ ...i }); }} /> }
          ]} />
        </Section>
      </>}
    </State>
    {edit && <ActionDialog title={edit.id ? `${edit.id}: ${edit.title}` : "Add item"} busy={a.busy} close={() => setEdit(null)}>
      {a.note}
      <form className="stack-form" onSubmit={save}>
        {!edit.id && <Field label="Title" required><Input value={edit.title ?? ""} onChange={(_, v) => setEdit({ ...edit, title: v.value })} placeholder="Integration user has System Administrator" /></Field>}
        {!edit.id && <Field label="Area"><Choice value={edit.area ?? "Platform"} onChange={(v) => setEdit({ ...edit, area: v })} options={(d.data?.areas ?? []).map((x) => ({ value: x, label: x }))} /></Field>}
        {edit.id && edit.current && <Field label="What was found"><div className="note">{edit.current}</div></Field>}
        <div className="row-form">
          <Field label="Impact"><Choice value={String(edit.impact ?? 3)} onChange={(v) => setEdit({ ...edit, impact: Number(v) })} options={LEVELS} /></Field>
          <Field label="Likelihood"><Choice value={String(edit.likelihood ?? 3)} onChange={(v) => setEdit({ ...edit, likelihood: Number(v) })} options={LEVELS} /></Field>
        </div>
        {edit.id && <Field label="Status"><Choice value={edit.status ?? "Open"} onChange={(v) => setEdit({ ...edit, status: v })} options={(d.data?.statuses ?? []).map((x) => ({ value: x, label: x }))} /></Field>}
        <Field label="Owner"><Input value={edit.owner ?? ""} onChange={(_, v) => setEdit({ ...edit, owner: v.value })} placeholder="Sam Example" /></Field>
        {edit.id && <Field label="Blocks go-live"><Choice value={edit.golive ?? "No"} onChange={(v) => setEdit({ ...edit, golive: v })} options={[{ value: "No", label: "No" }, { value: "Yes", label: "Yes" }]} /></Field>}
        {!edit.id && <Field label="What's the situation"><Textarea value={edit.current ?? ""} onChange={(_, v) => setEdit({ ...edit, current: v.value })} /></Field>}
        <Field label="Approach"><Textarea value={edit.approach ?? ""} onChange={(_, v) => setEdit({ ...edit, approach: v.value })} /></Field>
        <Field label="Concerns"><Textarea value={edit.concerns ?? ""} onChange={(_, v) => setEdit({ ...edit, concerns: v.value })} /></Field>
        {edit.id && <Field label="Resolution"><Textarea value={edit.resolution ?? ""} onChange={(_, v) => setEdit({ ...edit, resolution: v.value })} /></Field>}
        <Button appearance="primary" type="submit" disabled={a.busy || (!edit.id && !edit.title?.trim())}>Save</Button>
      </form>
    </ActionDialog>}
  </section>;
}
