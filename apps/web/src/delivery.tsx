/**
 * Report delivery: reports made on a schedule and saved to a folder on this PC, with an optional note in
 * Teams. The console keeps the settings and a one-line log of each delivery, never the reports.
 */
import { Button, Field, Input, Switch } from "@fluentui/react-components";
import { Add20Regular, Delete20Regular, Send20Regular } from "@fluentui/react-icons";
import { useState } from "react";
import { api } from "./api.js";
import { Choice } from "./choice.js";
import { DataTable, Section } from "./kit.js";
import { Head, NeedClient, State, useAction, useData, type PageProps } from "./pages.js";

interface Report { id: string; module: string; name: string; formats: string[]; route?: string; ask?: { environment?: string; month?: string; period?: string } }
interface Env { id: string; name: string; kind: string }
interface Delivery {
  id: string; name: string; route: string; format: string; environment?: { query: string; id: string; name: string }; monthQuery?: string;
  frequency: "daily" | "weekly" | "monthly"; day: number; hour: number; folder?: string; teams: boolean; on: boolean;
}
interface Log { id: string; name: string; at: string; ok: boolean; file?: string; teams?: boolean; error?: string; byHand?: boolean }
interface Data { deliveries: Delivery[]; teams: boolean; log: Log[]; defaultFolder: string; local: boolean; canManage: boolean }

const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const FORMAT_NAMES: Record<string, string> = { docx: "Word", xlsx: "Excel", html: "HTML", csv: "CSV", zip: "ZIP pack", powerbi: "Power BI", pdf: "PDF" };
const when = (s: string) => new Date(s).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });
const hourText = (h: number) => `${String(h).padStart(2, "0")}:00`;

/** How often a delivery is made, in words. */
export function scheduleText(d: Pick<Delivery, "frequency" | "day" | "hour">): string {
  if (d.frequency === "daily") return `Every day from ${hourText(d.hour)}`;
  if (d.frequency === "weekly") return `Every ${DAYS[d.day - 1]} from ${hourText(d.hour)}`;
  return `Monthly on day ${d.day} from ${hourText(d.hour)}`;
}

/** The Report delivery page. */
export function DeliveryPage(p: PageProps) {
  return p.me.client ? <Deliveries {...p} /> : <NeedClient me={p.me} />;
}

