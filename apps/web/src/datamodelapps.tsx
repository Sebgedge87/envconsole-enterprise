/**
 * Data model › From apps: choose model-driven apps (optionally a solution and extra tables) and see
 * the tables they use, with record counts, the apps and solutions each is in, how they connect, and
 * downloads for the Data Model Explorer (model JSON), Excel and Mermaid. Reads only.
 */
import { Button, Checkbox, Input } from "@fluentui/react-components";
import { ArrowDownload20Regular, Search20Regular } from "@fluentui/react-icons";
import { useState } from "react";
import { api, download, type Me } from "./api.js";
import { Choice } from "./choice.js";
import { DataTable, Section, type Column } from "./kit.js";
import { State, useAction, useData } from "./pages.js";
import { ModelDiagram, type ModelTable, type Rel } from "./datamodel.js";

interface AppRow { id: string; uniqueName: string; name: string; managed: boolean; tables: number }
interface AppList { apps: AppRow[]; solutions: { uniqueName: string; name: string; version: string; managed: boolean }[] }
interface AppTable { logicalName: string; displayName: string; custom: boolean; managed: boolean; records: number | null; apps: string[]; solutions: string[]; columns: { logicalName: string }[]; isActivity: boolean; modifiedOn?: string }
interface AppModel { capturedAt: string; apps: { uniqueName: string; name: string; chosen: boolean; users?: number; views?: number; tables: string[] }[]; tables: AppTable[]; relationships: Rel[]; usePeriod?: string; errors: Record<string, string> }

const num = (n: number | null | undefined) => (n === null || n === undefined ? "–" : n.toLocaleString("en-GB"));

