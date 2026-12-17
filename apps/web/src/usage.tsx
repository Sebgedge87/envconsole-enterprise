/**
 * Usage & performance (function 15): sign-ins and page load times by month for one Dataverse
 * environment, with the slowest and busiest pages and use by app and by table; and every environment's
 * Power Pages sites, with a site compared between two environments. Reads only.
 * Content follows the original's public/pages/usage.js and powerpages.js; the layout uses the Fluent kit.
 */
import { Button, Field, Input } from "@fluentui/react-components";
import { ArrowDownload20Regular } from "@fluentui/react-icons";
import { useState } from "react";
import { api, download } from "./api.js";
import { Choice } from "./choice.js";
import { DataTable, LineChart, Section, useEnvironment, type Column, type MatrixEnv } from "./kit.js";
import { Head, NeedClient, State, useAction, useData, type PageProps } from "./pages.js";

const CRUMB = "Dataverse & Power Platform";
interface SignIn { month: string; activeUsers: number; signIns: number; daysActive: number }
interface Page { page: string; table: string; views: number; avgMs: number; p95Ms: number }
interface Month { month: string; views: number; users: number; avgMs: number; p95Ms: number; slowest?: Page[]; busiest?: Page[]; byApp?: { app: string; views: number; users: number; avgMs: number; p95Ms: number }[]; byTable?: { table: string; kind: string; views: number; users: number; avgMs: number; p95Ms: number }[] }
interface Usage { environment: MatrixEnv; appInsights: boolean; canConnect: boolean; accessLogged: boolean; signIns: SignIn[]; signInError?: string; pages: Month[]; pageError?: string; missing: string[] }
interface Finding { id: string; title: string; rag: string; summary: string; recommendation?: string }
interface Site { id: string; name: string; model: string; roles: { name: string; anonymous: boolean; authenticated: boolean; holders?: number }[]; permissions: { name: string; table: string; scope: string; read: boolean; write: boolean; create: boolean; delete: boolean; roles: string[] }[]; pages: string[]; templates: string[]; changes: { kind: string; name: string; on: string; by?: string }[] }
interface PPView { env: string; sites: Site[]; findings: Finding[]; errors: string[] }
interface Every<T> { environments: MatrixEnv[]; results: Record<string, T>; errors: Record<string, string> }
interface Diff { a: string; b: string; site?: string; sites: { a: string[]; b: string[] }; differences: { kind: string; name: string; a?: string; b?: string }[] | null; missing?: string }

const TABS = [{ value: "usage", label: "Usage" }, { value: "powerpages", label: "Power Pages" }];
const SPANS = [{ value: "6", label: "6 months" }, { value: "12", label: "12 months" }, { value: "24", label: "24 months" }];
const num = (n: number) => n.toLocaleString("en-GB");
const secs = (msv: number) => (msv >= 1000 ? `${(msv / 1000).toFixed(1)} s` : `${msv} ms`);
const RAG: Record<string, string> = { green: "good", amber: "warn", red: "bad" };
const pageCols: Column<Page>[] = [
  { key: "page", label: "Page", value: (p) => p.page, render: (p) => <>{p.page}<div className="tile-sub mono">{p.table}</div></> },
  { key: "views", label: "Opened", numeric: true, value: (p) => p.views, render: (p) => num(p.views) },
  { key: "avg", label: "Average", numeric: true, value: (p) => p.avgMs, render: (p) => secs(p.avgMs) },
  { key: "p95", label: "95% within", numeric: true, value: (p) => p.p95Ms, render: (p) => secs(p.p95Ms) }
];

