/**
 * Alerts centre: what needs attention now in each environment, worst first, with acknowledge and a
 * Teams channel for new alerts. Content follows the original's Alerts page.
 */
import { Button, Field, Input } from "@fluentui/react-components";
import { ArrowSync20Regular, Checkmark20Regular, ArrowUndo20Regular } from "@fluentui/react-icons";
import { useState } from "react";
import { api } from "./api.js";
import { Choice } from "./choice.js";
import { DataTable, Section } from "./kit.js";
import { Head, NeedClient, State, useAction, useData, type PageProps } from "./pages.js";
import { StackedColumns } from "./charts.js";

interface Alert { id: string; env: string; severity: "critical" | "warning" | "info"; kind: string; title: string; detail?: string; route: string }
interface Ack { id: string; by: string; at: string; note?: string }
interface Data { check: { checkedAt: string; since: string; alerts: Alert[]; environments: string[] } | null; acks: Ack[]; teams: boolean }

const SEV = { critical: ["Critical", "bad"], warning: ["Warning", "warn"], info: ["Information", "neutral"] } as const;
const ROUTES: Record<string, string> = { "#/config": "#/variables", "#/audit": "#/auditexplorer" };
const when = (s: string) => new Date(s).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });

/** The Alerts page. */
export function AlertsPage(p: PageProps) {
  return p.me.client ? <Alerts {...p} /> : <NeedClient me={p.me} />;
}

