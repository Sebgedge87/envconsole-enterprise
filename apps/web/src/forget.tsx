/**
 * Right to be forgotten: choose one person (a record and the records hanging off it) or whole tables,
 * tick the columns that hold personal data, give a seed, preview, then anonymise through the change
 * route. The preview shows made-up values only; current values never reach the browser.
 */
import { Button, Checkbox, Field, Input, Textarea } from "@fluentui/react-components";
import { Add20Regular, ArrowShuffle20Regular, Delete20Regular, Eye20Regular, PersonDelete20Regular } from "@fluentui/react-icons";
import { useEffect, useState } from "react";
import { api } from "./api.js";
import { Choice } from "./choice.js";
import { Labelled } from "./dataversearea.js";
import { ActionDialog } from "./dialog.js";
import { Section, useEnvironment, type ChangeAnswer } from "./kit.js";
import { Head, NeedClient, State, useAction, useData, type PageProps } from "./pages.js";
import { notify } from "./progress.js";

const CRUMB = "Dataverse & Power Platform";
type Kind = "email" | "phone" | "name" | "text" | "memo" | "date" | "number";
interface FieldInfo { name: string; display: string; kind: Kind; max?: number; suggested: boolean }
interface Part { key: string; table: string; parentKey?: string; lookup?: string; fields?: Record<string, { kind: Kind; max?: number }> }
type Style = "marked" | "realistic" | "blank";
interface SeedUse { seed: string; style: Style; at: string; environment: string; records: number; by: string }
const STYLES: { value: Style; label: string; hint: string }[] = [
  { value: "marked", label: "Marked", hint: "Easy to spot as anonymised: Anon 3ee83d, anon-…@example.invalid, +00 0000 …" },
  { value: "realistic", label: "Realistic", hint: "Fictional but lifelike: names from a made-up list, …@example.invalid, +44 7700 900… (a range kept for drama)." },
  { value: "blank", label: "Blank", hint: "Every ticked column is emptied." }
];
type AuditChoice = "delete" | "keep" | "only";
const AUDIT: { value: AuditChoice; label: string; hint: string }[] = [
  { value: "delete", label: "Delete after anonymising", hint: "For audited tables, each record's Dataverse audit history is deleted straight after its columns are replaced, including the audit row the update itself writes with the old values." },
  { value: "keep", label: "Keep", hint: "Audit history is left alone, for example under a legal hold. It still holds the old values, so the request isn't complete until it is deleted." },
  { value: "only", label: "Audit history only", hint: "Changes no columns. Deletes the audit history of every record found on audited tables: use it for people anonymised before, or when an earlier deletion failed." }
];
interface AuditSettings { on: boolean; retentionDays?: number }
const keptFor = (a: AuditSettings) => {
  if (a.retentionDays === undefined) return "";
  if (a.retentionDays < 0) return ", and the log is kept forever";
  return `, and the log is kept for ${a.retentionDays.toLocaleString()} days`;
};
interface Related { relationship: string; table: string; lookup: string }
interface Preview {
  environment: { id: string; name: string; production: boolean }; total: number; starting?: number; overLimit: boolean;
  audit: { choice: AuditChoice; on?: boolean; retentionDays?: number; tables: string[]; records: number };
  tables: { key: string; table: string; display: string; records: number; alreadyDone: number; capped: boolean; audited: boolean; columns: { name: string; kind: Kind; records: number }[]; sample: { id: string; after: Record<string, string | null> }[] }[];
}

const KIND_LABEL: Record<Kind, string> = { email: "email", phone: "phone", name: "name", text: "text", memo: "cleared", date: "1900-01-01", number: "emptied" };
const newSeed = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => "abcdefghjkmnpqrstuvwxyz23456789"[b % 31]).join("");
const depth = (parts: Part[], p: Part): number => (p.parentKey ? 1 + depth(parts, parts.find((x) => x.key === p.parentKey)!) : 0);
let counter = 0;