function UsageTab({ me, client }: Readonly<Pick<PageProps, "me" | "client">>) {
  const { env, picker } = useEnvironment(client);
  const [span, setSpan] = useState("12");
  const { data: d, loading, error, again } = useData<Usage>(env ? `/api/usage/summary?environment=${env.id}&months=${span}` : null);
  const [appId, setAppId] = useState("");
  const save = useAction();
  const dl = useAction();
  const latest = d?.pages.filter((m) => m.views).at(-1);
  const lastSign = d?.signIns.at(-1);
  return <>
    <Section title="Environment and period" actions={<Button disabled={loading} onClick={again}>Refresh</Button>}>
      {picker}
      <Choice label="Period" value={span} onChange={setSpan} options={SPANS} />
    </Section>
    {me.selfApprove && env && <PageTiming key={env.id} environment={env.id}/>}
    <State loading={loading && !d} error={error}>
      {d && <>
        {d.missing.map((m) => <p key={m} className="banner warn" role="status">{m}</p>)}
        <div className="tiles">
          <div className="tile"><div className="tile-label">People who signed in{lastSign ? `, ${lastSign.month}` : ""}</div><div className="tile-value">{lastSign ? num(lastSign.activeUsers) : "—"}</div><div className="tile-sub">{lastSign ? `${num(lastSign.signIns)} sign-ins, ${num(lastSign.daysActive)} person-days` : "No sign-ins read"}</div></div>
          <div className="tile"><div className="tile-label">Pages opened{latest ? `, ${latest.month}` : ""}</div><div className="tile-value">{latest ? num(latest.views) : "—"}</div><div className="tile-sub">{latest ? `by ${num(latest.users)} people` : "Needs Application Insights"}</div></div>
          <div className="tile"><div className="tile-label">Average page load</div><div className="tile-value">{latest ? secs(latest.avgMs) : "—"}</div><div className="tile-sub">{latest ? `95% within ${secs(latest.p95Ms)}` : ""}</div></div>
        </div>
        <div className="split">
          <Section title="People signing in each month"><LineChart label="People who signed in" points={d.signIns.map((m) => ({ at: m.month, v: m.activeUsers }))} format={num} integer /></Section>
          <Section title="Page load each month (95% within)"><LineChart label="95% of pages loaded within" points={d.pages.filter((m) => m.views).map((m) => ({ at: m.month, v: m.p95Ms }))} format={secs} /></Section>
        </div>
        <Section title={`By month (${d.pages.length + d.signIns.length ? "sign-ins and page loads" : "nothing yet"})`} flush>
          <div className="pad row-form"><Button size="small" icon={<ArrowDownload20Regular />} disabled={dl.busy} onClick={() => dl.run(() => download(`/api/usage/summary?environment=${env!.id}&months=${span}&format=xlsx`, "usage.xlsx"), "Downloaded.")}>Download Excel</Button>{dl.note}</div>
          <DataTable viewOwner={me} label="Usage by month" rowKey={(r) => r.month} initialSort={{ key: "month", desc: true }} empty="Nothing read for this period."
            rows={[...new Set([...d.signIns.map((m) => m.month), ...d.pages.map((m) => m.month)])].sort((a, b) => {
              if (a < b) return -1;
              if (a > b) return 1;
              return 0;
            }).map((month) => ({ month, s: d.signIns.find((m) => m.month === month), p: d.pages.find((m) => m.month === month) }))}
            columns={[{ key: "month", label: "Month", value: (r) => r.month }, { key: "people", label: "People signed in", numeric: true, value: (r) => r.s?.activeUsers ?? "" }, { key: "signins", label: "Sign-ins", numeric: true, value: (r) => r.s?.signIns ?? "" },
              { key: "views", label: "Pages opened", numeric: true, value: (r) => r.p?.views ?? "" }, { key: "avg", label: "Average load", numeric: true, value: (r) => r.p?.avgMs ?? "", render: (r) => (r.p?.views ? secs(r.p.avgMs) : "") }, { key: "p95", label: "95% within", numeric: true, value: (r) => r.p?.p95Ms ?? "", render: (r) => (r.p?.views ? secs(r.p.p95Ms) : "") }]} />
        </Section>
        {latest && <>
          <div className="split">
            <Section title={`Slowest pages, ${latest.month}`} sub="Opened at least five times, by the time 95% of loads finished within." flush><DataTable rows={latest.slowest ?? []} columns={pageCols} label="Slowest pages" rowKey={(p) => p.page + p.table} initialSort={{ key: "p95", desc: true }} /></Section>
            <Section title={`Busiest pages, ${latest.month}`} flush><DataTable rows={latest.busiest ?? []} columns={pageCols} label="Busiest pages" rowKey={(p) => p.page + p.table} initialSort={{ key: "views", desc: true }} /></Section>
          </div>
          <Section title={`By app, ${latest.month}`} flush>
            <DataTable rows={latest.byApp ?? []} label="By app" rowKey={(a) => a.app} initialSort={{ key: "views", desc: true }} empty="Application Insights didn't say which app pages were in."
              columns={[{ key: "app", label: "App", value: (a) => a.app }, { key: "views", label: "Pages opened", numeric: true, value: (a) => a.views, render: (a) => num(a.views) }, { key: "users", label: "People", numeric: true, value: (a) => a.users }, { key: "avg", label: "Average", numeric: true, value: (a) => a.avgMs, render: (a) => secs(a.avgMs) }, { key: "p95", label: "95% within", numeric: true, value: (a) => a.p95Ms, render: (a) => secs(a.p95Ms) }]} />
          </Section>
          <Section title={`By table, ${latest.month}`} sub="Forms and views apart." flush>
            <DataTable rows={latest.byTable ?? []} label="By table" rowKey={(t) => t.table + t.kind} initialSort={{ key: "views", desc: true }} empty="No table names in the telemetry."
              columns={[{ key: "table", label: "Table", mono: true, value: (t) => t.table }, { key: "kind", label: "Form or view", value: (t) => t.kind }, { key: "views", label: "Opened", numeric: true, value: (t) => t.views, render: (t) => num(t.views) }, { key: "users", label: "People", numeric: true, value: (t) => t.users }, { key: "avg", label: "Average", numeric: true, value: (t) => t.avgMs, render: (t) => secs(t.avgMs) }, { key: "p95", label: "95% within", numeric: true, value: (t) => t.p95Ms, render: (t) => secs(t.p95Ms) }]} />
          </Section>
        </>}
        {d.canConnect && <Section title="Application Insights" sub={d.appInsights ? "Connected. Page loads are read from it each time this page opens; finished months are kept here too." : "Not connected for this environment."}>
          <div className="row-form wrap">
            <Field label="Application ID" hint="Application Insights > API Access > Application ID. Leave empty to disconnect."><Input id="us-appid" value={appId} onChange={(_, x) => setAppId(x.value)} placeholder="00000000-0000-0000-0000-000000000000" /></Field>
            <Button appearance="primary" disabled={save.busy} onClick={() => save.run(async () => { await api("/api/usage/appinsights", { method: "PUT", body: { environment: env!.id, appId } }); setAppId(""); again(); }, appId ? "Connected." : "Disconnected.")}>{appId ? "Connect" : "Disconnect"}</Button>
          </div>
          {save.note}
        </Section>}
      </>}
    </State>
  </>;
}