function Deliveries(_: Readonly<PageProps>) {
  const d = useData<Data>("/api/delivery/list");
  const reports = useData<{ reports: Report[]; environments: Env[] }>("/api/overview/reports");
  const a = useAction();
  const [editing, edit] = useState<Partial<Delivery> | null>(null);
  const [hook, setHook] = useState("");
  const canManage = !!d.data?.canManage;
  const deliverable = (reports.data?.reports ?? []).filter((r) => r.route && !r.ask?.period);
  return <section>
    <Head crumb="Reports" title="Report delivery" lede="Reports made on a schedule and saved to a folder on this PC, with a note in Teams if you like. The console keeps a line saying how each delivery went, never the report. Reports only read the client's systems." />
    {a.note}
    <State loading={d.loading && !d.data} error={d.error}>
      {d.data && !d.data.local && <p className="tile-sub">Deliveries run in the console on your PC. Set them up there.</p>}
      <Section title="Deliveries" sub={`Files go to ${d.data?.defaultFolder ?? "your Documents folder"} unless a delivery says otherwise.`}
        actions={canManage && <Button appearance="primary" icon={<Add20Regular />} onClick={() => edit({ frequency: "weekly", day: 1, hour: 4, teams: false, on: true })}>Add a delivery</Button>}>
        <DataTable label="Deliveries" rows={d.data?.deliveries ?? []} rowKey={(r) => r.id} empty="No reports are delivered yet." columns={[
          { key: "name", label: "Report", head: true, value: (r) => r.name, render: (r) => <>{r.name}{r.environment ? <span className="tile-sub"> · {r.environment.name}</span> : null}</> },
          { key: "format", label: "Format", value: (r) => FORMAT_NAMES[r.format] ?? r.format },
          { key: "when", label: "When", value: (r) => r.on ? scheduleText(r) : "Off" },
          { key: "folder", label: "Folder", value: (r) => r.folder ?? "Default", render: (r) => <span className="clip" title={r.folder ?? d.data?.defaultFolder}>{r.folder ?? "Default"}</span> },
          { key: "teams", label: "Teams", value: (r) => r.teams ? "Yes" : "No" },
          { key: "actions", label: "", value: () => "", render: (r) => canManage && <div className="row-form">
            <Button size="small" onClick={() => edit(r)}>Change</Button>
            <Button size="small" icon={<Send20Regular />} disabled={a.busy || !d.data?.local} onClick={() => a.run(async () => {
              const log = await api<Log>("/api/delivery/send", { method: "POST", body: { id: r.id } }); d.again();
              if (!log.ok) throw new Error(log.error ?? "It didn't work.");
            }, "Delivered.")}>Send now</Button>
            <Button size="small" appearance="subtle" icon={<Delete20Regular />} aria-label={`Remove ${r.name}`} disabled={a.busy} onClick={() => a.run(async () => { await api("/api/delivery/remove", { method: "POST", body: { id: r.id } }); d.again(); }, "Removed.")} />
          </div> }
        ]} />
      </Section>
      {editing && <Editor value={editing} reports={deliverable} envs={(reports.data?.environments ?? [])} defaultFolder={d.data?.defaultFolder ?? ""} teams={!!d.data?.teams}
        close={() => edit(null)} saved={() => { edit(null); d.again(); }} />}
      <Section title="Delivery log" sub="The last 50 deliveries. Only the time, report, file name and result are kept.">
        <DataTable label="Delivery log" rows={d.data?.log ?? []} rowKey={(r) => r.id} empty="Nothing delivered yet." columns={[
          { key: "at", label: "When", head: true, value: (r) => r.at, render: (r) => when(r.at) + (r.byHand ? " · by hand" : "") },
          { key: "name", label: "Report", value: (r) => r.name },
          { key: "result", label: "Result", value: (r) => {
            if (r.ok) {
              if (r.error) return r.error;
              return `Saved as ${r.file}${r.teams ? " and noted in Teams" : ""}`;
            }
            return r.error ?? "Didn't finish";
          } , render: (r) =>
            {
            const content = () => {
              if (r.ok) {
                if (r.error) return r.error;
                return `Saved as ${r.file}${r.teams ? " and noted in Teams" : ""}`;
              }
              return r.error ?? "Didn't finish";
            };
            const textPart = () => {
              if (r.ok && !r.error) return "good";
              if (r.ok) return "amber";
              return "red";
            };
            return <span className="health-rating"><span className={`dot ${textPart()}`} />{content()}</span>;
          } }
        ]} />
      </Section>
      {canManage && <Section title="Note deliveries in Teams" sub={d.data?.teams ? "A Teams channel is set. Deliveries with Teams on post a short note there when a report is made." : "Paste a Teams incoming webhook or a Teams Workflows webhook address. Only Microsoft webhook addresses are accepted."}>
        <div className="row-form">
          <Field label="Webhook address"><Input value={hook} onChange={(_, v) => setHook(v.value)} placeholder="https://example.webhook.office.com/…" /></Field>
          <Button disabled={!hook.trim() || a.busy} onClick={() => a.run(async () => { await api("/api/delivery/teams", { method: "PUT", body: { webhook: hook } }); setHook(""); d.again(); }, "Saved.")}>Save</Button>
          {d.data?.teams && <Button appearance="subtle" disabled={a.busy} onClick={() => a.run(async () => { await api("/api/delivery/teams", { method: "PUT", body: { webhook: "" } }); d.again(); }, "Teams notes turned off.")}>Stop posting</Button>}
        </div>
      </Section>}
    </State>
  </section>;
}

