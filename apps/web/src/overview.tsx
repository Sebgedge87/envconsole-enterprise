import { Button } from "@fluentui/react-components";
import type { FailureSeries } from "../../../platform/kernel/failure-series.js";
import { useEffect, useRef, useState } from "react";
import { remember, remembered, type Me } from "./api.js";
import { Choice } from "./choice.js";
import { ActionDialog } from "./dialog.js";
import { BarChart, DataTable, LineChart, MultiLineChart, Section, Sparkline, StackedColumns, type Tone } from "./kit.js";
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
const healthLabel = (e: Environment) => {
  if (!e.health) return "Not run";
  return `${e.health.red} red · ${e.health.amber} amber${e.health.missed ? " · incomplete reads" : ""}`;
};

interface Tile {
  /** The layout key: a module tile's id, or the route of a built-in tile. */
  key: string;
  label: string;
  count: number | string;
  sub: string;
  route: string;
  tone?: "bad" | "warn" | "good" | "neutral";
  trend?: { at: string; v: number }[];
  wide?: boolean;
  hidden?: boolean;
}

/** A tile a module adds, as `/api/overview/tiles` gives it. */
interface ModuleTile {
  id: string;
  name: string;
  route: string;
  value?: number | string;
  sub?: string;
  tone?: "bad" | "warn" | "good" | "neutral";
  trend?: { at: string; v: number }[];
  parts?: { name: string; v: number; tone?: Tone; group?: string }[];
  partsLabel?: string;
  series?: { name: string; points: { at: string; v: number }[] }[];
  seriesLabel?: string;
  failures?: FailureSeries[];
  empty?: boolean;
  error?: string;
}

const fromModule = (t: ModuleTile): Tile => {
  const countValue = () => {
    if (t.error) return "Couldn't read";
    if (t.empty) return "Not run yet";
    return t.value ?? "—";
  };
  return ({
  key: t.id, label: t.name, route: t.route, tone: t.tone, trend: t.trend,
  count: countValue(),
  sub: t.error ?? (t.empty ? "Nothing kept yet. Open the page to run it." : t.sub ?? "")
});
};
const sparkTone = (t?: Tile["tone"]): Tone => {
  if (t === "bad") return "bad";
  if (t === "warn") return "warn";
  return "accent";
};

