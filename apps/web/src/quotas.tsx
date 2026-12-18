/**
 * Quotas & limits: every limit the console can see for the client, fullest first, with a share-used
 * bar, the level (amber from 80%, red from 95%) and a 30-day trend. Reads only.
 */
import { Button } from "@fluentui/react-components";
import { ArrowSync20Regular } from "@fluentui/react-icons";
import { useState } from "react";
import { api } from "./api.js";
import { BarChart, Sparkline } from "./charts.js";
import { DataTable, Section } from "./kit.js";
import { Head, NeedClient, State, useAction, useData, type PageProps } from "./pages.js";

interface Quota { id: string; area: string; name: string; used: number; limit?: number; unit: string; pct?: number; level: "red" | "amber" | "ok"; route: string; note?: string }
interface Answer { check: { at: string; quotas: Quota[]; errors: { source: string; error: string }[] } | null; trend: Record<string, { date: string; pct: number }[]>; canCheck?: boolean }

const LEVEL = { red: ["bad", "Red"], amber: ["warn", "Amber"], ok: ["ok", "OK"] } as const;
const TONE = { red: "bad", amber: "warn", ok: "good" } as const;
const n = (v: number) => v.toLocaleString("en-GB");

/** The Quotas & limits page. */
export function QuotasPage({ me, client }: Readonly<PageProps>) {
  const { data: got, loading, error } = useData<Answer>(client ? "/api/quotas/latest" : null);
  const [fresh, setFresh] = useState<Answer>();
  const check = useAction();
  if (!client) return <NeedClient me={me} />;
  const d = fresh ?? got;
  const c = d?.check ?? undefined;
  const sized = c?.quotas.filter((q) => q.pct !== undefined) ?? [];
  return <section>
    <Head crumb="Health & monitoring" title="Quotas & limits" lede="Every limit the console can see for this client in one list: Dataverse storage, other Power Platform capacity, licences, Business Central storage, Customer Insights – Journeys quotas, and where Microsoft has throttled the console. Amber from 80% used, red from 95%. The daily check keeps a trend and passes anything over 80% to Alerts. Reads only." />
    <div className="row-form wrap">
      {d?.canCheck && <Button appearance="primary" icon={<ArrowSync20Regular />} disabled={check.busy} onClick={() => check.run(async () => setFresh(await api<Answer>("/api/quotas/check", { method: "POST", body: {} })), "Checked.")}>{check.busy ? "Checking…" : "Check now"}</Button>}
      {check.note}
    </div>
    <State loading={loading && !fresh} error={fresh ? "" : error}>
      {d && !c && <Section title="Not checked yet"><p className="tile-sub">Choose <strong>Check now</strong>, or wait for the daily check. Capacity needs the Power Platform administrator role; licences need Organization.Read.All in Microsoft Graph.</p></Section>}
      {c && <>
        <div className="tiles">
          <div className="tile"><div className="tile-label">Red</div><div className="tile-value">{c.quotas.filter((q) => q.level === "red").length}</div><div className="tile-sub">95% used or more</div></div>
          <div className="tile"><div className="tile-label">Amber</div><div className="tile-value">{c.quotas.filter((q) => q.level === "amber").length}</div><div className="tile-sub">80% used or more, or throttled</div></div>
          <div className="tile"><div className="tile-label">Limits checked</div><div className="tile-value">{c.quotas.length}</div><div className="tile-sub">Checked {new Date(c.at).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}</div></div>
        </div>
        {c.errors.length > 0 && <div className="banner warn" role="status"><strong>Not read:</strong> {c.errors.map((e) => `${e.source} (${e.error})`).join("; ")}</div>}
        {sized.length > 0 && <Section title="Share used" sub="Fullest first.">
          <BarChart label="Share of each limit used" rows={sized.slice(0, 12).map((q) => ({ name: q.name, v: q.pct!, tone: TONE[q.level] }))} format={(v) => `${v}%`} />
        </Section>}
        <Section title="Every limit" flush>
          <DataTable viewOwner={me} label="Quotas and limits" rows={c.quotas} rowKey={(q) => q.id} empty="No limits were read."
            columns={[
              { key: "level", label: "Level", value: (q) => ["red", "amber", "ok"].indexOf(q.level), render: (q) => <span className={`chip ${LEVEL[q.level][0]}`}>{LEVEL[q.level][1]}</span> },
              { key: "area", label: "Area", value: (q) => q.area },
              { key: "name", label: "Limit", head: true, value: (q) => q.name, render: (q) => <><a href={q.route}>{q.name}</a>{q.note && <div className="tile-sub">{q.note}</div>}</> },
              { key: "used", label: "Used", value: (q) => q.used, render: (q) => `${n(q.used)} ${q.unit}`.trim() },
              { key: "limit", label: "Limit", value: (q) => q.limit ?? -1, render: (q) => (q.limit === undefined ? <span className="muted">No limit</span> : `${n(q.limit)} ${q.unit}`.trim()) },
              { key: "pct", label: "% used", value: (q) => q.pct ?? -1, render: (q) => (q.pct === undefined ? "" : `${q.pct}%`) },
              { key: "trend", label: "30 days", value: (q) => (d!.trend[q.id] ?? []).length, render: (q) => ((d!.trend[q.id] ?? []).length > 1 ? <Sparkline label={`${q.name}, share used`} tone={TONE[q.level]} points={d!.trend[q.id]!.map((p) => ({ at: p.date, v: p.pct }))} /> : <span className="muted">Builds daily</span>) }
            ]} />
        </Section>
      </>}
    </State>
  </section>;
}
