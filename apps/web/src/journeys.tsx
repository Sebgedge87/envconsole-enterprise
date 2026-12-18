/**
 * Customer Insights – Journeys: for each environment with it installed, what needs attention, then
 * journeys, messages, segments, triggers, compliance, consent and sending domains. Reads only;
 * checking keeps the result in the console.
 */
import { Button } from "@fluentui/react-components";
import { ArrowSync20Regular } from "@fluentui/react-icons";
import { useState } from "react";
import { api } from "./api.js";
import { Choice } from "./choice.js";
import { DataTable, Section } from "./kit.js";
import { Head, NeedClient, State, useAction, useData, type PageProps } from "./pages.js";

interface Row { id: string; name: string; status: string; modified?: string; start?: string; end?: string; used?: number; limit?: number }
interface Part { id: string; label: string; table?: string; missing?: boolean; error?: string; total: number; truncated?: boolean; byStatus: Record<string, number>; rows: Row[] }
interface Finding { level: "red" | "amber"; part: string; name: string; message: string }
interface Env { envId: string; env: string; installed: boolean; error?: string; parts: Part[]; findings: Finding[] }
interface Answer { check: { at: string; environments: Env[] } | null; canCheck?: boolean }

const day = (d?: string) => (d ? new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "");
const tone = (status: string) => {
  if (/error|fail/i.test(status)) return "bad";
  if (/stop|paus|suspend|pending|not/i.test(status)) return "warn";
  if (/live|running|published|active|authenticated|verified/i.test(status)) return "ok";
  return "";
};
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

/** One part's rows (or its count, or why it isn't there). */
function PartView({ part, me }: Readonly<{ part: Part; me: PageProps["me"] }>) {
  const counts = Object.entries(part.byStatus).sort((a, b) => b[1] - a[1]);
  const sub = part.missing ? "Not in this environment's version." : part.error ? `Couldn't read: ${part.error}` : `${part.total.toLocaleString("en-GB")} row${part.total === 1 ? "" : "s"}${part.truncated ? " (the latest 500)" : ""}${counts.length ? ": " + counts.map(([s, n]) => `${n} ${s}`).join(", ") : ""}.`;
  if (part.missing || part.error || part.id === "consent" || !part.rows.length) return <Section title={part.label} sub={sub}>{part.id === "consent" && !part.missing && !part.error ? <p className="tile-sub">Consent rows are counted, not listed.</p> : <></>}</Section>;
  const quota = part.id === "quota", journey = part.id === "journey";
  return <Section title={part.label} sub={sub} flush>
    <DataTable viewOwner={me} label={part.label} rows={part.rows} rowKey={(r) => r.id || r.name} pageSize={25} initialSort={{ key: "modified", desc: true }}
      columns={[
        { key: "name", label: "Name", head: true, value: (r) => r.name },
        { key: "status", label: "Status", value: (r) => r.status, render: (r) => <span className={`chip ${tone(r.status)}`}>{r.status}</span> },
        ...(journey ? [
          { key: "start", label: "Starts", value: (r: Row) => r.start ?? "", render: (r: Row) => day(r.start) },
          { key: "end", label: "Ends", value: (r: Row) => r.end ?? "", render: (r: Row) => day(r.end) || <span className="muted">No end date</span> }
        ] : []),
        ...(quota ? [
          { key: "used", label: "Used", value: (r: Row) => r.used ?? 0 },
          { key: "limit", label: "Limit", value: (r: Row) => r.limit ?? 0 },
          { key: "pct", label: "% used", value: (r: Row) => (r.limit ? Math.round(((r.used ?? 0) / r.limit) * 100) : 0) }
        ] : []),
        { key: "modified", label: "Last changed", value: (r) => r.modified ?? "", render: (r) => day(r.modified) }
      ]} />
  </Section>;
}