function OverviewTiles({ selected, rows, me, filter, extra }: Readonly<{
  selected?: ClientSummary; rows: ClientSummary[]; me: Me; filter: (route: string) => void; extra: ModuleTile[];
}>) {
  const key = JSON.stringify(["ece.tiles", me.orgId, me.principal.id, selected ? "client" : "all"]);
  const [layout, setLayout] = useState<{ route: string; wide: boolean; hidden?: boolean }[]>(() => {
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
    { key: "#/admin/approvals", label: "Approvals waiting", count: total(clients.map((c) => c.waiting)) ?? "—",
      sub: selected ? "Open approvals" : "Clients awaiting decisions", route: "#/admin/approvals" },
    // With a client chosen, the modules' own tiles cover flows and health in more depth.
    ...(selected ? [] : [
      { key: "#/components", label: "New flow failures", count: total(sources.map((e) => e.newFailures)) ?? "Not read",
        sub: `Today (UTC) · ${read} of ${sources.length} environments read`, route: "#/components" },
      { key: "#/health", label: "Red findings", count: total(clients.map(reds)) || "Not checked yet", sub: "Dataverse · partial checks only", route: "#/health" }
    ]),
    ...extra.map(fromModule),
    ...(selected ? [{ key: "#/admin/clients", label: "Environments", count: selected.environments.length,
      sub: `${selected.environments.filter((e) => e.production).length} production`, route: "#/admin/clients" }]
      : [{ key: "all", label: "My clients", count: rows.length, sub: "Show every client", route: "all" }])
  ];
  const rank = (t: Tile) => {
    const index = layout.findIndex((x) => x.route === t.key);
    return index === -1 ? layout.length : index;
  };
  const all = tiles.filter((t) => t.route === "all" || t.key !== t.route || clients.some((c) => c.routes.includes(t.route)))
    .map((t) => {
      const saved = layout.find((x) => x.route === t.key);
      return { ...t, wide: saved?.wide, hidden: saved?.hidden };
    }).sort((a, b) => rank(a) - rank(b));
  const visible = all.filter((t) => !t.hidden);
  const move = (i: number, delta: number) => {
    const next = [...draft!];
    next.splice(i + delta, 0, ...next.splice(i, 1));
    setDraft(next);
  };
  return <>
    <div className="tiles cards overview-tiles">
      {visible.map((t) => {
        const words = typeof t.count === "string" && !/\d/.test(t.count);
        const content = <>
          <span className="tile-label">{t.label} →</span>
          <span className={`tile-value${words ? " unavailable" : ""}${t.tone && t.tone !== "neutral" ? " tone-" + t.tone : ""}`}>{t.count}</span>
          <span className="tile-sub">{t.sub}</span>
          {t.trend && t.trend.length > 1 && <Sparkline points={t.trend} label={`${t.label} trend`} tone={sparkTone(t.tone)} />}
        </>;
        const style = t.wide ? "tile wide" : "tile";
        return selected || t.key !== t.route ? <a key={t.key} href={t.route} className={style}>{content}</a>
          : <button key={t.key} type="button" onClick={() => filter(t.route)} className={style}>{content}</button>;
      })}
    </div>
    <div className="overview-tools">
      <span className="tile-sub">Alerts · No alert source connected</span>
      {!!all.length && <Button appearance="subtle" onClick={() => setDraft(all)}>Arrange tiles</Button>}
    </div>
    {draft && <ActionDialog title="Arrange tiles" close={() => setDraft(undefined)}
      actions={<Button appearance="primary" onClick={() => {
        const saved = draft.map(({ key: route, wide, hidden }) => ({ route, wide: !!wide, ...(hidden ? { hidden: true } : {}) }));
        setLayout(saved);
        remember(key, JSON.stringify(saved));
        setDraft(undefined);
      }}>Save layout</Button>}>
      <p>Move tiles up or down, choose their width, and hide the ones you don't need. Wide tiles use two columns when there is room.</p>
      {draft.map((t, i) => <div className="tile-order" key={t.key}>
        <span>{t.label}</span>
        <Button aria-label={`Move ${t.label} up`} disabled={!i} onClick={() => move(i, -1)}>↑</Button>
        <Button aria-label={`Move ${t.label} down`} disabled={i === draft.length - 1} onClick={() => move(i, 1)}>↓</Button>
        <Button aria-label={`Wide ${t.label}`} aria-pressed={!!t.wide} appearance={t.wide ? "primary" : "secondary"}
          onClick={() => setDraft(draft.map((x) => x === t ? { ...x, wide: !x.wide } : x))}>Wide</Button>
        <Button aria-label={`Show ${t.label}`} aria-pressed={!t.hidden} appearance={t.hidden ? "secondary" : "primary"}
          onClick={() => setDraft(draft.map((x) => x === t ? { ...x, hidden: !x.hidden } : x))}>{t.hidden ? "Hidden" : "Shown"}</Button>
      </div>)}
    </ActionDialog>}
  </>;
}

const number = (n: number) => n.toLocaleString("en-GB");

/** One tile's breakdown: stacked columns when its parts are grouped (red and amber per environment), else bars. */
function PartsChart({ t }: Readonly<{ t: ModuleTile }>) {
  const parts = t.parts!;
  const label = t.partsLabel ?? t.name;
  if (parts.some((p) => p.group)) {
    const categories = [...new Set(parts.map((p) => p.name))];
    const groups = [...new Set(parts.map((p) => p.group ?? ""))];
    return <StackedColumns categories={categories} label={label} height={200} series={groups.map((g) => ({
      name: g, tone: parts.find((p) => p.group === g)?.tone ?? "accent",
      values: categories.map((c) => parts.find((p) => p.name === c && p.group === g)?.v ?? 0)
    }))} />;
  }
  return <BarChart rows={parts.filter((p) => p.v)} label={label} height={Math.max(80, parts.length * 34 + 16)} />;
}

const tones: Record<FailureSeries["kind"], Tone> = {
  "Cloud flows": "bad", "Plug-ins": "warn", Workflows: "accent", "Other jobs": "muted"
};

function FailureCharts({ rows }: Readonly<{ rows: FailureSeries[] }>) {
  const kinds = (Object.keys(tones) as FailureSeries["kind"][]).filter(k => rows.some(r => r.kind === k));
  const choices = ["All", ...kinds];
  const [choice, choose] = useState("All");
  const [cycling, cycle] = useState(() => !matchMedia("(prefers-reduced-motion: reduce)").matches);
  const plot = useRef<HTMLDivElement>(null);
  let active;
  if (kinds.length === 1) active = kinds[0]!;
  else if (choices.includes(choice)) active = choice;
  else active = "All";
  const key = choices.join("|");
  useEffect(() => {
    if (!cycling || kinds.length < 2) return;
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    const stop = () => cycle(false);
    const items = key.split("|");
    const timer = setInterval(() => {
      if (document.hidden || plot.current?.matches(":hover, :focus-within")) return;
      choose(prev => items[(items.indexOf(prev) + 1) % items.length]!);
    }, 8000);
    motion.addEventListener("change", stop);
    return () => { clearInterval(timer); motion.removeEventListener("change", stop); };
  }, [cycling, key, kinds.length]);
  const days = Object.keys(rows[0]!.days);
  const chosen = rows.filter(r => active === "All" || r.kind === active);
  const total = (r: FailureSeries) => Object.values(r.days).reduce((a,b) => a+b, 0);
  const envs = [...new Map(chosen.map(r => [r.environment, r.name]))];
  const bars = envs.map(([id, name]) => ({ name, tone: active === "All" ? "accent" as const : tones[active as FailureSeries["kind"]], v: chosen.filter(r => r.environment === id).reduce((n,r) => n + total(r), 0) }));
  const series = kinds.map(kind => ({ name: kind, tone: tones[kind],
    values: days.map(day => chosen.filter(r => r.kind === kind).reduce((n,r) => n + r.days[day]!, 0)) }));
  return <Section title="Failures" sub={`Seven days ending ${days.at(-1)} UTC. Only saved readings are included. The final day runs up to the read time.`}
    actions={kinds.length > 1 && <Button onClick={() => cycle(!cycling)}>{cycling ? "Pause" : "Cycle"}</Button>}>
    <div className="pills" role="group" aria-label="Failure type">
      {(kinds.length > 1 ? choices : kinds).map(k => <Button key={k} aria-pressed={active === k || kinds.length === 1}
        appearance={active === k || kinds.length === 1 ? "primary" : "secondary"} onClick={() => { cycle(false); choose(k); }}>
        {k !== "All" && <span aria-hidden="true" className={`failure-key ${tones[k as FailureSeries["kind"]]}`} />}
        {k} · {number(rows.filter(r => k === "All" || r.kind === k).reduce((n,r) => n + total(r), 0))}
      </Button>)}
    </div>
    <div ref={plot} className="failure-plots" tabIndex={0} role="group" aria-label="Failure charts">
      <div><h3>By day</h3><StackedColumns showLegend={false} categories={days.map(d => d.slice(5).split("-").reverse().join("/"))}
        series={series} label="Failures by day" /></div>
      <div><h3>By environment</h3><BarChart label="Failures by environment" rows={bars} height={Math.max(200, bars.length * 32)} /></div>
      <details><summary>Daily counts and read times</summary>
        <div className="scroll"><table className="failure-table"><thead><tr><th>Environment</th><th>Type</th>{days.map(d => <th key={d}>{d.slice(5)}</th>)}<th>Read</th></tr></thead>
          <tbody>{chosen.map(r => <tr key={r.environment + r.kind}><th>{r.name}</th><td>{r.kind}</td>{days.map(d => <td key={d}>{r.days[d]}</td>)}<td>{stamp(r.at)}</td></tr>)}</tbody>
        </table></div>
      </details>
    </div>
  </Section>;
}

function FailureHistory({ tiles }: Readonly<{ tiles: ModuleTile[] }>) {
  const sources = tiles.filter(t => t.id === "runs/failures" || t.id === "jobs/failures");
  if (!sources.length) return null;
  const rows = sources.flatMap(t => t.failures ?? []);
  const dates = [...new Set(rows.map(r => r.at.slice(0,10)))].sort((a, b) => {
    if (a < b) return 1;
    if (a > b) return -1;
    return 0;
  });
  return <>
    {dates.map(date => <FailureCharts key={date} rows={rows.filter(r => r.at.startsWith(date))} />)}
    <p className="muted">For daily charts, open the seven-day view in {sources.map((t,i) =>
      <span key={t.id}>{i > 0 && " or "}<a href={t.route}>{t.route === "#/runs" ? "Run history" : "Background jobs"}</a></span>)}.
      Unavailable or capped sources are omitted. A job and a trace can describe the same incident.</p>
  </>;
}

/** Charts from the modules' tiles: each breakdown with something to compare, next to a link to its page. */
function TileCharts({ tiles }: Readonly<{ tiles: ModuleTile[] }>) {
  const charted = tiles.filter((t) => t.parts && t.parts.filter((p) => p.v).length > 1);
  const lines = tiles.filter((t) => t.series?.some((s) => s.points.length > 1));
  if (!charted.length && !lines.length) return null;
  return <div className="overview-charts">
    {lines.map((t) => <Section key={`${t.id}-lines`} title={t.seriesLabel ?? t.name} actions={<a className="open-link" href={t.route} aria-label={`Open ${t.name}`}>Open →</a>}>
      <MultiLineChart series={t.series!.filter((s) => s.points.length > 1).slice(0, 6)} label={t.seriesLabel ?? t.name} />
    </Section>)}
    {charted.map((t) => <Section key={t.id} title={t.partsLabel ?? t.name} actions={<a className="open-link" href={t.route} aria-label={`Open ${t.name}`}>Open →</a>}>
      <PartsChart t={t} />
    </Section>)}
  </div>;
}
function Activity({ clients }: Readonly<{ clients: ClientSummary[] }>) {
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
export function Home({ me, client, pick, detail }: Readonly<{ me: Me; client: string; pick: (id: string) => void; detail: boolean }>) {
  const { data, error, loading, again } = useData<ClientSummary[]>("/api/me?overview=1");
  const moduleTiles = useData<ModuleTile[]>(detail && client ? "/api/overview/tiles" : null);
  const [kind, setKind] = useState("");
  const [filter, setFilter] = useState("all");
  const selected = detail ? data?.find((c) => c.id === client) : undefined;
  const rows = [...(data ?? [])].sort((a, b) => priority(b) - priority(a) || a.name.localeCompare(b.name));
  const shown = rows.filter((c) => {
    if (filter === "#/admin/approvals") return !!c.waiting;
    if (filter === "#/components") return !!failures(c);
    if (filter === "#/health") return !!reds(c);
    return true;
  });
  const open = (id: string, route: string, env?: string) => {
    if (env) remember("ece.env." + id, env);
    pick(id);
    location.hash = route;
  };
  const kinds = [...new Set(selected?.environments.map((e) => e.kind))];
  const refresh = <Button size="small" onClick={() => { again(); moduleTiles.again(); }}>Refresh</Button>;
  const caption = selected ? "Saved results for this client. Open a tile to review its source."
    : "See what needs attention today. Open a client for its environments or choose a count to review the details.";
  const content2 = () => {
    if (selected) return <>
        <div className="row-form"><Button onClick={() => open("", "#/")}>← All clients</Button>{refresh}</div>
        <FailureHistory key={selected.id} tiles={moduleTiles.data ?? []} />
        <TileCharts tiles={moduleTiles.data ?? []} />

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
      </>;
    return !!rows.length && <Section title="Client overview" actions={refresh}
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
      </Section>;
  };
  return <section>
    <Head crumb={detail ? "Overview" : "Home"} title={selected?.name ?? "All clients"} lede={caption} />
    <State error={error} loading={loading}>
      {!rows.length && <div className="callout">
        <strong>No clients available.</strong>
        {me.menu.some((p) => p.route === "#/admin/clients") && <a className="callout-link" href="#/admin/clients">Find your clients</a>}
      </div>}
      {!!rows.length && <OverviewTiles key={(selected?.id ?? "all") + (moduleTiles.data ? "+" : "")} selected={selected} me={me} rows={rows} filter={setFilter} extra={selected ? moduleTiles.data ?? [] : []} />}
      {content2()}
      <Activity clients={selected ? [selected] : shown} />
    </State>
  </section>;
}