/** One table in the request: its columns as tick boxes, suggested personal-data columns ticked. */
function PartCard({ part, parts, env, person, tables, update, remove, add }: Readonly<{
  part: Part; parts: Part[]; env: string; person: boolean; tables: Map<string, string>;
  update: (p: Part) => void; remove?: () => void; add: (p: Part) => void;
}>) {
  const fields = useData<{ fields: FieldInfo[] }>(`/api/forget/fields?environment=${env}&table=${part.table}`);
  const [adding, setAdding] = useState(false);
  const related = useData<{ related: Related[] }>(adding ? `/api/forget/related?environment=${env}&table=${part.table}` : null);
  const list = fields.data?.fields ?? [];
  useEffect(() => {
    if (fields.data && !part.fields) update({ ...part, fields: Object.fromEntries(list.filter((f) => f.suggested).map((f) => [f.name, { kind: f.kind, ...(f.max ? { max: f.max } : {}) }])) });
  }, [fields.data]);
  const chosen = part.fields ?? {};
  const toggle = (f: FieldInfo, on: boolean) => {
    const next = { ...chosen };
    if (on) next[f.name] = { kind: f.kind, ...(f.max ? { max: f.max } : {}) };
    else delete next[f.name];
    update({ ...part, fields: next });
  };
  const parent = part.parentKey ? parts.find((p) => p.key === part.parentKey) : undefined;
  const [showAll, setShowAll] = useState(false);
  const shown = showAll ? list : list.filter((f) => f.suggested || chosen[f.name]);
  return (
    <Section title={tables.get(part.table) ?? part.table}
      sub={<><span className="mono">{part.table}</span>{parent && <> · linked to {tables.get(parent.table) ?? parent.table} through <span className="mono">{part.lookup}</span></>} · {Object.keys(chosen).length} column{Object.keys(chosen).length === 1 ? "" : "s"} ticked</>}
      actions={remove && <Button size="small" icon={<Delete20Regular />} onClick={remove}>Remove</Button>}>
      <State loading={fields.loading && !fields.data} error={fields.error}>
        <div className="forget-fields">
          {shown.map((f) => (
            <Checkbox key={f.name} checked={!!chosen[f.name]} onChange={(_, d) => toggle(f, !!d.checked)}
              label={<>{f.display !== f.name && <>{f.display} </>}<span className={f.display !== f.name ? "tile-sub mono" : "mono"}>{f.name}</span> <span className="chip">{KIND_LABEL[f.kind]}</span></>} />
          ))}
        </div>
        {!shown.length && <p className="tile-sub">No column looks like personal data. Show every column to choose.</p>}
        <div className="row-form">
          <Button size="small" appearance="subtle" onClick={() => setShowAll(!showAll)}>{showAll ? "Only suggested columns" : `Show every column (${list.length})`}</Button>
          {person && depth(parts, part) < 2 && !adding && <Button size="small" icon={<Add20Regular />} onClick={() => setAdding(true)}>Add a related table</Button>}
        </div>
        {adding && (
          <State loading={related.loading && !related.data} error={related.error}>
            <Labelled label="Records that point at this one" value="" list placeholder="Type to find a related table"
              onChange={(v) => { const r = (related.data?.related ?? [])[Number(v)]; if (r) { add({ key: `p${++counter}`, table: r.table, parentKey: part.key, lookup: r.lookup }); setAdding(false); } }}
              options={(related.data?.related ?? []).map((r, i) => ({ value: String(i), label: `${tables.get(r.table) ?? r.table} (${r.table}) through ${r.lookup}` }))} />
          </State>
        )}
      </State>
    </Section>
  );
}

