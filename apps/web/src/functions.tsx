/**
 * Functions and API calls: every function this client can use, what it does, and how many calls it
 * made to the client's Microsoft systems, so the load on an environment can be judged. Counts come
 * from the API call meter (platform/connect/meter.ts): host, method, endpoint and numbers only.
 */
import { Button } from "@fluentui/react-components";
import { ArrowDownload20Regular } from "@fluentui/react-icons";
import { useMemo, useState } from "react";
import { download } from "./api.js";
import { BarChart } from "./charts.js";
import { Choice } from "./choice.js";
import { helpSummary } from "./help.js";
import { DataTable, Section, type Column } from "./kit.js";
import { Head, NeedClient, State, useAction, useData, type PageProps } from "./pages.js";

type Calls = { module: string; runs: number; calls: number; max: number; endpoints: Record<string, number>; hosts: Record<string, number> };
type Fn = { module: string; name: string; pages: { route: string; title: string; group?: string }[]; routes: { method: string; path: string; changes?: boolean }[]; jobs: { id: string; name?: string }[] };
type Env = { id: string; name: string; kind: string; production: boolean; host: string };
type Legacy = { key: string; module: string; byHost: Record<string, number>; total: number; fallbacks: number };
type Data = { functions: Fn[]; days: { date: string; functions: Record<string, Calls> }[]; environments: Env[]; legacy?: Legacy[] };
const OLD_HOSTS: [string, string][] = [["api.bap.microsoft.com", "BAP"], ["api.powerapps.com", "Apps"], ["api.flow.microsoft.com", "Flow"]];

type Row = { fn: Fn; title: string; about: string; route?: string; changes: boolean; runs: number; calls: number; max: number; endpoints: Record<string, number>; byEnv: Record<string, number>; jobs: number };
type EpRow = { title: string; method: string; endpoint: string; calls: number };

const PERIODS = [{ value: "1", label: "Today" }, { value: "7", label: "7 days" }, { value: "30", label: "30 days" }];
const n = (v: number) => v.toLocaleString();