function Editor({ value, reports, envs, defaultFolder, teams, close, saved }: Readonly<{ value: Partial<Delivery>; reports: Report[]; envs: Env[]; defaultFolder: string; teams: boolean; close: () => void; saved: () => void }>) {
  const [v, set] = useState<Partial<Delivery>>(value);
  const a = useAction();
  const report = reports.find((r) => r.route === v.route);
  const pick = (r: Report) => set({ ...v, route: r.route!, name: r.name, format: r.formats.find((f) => f === v.format) ?? r.formats[0]!, ...(r.ask?.month ? { monthQuery: r.ask.month } : { monthQuery: undefined }), environment: undefined });
  const needEnv = report?.ask?.environment;
  const envChoices = envs.filter((e) => e.kind === "dataverse");
  const ready = !!v.route && !!v.format && (!needEnv || !!v.environment);
  return <Section title={value.id ? `Change ${value.name}` : "Add a delivery"}>
    {a.note}
    <div className="stack-form">
      <Field label="Report">
        <Choice list label="Report" value={report ? report.module + "/" + report.id : ""} placeholder="Choose a report" options={reports.map((r) => ({ value: r.module + "/" + r.id, label: r.name }))}
          onChange={(k) => { const r = reports.find((x) => x.module + "/" + x.id === k); if (r) pick(r); }} />
      </Field>
      {report && report.formats.length > 1 && <Field label="Format">
        <Choice label="Format" value={v.format ?? ""} options={report.formats.map((f) => ({ value: f, label: FORMAT_NAMES[f] ?? f }))} onChange={(f) => set({ ...v, format: f })} />
      </Field>}
      {needEnv && <Field label="Environment">
        <Choice list={envChoices.length > 6} label="Environment" value={v.environment?.id ?? ""} placeholder="Choose an environment" options={envChoices.map((e) => ({ value: e.id, label: e.name }))}
          onChange={(id) => { const e = envChoices.find((x) => x.id === id); if (e) set({ ...v, environment: { query: needEnv, id: e.id, name: e.name } }); }} />
      </Field>}
      <Field label="How often">
        <Choice label="How often" value={v.frequency ?? "weekly"} options={[{ value: "daily", label: "Daily" }, { value: "weekly", label: "Weekly" }, { value: "monthly", label: "Monthly" }]}
          onChange={(f) => set({ ...v, frequency: f as Delivery["frequency"], day: f === "monthly" ? Math.min(v.day ?? 1, 28) : Math.min(v.day ?? 1, 7) })} />
      </Field>
      {v.frequency === "weekly" && <Field label="Day">
        <Choice label="Day" value={String(v.day ?? 1)} options={DAYS.map((n, i) => ({ value: String(i + 1), label: n.slice(0, 3) }))} onChange={(x) => set({ ...v, day: Number(x) })} />
      </Field>}
      {v.frequency === "monthly" && <Field label="Day of the month (1 to 28)">
        <Input type="number" min={1} max={28} value={String(v.day ?? 1)} onChange={(_, x) => set({ ...v, day: Math.max(1, Math.min(28, Number(x.value) || 1)) })} />
      </Field>}
      <Field label="From (this PC's time)">
        <Choice list label="Hour" value={String(v.hour ?? 4)} options={Array.from({ length: 24 }, (_, h) => ({ value: String(h), label: hourText(h) }))} onChange={(x) => set({ ...v, hour: Number(x) })} />
      </Field>
      <Field label="Folder" hint={`Leave empty for ${defaultFolder}`}>
        <Input value={v.folder ?? ""} placeholder={defaultFolder} onChange={(_, x) => set({ ...v, folder: x.value || undefined })} />
      </Field>
      <Switch label={teams ? "Post a note in Teams" : "Post a note in Teams (set the channel below first)"} disabled={!teams} checked={!!v.teams && teams} onChange={(_, x) => set({ ...v, teams: x.checked })} />
      <Switch label="On" checked={v.on !== false} onChange={(_, x) => set({ ...v, on: x.checked })} />
      <div className="row-form">
        <Button appearance="primary" disabled={!ready || a.busy} onClick={() => a.run(async () => { await api("/api/delivery/save", { method: "PUT", body: v }); saved(); }, "")}>Save</Button>
        <Button onClick={close}>Cancel</Button>
      </div>
    </div>
  </Section>;
}