/** What the seed and style make, for one made-up contact, updating as they change. */
function Examples({ seed, style }: Readonly<{ seed: string; style: Style }>) {
  const [shown, setShown] = useState<{ column: string; value: string | null }[]>();
  const [error, setError] = useState("");
  const ok = seed.trim().length >= 8;
  useEffect(() => {
    if (!ok) return setShown(undefined);
    let live = true;
    const t = setTimeout(() => {
      api<{ examples: { column: string; value: string | null }[] }>(`/api/forget/examples?seed=${encodeURIComponent(seed.trim())}&style=${style}`)
        .then((r) => { if (live) { setShown(r.examples); setError(""); } }, (e) => live && setError((e as Error).message));
    }, 300);
    return () => { live = false; clearTimeout(t); };
  }, [seed, style, ok]);
  if (!ok) return <p className="tile-sub">Give 8 or more characters to see examples.</p>;
  if (error) return <p className="tile-sub">{error}</p>;
  return (
    <div className="forget-examples" aria-label="Examples for this seed">
      <div className="tile-sub">For example, a contact would get:</div>
      <dl>{(shown ?? []).map((x) => {
        const content2 = () => {
          if (x.value === null) return <em>empty</em>;
          if (x.value === "") return <em>cleared</em>;
          return x.value;
        };
        return <div key={x.column}><dt className="mono">{x.column}</dt><dd>{content2()}</dd></div>;
      })}</dl>
    </div>
  );
}