function SiteBlock({ site, me }: Readonly<{ site: Site; me: PageProps["me"] }>) {
  return <div className="team-block">
    <h3>{site.name} <span className="chip">{site.model === "enhanced" ? "Enhanced data model" : "Standard data model"}</span></h3>
    <p className="tile-sub">{site.pages.length} web pages, {site.templates.length} templates, {site.roles.length} web roles, {site.permissions.length} table permissions.</p>
    <DataTable rows={site.permissions} viewOwner={me} label={`Table permissions, ${site.name}`} rowKey={(p) => p.name} empty="No table permissions."
      columns={[{ key: "name", label: "Permission", value: (p) => p.name }, { key: "table", label: "Table", mono: true, value: (p) => p.table }, { key: "scope", label: "Scope", value: (p) => p.scope, render: (p) => <span className={`chip ${p.scope === "Global" ? "warn" : ""}`}>{p.scope}</span> },
        { key: "rights", label: "Rights", value: (p) => [p.read && "read", p.write && "write", p.create && "create", p.delete && "delete"].filter(Boolean).join(", ") }, { key: "roles", label: "Web roles", value: (p) => p.roles.join(", "), render: (p) => (p.roles.length ? p.roles.join(", ") : <span className="muted">None</span>) }]} />
    <DataTable rows={site.roles} label={`Web roles, ${site.name}`} rowKey={(r) => r.name} empty="No web roles."
      columns={[{ key: "name", label: "Web role", value: (r) => r.name, render: (r) => <>{r.name}{r.anonymous && <span className="chip warn">Everyone signed out</span>}{r.authenticated && <span className="chip info">Everyone signed in</span>}</> }, { key: "holders", label: "Contacts", numeric: true, value: (r) => r.holders ?? "" }]} />
    {site.changes.length > 0 && <DataTable rows={site.changes} label={`Recent changes, ${site.name}`} rowKey={(x) => x.kind + x.name + x.on} initialSort={{ key: "on", desc: true }}
      columns={[{ key: "on", label: "Changed", value: (x) => x.on, render: (x) => <span className="nowrap">{x.on.slice(0, 16).replace("T", " ")}</span> }, { key: "kind", label: "Kind", value: (x) => x.kind }, { key: "name", label: "Name", value: (x) => x.name }, { key: "by", label: "By", value: (x) => x.by ?? "" }]} />}
  </div>;
}

