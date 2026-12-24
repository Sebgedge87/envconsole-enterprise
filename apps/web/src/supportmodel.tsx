/**
 * Support view › Data model: the data model of the environment's apps kept with each discovery
 * snapshot. Tables by app with record counts and solutions, what changed against the snapshot before
 * or any other, downloads of any snapshot's model for the Data Model Explorer, Excel or Mermaid, and
 * for client admins the apps to model. Reads only towards the client.
 */
import { Button, Checkbox } from "@fluentui/react-components";
import { ArrowDownload20Regular, Edit20Regular } from "@fluentui/react-icons";
import { useState } from "react";
import { api, download, type Me } from "./api.js";
import { Choice } from "./choice.js";
import { DataTable, Section, type Column } from "./kit.js";
import { State, useAction, useData } from "./pages.js";

interface Change { change: "Added" | "Removed" | "Changed"; type: string; name: string; detail: string }
interface Table { logicalName: string; displayName: string; custom: boolean; records: number | null; apps: string[]; solutions: string[]; columns: number }
interface View {
  capturedAt: string; usePeriod?: string; errors: Record<string, string>; relationships: number;
  apps: { uniqueName: string; name: string; tables: number; users?: number; views?: number }[];
  allApps: { uniqueName: string; name: string; managed: boolean }[];
  tables: Table[]; solutions: { uniqueName: string; name: string; version: string }[];
}
interface ModelState { snapshots: { id: string; capturedAt: string }[]; scope: string[] | null; canEdit: boolean; id?: string; model: View | null; changes: Change[]; against: { id: string; capturedAt: string } | null }

const when = (iso?: string) => (iso ? new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "");
const num = (n: number | null | undefined) => (n === null || n === undefined ? "–" : n.toLocaleString("en-GB"));
const CHIP: Record<string, string> = { Added: " ok", Removed: " bad", Changed: " warn" };

const TABLE_COLUMNS: Column<Table>[] = [
  { key: "table", label: "Table", value: (t) => t.displayName, render: (t) => <>{t.displayName}<div className="tile-sub mono">{t.logicalName}</div></> },
  { key: "type", label: "Type", value: (t) => (t.custom ? "Custom" : "Standard"), render: (t) => <span className={`chip${t.custom ? " info" : ""}`}>{t.custom ? "Custom" : "Standard"}</span> },
  { key: "records", label: "Records", value: (t) => t.records ?? -1, numeric: true, render: (t) => num(t.records) },
  { key: "apps", label: "Apps", value: (t) => t.apps.join(", ") },
  { key: "solutions", label: "Solutions", value: (t) => t.solutions.join(", "), render: (t) => <span className="tile-sub">{t.solutions.join(", ") || "–"}</span> }
];
const CHANGE_COLUMNS: Column<Change>[] = [
  { key: "change", label: "Change", value: (c) => c.change, render: (c) => <span className={`chip${CHIP[c.change] ?? ""}`}>{c.change}</span> },
  { key: "type", label: "Type", value: (c) => c.type },
  { key: "name", label: "Name", value: (c) => c.name, render: (c) => <span className="mono">{c.name}</span> },
  { key: "detail", label: "Detail", value: (c) => c.detail }
];

/** Ticks the apps Support view models with each snapshot, or every app. */
function ScopeEditor({ apps, scope, save, cancel, busy }: Readonly<{ apps: View["allApps"]; scope: string[] | null; save: (apps: string[] | null) => void; cancel: () => void; busy: boolean }>) {
  const [every, setEvery] = useState(scope === null);
  const [picked, setPicked] = useState(new Set(scope ?? []));
  const flip = (u: string, on: boolean) => { const n = new Set(picked); if (on) n.add(u); else n.delete(u); setPicked(n); };
  return (
    <div className="approved-editor">
      <Checkbox label="Every app in the environment" checked={every} onChange={(_, d) => setEvery(!!d.checked)} />
      {!every && <div className="tick-grid">{apps.map((a) => <Checkbox key={a.uniqueName} label={`${a.name} (${a.uniqueName})`} checked={picked.has(a.uniqueName)} onChange={(_, d) => flip(a.uniqueName, !!d.checked)} />)}</div>}
      <p className="tile-sub">The next snapshot uses this. Changes in the model between snapshots with different apps include tables joining or leaving the model.</p>
      <div className="row-form">
        <Button appearance="primary" disabled={busy || (!every && !picked.size)} onClick={() => save(every ? null : [...picked])}>{busy ? "Saving…" : "Save"}</Button>
        <Button onClick={cancel}>Cancel</Button>
      </div>
    </div>
  );
}