/** The Customer Insights – Journeys page. */
export function JourneysPage({ me, client }: Readonly<PageProps>) {
  const { data: got, loading, error } = useData<Answer>(client ? "/api/journeys/latest" : null);
  const [fresh, setFresh] = useState<Answer>();
  const [pick, setPick] = useState("");
  const check = useAction();
  if (!client) return <NeedClient me={me} />;
  const d = fresh ?? got;
  const envs = d?.check?.environments ?? [];
  const on = envs.filter((e) => e.installed);
  const env = on.find((e) => e.envId === pick) ?? on[0];
  const without = envs.filter((e) => !e.installed);
  return <section>
    <Head crumb="Apps & automation" title="Customer Insights – Journeys" lede="Journeys, emails, text and push messages, segments, triggers, compliance profiles, consent and sending domains in each environment with Customer Insights – Journeys, and what needs attention: errors, journeys ending soon or recently stopped, domains not authenticated and quotas near their limit. The daily check passes findings to Alerts. Reads only." />
    <div className="row-form wrap">
      {d?.canCheck && <Button appearance="primary" icon={<ArrowSync20Regular />} disabled={check.busy} onClick={() => check.run(async () => setFresh({ ...(await api<Answer>("/api/journeys/check", { method: "POST", body: {} })), canCheck: true }), "Checked.")}>{check.busy ? "Checking…" : "Check now"}</Button>}
      {check.note}
    </div>
    <State loading={loading && !fresh} error={fresh ? "" : error}>
      {d && !d.check && <Section title="Not checked yet"><p className="tile-sub">Choose <strong>Check now</strong>, or wait for the daily check. The account needs read access to the marketing tables in each environment.</p></Section>}
      {d?.check && !on.length && <Section title="Not installed"><p className="tile-sub">Customer Insights – Journeys wasn't found in any environment of this client. Checked {day(d.check.at)}.</p></Section>}
      {env && <>
        {on.length > 1 && <div className="row-form wrap"><Choice label="Environment" value={env.envId} onChange={setPick} options={on.map((e) => ({ value: e.envId, label: e.env }))} /></div>}
        <div className="tiles">
          <div className="tile"><div className="tile-label">Needs attention</div><div className="tile-value">{env.findings.length}</div><div className="tile-sub">{env.findings.filter((f) => f.level === "red").length} red, {env.findings.filter((f) => f.level === "amber").length} amber</div></div>
          {env.parts.filter((p) => ["journey", "email", "segment"].includes(p.id)).map((p) => <div className="tile" key={p.id}><div className="tile-label">{p.label}</div><div className="tile-value">{p.missing ? "—" : p.total}</div><div className="tile-sub">{Object.entries(p.byStatus).slice(0, 3).map(([s, n]) => `${n} ${s}`).join(", ") || "None"}</div></div>)}
        </div>
        <p className="tile-sub">Checked {new Date(d!.check!.at).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}.{without.length ? ` Not installed in ${without.map((e) => e.env).join(", ")}.` : ""}</p>
        <Section title="What needs attention" flush>
          <DataTable viewOwner={me} label="Customer Insights – Journeys findings" rows={env.findings.map((f, i) => ({ ...f, i }))} rowKey={(f) => String(f.i)} empty="Nothing needs attention."
            columns={[
              { key: "level", label: "Level", value: (f) => (f.level === "red" ? 0 : 1), render: (f) => <span className={`chip ${f.level === "red" ? "bad" : "warn"}`}>{f.level === "red" ? "Red" : "Amber"}</span> },
              { key: "part", label: "Area", value: (f) => env.parts.find((p) => p.id === f.part)?.label ?? f.part },
              { key: "name", label: "Name", head: true, value: (f) => f.name },
              { key: "message", label: "What", value: (f) => f.message }
            ]} />
        </Section>
        {env.parts.map((p) => <PartView key={p.id} part={p} me={me} />)}
      </>}
    </State>
  </section>;
}
