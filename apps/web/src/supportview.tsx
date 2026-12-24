import { Incidents } from "./serviceHealth.js";
/**
 * Support view (function 11): what an environment holds, what needs attention, what changed since the
 * snapshot before, which components keep failing, the approved list and the reports. Content follows
 * the original's public/pages/discovery.js; the layout uses the Fluent kit. Discovery reads the
 * environment only and keeps the snapshot in the console.
 */
import { Button, Checkbox, Input } from "@fluentui/react-components";
import { ArrowDownload20Regular, Edit20Regular, ScanText20Regular } from "@fluentui/react-icons";
import { useState } from "react";
import { api, download } from "./api.js";
import { DataTable, Section, useEnvironment, type Column } from "./kit.js";
import { ScheduleNote } from "./schedules.js";
import { SupportModel } from "./supportmodel.js";
import { Head, NeedClient, State, useAction, useData, type PageProps } from "./pages.js";

const CRUMB = "Dataverse & Power Platform";
const when = (iso?: string) => (iso ? new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "");
const whoWhen = (by?: string, on?: string) => [by, on ? when(on) : ""].filter(Boolean).join(" · ") || "—";
const plural = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

interface Flag { severity: "Red" | "Amber"; rule: string; type: string; name: string; detail: string; modifiedBy?: string; modifiedOn?: string }
interface Change { area: string; change: "Added" | "Removed" | "Changed"; type: string; name: string; detail: string; solutions?: string; modifiedBy?: string; modifiedOn?: string }
interface Incident { name: string; kind: string; failures: number; lastError?: string; lastAt?: string }
interface Pattern extends Incident { daysFailing: number; of: number; pattern: string }
interface Sol { uniqueName: string; name: string; version: string; managed: boolean; publisher: string; publisherName: string; approved: boolean; modifiedBy?: string; modifiedOn?: string }
interface Latest {
  id: string; capturedAt: string; since: string; errors: Record<string, string>;
  counts: { solutions: number; components: number; tables: number; failures: number };
  flags: Flag[]; changes: Change[]; previousAt?: string; expectedAt?: string; incidents: Incident[]; solutions: Sol[];
}
interface Approved { solutions: string[]; publishers: string[]; baselineId?: string; approvedAt?: string; approvedBy?: string }
interface SupportState { id: string; name: string; approved: Approved; latest: Latest | null; patterns: Pattern[]; canApprove: boolean; snapshots: { id: string; capturedAt: string }[] }

const CHANGE_CHIP: Record<string, string> = { Added: " ok", Removed: " bad", Changed: " warn" };
const FLAG_COLUMNS: Column<Flag>[] = [
  { key: "severity", label: "Severity", value: (f) => (f.severity === "Red" ? "0" : "1"), render: (f) => <span className={`chip ${f.severity === "Red" ? "bad" : "warn"}`}>{f.severity}</span> },
  { key: "rule", label: "Rule", value: (f) => f.rule },
  { key: "type", label: "Type", value: (f) => f.type },
  { key: "name", label: "Name", value: (f) => f.name, render: (f) => <span className="mono">{f.name}</span> },
  { key: "detail", label: "Detail", value: (f) => f.detail },
  { key: "who", label: "Who and when", value: (f) => whoWhen(f.modifiedBy, f.modifiedOn) }
];
const CHANGE_COLUMNS: Column<Change>[] = [
  { key: "change", label: "Change", value: (c) => c.change, render: (c) => <span className={`chip${CHANGE_CHIP[c.change] ?? ""}`}>{c.change}</span> },
  { key: "area", label: "Area", value: (c) => c.area },
  { key: "type", label: "Type", value: (c) => c.type },
  { key: "name", label: "Name", value: (c) => c.name, render: (c) => <span className="mono">{c.name}</span> },
  { key: "detail", label: "Detail", value: (c) => c.detail },
  { key: "solutions", label: "Solutions", value: (c) => c.solutions ?? "" },
  { key: "who", label: "Who and when", value: (c) => whoWhen(c.modifiedBy, c.modifiedOn) }
];
const PATTERN_COLUMNS: Column<Pattern>[] = [
  { key: "name", label: "Component", value: (p) => p.name },
  { key: "kind", label: "Kind", value: (p) => p.kind },
  { key: "pattern", label: "Pattern", value: (p) => p.pattern, render: (p) => p.pattern ? <span className={`chip${/every|recurring/i.test(p.pattern) ? " bad" : ""}`}>{p.pattern}</span> : null },
  { key: "days", label: "Snapshots failing", value: (p) => p.daysFailing, render: (p) => (p.of ? `${p.daysFailing} of ${p.of}` : "") },
  { key: "failures", label: "Failures", value: (p) => p.failures },
  { key: "lastError", label: "Last error", value: (p) => p.lastError ?? "", render: (p) => <span className="small">{p.lastError ?? ""}</span> },
  { key: "lastAt", label: "Last failed", value: (p) => p.lastAt ?? "", render: (p) => when(p.lastAt) }
];
const SOLUTION_COLUMNS: Column<Sol>[] = [
  { key: "name", label: "Solution", value: (s) => s.name, render: (s) => <>{s.name}<div className="tile-sub mono">{s.uniqueName}</div></> },
  { key: "version", label: "Version", value: (s) => s.version },
  { key: "managed", label: "Type", value: (s) => (s.managed ? "Managed" : "Unmanaged") },
  { key: "publisher", label: "Publisher", value: (s) => s.publisherName },
  { key: "approved", label: "Approved", value: (s) => (s.approved ? "Yes" : "No"), render: (s) => <span className={`chip ${s.approved ? "ok" : "bad"}`}>{s.approved ? "Yes" : "No"}</span> },
  { key: "who", label: "Last changed", value: (s) => whoWhen(s.modifiedBy, s.modifiedOn) }
];

