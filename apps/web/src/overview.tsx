import { Button } from "@fluentui/react-components";
import { useState } from "react";
import { remember, remembered, type Me } from "./api.js";
import { Choice } from "./choice.js";
import { ActionDialog } from "./dialog.js";
import { DataTable, LineChart, Section } from "./kit.js";
import { Head, State, useData } from "./pages.js";

interface Environment {
  id: string;
  name: string;
  kind: string;
  production: boolean;
  health?: { at: string; red: number; amber: number; missed: number };
  newFailures?: number;
  failures?: number | null;
}
interface ClientSummary {
  id: string;
  name: string;
  isTest: boolean;
  routes: string[];
  requests?: { at: string; v: number }[];
  waiting?: number;
  flowReadAt?: string;
  environments: Environment[];
}

const platform: Record<string, string> = {
  dataverse: "Dataverse", "business-central": "Business Central", sharepoint: "SharePoint", azure: "Azure"
};
const stamp = (at: string) => new Date(at).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });
const total = (values: (number | null | undefined)[]) =>
  values.some((v) => v != null) ? values.reduce<number>((n, v) => n + (v ?? 0), 0) : undefined;
const reds = (c: ClientSummary) => total(c.environments.map((e) => e.health?.red));
const findings = (c: ClientSummary) => total(c.environments.map((e) => e.health && e.health.red + e.health.amber));
const failures = (c: ClientSummary) => total(c.environments.map((e) => e.newFailures));
const priority = (c: ClientSummary) => (c.waiting ?? 0) + (findings(c) ?? 0) + (failures(c) ?? 0);
const healthLabel = (e: Environment) => !e.health ? "Not run" :
  `${e.health.red} red · ${e.health.amber} amber${e.health.missed ? " · incomplete reads" : ""}`;

interface Tile {
  label: string;
  count: number | string;
  sub: string;
  route: string;
  wide?: boolean;
}

function OverviewTiles({ selected, rows, me, filter }: {
  selected?: ClientSummary; rows: ClientSummary[]; me: Me; filter: (route: string) => void;
}) {
  const key = JSON.stringify(["ece.tiles", me.orgId, me.principal.id, selected ? "client" : "all"]);
  const [layout, setLayout] = useState<{ route: string; wide: boolean }[]>(() => {
    try {
      const saved = JSON.parse(remembered(key) ?? "[]");
      return Array.isArray(saved) ? saved.filter((t) => typeof t?.route === "string") : [];
    } catch { return []; }
  });
  const [draft, setDraft] = useState<Tile[]>();
  const clients = selected ? [selected] : rows;
  const sources = clients.filter((c) => c.routes.includes("#/components")).flatMap((c) => c.environments.filter((e) => e.kind === "dataverse"));
  const read = sources.filter((e) => e.newFailures != null).length;
  const tiles: Tile[] = [
    { label: "Approvals waiting", count: total(clients.map((c) => c.waiting)) ?? "—",
      sub: selected ? "Open approvals" : "Clients awaiting decisions", route: "#/admin/approvals" },
    { label: "New flow failures", count: total(sources.map((e) => e.newFailures)) ?? "Not read",
      sub: `Today (UTC) · ${read} of ${sources.length} environments read`, route: "#/components" },
    { label: "Red findings", count: total(clients.map(reds)) || "Not checked yet", sub: "Dataverse · partial checks only", route: "#/health" },
    ...(selected ? [{ label: "Environments", count: selected.environments.length,
      sub: `${selected.environments.filter((e) => e.production).length} production`, route: "#/admin/clients" }]
      : [{ label: "My clients", count: rows.length, sub: "Show every client", route: "all" }])
  ];
  const rank = (t: Tile) => {
    const index = layout.findIndex((x) => x.route === t.route);
    return index === -1 ? layout.length : index;
  };
  const visible = tiles.filter((t) => t.route === "all" || clients.some((c) => c.routes.includes(t.route)))
    .map((t) => ({ ...t, wide: layout.find((x) => x.route === t.route)?.wide })).sort((a, b) => rank(a) - rank(b));
  const move = (i: number, delta: number) => {
    const next = [...draft!];
    next.splice(i + delta, 0, ...next.splice(i, 1));
    setDraft(next);
  };
  return <>
    <div className="tiles cards overview-tiles">
      {visible.map((t) => {
        const content = <>
          <span className="tile-label">{t.label} →</span>
          <span className={`tile-value${typeof t.count === "string" ? " unavailable" : ""}`}>{t.count}</span>
          <span className="tile-sub">{t.sub}</span>
        </>;
        const style = t.wide ? "tile wide" : "tile";
        return selected ? <a key={t.route} href={t.route} className={style}>{content}</a>
          : <button key={t.route} type="button" onClick={() => filter(t.route)} className={style}>{content}</button>;
      })}
    </div>
    <div className="overview-tools">
      <span className="tile-sub">Alerts · No alert source connected</span>
      {!!visible.length && <Button appearance="subtle" onClick={() => setDraft(visible)}>Arrange tiles</Button>}
    </div>
    {draft && <ActionDialog title="Arrange tiles" close={() => setDraft(undefined)}
      actions={<Button appearance="primary" onClick={() => {
        const saved = draft.map(({ route, wide }) => ({ route, wide: !!wide }));
        setLayout(saved);
        remember(key, JSON.stringify(saved));
        setDraft(undefined);
      }}>Save layout</Button>}>
      <p>Move tiles up or down and choose their width. Wide tiles use two columns when there is room.</p>
      {draft.map((t, i) => <div className="tile-order" key={t.route}>
        <span>{t.label}</span>
        <Button aria-label={`Move ${t.label} up`} disabled={!i} onClick={() => move(i, -1)}>↑</Button>
        <Button aria-label={`Move ${t.label} down`} disabled={i === draft.length - 1} onClick={() => move(i, 1)}>↓</Button>
        <Button aria-label={`Wide ${t.label}`} aria-pressed={!!t.wide} appearance={t.wide ? "primary" : "secondary"}
          onClick={() => setDraft(draft.map((x) => x === t ? { ...x, wide: !x.wide } : x))}>Wide</Button>
      </div>)}
    </ActionDialog>}
  </>;
}

