import { HealthDownload } from "./health-download.js";
/**
 * Reports: every report the person may make for the chosen client, gathered from the modules. A report
 * with a route is made here on demand; one that needs choices made on its page links there.
 */
import { Button, Field, Input } from "@fluentui/react-components";
import { ArrowDownload20Regular } from "@fluentui/react-icons";
import { useState } from "react";
import { api, ApiError, currentClientId, download, downloadFile } from "./api.js";
import { Choice } from "./choice.js";
import { EnvPills, Section } from "./kit.js";
import { Head, State, useAction, useData, type PageProps } from "./pages.js";
import { finishTrackedTask, notifyDownloadError, notifyDownloadReady, startTrackedTask, updateTrackedTask } from "./progress.js";

interface Report {
  id: string;
  module: string;
  name: string;
  audience: "internal" | "client" | "both";
  formats: string[];
  description: string;
  page: string;
  route?: string;
  ask?: { environment?: string; month?: string; period?: string };
  run?: { route: string; environments?: "each" | "list"; poll?: string; ready?: string };
}
interface Environment { id: string; name: string; kind: string; production: boolean }
interface TenantJobStatus {
  status: "idle" | "running" | "done" | "error";
  startedAt?: number;
  progress?: { detail: string; done?: number; total?: number };
  report?: { snapshot: string };
  error?: string;
}

const AUDIENCE: Record<Report["audience"], string> = { internal: "For your team", client: "For the client", both: "For your team or the client" };
const FORMAT: Record<string, string> = { powerbi: "Power BI", xlsx: "Excel", docx: "Word", html: "HTML", zip: "Report pack", csv: "CSV", pdf: "PDF" };
const PERIODS = [{ value: "day", label: "Day" }, { value: "week", label: "Week" }, { value: "month", label: "Month" }];
const thisMonth = () => new Date().toISOString().slice(0, 7);

