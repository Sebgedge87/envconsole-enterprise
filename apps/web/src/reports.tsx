import { HealthDownload } from "./health-download.js";
/**
 * Reports: every report the person may make for the chosen client, gathered from the modules. A report
 * with a route is made here on demand; one that needs choices made on its page links there.
 */
import { Button, Field, Input } from "@fluentui/react-components";
import { ArrowDownload20Regular } from "@fluentui/react-icons";
import { useState } from "react";
import { api, currentClientId, download, downloadFile } from "./api.js";
import { Choice } from "./choice.js";
import { Section } from "./kit.js";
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
      finishTrackedTask(taskId);
      notifyDownloadError(title, status.error ?? "Collection failed.");
      return;
    }
    const snap = status.report?.snapshot;
    updateTrackedTask(taskId, { detail: `Building ${formatLabel} file…`, done: undefined, total: undefined });
    const fileUrl = snap ? `/api/capacity/tenant?snapshot=${encodeURIComponent(snap)}&format=${encodeURIComponent(format)}` : `/api/capacity/tenant?format=${encodeURIComponent(format)}`;
    const { url, filename } = await downloadFile(fileUrl, `tenant-capacity.${ext}`, undefined, client);
    finishTrackedTask(taskId);
    notifyDownloadReady(title, filename, url);
  } catch (e) {
    finishTrackedTask(taskId);
    notifyDownloadError(title, e instanceof Error ? e.message : "The download failed.");
  }
}

/** One report: its choices and a download button, or a link to the page it is made on. */
function ReportCard({ r, environments, me }: { me: PageProps["me"]; r: Report; environments: Environment[] }) {
  const dataverse = environments.filter((e) => e.kind === "dataverse").sort((a, b) => Number(b.production) - Number(a.production) || a.name.localeCompare(b.name));
  const [env, setEnv] = useState(dataverse[0]?.id ?? "");
  const [format, setFormat] = useState(r.formats[0] ?? "xlsx");
  const [month, setMonth] = useState(thisMonth());
  const [period, setPeriod] = useState("week");
  const dl = useAction();
  const [prompt, show] = useState(false);
  const ask = r.ask ?? {};
  const url = () => {
    const q = new URLSearchParams({ format });
    if (ask.environment) q.set(ask.environment, env);
    if (ask.month) q.set(ask.month, month);
    if (ask.period) q.set(ask.period, period);
    return `${r.route}?${q}`;
  };
  const ready = !ask.environment || !!env;
  return <Section title={r.name} sub={<><span className="chip">{AUDIENCE[r.audience]}</span> {r.description}</>}>
    {r.route ? <div className="report-form">
      {ask.environment && (dataverse.length > 1
        ? <Field label="Environment"><Choice list label="Environment" value={env} onChange={setEnv} options={dataverse.map((e) => ({ value: e.id, label: e.name }))} /></Field>
        : dataverse.length === 0
          ? <p className="tile-sub">Add a Dataverse environment first.</p>
          : null)}
      {ask.month && <Field label="Month"><Input type="month" value={month} max={thisMonth()} onChange={(_, d) => setMonth(d.value)} /></Field>}
      {ask.period && <Field label="Period"><Choice label="Period" value={period} onChange={setPeriod} options={PERIODS} /></Field>}
      {r.formats.length > 1 && <Field label="Format"><Choice label="Format" value={format} onChange={setFormat} options={r.formats.map((f) => ({ value: f, label: FORMAT[f] ?? f }))} /></Field>}
      <div className="row-form">
        <Button appearance="primary" icon={<ArrowDownload20Regular />} disabled={!ready || dl.busy}
          onClick={() => r.route === "/api/health/report"
            ? show(true)
            : r.route === "/api/capacity/tenant"
              ? void downloadTenantCapacity(format, FORMAT[format] ?? format)
              : dl.run(() => download(url(), `${r.id}.${format}`), "Downloaded.")}>
          {dl.busy ? "Making…" : `Download ${FORMAT[format] ?? format}`}
        </Button>
        <a className="open-link" href={r.page} aria-label={`Open the page for ${r.name}`}>Open page →</a>
      </div>
      {prompt && <HealthDownload me={me} path={url()} format={format} close={() => show(false)} />}
      {dl.note}
    </div> : <p className="tile-sub">Made on its page, where you choose what goes in it. <a className="open-link" href={r.page}>Open page →</a></p>}
  </Section>;
}

/** The Reports page. */
export function Reports({ client, me }: PageProps) {
  const { data, error, loading, again } = useData<{ reports: Report[]; environments: Environment[] }>(client ? "/api/overview/reports" : null);
  const [search,setSearch]=useState("");
  const [who, setWho] = useState("all");
  // Reports made here first, then those made on their own page.
  const shown = (data?.reports ?? []).filter((r) => who === "all" || r.audience === who || r.audience === "both")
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