const number = (n: number) => n.toLocaleString("en-GB");
function Activity({ clients }: { clients: ClientSummary[] }) {
  const points = new Map<string, number>();
  for (const c of clients) for (const p of c.requests ?? []) points.set(p.at, (points.get(p.at) ?? 0) + p.v);
  const readings = [...points].map(([at, v]) => ({ at, v }));
  if (!readings.some((p) => p.v)) return null;
  return <Section title="Approval requests" sub="Requests raised each day over the last seven days (UTC), including those already decided.">
    <LineChart integer points={readings} format={number} label="Approval requests by day" />
    <details>
      <summary>Every saved reading</summary>
      <DataTable rows={readings} label="Approval requests by date" rowKey={(r) => r.at} columns={[
        { key: "at", label: "Date", value: (r) => r.at, head: true },
        { key: "v", label: "Requests", numeric: true, value: (r) => r.v }
      ]} />
    </details>
  </Section>;
}

/** Home shows the clients a person can see, then a selected client's saved readings. */
export function Home({ me, client, pick, detail }: { me: Me; client: string; pick: (id: string) => void; detail: boolean }) {
  const { data, error, loading, again } = useData<ClientSummary[]>("/api/me?overview=1");
  const [kind, setKind] = useState("");
  const [filter, setFilter] = useState("all");
  const selected = detail ? data?.find((c) => c.id === client) : undefined;
  const rows = [...(data ?? [])].sort((a, b) => priority(b) - priority(a) || a.name.localeCompare(b.name));
  const shown = rows.filter((c) => filter === "#/admin/approvals" ? !!c.waiting : filter === "#/components" ? !!failures(c)
    : filter === "#/health" ? !!reds(c) : true);
  const open = (id: string, route: string, env?: string) => {
    if (env) remember("ece.env." + id, env);
    pick(id);
    location.hash = route;
  };
  const kinds = [...new Set(selected?.environments.map((e) => e.kind))];
  const refresh = <Button size="small" onClick={again}>Refresh</Button>;
  const caption = selected ? "Saved results for this client. Open a tile to review its source."
    : "See what needs attention today. Open a client for its environments or choose a count to review the details.";
  return <section>
    <Head crumb={detail ? "Overview" : "Home"} title={selected?.name ?? "All clients"} lede={caption} />
    <State error={error} loading={loading}>
      {!rows.length && <div className="callout">
        <strong>No clients available.</strong>
        {me.menu.some((p) => p.route === "#/admin/clients") && <a className="callout-link" href="#/admin/clients">Find your clients</a>}
      </div>}
      {!!rows.length && <OverviewTiles key={selected?.id ?? "all"} selected={selected} me={me} rows={rows} filter={setFilter} />}
      {selected ? <>
        <div className="row-form"><Button onClick={() => open("", "#/")}>← All clients</Button>{refresh}</div>

        <Section title="Environments" sub={`Health checks cover part of the Dataverse catalogue. ${selected.flowReadAt ? "Cloud flows last read " + stamp(selected.flowReadAt) : "Open Flows & plug-ins to read cloud flows."}`}>
          {kinds.length > 1 && <Choice label="Platform" value={kind} onChange={setKind}
            options={[{ value: "", label: "All platforms" }, ...kinds.map((k) => ({ value: k, label: platform[k] ?? k }))]} />}
          <DataTable viewOwner={me} label="Environment overview" rows={selected.environments.filter((e) => !kind || e.kind === kind)}
            rowKey={(e) => e.id} empty="No environments available." columns={[
              { key: "name", label: "Environment", head: true, value: (e) => e.name, render: (e) =>
                <>{e.name}{e.production && <span className="chip">Production</span>}</> },
              { key: "platform", label: "Platform", value: (e) => platform[e.kind] ?? e.kind },
              { key: "health", label: "Latest health check", value: healthLabel, render: (e) =>
                e.kind === "dataverse" && selected.routes.includes("#/health") ? <>
                  <Button appearance="transparent" onClick={() => open(client, "#/health", e.id)}>{healthLabel(e)}</Button>
                  {e.health && <div className="tile-sub">{stamp(e.health.at)}</div>}
                </> : "—" },
              { key: "failures", label: "Failures · 7 days", numeric: true, value: (e) => e.failures ?? -1, render: (e) =>
                e.kind === "dataverse" && selected.routes.includes("#/components")
                  ? <a href="#/components">{e.failures ?? "Read flows"}</a> : "—" }
            ]} />
        </Section>
      </> : !!rows.length && <Section title="Client overview" actions={refresh}
        sub="Saved data only. Open Flows & plug-ins to refresh failed runs. New failures are cloud flows started since midnight UTC.">
        <Choice label="Clients to show" value={filter} onChange={setFilter} options={[
          { value: "all", label: "All clients" }, { value: "#/admin/approvals", label: "Waiting approvals" },
          { value: "#/components", label: "New failures" }, { value: "#/health", label: "Red findings" }
        ]} />
        <DataTable viewOwner={me} label="Client overview" rows={shown} empty="No clients match this filter." rowKey={(c) => c.id} columns={[
          { key: "name", label: "Client", head: true, value: (c) => c.name, render: (c) =>
            <><Button appearance="transparent" onClick={() => open(c.id, "#/overview")}>{c.name} →</Button>{c.isTest && <span className="chip">Test</span>}</> },
          { key: "waiting", label: "Approvals waiting", numeric: true, value: (c) => c.waiting ?? -1, render: (c) =>
            c.waiting == null ? "—" : <Button appearance="subtle" aria-label={`Approvals for ${c.name}: ${c.waiting}`} onClick={() => open(c.id, "#/admin/approvals")}>{c.waiting}</Button> },
          { key: "health", label: "Partial health findings", numeric: true, value: (c) => findings(c) ?? -1, render: (c) =>
            c.routes.includes("#/health") ? <Button appearance="subtle" onClick={() => open(c.id, "#/health")}>{findings(c) ?? "Not checked yet"}</Button> : "—" },
          { key: "failures", label: "New flow failures", numeric: true, value: (c) => failures(c) ?? -1, render: (c) =>
            c.routes.includes("#/components") ? <><Button appearance="subtle" onClick={() => open(c.id, "#/components")}>{failures(c) ?? "Not read"}</Button>
              {c.flowReadAt && <div className="tile-sub">{stamp(c.flowReadAt)}</div>}</> : "—" }
        ]} />
      </Section>}
      <Activity clients={selected ? [selected] : shown} />
    </State>
  </section>;
}
