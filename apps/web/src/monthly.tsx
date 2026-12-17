/**
 * Monthly service: each month's technical audit per Dataverse environment and the client service
 * report made from it. Content follows the original's monthly audit and service report.
 */
import { Button, Field, Input } from "@fluentui/react-components";
import { ArrowDownload20Regular, Play20Regular } from "@fluentui/react-icons";
import { useState } from "react";
import { api, download } from "./api.js";
import { DataTable, Section } from "./kit.js";
import { Head, NeedClient, State, useAction, useData, type PageProps } from "./pages.js";

interface Audit {
  id: string; ranAt: string; errors: string[];
  health?: { score: number | null; label: string; red: number; amber: number; previousScore?: number | null };
  changes: { total?: number; counts?: { total: number } };
  signIns?: { activeUsers: number; signIns: number };
  storage?: { databaseMb: number; fileMb: number };
  pageLoad?: { p95Ms: number };
  improvements?: { fixed: number };
}
interface Row { id: string; name: string; production: boolean; audit: Audit | null; previous: Audit | null }

const lastMonth = () => { const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - 1); return d.toISOString().slice(0, 7); };
const n = (v?: number | null) => v == null ? "—" : v.toLocaleString("en-GB");
const changeCount = (a: Audit) => a.changes.counts?.total ?? a.changes.total;

/** The Monthly service page. */
export function MonthlyPage({ me }: Readonly<PageProps>) {
  if (!me.client) return <NeedClient me={me} />;
  return <Monthly me={me} />;
}

function Monthly({ me }: Readonly<{ me: PageProps["me"] }>) {
  const [month, setMonth] = useState(lastMonth());
  const { data, error, loading, again } = useData<{ month: string; environments: Row[] }>(`/api/monthly/audits?month=${month}`);
  const run = useAction();
  const dl = useAction();
  const done = data?.environments.filter((e) => e.audit).length ?? 0;
  const content = () => {
    if (run.busy) return "Auditing…";
    if (done) return "Audit again";
    return "Audit this month";
  };
  return <section>
    <Head crumb="Shared" title="Monthly service" lede="Each month's technical audit of every Dataverse environment, and the client service report made from it. The audit runs by itself on the 1st for the month just finished; run it now for any month. Reads only." />
    <div className="row-form">
      <Field label="Month"><Input type="month" value={month} max={lastMonth()} onChange={(_, d) => d.value && setMonth(d.value)} /></Field>
      <Button appearance="primary" icon={<Play20Regular />} disabled={run.busy}
        onClick={() => run.run(async () => { await api("/api/monthly/run", { method: "POST", body: { month } }); again(); }, "Audited.")}>{content()}</Button>
      <Button icon={<ArrowDownload20Regular />} disabled={!done || dl.busy} onClick={() => dl.run(() => download(`/api/monthly/report?month=${month}`, `service-report-${month}.docx`), "Downloaded.")}>Client service report</Button>
      <Button icon={<ArrowDownload20Regular />} disabled={!done || dl.busy} onClick={() => dl.run(() => download(`/api/monthly/workbook?month=${month}`, `monthly-audit-${month}.xlsx`), "Downloaded.")}>Technical audit (Excel)</Button>
    </div>
    {run.note}{dl.note}
    <State loading={loading} error={error}>
      <Section title={`Audits for ${new Date(month + "-01T00:00:00Z").toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" })}`}
        sub={`${done} of ${data?.environments.length ?? 0} environments audited. A dash means that part couldn't be read; open the audit's notes for why.`} flush>
        <DataTable viewOwner={me} label="Monthly audits" rows={data?.environments ?? []} rowKey={(r) => r.id} empty="No Dataverse environments." columns={[
          { key: "name", label: "Environment", head: true, value: (r) => r.name, render: (r) => <>{r.name}{r.production && <span className="chip">Production</span>}</> },
          { key: "score", label: "Health score", numeric: true, value: (r) => r.audit?.health?.score ?? -1, render: (r) => !r.audit ? "Not audited" :
            <>{n(r.audit.health?.score)}{r.previous?.health?.score != null && r.audit.health?.score != null && <span className="tile-sub"> ({r.audit.health.score - r.previous.health.score >= 0 ? "+" : ""}{r.audit.health.score - r.previous.health.score})</span>}</> },
          { key: "red", label: "Red · amber", value: (r) => r.audit?.health ? `${r.audit.health.red} · ${r.audit.health.amber}` : "—" },
          { key: "changes", label: "Changes", numeric: true, value: (r) => (r.audit && changeCount(r.audit)) ?? -1, render: (r) => r.audit ? n(changeCount(r.audit)) : "—" },
          { key: "users", label: "Active users", numeric: true, value: (r) => r.audit?.signIns?.activeUsers ?? -1, render: (r) => n(r.audit?.signIns?.activeUsers) },
          { key: "db", label: "Database (MB)", numeric: true, value: (r) => r.audit?.storage?.databaseMb ?? -1, render: (r) => n(r.audit?.storage?.databaseMb) },
          { key: "p95", label: "Page load (95%)", numeric: true, value: (r) => r.audit?.pageLoad?.p95Ms ?? -1, render: (r) => r.audit?.pageLoad ? `${(r.audit.pageLoad.p95Ms / 1000).toFixed(1)} s` : "—" },
          { key: "fixed", label: "Fixed", numeric: true, value: (r) => r.audit?.improvements?.fixed ?? -1, render: (r) => n(r.audit?.improvements?.fixed) },
          { key: "notes", label: "Notes", value: (r) => r.audit?.errors.join(" ") ?? "", render: (r) => {
            if (r.audit?.errors.length) return <details><summary>{r.audit.errors.length} missing</summary><ul>{r.audit.errors.map((e) => <li key={e}>{e}</li>)}</ul></details>;
            if (r.audit) return "Complete";
            return "—";
          } }
        ]} />
      </Section>
    </State>
  </section>;
}