/** The From apps mode of the Data model page, for one environment. */
export function FromApps({ me, env }: Readonly<{ me: Me; env: { id: string; name: string } }>) {
  const list = useData<AppList>(`/api/datamodel/apps?environment=${encodeURIComponent(env.id)}`);
  const [picked, setPicked] = useState<string[]>([]);
  const [solution, setSolution] = useState("");
  const [extra, setExtra] = useState("");
  const [model, setModel] = useState<AppModel>();
  const [focus, setFocus] = useState("");
  const building = useAction();
  const dl = useAction();
  const tables = [...new Set(extra.split(/[\s,;]+/).map((x) => x.trim().toLowerCase()).filter(Boolean))];
  const body = { environment: env.id, apps: picked, solution, tables };
  const ready = picked.length > 0 || !!solution || tables.length > 0;
  const toggle = (u: string, on: boolean) => setPicked((p) => (on ? [...p, u] : p.filter((x) => x !== u)));
  const build = () => building.run(async () => {
    setFocus("");
    setModel(await api<AppModel>("/api/datamodel/apps/model", { method: "POST", body }));
  }, "Model read.");
  const appColumns: Column<AppRow>[] = [
    { key: "pick", label: "Model", value: (a) => (picked.includes(a.uniqueName) ? 1 : 0),
      render: (a) => <Checkbox aria-label={`Model ${a.name}`} checked={picked.includes(a.uniqueName)} onChange={(_, d) => toggle(a.uniqueName, !!d.checked)} /> },
    { key: "name", label: "App", value: (a) => a.name, render: (a) => <>{a.name}<div className="tile-sub mono">{a.uniqueName}</div></> },
    { key: "tables", label: "Tables", value: (a) => a.tables, numeric: true },
    { key: "managed", label: "Type", value: (a) => (a.managed ? "Managed" : "Unmanaged"), render: (a) => <span className={`chip${a.managed ? "" : " info"}`}>{a.managed ? "Managed" : "Unmanaged"}</span> }
  ];
  const label = new Map((model?.tables ?? []).map((t) => [t.logicalName, t.displayName]));
  const tableColumns: Column<AppTable>[] = [
    { key: "table", label: "Table", value: (t) => t.displayName, render: (t) => <>{t.displayName}<div className="tile-sub mono">{t.logicalName}</div></> },
    { key: "type", label: "Type", value: (t) => (t.custom ? "Custom" : "Standard"), render: (t) => <><span className={`chip${t.custom ? " info" : ""}`}>{t.custom ? "Custom" : "Standard"}</span>{t.isActivity && <span className="chip">Activity</span>}</> },
    { key: "records", label: "Records", value: (t) => t.records ?? -1, numeric: true, render: (t) => num(t.records) },
    { key: "apps", label: "Apps", value: (t) => t.apps.join(", ") },
    { key: "solutions", label: "Solutions", value: (t) => t.solutions.join(", "), render: (t) => <span className="tile-sub">{t.solutions.join(", ") || "–"}</span> },
    { key: "columns", label: "Columns", value: (t) => t.columns.length, numeric: true }
  ];
  const relColumns: Column<Rel>[] = [
    { key: "type", label: "Cardinality", value: (r) => r.type, render: (r) => <span className={`chip${r.type === "N:N" ? " info" : ""}`}>{r.type === "N:N" ? "Many-to-many" : "One-to-many"}</span> },
    { key: "from", label: "One (parent)", value: (r) => label.get(r.from) ?? r.from, render: (r) => <>{label.get(r.from) ?? r.from}<div className="tile-sub mono">{r.from}</div></> },
    { key: "to", label: "Many (child)", value: (r) => label.get(r.to) ?? r.to, render: (r) => <>{label.get(r.to) ?? r.to}<div className="tile-sub mono">{r.to}</div></> },
    { key: "via", label: "Lookup column", value: (r) => r.via, render: (r) => <span className="mono">{r.via}</span> },
    { key: "schema", label: "Relationship", value: (r) => r.schemaName, render: (r) => <span className="mono">{r.schemaName}</span> }
  ];
  const nodes: ModelTable[] = (model?.tables ?? []).map((t) => ({ requested: t.logicalName, found: true, logicalName: t.logicalName, displayName: t.displayName, custom: t.custom }));
  const between = (model?.relationships ?? []).filter((r) => r.withinList);
  const used = model?.apps.filter((a) => a.chosen) ?? [];
  const errors = Object.entries(model?.errors ?? {});
  return (
    <>
      <Section title="Apps to model" flush
        sub="Choose the model-driven apps whose tables you want, and optionally a solution's tables or extra tables. Each table's columns, relationships, record count and solutions are read; nothing is changed."
        actions={<Button appearance="primary" icon={<Search20Regular />} disabled={!ready || building.busy} onClick={build}>{building.busy ? "Reading…" : "Build model"}</Button>}>
        <State loading={list.loading} error={list.error} empty={list.data && !list.data.apps.length && "There are no model-driven apps in this environment."}>
          {list.data && (
            <>
              <DataTable rows={list.data.apps} columns={appColumns} viewOwner={me} label="Model-driven apps" rowKey={(a) => a.uniqueName} initialSort={{ key: "name" }} />
              <div className="row-form flush-pad">
                <Choice label="Add a solution's tables" value={solution} list placeholder="No solution"
                  options={[{ value: "", label: "No solution" }, ...list.data.solutions.map((s) => ({ value: s.uniqueName, label: `${s.name} (${s.version})` }))]} onChange={setSolution} />
                <Input className="grow" value={extra} onChange={(_, d) => setExtra(d.value)} aria-label="Extra tables" placeholder="Extra tables by logical name, e.g. ex_project, contact" />
              </div>
            </>
          )}
          {building.note && <div className="flush-pad">{building.note}</div>}
        </State>
      </Section>
      {model && (
        <>
          <div className="tiles cards" aria-label="Model summary">
            <div className="tile"><div className="tile-label">Apps</div><div className="tile-value">{used.length}</div><div className="tile-sub">{used.map((a) => a.name).join(", ") || "a solution or your tables"}</div></div>
            <div className="tile"><div className="tile-label">Tables</div><div className="tile-value">{model.tables.length}</div><div className="tile-sub">{model.tables.filter((t) => t.custom).length} custom</div></div>
            <div className="tile"><div className="tile-label">Records</div><div className="tile-value">{num(model.tables.reduce((n, t) => n + (t.records ?? 0), 0))}</div><div className="tile-sub">in these tables</div></div>
            <div className="tile"><div className="tile-label">Relationships</div><div className="tile-value">{between.length}</div><div className="tile-sub">between these tables</div></div>
          </div>
          {errors.length > 0 && <div className="banner warn" role="status">Some parts couldn't be read: {errors.map(([k, v]) => `${k}: ${v}`).join("; ")}</div>}
          <Section title="Tables" flush sub={`Read from ${env.name} ${new Date(model.capturedAt).toLocaleString("en-GB")}.${model.usePeriod ? ` App use is from ${model.usePeriod} (Application Insights).` : ""}`}
            actions={<>
              <Button size="small" appearance="primary" icon={<ArrowDownload20Regular />} disabled={dl.busy} title="Model JSON to import into the Data Model Explorer"
                onClick={() => dl.run(() => download("/api/datamodel/apps/explorer", "data-model.json", body), "Downloaded.")}>Download for Data Model Explorer</Button>
              <Button size="small" disabled={dl.busy} onClick={() => dl.run(() => download("/api/datamodel/apps/xlsx", "data-model.xlsx", body), "Downloaded.")}>Download Excel</Button>
              <Button size="small" disabled={dl.busy} title="A Mermaid ER diagram for draw.io, wikis or mermaid.live" onClick={() => dl.run(() => download("/api/datamodel/apps/mermaid", "data-model.mmd", body), "Downloaded.")}>Download diagram</Button>
            </>}>
            {dl.note}
            <DataTable rows={model.tables} columns={tableColumns} viewOwner={me} label="Modelled tables" rowKey={(t) => t.logicalName} initialSort={{ key: "records", desc: true }} />
          </Section>
          {nodes.length > 1 && (
            <Section title="How the tables connect" sub={nodes.length > 60 ? "The diagram is drawn for up to 60 tables. Download it for the Data Model Explorer or a diagram tool to see the whole model." : "Parents on the left, the tables that look them up to the right. Click a table to pick out its relationships."}>
              {nodes.length <= 60 && <ModelDiagram tables={nodes} rels={between.filter((r) => r.from !== r.to)} focus={focus} onFocus={setFocus} />}
              {focus && <p className="tile-sub">Showing {label.get(focus)}'s relationships. <Button size="small" appearance="subtle" onClick={() => setFocus("")}>Show all</Button></p>}
            </Section>
          )}
          <Section title={`Relationships (${between.length})`} flush sub="Between the modelled tables. Lookups to other tables are in the downloads.">
            <DataTable rows={between.filter((r) => !focus || r.from === focus || r.to === focus)} columns={relColumns} viewOwner={me} label="Model relationships" rowKey={(r) => r.schemaName} empty="No relationships between these tables." />
          </Section>
        </>
      )}
    </>
  );
}