/** The Data model section of Support view for one environment. */
export function SupportModel({ me, envId }: Readonly<{ me: Me; envId: string }>) {
  const [id, setId] = useState("");
  const [against, setAgainst] = useState("");
  const [tab, setTab] = useState<"tables" | "changes">("tables");
  const [editing, setEditing] = useState(false);
  const q = `/api/supportview/model?env=${encodeURIComponent(envId)}${id ? `&id=${encodeURIComponent(id)}` : ""}${against ? `&against=${encodeURIComponent(against)}` : ""}`;
  const data = useData<ModelState>(q);
  const dl = useAction();
  const saving = useAction();
  const d = data.data;
  const m = d?.model;
  const shownId = d?.id ?? "";
  const get = (format: string, ext: string) => dl.run(() => download(`/api/supportview/model/download?env=${encodeURIComponent(envId)}&id=${encodeURIComponent(shownId)}&format=${format}`, `data-model.${ext}`), "Downloaded.");
  const save = (apps: string[] | null) => saving.run(async () => { await api(`/api/supportview/model-scope?env=${encodeURIComponent(envId)}`, { method: "PUT", body: { apps } }); setEditing(false); data.again(); }, "Apps to model saved.");
  const versions = (d?.snapshots ?? []).map((s) => ({ value: s.id, label: when(s.capturedAt) }));
  const errors = Object.entries(m?.errors ?? {});
  const scopeText = d?.scope ? d.scope.join(", ") : "every app";
  return (
    <Section title="Data model" flush
      sub={m
        ? `The apps' tables as read with the snapshot of ${when(m.capturedAt)}. Modelling ${scopeText}. Each snapshot keeps its own version; download any for the Data Model Explorer.${m.usePeriod ? ` App use is from ${m.usePeriod}.` : ""}`
        : "The data model of the environment's apps is kept with each discovery snapshot from now on."}
      actions={d?.canEdit && m && !editing ? <Button size="small" icon={<Edit20Regular />} onClick={() => setEditing(true)}>Choose apps</Button> : undefined}>
      <State loading={data.loading && !d} error={data.error} empty={d && !m && !editing && "No data model kept yet. Choose Discover now to take one."}>
        {saving.note && <div className="flush-pad">{saving.note}</div>}
        {editing && m && <div className="flush-pad"><ScopeEditor apps={m.allApps} scope={d!.scope} save={save} cancel={() => setEditing(false)} busy={saving.busy} /></div>}
        {m && !editing && (
          <>
            <div className="flush-pad">
              <div className="tiles cards" aria-label="Data model">
                <div className="tile"><div className="tile-label">Apps</div><div className="tile-value">{m.apps.length}</div><div className="tile-sub">{m.apps.map((a) => a.name).slice(0, 3).join(", ")}{m.apps.length > 3 ? "…" : ""}</div></div>
                <div className="tile"><div className="tile-label">Tables</div><div className="tile-value">{m.tables.length}</div><div className="tile-sub">{m.tables.filter((t) => t.custom).length} custom · {m.relationships} relationships</div></div>
                <div className="tile"><div className="tile-label">Records</div><div className="tile-value">{num(m.tables.reduce((n, t) => n + (t.records ?? 0), 0))}</div><div className="tile-sub">in these tables</div></div>
                <div className="tile"><div className="tile-label">Changes</div><div className="tile-value">{d!.changes.length}</div><div className="tile-sub">{d!.against ? `since ${when(d!.against.capturedAt)}` : "the first model kept"}</div></div>
              </div>
              <div className="row-form">
                <span className="tile-sub">Snapshot</span>
                <Choice label="Snapshot" list value={shownId} options={versions} onChange={(v) => { setId(v); setAgainst(""); }} />
                <span className="tile-sub">compared with</span>
                <Choice label="Compare with" list value={d!.against?.id ?? ""} options={[{ value: "", label: "The snapshot before" }, ...versions.filter((v) => v.value !== shownId)]} onChange={setAgainst} />
              </div>
              <div className="row-form">
                <Button size="small" appearance="primary" icon={<ArrowDownload20Regular />} disabled={dl.busy} title="Model JSON to import into the Data Model Explorer" onClick={() => get("explorer", "json")}>Download for Data Model Explorer</Button>
                <Button size="small" disabled={dl.busy} onClick={() => get("xlsx", "xlsx")}>Excel</Button>
                <Button size="small" disabled={dl.busy} onClick={() => get("mermaid", "mmd")}>Diagram</Button>
                <div className="pills" role="tablist" aria-label="Data model view">
                  {([["tables", `Tables by app (${m.tables.length})`], ["changes", `Changes (${d!.changes.length})`]] as const).map(([v, t]) =>
                    <Button key={v} size="small" role="tab" aria-selected={tab === v} appearance={tab === v ? "primary" : "secondary"} onClick={() => setTab(v)}>{t}</Button>)}
                </div>
              </div>
              {dl.note}
              {errors.length > 0 && <p className="tile-sub matrix-note" role="status">Some parts couldn't be read: {errors.map(([k, v]) => `${k}: ${v}`).join("; ")}</p>}
            </div>
            {tab === "tables" && <DataTable rows={m.tables} columns={TABLE_COLUMNS} viewOwner={me} label="Data model tables by app" rowKey={(t) => t.logicalName} initialSort={{ key: "records", desc: true }} />}
            {tab === "changes" && <DataTable rows={d!.changes} columns={CHANGE_COLUMNS} viewOwner={me} label="Data model changes" rowKey={(c) => `${c.change}:${c.type}:${c.name}:${c.detail}`}
              empty={d!.against ? "No changes in the data model." : "This is the first model kept. Changes show from the next snapshot."} />}
          </>
        )}
      </State>
    </Section>
  );
}
