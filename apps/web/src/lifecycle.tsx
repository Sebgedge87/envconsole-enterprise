/**
 * Backups & copies: an environment's backups, and through the change route a manual backup, a restore
 * from a backup, and a copy into a sandbox. Restores and copies always wait for approval; restoring
 * over production needs two approvers other than the person who asked.
 */
import { Button, Field, Input } from "@fluentui/react-components";
import { ArrowCounterclockwise20Regular, Copy20Regular, Save20Regular } from "@fluentui/react-icons";
import { useState } from "react";
import { Choice } from "./choice.js";
import { useReview } from "./dialog.js";
import { DataTable, Section, useChange, useEnvironment } from "./kit.js";
import { Head, NeedClient, State, useData, type PageProps } from "./pages.js";

interface Backup { label: string; at: string; expires?: string; notes?: string; by?: string; manual: boolean }
interface Answer { environment: { id: string; name: string; production: boolean }; backups: Backup[]; canChange: boolean }

const when = (iso?: string) => (iso ? new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "");

/** The Backups & copies page. */
export function LifecyclePage({ me, client }: Readonly<PageProps>) {
  const { env, list, picker, loading, error } = useEnvironment(client);
  const path = env ? `/api/lifecycle/backups?environment=${env.id}` : null;
  const backups = useData<Answer>(path);
  const review = useReview();
  const backup = useChange("/api/lifecycle/backup", backups.again);
  const restore = useChange("/api/lifecycle/restore", backups.again);
  const copy = useChange("/api/lifecycle/copy", backups.again);
  const [label, setLabel] = useState("");
  const [into, setInto] = useState("");
  const [copyType, setCopyType] = useState("MinimalCopy");
  if (!client) return <NeedClient me={me} />;
  const a = backups.data;
  const sandboxes = list.filter((e) => !e.production && e.id !== env?.id);
  const target = sandboxes.find((e) => e.id === into) ?? sandboxes[0];
  const restoreTo = (b: Backup) => review.open({
    title: `Restore ${env!.name}`, action: "Ask to restore", field: "Reason", required: true,
    detail: <>
      <p>This overwrites <strong>{env!.name}</strong> with the backup from {when(b.at)}{b.manual ? ` ("${b.label}")` : ""}. Everything changed since then in {env!.name} is lost.</p>
      <p>{env!.production ? "This is production: two people other than you must approve it on Approvals before it starts." : "It waits for approval on Approvals before it starts."} Microsoft then carries it out; the admin centre shows its progress.</p>
    </>,
    submit: (reason) => restore.send({ environment: env!.id, source: env!.id, restorePoint: b.at, reason })
  });
  return (
    <section>
      <Head crumb="Dataverse & Power Platform" title="Backups & copies" lede="See an environment's backups, take a manual backup, restore from a backup, or copy an environment into a sandbox. Every change goes through approval and the audit log; restoring over production needs two approvers." />
      <State loading={loading} error={error} empty={!env && "This client has no Dataverse environments yet."}>
        {picker}
        <State loading={backups.loading && !a} error={backups.error}>
          {a && <>
            <Section title={`Backups of ${a.environment.name}`} sub="System backups are taken by Microsoft; manual ones have a label. Restore overwrites this environment with the backup."
              actions={a.canChange ? <Button icon={<Save20Regular />} disabled={backup.busy} onClick={() => review.open({
                title: `Back up ${a.environment.name}`, action: "Take the backup", field: "Reason", required: a.environment.production,
                detail: <>
                  <Field label="Label" required><Input value={label} maxLength={100} placeholder="Before the December release" onChange={(_, d) => setLabel(d.value)} /></Field>
                  <p className="tile-sub">{a.environment.production ? "In production this waits for approval." : "It starts straight away."} Nothing in the environment changes.</p>
                </>,
                submit: async (reason) => { if (!label.trim()) throw new Error("Give the backup a label."); await backup.send({ environment: a.environment.id, label: label.trim(), ...(reason ? { reason } : {}) }); }
              })}>Take a manual backup</Button> : undefined}>
              {backup.outcome}{restore.outcome}
              {a.backups.length ? <DataTable label={`Backups of ${a.environment.name}`} rows={a.backups} rowKey={(b) => b.at} initialSort={{ key: "at", desc: true }} columns={[
                { key: "at", label: "Taken", value: (b) => b.at, render: (b) => when(b.at) },
                { key: "label", label: "Label", head: true, value: (b) => b.label },
                { key: "by", label: "By", value: (b) => b.by ?? "" },
                { key: "expires", label: "Kept until", value: (b) => b.expires ?? "", render: (b) => when(b.expires) },
                { key: "notes", label: "Notes", value: (b) => b.notes ?? "" },
                ...(a.canChange ? [{ key: "restore", label: "", width: "130px", value: () => "", render: (b: Backup) => <Button size="small" icon={<ArrowCounterclockwise20Regular />} disabled={restore.busy} onClick={() => restoreTo(b)}>Restore</Button> }] : [])
              ]} /> : <p className="tile-sub">No backups listed for this environment.</p>}
            </Section>
            {a.canChange && <Section title="Copy into a sandbox" sub={`Overwrite a sandbox with a copy of ${a.environment.name}. Copies never go into production.`}>
              {sandboxes.length ? <div className="report-form">
                <Field label="Sandbox to overwrite"><Choice label="Sandbox to overwrite" value={target?.id ?? ""} onChange={setInto} options={sandboxes.map((e) => ({ value: e.id, label: e.name }))} /></Field>
                <Field label="What to copy"><Choice label="What to copy" value={copyType} onChange={setCopyType} options={[{ value: "MinimalCopy", label: "Settings and customisations" }, { value: "FullCopy", label: "Everything, including data" }]} /></Field>
                <div className="row-form">
                  <Button appearance="primary" icon={<Copy20Regular />} disabled={copy.busy || !target} onClick={() => review.open({
                    title: `Copy ${a.environment.name} into ${target!.name}`, action: "Ask to copy", field: "Reason", required: true,
                    detail: <p>This overwrites <strong>{target!.name}</strong> with {copyType === "FullCopy" ? "everything in" : "the settings and customisations of"} {a.environment.name}. It waits for approval on Approvals; Microsoft then carries it out.</p>,
                    submit: (reason) => copy.send({ environment: target!.id, source: a.environment.id, copyType, reason })
                  })}>Copy</Button>
                </div>
                {copy.outcome}
              </div> : <p className="tile-sub">There's no other sandbox to copy into.</p>}
            </Section>}
          </>}
        </State>
      </State>
      {review.dialog}
    </section>
  );
}