type Tab = "attention" | "changes" | "incidents";

/** Ticks the approved solutions and publishers, and picks the expected configuration. */
function ApprovedEditor({ latest, approved, save, cancel, busy }: Readonly<{ latest: Latest; approved: Approved; save: (body: { solutions: string[]; publishers: string[]; baselineId?: string }) => void; cancel: () => void; busy: boolean }>) {
  const [sols, setSols] = useState(new Set(approved.solutions));
  const [pubs, setPubs] = useState(new Set(approved.publishers));
  const [baseline, setBaseline] = useState<"keep" | "latest" | "">(approved.baselineId ? "keep" : "");
  const publishers = [...new Map(latest.solutions.map((s) => [s.publisher, s.publisherName])).entries()].sort((a, b) => a[1].localeCompare(b[1]));
  const flip = (set: Set<string>, v: string, on: boolean, put: (s: Set<string>) => void) => { const n = new Set(set); if (on) n.add(v); else { n.delete(v); } put(n); };
  return (
    <div className="approved-editor">
      <h3>Publishers</h3>
      <p className="tile-sub">Every solution from a ticked publisher is approved, for example your own.</p>
      <div className="tick-grid">{publishers.map(([p, name]) => <Checkbox key={p} label={`${name} (${p})`} checked={pubs.has(p)} onChange={(_, d) => flip(pubs, p, !!d.checked, setPubs)} />)}</div>
      <h3>Solutions</h3>
      <div className="tick-grid">{latest.solutions.map((s) => <Checkbox key={s.uniqueName} label={`${s.name} ${s.version}`} checked={sols.has(s.uniqueName)} onChange={(_, d) => flip(sols, s.uniqueName, !!d.checked, setSols)} />)}</div>
      {!latest.solutions.length && <p className="tile-sub">There are no solutions other than Microsoft's.</p>}
      <h3>Expected configuration</h3>
      <div className="pills" role="group" aria-label="Expected configuration">
        {([["keep", "Keep as it is"], ["latest", "Use the latest snapshot"], ["", "None"]] as const).filter(([v]) => v !== "keep" || approved.baselineId).map(([v, t]) =>
          <Button key={v} size="small" aria-pressed={baseline === v} appearance={baseline === v ? "primary" : "secondary"} onClick={() => setBaseline(v)}>{t}</Button>)}
      </div>
      <div className="row-form">
        <Button appearance="primary" disabled={busy} onClick={() => save({ solutions: [...sols], publishers: [...pubs], ...(baseline === "keep" ? {} : { baselineId: baseline }) })}>{busy ? "Saving…" : "Save"}</Button>
        <Button onClick={cancel}>Cancel</Button>
      </div>
    </div>
  );
}

/** Day, week, month and custom reports as Excel or a zip. */
function Reports({ envId }: Readonly<{ envId: string }>) {
  const file = useAction();
  const today = new Date();
  const [from, setFrom] = useState(ymd(new Date(today.getFullYear(), today.getMonth() - 1, today.getDate())));
  const [to, setTo] = useState(ymd(today));
  const get = (period: string, format: "xlsx" | "zip", range?: string) =>
    file.run(() => download(`/api/supportview/report?env=${envId}&period=${period}&format=${format}${range ? ("&range=" + encodeURIComponent(range)) : ""}`, `configuration-${period}.${format}`), "Downloaded.");
  const custom = (format: "xlsx" | "zip") => {
    const [fy, fm, fd] = from.split("-").map(Number);
    const [ty, tm, td] = to.split("-").map(Number);
    if (!fy || !ty) return file.run(async () => { throw new Error("Pick the first and last day of the report."); });
    const start = new Date(fy, fm! - 1, fd), end = new Date(ty, tm! - 1, td! + 1);
    if (end <= start) return file.run(async () => { throw new Error("The last day must be on or after the first."); });
    if (end.getTime() - start.getTime() > 731 * 86_400_000) return file.run(async () => { throw new Error("A report can cover at most two years."); });
    return get("custom", format, `${start.toISOString()}..${end.toISOString()}`);
  };
  return (
    <Section title="Reports" sub="Changes over the period, what needs attention, incident patterns, the solutions, components and data model, and the apps' data model with its changes. The zip adds the same data as JSON for other tools, and the apps' model for the Data Model Explorer. Nothing is written to the environment.">
      <div className="report-rows">
        {([["day", "Last day"], ["week", "Last week"], ["month", "Last month"]] as const).map(([p, t]) => (
          <div className="report-row" key={p}>
            <strong>{t}</strong>
            <Button size="small" icon={<ArrowDownload20Regular />} disabled={file.busy} onClick={() => get(p, "xlsx")}>Excel</Button>
            <Button size="small" disabled={file.busy} onClick={() => get(p, "zip")}>Zip</Button>
          </div>
        ))}
        <div className="report-row">
          <strong>Custom</strong>
          <label className="date-field">From <Input type="date" size="small" value={from} max={ymd(today)} onChange={(_, d) => setFrom(d.value)} /></label>
          <label className="date-field">to <Input type="date" size="small" value={to} max={ymd(today)} onChange={(_, d) => setTo(d.value)} /></label>
          <Button size="small" icon={<ArrowDownload20Regular />} disabled={file.busy} onClick={() => custom("xlsx")}>Excel</Button>
          <Button size="small" disabled={file.busy} onClick={() => custom("zip")}>Zip</Button>
        </div>
      </div>
      {file.note}
    </Section>
  );
}

/** The Support view page. */
export function SupportView({ me, client }: Readonly<PageProps>) {
  const { env, picker, loading, error } = useEnvironment(client);
  const data = useData<SupportState>(env ? `/api/supportview/state?env=${env.id}` : null);
  const run = useAction();
  const saving = useAction();
  const [tab, setTab] = useState<Tab>("attention");
  const [editing, setEditing] = useState(false);
  if (!client) return <NeedClient me={me} />;
  const d = data.data && data.data.id === env?.id ? data.data : undefined;
  const l = d?.latest ?? undefined;
  const a = d?.approved;
  const discoverNow = () => run.run(async () => { await api("/api/supportview/discover", { method: "POST", body: { environment: env!.id, days: 1 } }); data.again(); }, "Discovery finished.");
  const save = (body: { solutions: string[]; publishers: string[]; baselineId?: string }) =>
    saving.run(async () => { await api(`/api/supportview/approved?env=${env!.id}`, { method: "PUT", body }); setEditing(false); data.again(); }, "Approved list saved.");
  const noRules = a && !a.solutions.length && !a.publishers.length && !a.baselineId;
  const errors = Object.entries(l?.errors ?? {});
  const patterns: Pattern[] = d?.patterns.length ? d.patterns : (l?.incidents ?? []).map((i) => ({ ...i, daysFailing: 0, of: 0, pattern: "" }));
  return (
    <section>
      <Head crumb={CRUMB} title="Support view" lede="What is configured in an environment, what changed and who changed it, what isn't on the approved list, and which components keep failing. Discovery only reads the environment; snapshots are kept by the console." />
      {me.menu.some(p=>p.route==="#/servicehealth") && <Incidents compact/>}
      <State loading={loading} error={error} empty={!env && "This client has no Dataverse environments yet."}>
        <ScheduleNote client={client} jobKey="supportview/supportview.daily" what="A discovery snapshot of each environment is taken" />
        {picker}
        <div className="row-form">
          <Button appearance="primary" icon={<ScanText20Regular />} disabled={!env || run.busy} onClick={discoverNow}>{run.busy ? "Discovering…" : "Discover now"}</Button>
        </div>
        {run.note}
        <State loading={data.loading && !d} error={data.error} empty={d && !l && "No snapshots yet for this environment. Choose Discover now, or let the schedule take one a day."}>
          {l && a && d && (
            <>
              <div className="tiles cards" aria-label="Latest snapshot">
                {([["Solutions", l.counts.solutions], ["Components", l.counts.components], ["Tables", l.counts.tables], ["Failures", l.counts.failures], ["Needs attention", l.flags.length], ["Changes", l.changes.length]] as const).map(([k, v]) => (
                  <div className="tile" key={k}><div className="tile-label">{k}</div><div className="tile-value">{v.toLocaleString()}</div></div>
                ))}
              </div>
              <p className="tile-sub">Last snapshot {when(l.capturedAt)}, with failures since {when(l.since)}. Solution membership shows which solution a component came in; it isn't a technical dependency.</p>
              {errors.length > 0 && <p className="tile-sub matrix-note" role="status">Some parts couldn't be read: {errors.map(([k, v]) => `${k}: ${v}`).join("; ")}</p>}
              <Section title={(() => {
                if (tab === "attention") return "Needs attention";
                if (tab === "changes") return "Changes";
                return "Incident patterns";
              })()} flush
                sub={(() => {
                  if (tab === "attention") {
                    if (noRules) return "Nothing is flagged until there is an approved list or an expected configuration. Set them under Approved list.";
                    return `Checked against the approved list${l.expectedAt ? (" and the expected configuration of " + when(l.expectedAt)) : ""}.`;
                  }
                  if (tab === "changes") {
                    if (l.previousAt) return `Since ${when(l.previousAt)}. Who is shown where Dataverse records it; tables and columns don't record who changed them.`;
                    return "This is the first snapshot. Changes show from the next one.";
                  }
                  return "Failures per component over the last month: flows, plug-ins and background jobs. Recurring failures point at a component that needs a fix rather than a retry.";
                })()}
                actions={<div className="pills" role="tablist" aria-label="View">
                  {([["attention", `Needs attention (${l.flags.length})`], ["changes", `Changes (${l.changes.length})`], ["incidents", "Incident patterns"]] as const).map(([v, t]) =>
                    <Button key={v} size="small" role="tab" aria-selected={tab === v} appearance={tab === v ? "primary" : "secondary"} onClick={() => setTab(v)}>{t}</Button>)}
                </div>}>
                {tab === "attention" && <DataTable rows={l.flags} columns={FLAG_COLUMNS} viewOwner={me} label="Needs attention" rowKey={(f) => `${f.rule}:${f.type}:${f.name}`} initialSort={{ key: "severity" }} empty={noRules ? "No rules to check against." : "Nothing needs attention."} />}
                {tab === "changes" && <DataTable rows={l.changes} columns={CHANGE_COLUMNS} viewOwner={me} label="Discovery changes" rowKey={(c) => `${c.area}:${c.change}:${c.type}:${c.name}:${c.detail}`} empty={l.previousAt ? "No changes since the previous snapshot." : "This is the starting point."} />}
                {tab === "incidents" && <DataTable rows={patterns} columns={PATTERN_COLUMNS} viewOwner={me} label="Incident patterns" rowKey={(p) => `${p.kind}:${p.name}`} initialSort={{ key: "failures", desc: true }} empty="No failures recorded." />}
              </Section>
              <SupportModel key={`${d.id}:${l.id}`} me={me} envId={d.id} />
              <Section title="Approved list" flush={!editing}
                sub={<>Microsoft's solutions are always approved. {plural(a.solutions.length, "solution")} and {plural(a.publishers.length, "publisher")} approved{a.approvedBy ? ` by ${a.approvedBy} on ${when(a.approvedAt)}` : ""}. Expected configuration: {l.expectedAt ? `the snapshot of ${when(l.expectedAt)}` : "not set"}. Discovery shows what is there; the expected configuration is what you agree should be there.{d.canApprove ? "" : " A client admin can change this."}</>}
                actions={d.canApprove && !editing ? <Button size="small" icon={<Edit20Regular />} onClick={() => setEditing(true)}>Change</Button> : undefined}>
                {saving.note}
                {editing
                  ? <ApprovedEditor latest={l} approved={a} save={save} cancel={() => setEditing(false)} busy={saving.busy} />
                  : <DataTable rows={l.solutions} columns={SOLUTION_COLUMNS} viewOwner={me} label="Solutions for the approved list" rowKey={(s) => s.uniqueName} empty="No solutions other than Microsoft's." />}
              </Section>
              <Reports envId={d.id} />
            </>
          )}
        </State>
      </State>
    </section>
  );
}