/** Run a Tenant capacity download through the server-side job so live progress and the finished file survive page navigation. */
async function downloadTenantCapacity(format: string, formatLabel: string): Promise<void> {
  const client = currentClientId() ?? undefined;
  const taskId = `tenant-capacity-${client ?? "default"}-${format}`;
  const title = `Tenant capacity (${formatLabel})`;
  const ext = format === "powerbi" ? "zip" : format;
  try {
    let status = await api<TenantJobStatus>("/api/capacity/tenant?job=start", { method: "POST", body: { refresh: false }, client });
    if (status.status === "running") {
      startTrackedTask(taskId, title, status.progress?.detail ?? "Discovering environments", status.startedAt);
      if (status.progress) updateTrackedTask(taskId, status.progress);
      while (status.status === "running") {
        await new Promise((r) => setTimeout(r, 1200));
        status = await api<TenantJobStatus>("/api/capacity/tenant?job=status", { client });
        if (status.status === "running" && status.progress) updateTrackedTask(taskId, status.progress);
      }
    }
    if (status.status === "error") {
      finishTrackedTask(taskId, { silent: true });
      notifyDownloadError(title, status.error ?? "Collection failed.");
      return;
    }
    const snap = status.report?.snapshot;
    updateTrackedTask(taskId, { detail: `Building ${formatLabel} file…`, done: undefined, total: undefined });
    const fileUrl = snap ? `/api/capacity/tenant?snapshot=${encodeURIComponent(snap)}&format=${encodeURIComponent(format)}` : `/api/capacity/tenant?format=${encodeURIComponent(format)}`;
    const { url, filename } = await downloadFile(fileUrl, `tenant-capacity.${ext}`, undefined, client);
    finishTrackedTask(taskId, { silent: true });
    notifyDownloadReady(title, filename, url);
  } catch (e) {
    finishTrackedTask(taskId, { silent: true });
    notifyDownloadError(title, e instanceof Error ? e.message : "The download failed.");
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const running = (j: unknown) => { const o = j as { status?: string; batch?: { status?: string } | null }; return (o.batch?.status ?? o.status) === "running"; };

/** Runs a report's function for the chosen environments, with progress that stays visible across pages. */
export async function runReportFunction(r: Report, envIds: string[], names: Record<string, string>, extra: Record<string, string>): Promise<void> {
  const run = r.run;
  if (!run) return;
  const id = `report-run-${r.id}`;
  startTrackedTask(id, `${r.name}: running`, "Starting");
  try {
    if (run.environments === "each") {
      for (const [i, env] of envIds.entries()) {
        updateTrackedTask(id, { detail: names[env] ?? env, done: i, total: envIds.length });
        await api(run.route, { method: "POST", body: { ...extra, environment: env } });
      }
    } else {
      await api(run.route, { method: "POST", body: run.environments === "list" ? { ...extra, environments: envIds } : extra });
    }
    if (run.poll) {
      let j: unknown = await api(run.poll);
      while (running(j)) {
        const b = (j as { batch?: { items?: { status: string; envName?: string }[] } }).batch;
        const items = b?.items ?? [];
        const done = items.filter((x) => x.status !== "queued" && x.status !== "running").length;
        updateTrackedTask(id, { detail: items.find((x) => x.status === "running")?.envName ?? "Working", done, total: items.length || undefined });
        await sleep(1500);
        j = await api(run.poll);
      }
    }
    finishTrackedTask(id);
  } catch (e) {
    finishTrackedTask(id, { error: e instanceof Error ? e.message : "It stopped." });
    throw e;
  }
}

/** Whether a report has nothing to be made from yet: the `ready` route lists no finished run. */
async function notReady(r: Report, ask: string | undefined, env: string): Promise<boolean> {
  if (!r.run?.ready) return false;
  try {
    const j = await api<{ runs?: { incomplete?: boolean }[] }>(`${r.run.ready}${ask && env ? ("?" + ask + "=" + encodeURIComponent(env)) : ""}`);
    return Array.isArray(j.runs) && !j.runs.some((x) => !x.incomplete);
  } catch (e) {
    return e instanceof ApiError && e.status === 404;
  }
}

/** One report: its choices and a download button, or a link to the page it is made on. */
function ReportCard({ r, environments, me }: Readonly<{ me: PageProps["me"]; r: Report; environments: Environment[] }>) {
  const dataverse = environments.filter((e) => e.kind === "dataverse").sort((a, b) => Number(b.production) - Number(a.production) || a.name.localeCompare(b.name));
  const [env, setEnv] = useState(dataverse[0]?.id ?? "");
  const [format, setFormat] = useState(r.formats[0] ?? "xlsx");
  const [month, setMonth] = useState(thisMonth());
  const [period, setPeriod] = useState("week");
  const dl = useAction();
  const [prompt, show] = useState(false);
  const [needsRun, setNeedsRun] = useState(false);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const ask = r.ask ?? {};
  const names = Object.fromEntries(dataverse.map((e) => [e.id, e.name]));
  const offerRun = () => { setChosen(new Set(env ? [env] : dataverse.map((e) => e.id))); setNeedsRun(true); };
  const url = () => {
    const q = new URLSearchParams({ format });
    if (ask.environment) q.set(ask.environment, env);
    if (ask.month) q.set(ask.month, month);
    if (ask.period) q.set(ask.period, period);
    return `${r.route}?${q}`;
  };
  const ready = !ask.environment || !!env;
  // A report made on its own page: the whole card opens that page.
  if (!r.route) return <a className="report-link" href={r.page}>
    <Section title={r.name} sub={<><span className="chip">{AUDIENCE[r.audience]}</span> {r.description}</>}>
      <p className="tile-sub">Made on its page, where you choose what goes in it. <span className="open-link">Open page →</span></p>
    </Section>
  </a>;
  const valueFor = () => {
    if (dataverse.length > 1) return <Field label="Environment"><Choice list label="Environment" value={env} onChange={setEnv} options={dataverse.map((e) => ({ value: e.id, label: e.name }))} /></Field>;
    if (dataverse.length === 0) return <p className="tile-sub">Add a Dataverse environment first.</p>;
    return null;
  };
  return <Section title={r.name} sub={<><span className="chip">{AUDIENCE[r.audience]}</span> {r.description}</>}>
    {r.route ? <div className="report-form">
      {ask.environment && valueFor()}
      {ask.month && <Field label="Month"><Input type="month" value={month} max={thisMonth()} onChange={(_, d) => setMonth(d.value)} /></Field>}
      {ask.period && <Field label="Period"><Choice label="Period" value={period} onChange={setPeriod} options={PERIODS} /></Field>}
      {r.formats.length > 1 && <Field label="Format"><Choice label="Format" value={format} onChange={setFormat} options={r.formats.map((f) => ({ value: f, label: FORMAT[f] ?? f }))} /></Field>}
      <div className="row-form">
        <Button appearance="primary" icon={<ArrowDownload20Regular />} disabled={!ready || dl.busy}
          onClick={async () => {
            if (await notReady(r, ask.environment, env)) return offerRun();
            if (r.route === "/api/health/report") return show(true);
            if (r.route === "/api/capacity/tenant") return void downloadTenantCapacity(format, FORMAT[format] ?? format);
            await dl.run(async () => {
              try { await download(url(), `${r.id}.${format}`); }
              catch (e) { if (r.run && e instanceof ApiError && (e.status === 404 || e.status === 409)) { offerRun(); throw new Error(`${e.message} Run it below, then the file downloads.`); } throw e; }
            }, "Downloaded.");
          }}>
          {dl.busy ? "Making…" : `Download ${FORMAT[format] ?? format}`}
        </Button>
        <a className="open-link" href={r.page} aria-label={`Open page → for ${r.name}`}>Open page →</a>
      </div>
      {needsRun && r.run && <div className="report-run" role="group" aria-label={`Run ${r.name} first`}>
        <p className="tile-sub">This hasn't been run{ask.month ? ` for ${month}` : ""} yet. {r.run.environments ? "Choose the environments, then run it. The file downloads when it finishes." : "Run it now. The file downloads when it finishes."}</p>
        {r.run.environments && <EnvPills envs={dataverse} chosen={chosen} onChange={setChosen} label="Environments to run" />}
        <div className="row-form">
          <Button appearance="primary" disabled={dl.busy || (!!r.run.environments && !chosen.size)} onClick={() => dl.run(async () => {
            const envIds = dataverse.map((e) => e.id).filter((id) => chosen.has(id));
            await runReportFunction(r, envIds, names, ask.month ? { month } : {});
            setNeedsRun(false);
            if (r.route === "/api/health/report") { if (envIds.length && !envIds.includes(env)) { setEnv(envIds[0]!); } show(true); return; }
            await download(url(), `${r.id}.${format}`);
          }, "Ran and downloaded.")}>{dl.busy ? "Running…" : "Run and download"}</Button>
          <Button appearance="subtle" onClick={() => setNeedsRun(false)}>Cancel</Button>
        </div>
      </div>}
      {prompt && <HealthDownload me={me} path={url()} format={format} close={() => show(false)} />}
      {dl.note}
    </div> : null}
  </Section>;
}

/** The client report pack: month, audience and environments, then one zip. */
function PackCard({ r, environments }: Readonly<{ r: Report; environments: Environment[] }>) {
  const envs = environments.filter((e) => e.kind === "dataverse").sort((a, b) => Number(b.production) - Number(a.production) || a.name.localeCompare(b.name));
  const [month, setMonth] = useState(lastMonth());
  const [audience, setAudience] = useState("client");
  const [chosen, setChosen] = useState<Set<string>>(new Set(envs.map((e) => e.id)));
  const dl = useAction();
  const path = () => {
    const q = new URLSearchParams({ format: "zip", month, audience });
    if (chosen.size && chosen.size < envs.length) q.set("environments", [...chosen].join(","));
    return `${r.route}?${q}`;
  };
  return <Section title={r.name} sub={r.description}>
    <div className="report-form">
      <Field label="Month"><Input type="month" value={month} max={thisMonth()} onChange={(_, d) => setMonth(d.value)} /></Field>
      <Field label="For"><Choice label="For" value={audience} onChange={setAudience} options={[{ value: "client", label: "The client" }, { value: "internal", label: "Your team" }]} /></Field>
      {envs.length > 1 && <EnvPills envs={envs} chosen={chosen} onChange={setChosen} label="Environments" />}
      <p className="tile-sub">{audience === "client" ? "Reports marked for clients only." : "Every report, including those for your team only."} Reports that need a check run first are listed as left out, not run. This can take a few minutes.</p>
      <div className="row-form">
        <Button appearance="primary" icon={<ArrowDownload20Regular />} disabled={dl.busy || !chosen.size || !month}
          onClick={() => dl.run(() => download(path(), `report-pack-${month}.zip`), "Downloaded.")}>
          {dl.busy ? "Making the pack…" : "Download the pack"}
        </Button>
      </div>
      {dl.note}
    </div>
  </Section>;
}

/** Last month as YYYY-MM, the pack's usual month. */
function lastMonth(): string {
  const d = new Date();
  d.setDate(1);
  d.setMonth(d.getMonth() - 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

/** The Reports page. */
export function Reports({ client, me }: Readonly<PageProps>) {
  const { data, error, loading, again } = useData<{ reports: Report[]; environments: Environment[] }>(client ? "/api/overview/reports" : null);
  const [search,setSearch]=useState("");
  const [who, setWho] = useState("all");
  // Reports made here first, then those made on their own page.
  const pack = data?.reports.find((r) => r.id === "platform.pack");
  const shown = (data?.reports ?? []).filter((r) => r.id !== "platform.pack").filter((r) => who === "all" || r.audience === who || r.audience === "both")
    .filter(r=>[r.name,r.module,r.description,...r.formats.map(f=>FORMAT[f]??f)].join(" ").toLowerCase().includes(search.trim().toLowerCase()))
    .sort((a, b) => Number(!a.route) - Number(!b.route));
  return <section>
    <Head crumb="Shared" title="Reports" lede="Every report you can make for this client. Choose what goes in it and download it. Reports that need a check run first link to their page." />
    <State loading={loading} error={client ? error : "Choose a client first."} empty={!!data && !data.reports.length && "There are no reports you can make for this client."}>
      {!!data?.reports.length && <>
        <div className="row-form">
          <Field label="Find a report"><Input type="search" placeholder="Name, module or format" value={search} onChange={(_,d)=>setSearch(d.value)}/></Field>
          <Button onClick={again}>Refresh</Button>
        </div>
        {pack && <PackCard r={pack} environments={data.environments} />}
        <Choice label="Reports to show" value={who} onChange={setWho} options={[
          { value: "all", label: "All reports" }, { value: "internal", label: "For your team" }, { value: "client", label: "For the client" }
        ]} />
        {!shown.length && <p role="status">No reports match the search and audience.</p>}
        <div className="report-grid">
          {shown.map((r) => <ReportCard me={me} key={r.id} r={r} environments={data.environments} />)}
        </div>
      </>}
    </State>
  </section>;
}