/** A site's checks: those that need a look first, the passing ones folded away. */
function Findings({ list }: Readonly<{ list: PPView["findings"] }>) {
  const item = (f: PPView["findings"][number]) => {
    const content = () => {
      if (f.rag === "green") return "Fine";
      if (f.rag === "amber") return "Check";
      if (f.rag === "red") return "Fix";
      return "Not run";
    };
    return <li key={f.id}><span className={`chip ${RAG[f.rag] ?? ""}`}>{content()}</span> <strong>{f.title}</strong>: {f.summary}{f.rag !== "green" && f.recommendation && <div className="tile-sub">{f.recommendation}</div>}</li>;
  };
  const look = list.filter((f) => f.rag !== "green");
  const fine = list.filter((f) => f.rag === "green");
  return <>
    {look.length > 0 ? <ul className="plain-list">{look.map(item)}</ul> : <p className="tile-sub">Every check passed.</p>}
    {fine.length > 0 && <details className="fine-checks"><summary>{fine.length} check{fine.length === 1 ? "" : "s"} passed</summary><ul className="plain-list">{fine.map(item)}</ul></details>}
  </>;
}

function PowerPagesTab({ me }: Readonly<Pick<PageProps, "me">>) {
  const { data: d, loading, error } = useData<Every<PPView>>("/api/usage/powerpages?days=30");
  const envs = d?.environments ?? [];
  const [pickA, setA] = useState("");
  const [pickB, setB] = useState("");
  const [site, setSite] = useState("");
  const [diff, setDiff] = useState<Diff>();
  const cmp = useAction();
  const withSites = envs.filter((e) => d?.results[e.id]?.sites.length);
  const a = pickA || withSites[0]?.id || envs[0]?.id || "";
  const others = envs.filter((e) => e.id !== a);
  const b = pickB || (others.find((e) => e.production) ?? others.at(-1))?.id || "";
  return <State loading={loading} error={error}>
    {d && Object.keys(d.errors).length > 0 && <p className="banner warn" role="status">Couldn't read {Object.entries(d.errors).map(([id, m]) => `${envs.find((e) => e.id === id)?.name ?? id} (${m})`).join("; ")}.</p>}
    {d && !withSites.length && <Section title="No Power Pages sites"><p className="tile-sub">None of this client's environments has a Power Pages site.</p></Section>}
    {withSites.map((e) => {
      const v = d!.results[e.id]!;
      return <Section key={e.id} title={`${e.name}: ${v.sites.length} site${v.sites.length === 1 ? "" : "s"}`} sub="Security checks, table permissions, web roles and changes in the last 30 days. Code isn't shown, as it can hold secrets.">
        {v.errors.map((x) => <p key={x} className="banner warn">{x}</p>)}
        <Findings list={v.findings} />
        {v.sites.map((s) => <SiteBlock key={s.id} site={s} me={me} />)}
      </Section>;
    })}
    {withSites.length > 0 && envs.length > 1 && <Section title="Compare a site between two environments">
      <div className="row-form wrap">
        <div className="model-field"><span aria-hidden="true">First</span><Choice label="First" value={a} onChange={setA} options={envs.map((e) => ({ value: e.id, label: e.name }))} /></div>
        <div className="model-field"><span aria-hidden="true">Second</span><Choice label="Second" value={b} onChange={setB} options={envs.map((e) => ({ value: e.id, label: e.name }))} /></div>
        <Field label="Site (when there are several)"><Input id="pp-site" value={site} onChange={(_, x) => setSite(x.value)} /></Field>
      </div>
      <Button appearance="primary" disabled={cmp.busy || !a || !b || a === b} onClick={() => cmp.run(async () => setDiff(await api<Diff>(`/api/usage/powerpages/compare?a=${a}&b=${b}&site=${encodeURIComponent(site)}`)), "")}>{cmp.busy ? "Comparing…" : "Compare"}</Button>
      {cmp.note}
      {diff && (diff.differences === null ? <p className="banner warn">{diff.missing} doesn't have {diff.site ?? (site || "one site to compare")}. Sites: {diff.a}: {diff.sites.a.join(", ") || "none"}; {diff.b}: {diff.sites.b.join(", ") || "none"}.</p>
        : <DataTable rows={diff.differences} label="Site differences" rowKey={(x) => x.kind + x.name} empty={`${diff.site} is the same in ${diff.a} and ${diff.b}.`}
          columns={[{ key: "kind", label: "Kind", value: (x) => x.kind }, { key: "name", label: "Name", value: (x) => x.name }, { key: "a", label: diff.a, value: (x) => x.a ?? "", render: (x) => x.a ?? <span className="muted">Not there</span> }, { key: "b", label: diff.b, value: (x) => x.b ?? "", render: (x) => x.b ?? <span className="muted">Not there</span> }]} />)}
    </Section>}
  </State>;
}

/** The Usage & performance page. */
export function UsagePage({ me, client }: Readonly<PageProps>) {
  const [tab, setTab] = useState("usage");
  if (!client) return <NeedClient me={me} />;
  return <section>
    <Head crumb={CRUMB} title="Usage & performance" lede="How many people sign in each month and how fast pages load, from the audit log and Application Insights; and each environment's Power Pages sites. Reads only." />
    <Choice label="View" value={tab} onChange={setTab} options={TABS} />
    {tab === "usage" ? <UsageTab me={me} client={client} /> : <PowerPagesTab me={me} />}
  </section>;
}

/** Power Pages on its own page, so it's in the menu (the same view as the Usage & performance tab). */
export function PowerPagesPage({ me, client }: Readonly<PageProps>) {
  if (!client) return <NeedClient me={me} />;
  return <section>
    <Head crumb={CRUMB} title="Power Pages" lede="Each environment's Power Pages sites: status, visits and page load, with a site compared between two environments. Reads only." />
    <PowerPagesTab me={me} />
  </section>;
}

interface Timing {
  target:{name:string}; firstMs?:number; avgMs?:number; medianMs?:number; dataAvgMs?:number;
  errors:string[]; runs:{ms?:number}[];
}
function PageTiming({environment}: Readonly<{environment:string}>) {
  const query="?environment="+encodeURIComponent(environment);
  const {data,loading,error,again}=useData<{tests:{at:string;results:Timing[]}[];canRun:boolean}>("/api/usage/tests"+query);
  const action=useAction();
  const [runs,choose]=useState("3");
  const rows=data?.tests.flatMap(t=>t.results.map((result,i)=>({...result,at:t.at,key:t.at+"-"+i})))??[];
  return <Section title="Tested from this PC" sub="Edge opens the selected pages in a separate profile for this client. Sign in if prompted.">
    <State loading={loading} error={error}>
      {data?.canRun && <form onSubmit={event=>{
        event.preventDefault();
        const form=new FormData(event.currentTarget);
        const field=(key:string)=>String(form.get(key)??"").trim();
        const body={table:field("table"),record:field("record"),app:field("app"),urls:field("url")?[field("url")]:[],runs:Number(runs)};
        void action.run(async()=>{
          await api("/api/usage/test"+query,{method:"POST",body});
          again();
        },"Test finished. Review the timings below.");
      }}>
        <div className="tiles">
          <Field label="Table logical name"><Input name="table" placeholder="contact"/></Field>
          <Field label="Record ID for its form"><Input name="record"/></Field>
          <Field label="App ID"><Input name="app"/></Field>
          <Field label="Environment, Power Pages or Business Central URL"><Input name="url" type="url"/></Field>
        </div>
        <p>Opens per page</p>
        <Choice label="Opens per page" value={runs} onChange={choose} options={["1","3","5","10"].map(value=>({value,label:value}))}/>
        <Button appearance="primary" type="submit" disabled={action.busy}>{action.busy?"Timing pages…":"Run page-open test"}</Button>
        {action.note}
      </form>}
      <DataTable label="Local page timings" rows={rows} rowKey={r=>r.key} empty="No saved tests for this environment." columns={[
        {key:"at",label:"Tested",value:r=>r.at,render:r=>new Date(r.at).toLocaleString()},
        {key:"name",label:"Page",head:true,value:r=>r.target.name},
        ...(["firstMs","avgMs","medianMs","dataAvgMs"] as const).map((key,i)=>({
          key,label:["First","Average","Median","Waiting for data"][i]!,
          value:(r:Timing)=>r[key],render:(r:Timing)=>r[key]===undefined?"—":secs(r[key]!)
        })),
        {key:"runs",label:"Individual opens",value:r=>r.runs.map(x=>x.ms===undefined?"Failed":secs(x.ms)).join(", ")+" "+r.errors.join(" ")}
      ]}/>
    </State>
  </Section>;
}
