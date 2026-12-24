/**
 * Free up storage: what deleting old audit logs, finished system jobs, email attachments and plug-in
 * trace logs would free, and asking for it through the change route (always a reason and approval).
 */
import { Button, Checkbox, Field, Input } from "@fluentui/react-components";
import { Delete20Regular } from "@fluentui/react-icons";
import { useState } from "react";
import { useReview } from "./dialog.js";
import { DataTable, Section, useChange, useEnvironment } from "./kit.js";
import { Head, NeedClient, State, useData, type PageProps } from "./pages.js";

interface Cleanup { target: string; name: string; what: string; storage: string; older: number | null; over: boolean; total: number | null; tableMb: number | null; savingMb: number | null }
interface Answer { environment: { id: string; name: string; production: boolean }; before: string; minAgeDays: number; cleanups: Cleanup[]; canChange: boolean }

const STORAGE_WORDS: Record<string, string> = { log: "Log", database: "Database", file: "File" };
const daysAgo = (n: number) => { const d = new Date(); d.setDate(d.getDate() - n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const records = (c: Cleanup) => {
  if (c.over) return "over 50,000";
  return c.older === null ? "couldn't count" : c.older.toLocaleString("en-GB");
};
const saving = (c: Cleanup) => {
  if (c.savingMb !== null) return `about ${c.savingMb.toLocaleString("en-GB")} MB`;
  return c.tableMb === null ? "table not measured" : "not worked out";
};

/** The Free up storage page. */
export function StoragePage({ me, client }: Readonly<PageProps>) {
  const { env, picker, loading, error } = useEnvironment(client);
  const [before, setBefore] = useState(daysAgo(365));
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const path = env && /^\d{4}-\d{2}-\d{2}$/.test(before) ? `/api/storage/cleanup?environment=${env.id}&before=${before}` : null;
  const data = useData<Answer>(path);
  const review = useReview();
  const change = useChange("/api/storage/cleanup", data.again);
  if (!client) return <NeedClient me={me} />;
  const a = data.data;
  const chosen = a?.cleanups.filter((c) => picked.has(c.target)) ?? [];
  const total = chosen.reduce((n, c) => n + (c.savingMb ?? 0), 0);
  const toggle = (t: string, on: boolean) => setPicked((p) => { const n = new Set(p); if (on) n.add(t); else n.delete(t); return n; });
  return (
    <section>
      <Head crumb="Tenant" title="Free up storage" lede="See how much deleting old audit logs, finished system jobs, email attachments and plug-in trace logs would free, then ask for it. Deleting always needs a reason and approval, and can't be undone." />
      <State loading={loading} error={error} empty={!env && "This client has no Dataverse environments yet."}>
        {picker}
        <div className="report-form" style={{ marginBottom: 16 }}>
          <Field label="Delete records created before" hint={`At least ${a?.minAgeDays ?? 30} days ago.`}>
            <Input type="date" style={{ maxWidth: 220 }} value={before} max={daysAgo(30)} onChange={(_, d) => setBefore(d.value)} />
          </Field>
        </div>
        <State loading={data.loading && !a} error={data.error}>
          {a && <Section title={`What could be freed in ${a.environment.name}`} sub="Records are counted live. The saving is the share of the table's size that Microsoft last measured, so it's an estimate; the Capacity page shows the real change a day or two later.">
            <DataTable label="Clean-ups" rows={a.cleanups} rowKey={(c) => c.target} noExport columns={[
              ...(a.canChange ? [{ key: "pick", label: "", width: "48px", value: () => "", render: (c: Cleanup) => <Checkbox aria-label={`Choose ${c.name}`} checked={picked.has(c.target)} disabled={c.older === 0} onChange={(_, d) => toggle(c.target, !!d.checked)} /> }] : []),
              { key: "name", label: "What", head: true, value: (c) => c.name, render: (c) => <><strong>{c.name}</strong><div className="tile-sub">{c.what}</div></> },
              { key: "older", label: "Records before the date", value: (c) => c.older ?? -1, render: records },
              { key: "storage", label: "Storage", value: (c) => STORAGE_WORDS[c.storage] ?? c.storage },
              { key: "saving", label: "Expected saving", value: (c) => c.savingMb ?? -1, render: saving }
            ]} />
            {a.canChange && <div className="row-form">
              <Button appearance="primary" icon={<Delete20Regular />} disabled={!chosen.length || change.busy} onClick={() => review.open({
                title: `Free up storage in ${a.environment.name}`, action: "Ask to delete", field: "Reason", required: true,
                detail: <>
                  <p>Delete, from {a.environment.name}, everything created before {new Date(a.before).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}:</p>
                  <ul>{chosen.map((c) => <li key={c.target}>{c.name}: {records(c)} records, {saving(c)}</li>)}</ul>
                  <p>It waits for approval on Approvals. Audit logs go at once; the rest run as Dataverse bulk delete jobs, which you can follow on Background jobs. <strong>Deleted records can't be brought back.</strong></p>
                </>,
                submit: (reason) => change.send({ environment: a.environment.id, before: a.before, items: chosen.map((c) => ({ target: c.target, ...(c.older === null ? {} : { records: c.older }) })), reason })
              })}>Delete chosen{total ? ` (about ${Math.round(total).toLocaleString("en-GB")} MB)` : ""}</Button>
            </div>}
            {change.outcome}
          </Section>}
        </State>
      </State>
      {review.dialog}
    </section>
  );
}