/** The Functions and API calls page. */
export function FunctionsPage({ me, client }: Readonly<PageProps>) {
  const [days, setDays] = useState("7");
  const [env, setEnv] = useState("all");
  const dl = useAction();
  const { data, error, loading } = useData<Data>(client ? `/api/overview/apicalls?days=${days}` : null);

  const hostName = useMemo(() => new Map((data?.environments ?? []).map((e) => [e.host, e.name])), [data]);
  const envHost = env === "all" ? undefined : data?.environments.find((e) => e.id === env)?.host;

  const rows = useMemo<Row[]>(() => {
    if (!data) return [];
    const out = new Map<string, Row>();
    const rowFor = (module: string): Row => {
      let r = out.get(module);
      if (!r) {
        const fn = data.functions.find((f) => f.module === module) ?? { module, name: module === "changes" ? "Approved changes" : module, pages: [], routes: [], jobs: [] };
        const page = fn.pages[0];
        const help = page ? helpSummary(page.route) : undefined;
        r = { fn, title: fn.pages.map((p) => p.title).join(" · ") || fn.name, about: help?.summary ?? (module === "changes" ? "Changes carried out after approval." : ""), ...(page ? { route: page.route } : {}),
          changes: fn.routes.some((x) => x.changes), runs: 0, calls: 0, max: 0, endpoints: {}, byEnv: {}, jobs: 0 };
        out.set(module, r);
      }
      return r;
    };
    for (const f of data.functions) rowFor(f.module);
    for (const d of data.days) for (const [key, c] of Object.entries(d.functions)) {
      // With an environment chosen, count only calls to its host (runs that touched it).
      const share = envHost ? (c.hosts[envHost] ?? 0) : c.calls;
      if (!share) continue;
      const r = rowFor(c.module);
      const part = share / c.calls;
      r.runs += c.runs;
      r.calls += share;
      r.max = Math.max(r.max, Math.round(c.max * part));
      if (key.startsWith("job ")) r.jobs += c.runs;
      for (const [ep, k] of Object.entries(c.endpoints)) r.endpoints[ep] = (r.endpoints[ep] ?? 0) + Math.round(k * part);
      for (const [h, k] of Object.entries(c.hosts)) if (!envHost || h === envHost) r.byEnv[h] = (r.byEnv[h] ?? 0) + k;
    }
    return [...out.values()].sort((a, b) => b.calls - a.calls || a.title.localeCompare(b.title));
  }, [data, envHost]);

  if (!client) return <NeedClient me={me} />;
  const used = rows.filter((r) => r.calls);
  const total = used.reduce((a, r) => a + r.calls, 0);
  const byEnv = new Map<string, number>();
  for (const r of used) for (const [h, k] of Object.entries(r.byEnv)) byEnv.set(h, (byEnv.get(h) ?? 0) + k);
  const envRows = [...byEnv.entries()].sort((a, b) => b[1] - a[1]);
  const top = used[0];
  const period = PERIODS.find((p) => p.value === days)?.label.toLowerCase() ?? "";
  const eps: EpRow[] = used.flatMap((r) => Object.entries(r.endpoints).map(([k, c]) => {
    const [method, ...rest] = k.split(" ");
    return { title: r.title, method: method ?? "GET", endpoint: rest.join(" "), calls: c };
  }));

  const cols: Column<Row>[] = [
    { key: "fn", label: "Function", value: (r) => r.title, render: (r) => <span className="fn-name">{r.route ? <a href={r.route}>{r.title}</a> : r.title}{r.about && <span className="tile-sub">{r.about}</span>}</span> },
    { key: "kind", label: "Does", value: (r) => (r.changes ? "Reads and changes" : "Reads"), render: (r) => <span className={`chip${r.changes ? " warn" : ""}`}>{r.changes ? "Reads and changes" : "Reads"}</span> },
    { key: "runs", label: "Runs", value: (r) => r.runs, numeric: true, render: (r) => (r.runs ? n(r.runs) : <span className="tile-sub">Not run</span>) },
    { key: "calls", label: "API calls", value: (r) => r.calls, numeric: true, render: (r) => (r.calls ? n(r.calls) : "—") },
    { key: "avg", label: "Per run", value: (r) => (r.runs ? Math.round(r.calls / r.runs) : 0), numeric: true, render: (r) => (r.runs ? n(Math.round(r.calls / r.runs)) : "—") },
    { key: "max", label: "Most in one run", value: (r) => r.max, numeric: true, render: (r) => (r.max ? n(r.max) : "—") },
    { key: "env", label: "Environments", value: (r) => Object.keys(r.byEnv).map((h) => hostName.get(h) ?? h).join(", "), render: (r) => Object.entries(r.byEnv).sort((a, b) => b[1] - a[1]).map(([h, k]) => `${hostName.get(h) ?? h} ${n(k)}`).join(" · ") || "—" },
  ];

  const titleValue = () => {
    if (total) return `${n(total)} API calls ${days === "1" ? "today" : ("in the last " + period)}`;
    return "No API calls counted yet";
  };
  return <section>
    <Head crumb="Shared" title="Functions and API calls" lede="Every function you can use for this client, what it does, and how many calls it made to the client's Microsoft systems. Use it to judge the load a function puts on an environment before you run it at scale." />
    <div className="row-form fn-filters">
      <div><span className="fn-filter-label">Period</span><Choice label="Period" value={days} onChange={setDays} options={PERIODS} /></div>
      <div><span className="fn-filter-label">Environment</span><Choice label="Environment" value={env} onChange={setEnv} options={[{ value: "all", label: "All" }, ...(data?.environments ?? []).map((e) => ({ value: e.id, label: e.name }))]} /></div>
      <div><span className="fn-filter-label">Download</span><Button icon={<ArrowDownload20Regular />} disabled={dl.busy || !data} onClick={() => dl.run(() => download(`/api/overview/apicalls?days=${days}&format=xlsx${env === "all" ? "" : ("&environment=" + encodeURIComponent(env))}`, "api-calls.xlsx"), "Downloaded.")}>Excel</Button></div>
    </div>
    {dl.note}
    <State loading={loading} error={error}>
      <Section title={titleValue()} sub="Every request the console sent to Microsoft for this client: reads, changes and retries. Counting started with this version, so older runs aren't included.">
        <div className="tiles cards">
          <div className="tile"><div className="tile-label">API calls</div><div className="tile-value">{n(total)}</div><div className="tile-sub">{used.length} of {rows.length} functions made calls</div></div>
          <div className="tile"><div className="tile-label">Busiest function</div><div className="tile-value fn-small">{top ? top.title : "—"}</div><div className="tile-sub">{top ? `${n(top.calls)} calls, ${n(Math.round(top.calls / Math.max(top.runs, 1)))} per run` : "Nothing run yet"}</div></div>
          <div className="tile"><div className="tile-label">Busiest environment</div><div className="tile-value fn-small">{envRows[0] ? hostName.get(envRows[0][0]) ?? envRows[0][0] : "—"}</div><div className="tile-sub">{envRows[0] ? `${n(envRows[0][1])} calls` : "Nothing run yet"}</div></div>
          <div className="tile"><div className="tile-label">Most in one run</div><div className="tile-value">{n(Math.max(0, ...used.map((r) => r.max)))}</div><div className="tile-sub">Compare with 6,000 per 5 minutes</div></div>
        </div>
        {envRows.length > 1 && <BarChart label="API calls by environment" rows={envRows.map(([h, k]) => ({ name: hostName.get(h) ?? h, v: k }))} />}
        <details className="fn-limits"><summary>How this compares with Microsoft's limits</summary>
          <ul>
            <li><b>Service protection (Dataverse):</b> about 6,000 requests per user in any 5-minute window, and a limit on combined run time. Past it, Dataverse answers "busy" (429) and the console waits and tries again, which shows as extra calls here.</li>
            <li><b>Daily Power Platform requests:</b> each licensed user has an allowance per 24 hours (for example, about 40,000 with a Dynamics 365 Enterprise or Power Apps Premium licence, fewer with per-app licences). Calls made by the console count against the signed-in account's allowance.</li>
            <li><b>Other services</b> (Microsoft Graph, Power Platform admin, Azure, Business Central, SharePoint) have their own throttling; heavy use shows as retries here.</li>
          </ul>
          <p className="tile-sub">Figures from Microsoft's published Power Platform request limits; check your own licences for exact allowances.</p>
        </details>
      </Section>
      <Section title="Functions" sub="Sorted by API calls. Click a function to open it." flush>
        <DataTable rows={rows} columns={cols} label="Functions and API calls" rowKey={(r) => r.fn.module} pageSize={50} empty="No functions." />
      </Section>
      {eps.length > 0 && <Section title="Calls by endpoint" sub="Which Microsoft APIs each function calls (ids and queries left out)." flush>
        <DataTable rows={eps} label="Calls by endpoint" rowKey={(r) => `${r.title}|${r.method}|${r.endpoint}`} pageSize={50} initialSort={{ key: "calls", desc: true }} columns={[
          { key: "fn", label: "Function", value: (r) => r.title },
          { key: "method", label: "Method", value: (r) => r.method, render: (r) => <span className={`chip${r.method === "GET" ? "" : " warn"}`}>{r.method}</span> },
          { key: "endpoint", label: "Endpoint", value: (r) => r.endpoint, mono: true },
          { key: "calls", label: "Calls", value: (r) => r.calls, numeric: true, render: (r) => n(r.calls) }
        ]} />
      </Section>}
      <Section title="Older Power Platform APIs" sub="Calls in this period to Microsoft's older admin APIs: BAP (api.bap.microsoft.com), Apps (api.powerapps.com) and Flow (api.flow.microsoft.com). Each read moves to api.powerplatform.com once Microsoft offers the same data there. Fallbacks are reads the older API answered because the new one didn't." flush>
        <DataTable rows={data?.legacy ?? []} label="Older Power Platform APIs" rowKey={(r) => r.key} pageSize={25} initialSort={{ key: "total", desc: true }} empty="No calls to the older Power Platform APIs in this period."
          columns={[
            { key: "fn", label: "Function", head: true, value: (r) => rows.find((x) => x.fn.module === r.module)?.title ?? r.module },
            { key: "hosts", label: "Older APIs", value: (r) => OLD_HOSTS.filter(([h]) => r.byHost[h]).map(([h, label]) => `${label} ${n(r.byHost[h]!)}`).join(", ") || "None" },
            { key: "total", label: "Total", value: (r) => r.total, numeric: true, render: (r) => n(r.total) },
            { key: "fallbacks", label: "Fallbacks", value: (r) => r.fallbacks, numeric: true, render: (r) => n(r.fallbacks) }
          ]} />
      </Section>
    </State>
  </section>;
}