function Alerts({ me }: Readonly<PageProps>) {
  const d = useData<Data>("/api/alerts/list");
  const a = useAction();
  const [hours, setHours] = useState("24");
  const [show, setShow] = useState("open");
  const [hook, setHook] = useState("");
  const acks = new Map((d.data?.acks ?? []).map((x) => [x.id, x]));
  const all = d.data?.check?.alerts ?? [];
  const open = all.filter((x) => !acks.has(x.id));
  let rows;
  if (show === "open") rows = open;
  else if (show === "seen") rows = all.filter((x) => acks.has(x.id));
  else rows = all;
  const count = (s: Alert["severity"]) => open.filter((x) => x.severity === s).length;
  const envs = d.data?.check?.environments ?? [];
  const ack = (x: Alert, undo = false) => a.run(async () => { await api("/api/alerts/ack", { method: "POST", body: { id: x.id, ...(undo ? { undo: true } : {}) } }); d.again(); }, undo ? "Back on the list." : "Acknowledged.");
  return <section>
    <Head crumb="Health & monitoring" title="Alerts" lede="What needs attention now in each Dataverse environment: failed flows, plug-in errors, failed or stuck background jobs, variables without a value, connections not set, tracing or auditing off. Checked every hour. Reads only." />
    <div className="row-form">
      <Field label="Look back"><Choice value={hours} onChange={setHours} options={[["1", "1 hour"], ["24", "24 hours"], ["72", "3 days"], ["168", "7 days"]].map(([value, label]) => ({ value: value!, label: label! }))} /></Field>
      <Button appearance="primary" icon={<ArrowSync20Regular />} disabled={a.busy} onClick={() => a.run(async () => { await api("/api/alerts/check", { method: "POST", body: { hours: Number(hours) } }); d.again(); }, "Checked.")}>{a.busy ? "Checking…" : "Check now"}</Button>
    </div>
    {a.note}
    <State loading={d.loading} error={d.error}>
      {!d.data?.check ? <Section title="Not checked yet" sub="Choose Check now, or wait for the hourly check."><p className="empty">No alerts kept for this client yet.</p></Section> : <>
        <div className="tiles cards">
          <div className="tile"><div className="tile-label">Critical</div><div className={`tile-value tone-${count("critical") ? "bad" : "good"}`}>{count("critical")}</div><div className="tile-sub">Can't reach, or production connections not set</div></div>
          <div className="tile"><div className="tile-label">Warning</div><div className={`tile-value tone-${count("warning") ? "warn" : "good"}`}>{count("warning")}</div><div className="tile-sub">Failures since {when(d.data.check.since)}</div></div>
          <div className="tile"><div className="tile-label">Information</div><div className="tile-value">{count("info")}</div><div className="tile-sub">Settings worth a look</div></div>
          <div className="tile"><div className="tile-label">Acknowledged</div><div className="tile-value">{all.length - open.length}</div><div className="tile-sub">Seen, still there</div></div>
        </div>
        {envs.length > 1 && open.length > 0 && <Section title="Open alerts by environment"><StackedColumns label="Open alerts by environment" categories={envs} series={[{ name: "Critical", tone: "bad", values: envs.map((e) => open.filter((x) => x.env === e && x.severity === "critical").length) }, { name: "Warning", tone: "warn", values: envs.map((e) => open.filter((x) => x.env === e && x.severity === "warning").length) }, { name: "Information", tone: "muted", values: envs.map((e) => open.filter((x) => x.env === e && x.severity === "info").length) }]} /></Section>}
        <Section title="Alerts" sub={`Checked ${when(d.data.check.checkedAt)} across ${envs.length} environment${envs.length === 1 ? "" : "s"}. Acknowledging hides an alert here and stops it going to Teams; it comes back if it's raised again under a new date.`} flush>
          <div className="pad"><Choice value={show} onChange={setShow} options={[{ value: "open", label: `Open (${open.length})` }, { value: "seen", label: `Acknowledged (${all.length - open.length})` }, { value: "all", label: `All (${all.length})` }]} /></div>
          <DataTable viewOwner={me} label="Alerts" rows={rows} rowKey={(x) => x.id} empty={show === "open" ? "Nothing needs attention." : "None."} columns={[
            { key: "sev", label: "Severity", value: (x) => ({ critical: 0, warning: 1, info: 2 })[x.severity], render: (x) => <span className={`chip ${SEV[x.severity][1]}`}>{SEV[x.severity][0]}</span>, width: "120px" },
            { key: "env", label: "Environment", value: (x) => x.env },
            { key: "title", label: "What", head: true, value: (x) => x.title, render: (x) => <>{x.title}{x.detail && <div className="tile-sub">{x.detail}</div>}{acks.get(x.id) && <div className="tile-sub">Acknowledged by {acks.get(x.id)!.by}, {when(acks.get(x.id)!.at)}</div>}</> },
            { key: "open", label: "Where", value: (x) => x.route, render: (x) => <a href={ROUTES[x.route] ?? x.route}>Open →</a>, width: "90px" },
            { key: "ack", label: "", value: () => "", width: "150px", render: (x) => acks.has(x.id) ? <Button size="small" appearance="subtle" icon={<ArrowUndo20Regular />} onClick={() => ack(x, true)}>Put back</Button> : <Button size="small" icon={<Checkmark20Regular />} onClick={() => ack(x)}>Acknowledge</Button> }
          ]} />
        </Section>
      </>}
      <Section title="Post new alerts to Teams" sub={d.data?.teams ? "A Teams channel is set. New alerts are posted once, after each hourly check." : "Paste a Teams incoming webhook or a Teams Workflows webhook address. Only Microsoft webhook addresses are accepted."}>
        <div className="row-form">
          <Field label="Webhook address"><Input value={hook} onChange={(_, v) => setHook(v.value)} placeholder="https://example.webhook.office.com/…" /></Field>
          <Button disabled={!hook.trim() || a.busy} onClick={() => a.run(async () => { await api("/api/alerts/settings", { method: "PUT", body: { webhook: hook } }); setHook(""); d.again(); }, "Saved.")}>Save</Button>
          {d.data?.teams && <Button appearance="subtle" disabled={a.busy} onClick={() => a.run(async () => { await api("/api/alerts/settings", { method: "PUT", body: { webhook: "" } }); d.again(); }, "Teams posting turned off.")}>Stop posting</Button>}
        </div>
      </Section>
    </State>
  </section>;
}