/** The Right to be forgotten page. */
export function ForgetPage({ me, client }: Readonly<PageProps>) {
  const { env, picker, loading, error } = useEnvironment(client);
  const tables = useData<{ audit?: AuditSettings; tables: { table: string; display: string; audited: boolean }[] }>(env ? `/api/forget/tables?environment=${env.id}` : null);
  const names = new Map((tables.data?.tables ?? []).map((t) => [t.table, t.display]));
  const [mode, setMode] = useState<"person" | "tables">("person");
  const [parts, setParts] = useState<Part[]>([]);
  const [how, setHow] = useState<"email" | "id" | "fetchXml">("email");
  const [style, setStyle] = useState<Style>("marked");
  const [audit, setAudit] = useState<AuditChoice>("delete");
  const used = useData<{ seeds: SeedUse[] }>(client ? "/api/forget/seeds" : null);
  const [who, setWho] = useState("");
  const [seed, setSeed] = useState(newSeed);
  const [preview, setPreview] = useState<Preview>();
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState("");
  const [confirm, setConfirm] = useState("");
  const [answer, setAnswer] = useState<ChangeAnswer>();
  const look = useAction();
  const go = useAction();
  useEffect(() => { setParts([]); setPreview(undefined); setAnswer(undefined); }, [env?.id, mode]);
  useEffect(() => setPreview(undefined), [parts, who, how, seed, style, audit]);
  if (!client) return <NeedClient me={me} />;
  const body = () => ({
    mode, environment: env!.id, seed, style, auditHistory: audit,
    ...(mode === "person" ? { parent: { table: parts[0]?.table, [how]: who.trim() } } : {}),
    tables: parts.map((p) => ({ key: p.key, table: p.table, ...(p.parentKey ? { parentKey: p.parentKey, lookup: p.lookup } : {}), fields: Object.entries(p.fields ?? {}).map(([name, f]) => ({ name, ...f })) }))
  });
  const only = audit === "only";
  const audited = (tables.data?.tables ?? []).filter((t) => t.audited);
  const ready = parts.length > 0 && parts.every((p) => only || Object.keys(p.fields ?? {}).length) && seed.trim().length >= 8 && (mode === "tables" || who.trim());
  const run = () => go.run(async () => {
    const a = await api<ChangeAnswer>("/api/forget/run", { method: "POST", body: { ...body(), reason, ...(env!.production ? { confirm } : {}) } });
    setAnswer(a);
    setAsking(false);
    if (a.status === "approval-needed") { dispatchEvent(new Event("ece-approvals")); notify(`Anonymising in ${env!.name} is waiting for approval.`, "info", "#/admin/approvals"); }
    if (a.status === "applied") {
      const bad = a.results.filter((r) => !r.ok).length, verb = only ? "Cleared the audit history of" : "Anonymised";
      notify(bad ? `${verb} ${a.results.length - bad} records in ${env!.name}; ${bad} didn't work.` : `${verb} ${a.results.length} records in ${env!.name}.`, bad ? "error" : "success", "#/forget");
      setPreview(undefined);
    }
  }, "Sent.");
  const tableOptions = (tables.data?.tables ?? []).map((t) => ({ value: t.table, label: `${t.display} (${t.table})` }));
  const add = (p: Part) => setParts((xs) => [...xs, p]);
  const upd = (p: Part) => setParts((xs) => xs.map((x) => (x.key === p.key ? p : x)));
  const drop = (key: string) => setParts((xs) => { const gone = new Set([key]); let n = 0; while (n !== gone.size) { n = gone.size; xs.forEach((x) => x.parentKey && gone.has(x.parentKey) && gone.add(x.key)); } return xs.filter((x) => !gone.has(x.key)); });
  return (
    <section>
      <Head crumb={CRUMB} title="Right to be forgotten" lede="Replace a person's data, or whole columns, with made-up values. Preview first: it only reads. Anonymising goes through the change route, always with a reason, and waits for approval in production." />
      <State loading={loading} error={error} empty={!env && "This client has no Dataverse environments yet."}>
        {picker}
        <Section title="What to anonymise">
          <Choice label="Anonymise" value={mode} onChange={(v) => setMode(v as typeof mode)} options={[{ value: "person", label: "One person" }, { value: "tables", label: "Whole tables" }]} />
          <State loading={tables.loading && !tables.data} error={tables.error}>
            {mode === "person" && !parts.length && <Labelled label="The person's table" value="" list placeholder="Contact, lead, account…" onChange={(t) => add({ key: "p0", table: t })} options={tableOptions} />}
            {mode === "person" && parts.length > 0 && (
              <div className={how === "fetchXml" ? "forget-who" : "row-form"}>
                <Choice label="Find them by" value={how} onChange={(v) => { setHow(v as typeof how); setWho(""); }} options={[{ value: "email", label: "Email address" }, { value: "id", label: "Record GUID" }, { value: "fetchXml", label: "FetchXML" }]} />
                {(() => {
                  if (how === "fetchXml") return <Field label={`FetchXML for ${names.get(parts[0]!.table) ?? parts[0]!.table}`} hint="Its filters choose the records; columns and sorting are ignored. Up to 1,000 records per run: run again for more." className="grow">
                      <Textarea className="table-list" rows={6} value={who} onChange={(_, d) => setWho(d.value)} placeholder={`<fetch><entity name="${parts[0]!.table}"><filter><condition attribute="statecode" operator="eq" value="1"/><condition attribute="modifiedon" operator="olderthan-x-years" value="7"/></filter></entity></fetch>`} />
                    </Field>;
                  return <Field label={how === "email" ? "Email address (emailaddress1)" : "Record GUID, or paste the record's link"} className="grow">
                      <Input value={who} onChange={(_, d) => setWho(d.value)} placeholder={how === "email" ? "sam@example.com" : "00000000-0000-0000-0000-000000000000"} />
                    </Field>;
                })()}
              </div>
            )}
            {mode === "tables" && <Labelled label="Add a table" value="" list placeholder="Type to find a table" onChange={(t) => !parts.some((p) => p.table === t) && add({ key: `p${++counter}`, table: t })} options={tableOptions} />}
          </State>
          <div className="forget-seed">
            <div>
              <Choice label="Made-up values" value={style} onChange={(v) => setStyle(v as Style)} options={STYLES.map(({ value, label }) => ({ value, label }))} />
              <p className="tile-sub">{STYLES.find((x) => x.value === style)!.hint}</p>
              <Labelled label="Earlier seeds" value="" list placeholder={(used.data?.seeds ?? []).length ? "Use a seed from an earlier run" : "No earlier seeds yet"}
                onChange={(v) => { const u = used.data?.seeds[Number(v)]; if (u) { setSeed(u.seed); setStyle(u.style); } }}
                options={(used.data?.seeds ?? []).map((u, i) => ({ value: String(i), label: `${u.seed} · ${STYLES.find((x) => x.value === u.style)?.label ?? u.style} · ${u.environment} · ${u.records.toLocaleString()} records · ${new Date(u.at).toLocaleDateString(undefined, { day: "numeric", month: "short" })}` }))} />
              <div className="row-form">
                <Field label="Seed" hint="The same seed and style give the same made-up values. Keep it if you may need to repeat a run." className="grow">
                  <Input value={seed} onChange={(_, d) => setSeed(d.value)} className="mono" />
                </Field>
                <Button icon={<ArrowShuffle20Regular />} onClick={() => setSeed(newSeed())}>Generate</Button>
              </div>
            </div>
            <Examples seed={seed} style={style} />
          </div>
        </Section>
        {tables.data && (
          <Section title="Audit history" sub="Anonymising changes current values only. Dataverse auditing keeps the old ones, so for audited tables the audit history has to go too.">
            <Choice label="Audit history of the records" value={audit} onChange={(v) => setAudit(v as AuditChoice)} options={AUDIT.map(({ value, label }) => ({ value, label }))} />
            <p className="tile-sub">{AUDIT.find((x) => x.value === audit)!.hint}</p>
            <p className={audited.length && audit === "keep" ? "banner warn" : "tile-sub"}>{(() => {
              const a = tables.data.audit;
              if (a && !a.on) return `Auditing is off in ${env?.name ?? "this environment"}, so no new audit history is written. History written while it was on stays until it is deleted or reaches its retention date.`;
              const settings = a ? `Auditing is on in ${env?.name ?? "this environment"}${keptFor(a)}. ` : "";
              if (!audited.length) return `${settings}No table has auditing turned on.`;
              return `${settings}${audited.length} table${audited.length === 1 ? " is" : "s are"} audited: ${audited.map((t) => t.display).join(", ")}.`;
            })()}</p>
            <p className="tile-sub">Deleting audit history needs the Delete Audit Record Change History privilege (System Administrator has it). Older history can also be removed in bulk by date in the Power Platform admin centre (Settings › Audit and logs › Audit log management), and the retention period there decides how long new history stays.</p>
          </Section>
        )}
        {env && parts.map((p) => (
          <PartCard key={p.key} part={p} parts={parts} env={env.id} person={mode === "person"} tables={names} update={upd} add={add} {...(mode === "tables" || p.parentKey ? { remove: () => drop(p.key) } : { remove: () => setParts([]) })} />
        ))}
        {parts.length > 0 && (
          <div className="row-form">
            <Button appearance="primary" icon={<Eye20Regular />} disabled={!ready || look.busy} onClick={() => look.run(async () => setPreview(await api<Preview>("/api/forget/preview", { method: "POST", body: body() })), "Previewed.")}>{look.busy ? "Reading…" : "Preview"}</Button>
            {!ready && <span className="tile-sub">Choose {mode === "person" ? "the person, " : ""}{only ? "the tables" : "at least one column in every table"}, and a seed of 8 or more characters.</span>}
          </div>
        )}
        {look.note}
        {preview && (
          <Section title={`${preview.total.toLocaleString()} record${preview.total === 1 ? "" : "s"} ${only ? "with audit history to delete" : "to anonymise"} in ${preview.environment.name}`}
            sub={`${(() => {
              if (mode === "person" && how === "fetchXml" && preview.starting !== undefined) return "The FetchXML found " + preview.starting.toLocaleString() + " " + (preview.tables[0]?.display ?? "record") + " record" + (preview.starting === 1 ? "" : "s") + ". ";
              return "";
            })()}${only ? "No columns change." : "Shows the made-up values only. Columns already empty or anonymised are left alone."}`}
            actions={<Button appearance="primary" icon={<PersonDelete20Regular />} disabled={!preview.total} onClick={() => { setAnswer(undefined); setConfirm(""); setAsking(true); }}>{only ? "Delete audit history…" : "Anonymise…"}</Button>}>
            {preview.overLimit && <p className="banner warn">More than one run can take (5,000 records, 1,000 FetchXML matches, or 500 related records per record). This run covers the first ones; run it again for the rest.</p>}
            {preview.tables.map((t) => (
              <div key={t.key} className="forget-preview">
                <h3>{t.display} <span className="tile-sub mono">{t.table}</span>{t.audited && <span className="chip">Audited</span>}</h3>
                <p className="tile-sub">{t.records.toLocaleString()} {only ? "with history to delete" : "to change"}{t.alreadyDone ? ` · ${t.alreadyDone.toLocaleString()} already empty or anonymised` : ""} · {t.columns.filter((c) => c.records).map((c) => `${c.name} (${c.records})`).join(", ")}</p>
                {!only && t.sample.length > 0 && <div className="scroll"><table className="data">
                  <thead><tr><th scope="col">Record</th><th scope="col">Becomes</th></tr></thead>
                  <tbody>{t.sample.map((s) => <tr key={s.id}><td className="mono">{s.id}</td><td>{Object.entries(s.after).map(([k, v]) => {
                    const content = () => {
                      if (v === null) return <em>empty</em>;
                      if (v === "") return <em>cleared</em>;
                      return v;
                    };
                    return <div key={k}><span className="mono">{k}</span>: {content()}</div>;
                  })}</td></tr>)}</tbody>
                </table></div>}
              </div>
            ))}
            <p className={preview.audit.tables.length && preview.audit.choice === "keep" ? "banner warn" : "tile-sub"}>{(() => {
              const a = preview.audit;
              if (!a.tables.length) return "None of these tables is audited, so there's no audit history to delete.";
              if (a.choice === "keep") return `Audit history is kept for ${a.tables.join(", ")}: it still holds the old values.`;
              return `Audit history is deleted for ${a.records.toLocaleString()} record${a.records === 1 ? "" : "s"} on ${a.tables.join(", ")}.`;
            })()} Attached files and any copies outside Dataverse (exports, backups, data lake) still need handling separately.</p>
          </Section>
        )}
        {answer?.status === "approval-needed" && <p className="banner warn">Waiting for approval. Nothing has changed yet. Once someone else approves it on <a href="#/admin/approvals">Approvals</a>, it is carried out once.</p>}
        {answer?.status === "applied" && <p className={`banner ${answer.results.every((r) => r.ok) ? "" : "bad"}`}>{only ? "Cleared the audit history of" : "Anonymised"} {answer.results.filter((r) => r.ok).length} records. {answer.results.some((r) => !r.ok) ? `Didn't work: ${answer.results.filter((r) => !r.ok).slice(0, 5).map((r) => String(r.item) + ": " + r.error).join("; ")}` : "Each one is in the audit log, by column name only."}</p>}
        {asking && preview && env && (
          <ActionDialog title={`${only ? "Delete the audit history of" : "Anonymise"} ${preview.total.toLocaleString()} records in ${env.name}?`} close={() => setAsking(false)} busy={go.busy}
            actions={<Button appearance="primary" disabled={go.busy || !reason.trim() || (env.production && confirm.trim() !== env.name)} onClick={run}>{(() => {
              if (env.production) return "Ask for approval";
              return only ? "Delete audit history" : "Anonymise";
            })()}</Button>}>
            <p>{only ? "This deletes the Dataverse audit history of these records." : "This replaces the ticked columns with made-up values."}{preview.audit.records && !only ? ` Then it deletes the audit history of ${preview.audit.records.toLocaleString()} audited records.` : ""} It can't be undone.</p>
            <Field label="Reason" required hint="Always needed, and kept in the audit log (never the old values)."><Input value={reason} maxLength={500} onChange={(_, d) => setReason(d.value)} /></Field>
            {env.production && <Field label={`Type ${env.name} to confirm`} hint="Production: someone else approves it before anything changes.">
              <Input value={confirm} onChange={(_, d) => setConfirm(d.value)} />
            </Field>}
            {go.note}
          </ActionDialog>
        )}
      </State>
    </section>
  );
}
