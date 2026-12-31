import { useProgress } from "./progress.js";
import { trimChar } from "./text.js";
import { ConnectionReview } from "./serviceHealth.js";
import { ActionDialog, useReview } from "./dialog.js";
/** Home and the admin pages. Each reads and writes through the admin module's API routes. */
import { accentColours, brandThemes } from "./brandtheme.js";
import { Button, Checkbox, Field, FluentProvider, Input, MessageBar, MessageBarBody, Radio, RadioGroup, Spinner, Switch, Table, TableBody, TableCell, TableHeader, TableHeaderCell, TableRow, Textarea } from "@fluentui/react-components";
import { Add20Regular, ArrowClockwise16Regular, ArrowDownload20Regular, ArrowUpload20Regular, Edit20Regular, CheckmarkCircle20Regular, Delete20Regular } from "@fluentui/react-icons";
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Choice } from "./choice.js";
import { DataTable, Section } from "./kit.js";
import { PALETTES, PinButton, setPref, usePrefs } from "./prefs.js";
import { api, currentClientId, download, onRead, readAtForPage, refreshPage, signOutOfMicrosoft, type Branding, type Me } from "./api.js";
import { contrast, onBrand, textOnLight } from "../../../platform/branding/colour.js";

/** What every page gets. */
export interface PageProps {
  me: Me;
  client: string;
  reload: () => void;
}

/** Loads data for a page, with loading and error states and a way to load again. */
export function useData<T>(path: string | null): { data: T | undefined; error: string; loading: boolean; again: () => void } {
  const [data, setData] = useState<T>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [n, setN] = useState(0);
  const route=path?.split("?")[0] ?? "";
  useProgress(loading && !!path && !["/api/health/history","/api/health/batch","/api/capacity/tenant"].includes(route),
    "Loading "+route.slice(5).replace(/[/-]/g," "));
  // Read again when the chosen client changes, even if the address doesn't name it.
  const client = currentClientId();
  // The client the shown data was read for: after a switch, the last client's answer is never shown.
  const shownFor = useRef(client);
  useEffect(() => {
    if (shownFor.current !== client) { shownFor.current = client; setData(undefined); }
    if (!path) {
      setLoading(false);
      return;
    }
    let live = true;
    setLoading(true);
    api<T>(path).then(
      (d) => live && (setData(d), setError(""), setLoading(false)),
      (e: Error) => live && (setError(e.message), setLoading(false))
    );
    return () => {
      live = false;
    };
  }, [path, n, client]);
  useEffect(() => {
    const again = () => setN((x) => x + 1);
    window.addEventListener("console:refresh", again);
    return () => window.removeEventListener("console:refresh", again);
  }, []);
  return { data, error, loading, again: useCallback(() => setN((x) => x + 1), []) };
}

/** Runs an action with a busy flag and a note; an empty `done` message shows nothing when it works. */
export function useAction(label?:string): { run: (f: () => Promise<unknown>, done?: string) => Promise<boolean>; note: ReactNode; busy: boolean; clear: () => void } {
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [task,setTask]=useState("");
  useProgress(busy,task);
  const run = async (f: () => Promise<unknown>, done = "Saved.") => {
    const trigger=document.activeElement?.closest("button");
    setTask(label ?? (trigger?.getAttribute("aria-label") || trigger?.textContent?.trim() || "Processing request"));
    setBusy(true);
    try {
      await f();
      setMsg(done ? { ok: true, text: done } : null);
      return true;
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
      return false;
    } finally {
      setBusy(false);
    }
  };
  let note;
  if (msg) note = <MessageBar intent={msg.ok ? "success" : "error"} className="note">
      <MessageBarBody>{msg.text}</MessageBarBody>
    </MessageBar>;
  else note = null;
  const clear = useCallback(() => setMsg(null), []);
  return { run, note, busy, clear };
}

export function Head({ title, lede, crumb = "Settings" }: Readonly<{ title: string; lede: string; crumb?: string }>) {
  const route = (location.hash || "#/").split("?")[0] ?? "#/";
  return (
    <>
      <div className="crumb">{crumb}</div>
      <div className="title-row">
        <h1 className="title">{title}</h1>
        {route !== "#/" && <PinButton route={route} title={title} />}
      </div>
      <p className="lede">{lede}</p>
      <ReadAt />
    </>
  );
}

/** "Read 10:42 today", with Refresh, once the page has read from Microsoft; nothing before. */
export function ReadAt() {
  const [at, setAt] = useState(readAtForPage());
  useEffect(() => onRead(() => setAt(readAtForPage())), []);
  useEffect(() => {
    const reset = () => setAt(readAtForPage());
    window.addEventListener("hashchange", reset);
    return () => window.removeEventListener("hashchange", reset);
  }, []);
  if (!at) return null;
  return (
    <p className="read-at" role="status">
      Read from Microsoft {readWhen(at)}
      <Button size="small" appearance="subtle" icon={<ArrowClockwise16Regular />} onClick={refreshPage}>Refresh</Button>
    </p>
  );
}

/** "10:42 today", "10:42 yesterday" or "23 Dec, 10:42". Pure. */
export function readWhen(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const time = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  const day = (x: Date) => `${x.getFullYear()}-${x.getMonth()}-${x.getDate()}`;
  const yesterday = new Date(now.getTime() - 86_400_000);
  if (day(d) === day(now)) return `${time} today`;
  if (day(d) === day(yesterday)) return `${time} yesterday`;
  return `${d.toLocaleDateString("en-GB", { day: "numeric", month: "short" })}, ${time}`;
}

export function State({ loading, error, empty, children }: Readonly<{ loading: boolean; error: string; empty?: string | false; children: ReactNode }>) {
  if (loading) return <Spinner size="small" label="Loading…" labelPosition="after" />;
  if (error)
    return (
      <MessageBar intent="error">
        <MessageBarBody>{error}</MessageBarBody>
      </MessageBar>
    );
  if (empty) return <p className="empty">{empty}</p>;
  return <>{children}</>;
}

export function NeedClient({ me }: Readonly<{ me: Me }>) {
  return <p className="empty">{me.clients.length ? "Choose a client in the switcher at the top first." : "Add a client in Settings › Clients first."}</p>;
}

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
const when = (iso: string) => `${day(iso)}, ${new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}`;
const KINDS: Record<string, string> = { dataverse: "Dataverse", "business-central": "Business Central", sharepoint: "SharePoint site", azure: "Azure subscription" };
/** What to type for each kind of environment, shown in Add environment. */
const KIND_HELP: Record<string, { name: string; nameHint: string; address: string; placeholder: string; where: string }> = {
  dataverse: { name: "Name", nameHint: "A short name you'll recognise, such as DEV, UAT or PROD.", address: "Environment address", placeholder: "https://example.crm11.dynamics.com",
    where: "Power Platform admin centre → Environments → choose the environment → Environment URL. A link to any app in it works too; only the address is kept." },
  "business-central": { name: "Business Central environment name", nameHint: "Exactly as the Business Central admin centre shows it, such as Production or Sandbox. The console reads it by this name.", address: "Web client address", placeholder: "https://businesscentral.dynamics.com/<tenant>/Production",
    where: "Business Central admin centre → Environments → the environment's link. Used for reference; the name above is what's read." },
  sharepoint: { name: "Name", nameHint: "A short name for the site, such as Projects.", address: "Site address", placeholder: "https://example.sharepoint.com/sites/Projects",
    where: "Open the site and copy its address. A link to a page or library inside it works too; only the site part is kept." },
  azure: { name: "Name", nameHint: "A short name for the subscription, such as Production subscription.", address: "Subscription ID", placeholder: "00000000-0000-0000-0000-000000000000",
    where: "Azure portal → Subscriptions → the subscription → Subscription ID. You can paste the subscription's page link instead; only the ID is kept. Your account (or the console's app) needs the Reader role on it." },
};
const initials = (name: string) => name.split(/\s+/).filter(Boolean).map((w: string) => w[0]).join("").slice(0, 2).toUpperCase() || "EC";
const slug = (s: string) => trimChar(s.toLowerCase().replace(/[^a-z0-9]+/g, "-"), "-").slice(0, 60);

interface Client {
  id: string;
  name: string;
  isTest?: boolean;
  logo?: string;
  contact?: string;
  createdAt: string;
}

/** Reads a picked image file as a data: URL, refusing anything over 150 KB. */
function readLogo(file: File): Promise<string> {
  if (file.size > 150_000) return Promise.reject(new Error("The logo is too large (150 KB at most)."));
  return new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = () => no(new Error("Couldn't read that file.")); r.readAsDataURL(file); });
}

/** A client's logo, or its initials when it has none. */
function ClientMark({ c }: { c: { name: string; logo?: string } }) {
  return c.logo ? <img className="client-mark" src={c.logo} alt="" /> : <span className="client-mark" aria-hidden>{c.name.split(/\s+/).map((w: string) => w[0]).join("").slice(0, 2).toUpperCase()}</span>;
}
interface Env {
  id: string;
  name: string;
  kind: string;
  address: string;
  production: boolean;
  group?: string;
}

function Clients({ me, client, reload }: Readonly<PageProps>) {
  const list = useData<Client[]>("/api/admin/clients");
  const envs = useData<Env[]>(client ? "/api/admin/environments" : null);
  const review = useReview();
  const [form, setForm] = useState("");
  const a = useAction();
  const [name, setName] = useState("");
  const [isTest, setTest] = useState(false);
  const [env, setEnv] = useState({ name: "", kind: "dataverse", address: "", production: false });
  const [edit, setEdit] = useState<Client | null>(null);
  const [clientFilter, setClientFilter] = useState("");
  const [envFilter, setEnvFilter] = useState("");
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const deleteClient = async () => {
    if (!edit) return;
    const name = edit.name;
    let out: { environments: number; signedOut: boolean } | undefined;
    await a.run(async () => { out = await api<{ environments: number; signedOut: boolean }>("/api/admin/clients", { method: "DELETE", body: { confirm: edit.id }, client: edit.id }); }, "");
    if (out) {
      setEdit(null); setConfirmDelete(null);
      try { localStorage.setItem("ece.recentClients", JSON.stringify((JSON.parse(localStorage.getItem("ece.recentClients") ?? "[]") as string[]).filter((x) => x !== edit.id))); } catch { /* Ignore. */ }
      list.again();
      if (client === edit.id) location.hash = "#/admin/clients";
      reload();
      a.run(async () => undefined, `${name} deleted: ${out.environments} environment${out.environments === 1 ? "" : "s"} and kept data removed${out.signedOut ? ", and its sign-in forgotten" : ""}.`);
    }
  };
  const saveClient = async (e: FormEvent) => {
    e.preventDefault();
    if (!edit) return;
    const was = list.data?.find((c) => c.id === edit.id);
    const body = { name: edit.name, contact: edit.contact ?? "", isTest: !!edit.isTest, logo: edit.logo ?? (was?.logo ? null : undefined) };
    if (await a.run(() => api("/api/admin/clients", { method: "PATCH", body, client: edit.id }), `${edit.name} saved.`)) {
      setEdit(null);
      list.again();
      reload();
    }
  };
  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (await a.run(() => api("/api/admin/clients", { method: "POST", body: { id: slug(name), name, isTest } }), `${name} added.`)) {
      setForm("");
      setName("");
      setTest(false);
      list.again();
      reload();
    }
  };
  const addEnv = async (e: FormEvent) => {
    e.preventDefault();
    if (await a.run(() => api("/api/admin/environments", { method: "POST", body: { ...env, id: slug(`${client}-${env.name}`) } }), `${env.name} added.`)) {
      setForm("");
      setEnv({ name: "", kind: "dataverse", address: "", production: false });
      envs.again();
    }
  };
  const current = me.clients.find((c) => c.id === client);
  const cq = clientFilter.trim().toLowerCase();
  const visibleClients = [...(list.data ?? [])]
    .sort((x, y) => x.name.localeCompare(y.name))
    .filter((c) => !cq || [c.name, c.contact ?? "", c.id].some((v) => v.toLowerCase().includes(cq)));
  const eq = envFilter.trim().toLowerCase();
  const visibleEnvs = [...(envs.data ?? [])]
    .sort((x, y) => x.name.localeCompare(y.name))
    .filter((e) => !eq || [e.name, KINDS[e.kind] ?? e.kind, e.address].some((v) => v.toLowerCase().includes(eq)));
  const content3 = () => {
    if (!client) return <NeedClient me={me} />;
    return <>
      {form === "addEnv" && <ActionDialog title="Add environment" busy={a.busy} close={() => setForm("")}>
        {a.note}
        <form className="stack-form" onSubmit={addEnv}>
            <Field label="Kind">
              <Choice value={env.kind} onChange={(v) => setEnv({ ...env, kind: v })} options={Object.entries(KINDS).map(([value, label]) => ({ value, label }))} />
            </Field>
            <Field label={KIND_HELP[env.kind]?.name ?? "Name"} hint={KIND_HELP[env.kind]?.nameHint} required>
              <Input value={env.name} onChange={(_, d) => setEnv({ ...env, name: d.value })} placeholder={env.kind === "business-central" ? "Production" : "PROD"} />
            </Field>
            <Field label={KIND_HELP[env.kind]?.address ?? "Address"} hint={KIND_HELP[env.kind]?.where} required>
              <Input value={env.address} onChange={(_, d) => setEnv({ ...env, address: d.value })} placeholder={KIND_HELP[env.kind]?.placeholder} />
            </Field>
            <Switch label="Production" checked={env.production} onChange={(_, d) => setEnv({ ...env, production: d.checked })} />
            <Button type="submit" icon={<Add20Regular />} disabled={!slug(env.name) || !env.address || a.busy}>
              Add environment
            </Button>
          </form>
      </ActionDialog>}
          <State loading={envs.loading} error={envs.error} empty={envs.data?.length === 0 && "No environments yet."}>
            <div className="dt-bar">
              <Input type="search" className="dt-filter" placeholder="Filter environments" aria-label="Filter saved environments" value={envFilter} onChange={(_, d) => setEnvFilter(d.value)} />
              <span className="dt-count">{visibleEnvs.length} of {envs.data?.length ?? 0} {(envs.data?.length ?? 0) === 1 ? "environment" : "environments"}</span>
            </div>
            {visibleEnvs.length === 0 ? <p className="empty">No environments match your filter.</p> : (
              <div className="env-tiles">
                {visibleEnvs.map((e) => (
                  <div key={e.id} className={`env-tile${e.production ? " prod" : ""}`}>
                    <div className="client-tile-head">
                      <EnvName env={e} onSaved={envs.again} />
                      <span className="chip">{KINDS[e.kind] ?? e.kind}</span>
                    </div>
                    <div className="mono wrap tile-sub">{e.address}</div>
                    <div className="client-tile-foot">
                      <Button size="small" appearance="subtle" icon={<Delete20Regular />} aria-label={`Remove ${e.name}`} onClick={() => review.open({ title: `Remove ${e.name}`, detail: `Take ${e.name} off this client's list? Nothing changes at Microsoft. Results already saved for it stay until the client is deleted, and you can add it again at any time.`, action: "Remove", submit: async () => { await api("/api/admin/environments", { method: "DELETE", body: { id: e.id } }); envs.again(); } })}>Remove</Button>
                      <Switch label="Production" aria-label={`${e.name} is production`} checked={e.production} onChange={(_, d) => review.open({ title: "Change production status", detail: `Mark ${e.name} as ${d.checked ? "production" : "non-production"}? This affects approval rules.`, action: "Save", submit: async () => { await api("/api/admin/environments", { method: "PATCH", body: { id: e.id, production: d.checked } }); envs.again(); } })} />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </State>
        </>;
  };
  return (
    <section>
      <Head title="Clients" lede="The organisations you look after, and their environments." />
      <SetupGuide />
      <div className="clients-layout">
      <div className="clients-main">
      <Section title="Your clients" sub="Add a client yourself when you can't sign in to it from here. The one chosen in the switcher at the top is marked."
        actions={<Button icon={<Add20Regular />} onClick={() => { a.clear(); setForm("add"); }}>Add client</Button>}>
      {review.dialog}
      {a.note}
      {form === "add" && <ActionDialog title="Add client" busy={a.busy} close={() => setForm("")}>
        {a.note}
        <form className="stack-form" onSubmit={add}>
        <Field label="Client name" required>
          <Input value={name} onChange={(_, d) => setName(d.value)} placeholder="Example Manufacturing Ltd" />
        </Field>
        <Checkbox label="Test client (doesn't use a place)" checked={isTest} onChange={(_, d) => setTest(!!d.checked)} />
        <Button appearance="primary" type="submit" icon={<Add20Regular />} disabled={!slug(name) || a.busy}>
          Add client
        </Button>
      </form>
      </ActionDialog>}
      {edit && <ActionDialog title={`Edit ${list.data?.find((c) => c.id === edit.id)?.name ?? "client"}`} busy={a.busy} close={() => { setEdit(null); setConfirmDelete(null); }}>
        {a.note}
        <form className="stack-form" onSubmit={saveClient}>
          <div className="client-logo-row">
            <ClientMark c={edit} />
            <div className="row-form">
              <Button icon={<ArrowUpload20Regular />} onClick={(e) => (e.currentTarget.nextElementSibling as HTMLInputElement).click()}>Upload logo</Button><input type="file" accept="image/png,image/jpeg,image/svg+xml" hidden aria-label="Logo file" onChange={(e) => { const f = e.target.files?.[0]; if (f) readLogo(f).then((logo) => setEdit({ ...edit, logo }), (err: Error) => a.run(() => Promise.reject(err))); }} />
              {edit.logo && <Button appearance="subtle" onClick={() => { const rest = { ...edit }; delete rest.logo; setEdit(rest); }}>Remove logo</Button>}
            </div>
          </div>
          <Field label="Client name" required><Input value={edit.name} onChange={(_, d) => setEdit({ ...edit, name: d.value })} /></Field>
          <Field label="Contact" hint="Who you talk to at the client. Shown on client reports."><Input value={edit.contact ?? ""} onChange={(_, d) => setEdit({ ...edit, contact: d.value })} placeholder="Sam Example, sam@example.com" /></Field>
          <Checkbox label="Test client (doesn't use a place)" checked={!!edit.isTest} onChange={(_, d) => setEdit({ ...edit, isTest: !!d.checked })} />
          <p className="tile-sub">Changes the console's own record only. The id ({edit.id}) stays the same.</p>
          <Button appearance="primary" type="submit" disabled={!edit.name.trim() || a.busy}>Save</Button>
        </form>
        <div className="danger-zone">
          {confirmDelete === null ? (
            <Button appearance="subtle" icon={<Delete20Regular />} onClick={() => setConfirmDelete("")}>Delete this client…</Button>
          ) : (
            <>
              <p><strong>Delete {edit.name}?</strong> This removes its environments, connection, access and everything the console keeps for it, and forgets your sign-in to its tenant. Nothing changes in the client's own systems. The audit trail is kept.</p>
              <Field label={`Type ${edit.id} to confirm`}><Input value={confirmDelete} onChange={(_, d) => setConfirmDelete(d.value)} /></Field>
              <div className="row-form">
                <Button className="danger" appearance="primary" icon={<Delete20Regular />} disabled={confirmDelete.trim() !== edit.id || a.busy} onClick={() => void deleteClient()}>Delete client</Button>
                <Button onClick={() => setConfirmDelete(null)}>Keep it</Button>
              </div>
            </>
          )}
        </div>
      </ActionDialog>}
      <State loading={list.loading} error={list.error} empty={list.data?.length === 0 && "No clients yet."}>
        <div className="dt-bar">
          <Input type="search" className="dt-filter" placeholder="Filter clients" aria-label="Filter clients" value={clientFilter} onChange={(_, d) => setClientFilter(d.value)} />
          <span className="dt-count">{visibleClients.length} of {list.data?.length ?? 0} {(list.data?.length ?? 0) === 1 ? "client" : "clients"}</span>
        </div>
        {visibleClients.length === 0 ? <p className="empty">No clients match your filter.</p> : (
          <div className="client-tiles">
            {visibleClients.map((c) => (
              <div key={c.id} className={`client-tile${c.id === client ? " on" : ""}`}>
                <div className="client-tile-head">
                  <span className="client-name">
                    <ClientMark c={c} />
                    <strong>{c.name}</strong>
                    {c.isTest && <span className="chip">Test</span>}
                    {c.id === client && <span className="chip ok">Chosen</span>}
                  </span>
                  <Button size="small" icon={<Edit20Regular />} aria-label={`Edit ${c.name}`} onClick={() => { a.clear(); setEdit({ ...c }); }} />
                </div>
                <div className="client-tile-meta">
                  {c.contact && <div className="tile-sub wrap">{c.contact}</div>}
                  <div className="client-tile-foot">
                    <span className="mono wrap">{c.id}</span>
                    <span className="tile-sub">{day(c.createdAt)}</span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </State>
      </Section>
      <Section title={`Environments${current ? (" of " + current.name) : ""}`} sub="Rename, remove or mark an environment as production here. This changes the console's record only; nothing at Microsoft changes."
        actions={client ? <Button icon={<Add20Regular />} onClick={() => { a.clear(); setForm("addEnv"); }}>Add environment</Button> : undefined}>
      {content3()}
      </Section>
      </div>
      <aside className="clients-side" aria-label="Signing in and connection">
        {!me.hosted && <FindClients reload={reload} onAdded={() => (list.again(), envs.again())} />}
        {client && <ConnectionSection client={client} />}
        {client && me.canProbe && <ConnectionReview key={client}/>}
        {client && !me.hosted && <YourSignIn client={client} />}
      </aside>
      </div>
    </section>
  );
}

/** The steps to set up a client, in order, folded away once you know them. */
function SetupGuide() {
  return (
    <details className="setup-guide" >
      <summary>Setting up a client</summary>
      <ol>
        <li><strong>Add the client.</strong> In the local console, <em>Sign in with Microsoft</em> (on the right) finds the tenants and environments your account can reach. Otherwise choose <em>Add client</em>.</li>
        <li><strong>Choose it</strong> in the switcher at the top, so the rest of this page is about that client.</li>
        <li><strong>Set the connection:</strong> how the console signs in to the client's tenant (<em>Edit connection</em> on the right). Secrets and certificates stay in your Key Vault.</li>
        <li><strong>Add each environment</strong> with <em>Add environment</em>. Pick the kind first; the form says what to enter and where to find it:
          <ul>
            <li>Dataverse: the environment URL, such as https://example.crm11.dynamics.com.</li>
            <li>Business Central: the exact environment name, such as Production.</li>
            <li>SharePoint: the site address, such as https://example.sharepoint.com/sites/Projects.</li>
            <li>Azure: the subscription ID. Your account needs the Reader role on the subscription.</li>
          </ul>
        </li>
        <li><strong>Mark production</strong> environments with the switch on each card. Changes to production need approval.</li>
        <li><strong>Check read access:</strong> under <em>What can this connection read?</em> choose <em>Check read access</em> (shown when your role allows it) to see that the connection can read what the pages need.</li>
      </ol>
      <p className="fine">Rename or remove an environment on its card. This changes only the console's list; nothing at Microsoft changes.</p>
    </details>
  );
}

/** An environment's name, with a Rename that saves it in place (the console's record only). */
function EnvName({ env, onSaved }: Readonly<{ env: Env; onSaved: () => void }>) {
  const [editing, setEditing] = useState<string | null>(null);
  const [error, setError] = useState("");
  if (editing === null)
    return (
      <span className="env-name-cell">
        <strong className="wrap">{env.name}</strong>
        <Button size="small" appearance="transparent" onClick={() => setEditing(env.name)} aria-label={`Rename ${env.name}`}>
          Rename
        </Button>
      </span>
    );
  const save = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await api("/api/admin/environments", { method: "PATCH", body: { id: env.id, name: editing } });
      setEditing(null);
      onSaved();
    } catch (x) {
      setError((x as Error).message);
    }
  };
  return (
    <ActionDialog title={`Rename ${env.name}`} close={() => { setEditing(null); setError(""); }}>
    <form className="rename" onSubmit={save}>
      <Input size="small" value={editing} onChange={(_, d) => setEditing(d.value)} aria-label="New name" autoFocus />
      <Button size="small" appearance="primary" type="submit" disabled={!editing.trim()}>
        Save
      </Button>
      {error && <span className="err">{error}</span>}
    </form>
    </ActionDialog>
  );
}

interface ConnectionInfo {
  connection: { tenantId: string; route: "partner-app" | "own-app" | "user"; appClientId?: string; credentialName?: string; credentialKind?: "secret" | "certificate" } | null;
  status: { checkedAt: string; states: { connector: string; state: string; message?: string; fix?: string }[] } | null;
  consentUrl: string | null;
}

const STATE_DOT: Record<string, string> = { connected: "good", "needs-consent": "amber", "missing-permission": "amber", off: "grey" };
const STATE_WORD: Record<string, string> = { connected: "Connected", "needs-consent": "Needs consent", "missing-permission": "Missing permission", "sign-in-failed": "Sign-in failed", unavailable: "Not answering", off: "Off" };

function ConnectionSection({ client }: Readonly<{ client: string }>) {
  const info = useData<ConnectionInfo>("/api/admin/connection");
  const [form, setForm] = useState("");
  const a = useAction();
  const [f, setF] = useState({ tenantId: "", route: "partner-app", appClientId: "", credentialName: "", credentialKind: "certificate" });
  useEffect(() => {
    const c = info.data?.connection;
    if (c) setF({ tenantId: c.tenantId, route: c.route, appClientId: c.appClientId ?? "", credentialName: c.credentialName ?? "", credentialKind: c.credentialKind ?? "certificate" });
  }, [info.data]);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    const body = f.route === "own-app" ? f : { tenantId: f.tenantId, route: f.route };
    if (await a.run(() => api("/api/admin/connection", { method: "PUT", body }), "Connection saved.")) { setForm(""); info.again(); }
  };
  return (
    <Section title="Connection" sub="How the console signs in to this client's tenant. Secrets and certificates stay in your Key Vault; only their names are kept here."
      actions={<Button onClick={() => { a.clear(); setForm("save"); }}>Edit connection</Button>}>
      {a.note}
      <State loading={info.loading} error={info.error}>
      {form === "save" && <ActionDialog title="Edit connection" busy={a.busy} close={() => setForm("")}>
        {a.note}
        <form className="stack-form" onSubmit={save}>
          <Field label="Client's tenant" hint="Tenant id, or a domain such as contoso.onmicrosoft.com" required>
            <Input value={f.tenantId} onChange={(_, d) => setF({ ...f, tenantId: d.value })} />
          </Field>
          <Field label="Sign in with">
            <RadioGroup value={f.route} onChange={(_, d) => setF({ ...f, route: d.value })}>
              <Radio value="partner-app" label="Our app (the client's admin consents once)" />
              <Radio value="own-app" label="The client's own app registration" />
              <Radio value="user" label="Your own sign-in on this PC (local mode)" />
            </RadioGroup>
          </Field>
          {f.route === "own-app" && (
            <>
              <Field label="App (client) id" required>
                <Input value={f.appClientId} onChange={(_, d) => setF({ ...f, appClientId: d.value })} />
              </Field>
              <Field label="Key Vault secret name" hint="Holds the app's secret, or its certificate as a PEM with the key" required>
                <Input value={f.credentialName} onChange={(_, d) => setF({ ...f, credentialName: d.value })} />
              </Field>
              <Field label="It holds">
                <Choice value={f.credentialKind} onChange={(v) => setF({ ...f, credentialKind: v })} options={[{ value: "certificate", label: "A certificate" }, { value: "secret", label: "A secret" }]} />
              </Field>
            </>
          )}
          <div>
            <Button appearance="primary" type="submit" disabled={!f.tenantId.trim() || a.busy}>
              Save connection
            </Button>
          </div>
        </form>
      </ActionDialog>}
        {info.data?.consentUrl && (
          <p className="lede">
            Send this link to the client's admin to consent: <span className="mono wrap">{info.data.consentUrl}</span>
          </p>
        )}
        {info.data?.status ? (
          <Table aria-label="Connector states" size="small" className="grid">
            <TableHeader>
              <TableRow>
                <TableHeaderCell>Connector</TableHeaderCell>
                <TableHeaderCell>State</TableHeaderCell>
                <TableHeaderCell>What to do</TableHeaderCell>
              </TableRow>
            </TableHeader>
            <TableBody>
              {info.data.status.states.map((x) => (
                <TableRow key={x.connector}>
                  <TableCell>{x.connector}</TableCell>
                  <TableCell>
                    <span className={`dot ${STATE_DOT[x.state] ?? "red"}`} aria-hidden="true" />
                    {STATE_WORD[x.state] ?? x.state}
                  </TableCell>
                  <TableCell className="wrap">{x.fix ?? x.message ?? ""}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : (
          <p className="empty">Not checked yet. The daily connection check fills this in.</p>
        )}
      </State>
    </Section>
  );
}

interface SignInStatus {
  signedIn: boolean;
  account: string | null;
  name: string | null;
  /** Tenants signed in to on their own. */
  tenants: string[];
  app: string;
  appSource: "client" | "organisation" | "default";
  client?: { connected: boolean; route: string | null; tenantId: string | null; signedIn: boolean; own: boolean; account: string | null; at: string | null };
}

/** Opens a Microsoft sign-in in a new tab and looks every two seconds (for up to five minutes) for it to land. */
function useSignInTab(again: () => void, landed: boolean) {
  const [waiting, setWaiting] = useState(false);
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(again, 2000);
    const stop = setTimeout(() => setWaiting(false), 300_000);
    return () => (clearInterval(t), clearTimeout(stop));
  }, [waiting, again]);
  useEffect(() => {
    if (waiting && landed) setWaiting(false);
  }, [waiting, landed]);
  const open = async (body: Record<string, unknown>) => {
    const r = await api<{ url: string }>("/api/signin/start", { method: "POST", body });
    window.open(r.url, "_blank", "noopener");
    setWaiting(true);
  };
  return { waiting, open };
}

/** Local mode: whether this client is read with the person's own sign-in (hidden where the console doesn't offer it). */
function YourSignIn(_: Readonly<{ client: string }>) {
  const st = useData<SignInStatus>("/api/signin/status");
  const a = useAction();
  const c = st.data?.client;
  const tab = useSignInTab(st.again, !!c?.signedIn);
  if (/nothing here/i.test(st.error)) return null;
  return (
    <Section title="Your sign-in to this client" sub="On this PC the console reads the client's systems with your own Microsoft account, so you see only what you can see in their tenant. Nothing is changed by signing in; your sign-in is kept encrypted on this PC.">
      {a.note}
      <State loading={st.loading} error={st.error}>
        {c && !c.connected && <p className="empty">Save the client's tenant above first.</p>}
        {c?.connected && (
          <div className="stack-form">
            <p>
              <span className={`dot ${c.signedIn ? "good" : "grey"}`} aria-hidden="true" />
              {(() => {
                if (c.signedIn) {
                  if (c.own) return `Signed in to this tenant${c.account ? (" as " + c.account) : ""}.`;
                  return `Read with your sign-in${c.account ? (" as " + c.account) : ""}. If this tenant asks for its own sign-in (for example multi-factor), sign in to it below.`;
                }
                if (tab.waiting) return "Waiting for the sign-in to finish in the other tab…";
                return "Not signed in. Sign in with Microsoft at the top of this page, or to this tenant on its own.";
              })()}
            </p>
            <div className="row-form">
              <Button appearance={c.signedIn ? "secondary" : "primary"} disabled={a.busy} onClick={() => a.run(() => tab.open({ forClient: true }), "A Microsoft sign-in has opened in a new tab. The tab will close after sign-in.")}>
                Sign in to this tenant
              </Button>
            </div>
          </div>
        )}
      </State>
    </Section>
  );
}

interface FoundEnv {
  friendlyName: string;
  url: string;
  suggestedName: string;
  production: boolean;
  enabled: boolean;
  added: boolean;
}
interface FoundTenant {
  tenantId: string;
  name: string;
  domain?: string;
  clientId?: string;
  needsSignIn?: boolean;
  error?: string;
  environments: FoundEnv[];
}
interface Discovery {
  signedIn: boolean;
  account?: string | null;
  home?: string;
  tenants: FoundTenant[];
  note?: string;
  more?: number;
}
type Pick = { on: boolean; name: string; envs: Record<string, { on: boolean; name: string; production: boolean }> };

/**
 * Local mode: Sign in with Microsoft, then tick the tenants and environments your account can reach to
 * add them as clients. Hidden where the console doesn't offer it (the hosted site).
 */
function FindClients({ reload, onAdded }: Readonly<{ reload: () => void; onAdded: () => void }>) {
  const st = useData<SignInStatus>("/api/signin/status");
  const signedIn = !!st.data?.signedIn;
  const [search, setSearch] = useState("");
  const query = search.trim().toLowerCase();
  const found = useData<Discovery>(signedIn ? "/api/signin/discover" : null);
  const review = useReview();
  const a = useAction();
  // Which sign-in is open in the other tab: the home one ("organizations") or one tenant's own.
  const [opened, setOpened] = useState("");
  const landed = opened === "organizations" ? signedIn : !!opened && !!st.data?.tenants.includes(opened);
  const tab = useSignInTab(st.again, landed);
  const clearNote = a.clear;
  // Signed in: the "sign-in has opened" note has done its job.
  useEffect(() => {
    if (landed) (setOpened(""), clearNote());
  }, [landed, clearNote]);
  const tenantsKey = st.data?.tenants.join(",") ?? "";
  // A tenant signed in to on its own: list its environments again.
  useEffect(() => {
    if (tenantsKey) found.again();
  }, [tenantsKey, found.again]);
  const [picks, setPicks] = useState<Record<string, Pick>>({});
  const [adding, setAdding] = useState(false);
  const [other, setOther] = useState("");
  const [ownApp, setOwnApp] = useState<string | null>(null);
  // A fresh list of tenants: fill in names, tick nothing until the person chooses.
  useEffect(() => {
    if (!found.data?.tenants) return;
    setPicks((old) => {
      const next: Record<string, Pick> = {};
      for (const t of found.data!.tenants) {
        const prev = old[t.tenantId];
        const envs: Pick["envs"] = {};
        for (const e of t.environments) envs[e.url] = prev?.envs[e.url] ?? { on: false, name: e.friendlyName, production: e.production };
        next[t.tenantId] = { on: prev?.on ?? false, name: prev?.name ?? t.name, envs };
      }
      return next;
    });
  }, [found.data]);
  if (/nothing here/i.test(st.error)) return null;
  const d = st.data;
  const chosen = (found.data?.tenants ?? [])
    .map((t) => ({ t, p: picks[t.tenantId] }))
    .filter((x): x is { t: FoundTenant; p: Pick } => !!x.p && (x.p.on || Object.values(x.p.envs).some((e) => e.on)));
  const newClients = chosen.filter((x) => !x.t.clientId).length;
  const newEnvs = chosen.reduce((n, x) => n + Object.values(x.p.envs).filter((e) => e.on).length, 0);
  const add = () =>
    a.run(async () => {
      const r = await api<{ added: { name: string; created: boolean; environments: string[] }[] }>("/api/signin/add", {
        method: "POST",
        body: {
          clients: chosen.map(({ t, p }) => ({
            tenantId: t.tenantId,
            name: p.name.trim() || t.name,
            environments: t.environments.filter((e) => p.envs[e.url]?.on && !e.added).map((e) => ({ url: e.url, name: p.envs[e.url]!.name.trim() || e.suggestedName, production: p.envs[e.url]!.production }))
          }))
        }
      });
      setPicks({});
      found.again();
      reload();
      onAdded();
      return r;
    }, `Added. Pick a client in the switcher at the top to start.`);
  const setTenant = (id: string, change: Partial<Pick>) => setPicks((x) => ({ ...x, [id]: { ...x[id]!, ...change } }));
  const setEnv = (id: string, url: string, change: Partial<Pick["envs"][string]>) => setPicks((x) => ({ ...x, [id]: { ...x[id]!, envs: { ...x[id]!.envs, [url]: { ...x[id]!.envs[url]!, ...change } } } }));
  const signIn = (body: { tenant?: string }) => (setOpened(body.tenant ?? "organizations"), a.run(() => tab.open(body), "A Microsoft sign-in has opened in a new tab. The tab will close after sign-in."));
  const content = () => {
    if (newEnvs) return ` and ${newEnvs} ${newEnvs === 1 ? "environment" : "environments"}`;
    return "";
  };
  const content2 = () => {
    if (newClients) return `Add ${newClients} ${newClients === 1 ? "client" : "clients"}`;
    return "Add";
  };
  return (
    <Section title="Sign in with Microsoft" sub="The quickest way to add clients: the console finds the tenants and environments your work account can reach.">
      <div className="find">
      {review.dialog}
      {a.note}
      <State loading={st.loading} error={st.error}>
        {d && !d.signedIn && (
          <div className="stack-form">
            <p className="lede">Sign in with your work account and the console lists the tenants and Dataverse environments you can reach. Tick the ones you look after and they become clients, read with your own access. Nothing in them is changed.</p>
            <div className="row-form">
              <Button appearance="primary" disabled={a.busy} onClick={() => signIn({})}>
                Sign in with Microsoft
              </Button>
              {tab.waiting && <span className="lede inline">Waiting for the sign-in to finish in the other tab…</span>}
            </div>
          </div>
        )}
        {d?.signedIn && (
          <div className="row-form">
            <p className="inline">
              <span className="dot good" aria-hidden="true" />
              Signed in as {d.account ?? d.name ?? "you"}.
            </p>
            <Button disabled={a.busy || found.loading} onClick={found.again}>
              Find clients again
            </Button>
            <Button appearance="subtle" disabled={a.busy} onClick={() => review.open({ title: "Sign out", detail: "Disconnect your Microsoft sign-in on this PC? Microsoft's sign-out page then opens in a new tab to end your Microsoft session as well.", action: "Sign out", submit: async () => (await a.run(signOutOfMicrosoft, "Signed out.")) && st.again() })}>
              Sign out
            </Button>
          </div>
        )}
        <p className="lede small">
          Signs in with {(() => {
            if (d?.appSource === "default") return "Microsoft's Power Platform CLI app, so no app registration is needed";
            if (d?.appSource === "organisation") return `your organisation's app (${d.app})`;
            return "this client's own app";
          })()}.{" "}
          {ownApp === null ? (
            <Button appearance="transparent" size="small" onClick={() => setOwnApp(d?.appSource === "organisation" ? d.app : "")}>
              Use your own app registration
            </Button>
          ) : null}
        </p>
        {ownApp !== null && (
          <div className="row-form">
            <Field label="Your app (client) id" hint="A public client with the redirect address http://localhost. Leave empty to go back to the default.">
              <Input value={ownApp} onChange={(_, v) => setOwnApp(v.value)} placeholder="00000000-0000-0000-0000-000000000000" />
            </Field>
            <Button disabled={a.busy || (!!ownApp.trim() && !/^[0-9a-f-]{36}$/i.test(ownApp.trim()))} onClick={() => review.open({ title: "Save sign-in app", detail: "Change the app used for Microsoft sign-in?", action: "Save sign-in app", submit: async () => (await a.run(() => api("/api/signin/app", { method: "PUT", body: { appClientId: ownApp.trim() } }), "Sign-in app saved.")) && (setOwnApp(null), st.again()) })}>
              Save
            </Button>
          </div>
        )}
      </State>
      {signedIn && (
        <State loading={found.loading && !found.data} error={found.error}>
          {found.data?.note && <p className="lede">{found.data.note}</p>}
          <Field label="Search environments">
            <Input type="search" placeholder="Tenant, environment name or address" value={search} onChange={(_, d) => setSearch(d.value)} />
          </Field>
          {query && <p>Ticking a tenant selects only matching environments. Earlier selections are kept.</p>}
          <div className="tenants">
            {found.data?.tenants.map((t) => {
              const p = picks[t.tenantId];
              if (!p) return null;
              const visible = t.environments.filter((e) =>
                [t.name, p.name, e.friendlyName, e.url, p.envs[e.url]?.name].some((v) => v?.toLowerCase().includes(query)));
              if (query && !visible.length) return null;
              const fresh = visible.filter((e) => !e.added);
              const selected = fresh.filter((e) => p.envs[e.url]?.on).length;
              const checkedValue = () => {
                if (fresh.length) return selected === fresh.length || (selected ? "mixed" : false);
                return p.on;
              };
              return (
                <div key={t.tenantId} className={t.environments.length > 4 ? "tenant wide" : "tenant"}>
                  <div className="tenant-head">
                    <Checkbox
                      checked={checkedValue()}
                      disabled={!fresh.length && !!t.clientId}
                      onChange={(_, v) => {
                        const on = !!v.checked;
                        const envs = { ...p.envs };
                        for (const e of fresh) envs[e.url] = { ...envs[e.url]!, on };
                        setTenant(t.tenantId, { on, envs });
                      }}
                      aria-label={`Add ${t.name}`}
                    />
                    <div className="tenant-name">
                      {t.clientId ? (
                        <strong>{t.name}</strong>
                      ) : (
                        <Input aria-label={`Client name for ${t.name}`} value={p.name} onChange={(_, v) => setTenant(t.tenantId, { name: v.value })} />
                      )}
                      <span className="tenant-sub">
                        {t.domain ?? t.tenantId}
                        {t.clientId && <span className="chip">Already a client</span>}
                      </span>
                    </div>
                  </div>
                  {(() => {
                    if (t.needsSignIn) return <div className="row-form indent">
                      <span className="lede inline">This tenant asks for its own sign-in (for example multi-factor).</span>
                      <Button size="small" disabled={a.busy} onClick={() => signIn({ tenant: t.tenantId })}>
                        Sign in to this tenant
                      </Button>
                    </div>;
                    if (t.error) return <p className="lede indent">Couldn't list its environments: {t.error}</p>;
                    if (!t.environments.length) return <p className="lede indent">No Dataverse environments you can reach here.</p>;
                    return <details key={query ? "search" : "all"} open>
                      <summary>{visible.length} of {t.environments.length} environments · {Object.values(p.envs).filter((e) => e.on).length} selected</summary>
                    <ul className="envs">
                      {visible.map((e) => {
                        const pe = p.envs[e.url]!;
                        return (
                          <li key={e.url} className="env">
                            <Checkbox checked={e.added || pe.on} disabled={e.added} onChange={(_, v) => setEnv(t.tenantId, e.url, { on: !!v.checked })} aria-label={`Add ${e.friendlyName}`} />
                            <div className="env-name">
                              <span>{e.friendlyName}</span>
                              <span className="tenant-sub wrap">{e.url.replace("https://", "")}</span>
                            </div>
                            {e.added ? (
                              <span className="chip">Added</span>
                            ) : (
                              <>
                                <Input size="small" className="env-short" aria-label={`Name for ${e.friendlyName}`} value={pe.name} onChange={(_, v) => setEnv(t.tenantId, e.url, { name: v.value })} />
                                <Switch label="Production" checked={pe.production} onChange={(_, v) => setEnv(t.tenantId, e.url, { production: !!v.checked })} />
                              </>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                    </details>;
                  })()}
                </div>
              );
            })}
            {query && <p className="no-env-match">No environments match your search.</p>}
          </div>
          {!!found.data?.more && <p className="lede">{found.data.more} more tenants aren't shown. Add one by its address below.</p>}
          <Button onClick={() => { a.clear(); setAdding(true); }}>Add another tenant</Button>
          {adding && <ActionDialog title="Add another tenant" busy={a.busy} close={() => setAdding(false)}>
          {a.note}
          <form
            className="stack-form"
            onSubmit={async (e) => {
              e.preventDefault();
              if (await a.run(() => api("/api/signin/tenant", { method: "POST", body: { text: other } }), "Tenant added to the list.")) (setOther(""), setAdding(false), found.again());
            }}
          >
            <Field label="Add another tenant" hint="An environment address (https://example.crm11.dynamics.com), a domain or a tenant id">
              <Input value={other} onChange={(_, v) => setOther(v.value)} />
            </Field>
            <Button type="submit" disabled={a.busy || !other.trim()}>
              Add to the list
            </Button>
          </form>
          </ActionDialog>}
          <div className="row-form">
            <Button appearance="primary" disabled={a.busy || !chosen.length} onClick={() => review.open({ title: "Add selected clients and environments", detail: chosen.map(({ t, p }) => <p key={t.tenantId}>{p.name} · {Object.values(p.envs).filter((e) => e.on).map((e) => e.name).join(", ")}</p>), action: "Add", submit: add })}>
              {content2()}
              {content()}
            </Button>
          </div>
        </State>
      )}
      </div>
    </Section>
  );
}

interface Role {
  id: string;
  name: string;
  permissions: string[];
  builtIn?: boolean;
  clientOnly?: boolean;
}

function Roles(_: Readonly<PageProps>) {
  const roles = useData<Role[]>("/api/admin/roles");
  const [form, setForm] = useState("");
  const a = useAction();
  const [r, setR] = useState({ name: "", permissions: "", clientOnly: false });
  const save = async (e: FormEvent) => {
    e.preventDefault();
    const body = { id: slug(r.name), name: r.name, permissions: r.permissions.split(/[\s,]+/).filter(Boolean), clientOnly: r.clientOnly };
    if (await a.run(() => api("/api/admin/roles", { method: "PUT", body }), `${r.name} saved.`)) {
      setForm("");
      setR({ name: "", permissions: "", clientOnly: false });
      roles.again();
    }
  };
  return (
    <section>
      <Head title="Roles & permissions" lede="Built-in roles can't be changed. Make your own from permissions; * covers everything, health.* a whole module, *.read every read." />
      {a.note}
      <Section title="Roles" sub="Built-in roles first, then your own." flush>
      <State loading={roles.loading} error={roles.error}>
        <DataTable
          rows={roles.data ?? []}
          label="Roles"
          rowKey={(x) => x.id}
          columns={[
            { key: "name", label: "Role", head: true, width: "280px", value: (x) => x.name, render: (x) => (<>{x.name}{x.builtIn && <span className="chip">Built in</span>}{x.clientOnly && <span className="chip">One client</span>}</>) },
            { key: "permissions", label: "Permissions", mono: true, value: (x) => x.permissions.join(", ") }
          ]}
        />
      </State>
      </Section>
      <Section title="New role" sub="Pick the permissions it gives. People get it in Users & groups.">
      <Button onClick={() => { a.clear(); setForm("save"); }}>New role</Button>
      {form === "save" && <ActionDialog title="New role" busy={a.busy} close={() => setForm("")}>
        {a.note}
        <form className="stack-form" onSubmit={save}>
        <Field label="Name" required>
          <Input value={r.name} onChange={(_, d) => setR({ ...r, name: d.value })} placeholder="Release manager" />
        </Field>
        <Field label="Permissions" hint="Separated by spaces or commas, for example client.read *.read components.change" required>
          <Textarea value={r.permissions} onChange={(_, d) => setR({ ...r, permissions: d.value })} />
        </Field>
        <Checkbox label="For people at one client only" checked={r.clientOnly} onChange={(_, d) => setR({ ...r, clientOnly: !!d.checked })} />
        <div>
          <Button appearance="primary" type="submit" disabled={!slug(r.name) || !r.permissions.trim() || a.busy}>
            Save role
          </Button>
        </div>
      </form>
      </ActionDialog>}
      </Section>
    </section>
  );
}

interface Assignment {
  principal: string;
  roleId: string;
  clientId?: string;
}

function People({ me }: Readonly<PageProps>) {
  const list = useData<Assignment[]>("/api/admin/assignments");
  const roles = useData<Role[]>("/api/admin/roles");
  const review = useReview();
  const [form, setForm] = useState("");
  const a = useAction();
  const [f, setF] = useState({ principal: "", roleId: "viewer", clientId: "" });
  const roleName = (id: string) => roles.data?.find((r) => r.id === id)?.name ?? id;
  const clientName = (id?: string) => (id ? me.clients.find((c) => c.id === id)?.name ?? id : "Whole organisation");
  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (await a.run(() => api("/api/admin/assignments", { method: "POST", body: { principal: f.principal.trim(), roleId: f.roleId, ...(f.clientId ? { clientId: f.clientId } : {}) } }), "Role given.")) {
      setForm("");
      setF({ ...f, principal: "" });
      list.again();
    }
  };
  const remove = async (x: Assignment) => {
    if (await a.run(() => api("/api/admin/assignments", { method: "DELETE", body: x }), "Role taken away.")) list.again();
  };
  return (
    <section>
      <Head title="Users & groups" lede="Who has which role, for the whole organisation or one client." />
      {review.dialog}
      {a.note}
      <Button onClick={() => { a.clear(); setForm("add"); }}>Give role</Button>
      {form === "add" && <ActionDialog title="Give role" busy={a.busy} close={() => setForm("")}>
        {a.note}
        <form className="stack-form" onSubmit={add}>
        <Field label="Person or group id" required>
          <Input value={f.principal} onChange={(_, d) => setF({ ...f, principal: d.value })} placeholder="sam.example" />
        </Field>
        <Field label="Role">
          <Choice value={f.roleId} onChange={(v) => setF({ ...f, roleId: v })} options={(roles.data ?? []).map((r) => ({ value: r.id, label: r.name }))} />
        </Field>
        <Field label="For">
          <Choice value={f.clientId} onChange={(v) => setF({ ...f, clientId: v })} options={[{ value: "", label: "Whole organisation" }, ...me.clients.map((c) => ({ value: c.id, label: c.name }))]} />
        </Field>
        <Button appearance="primary" type="submit" icon={<Add20Regular />} disabled={!f.principal.trim() || a.busy}>
          Give role
        </Button>
      </form>
      </ActionDialog>}
      <State loading={list.loading} error={list.error} empty={list.data?.length === 0 && "Nobody has a role yet."}>
        <DataTable
          rows={list.data ?? []}
          label="Roles given"
          rowKey={(x) => `${x.principal}|${x.roleId}|${x.clientId ?? ""}`}
          initialSort={{ key: "person" }}
          columns={[
            { key: "person", label: "Person", head: true, mono: true, value: (x) => x.principal },
            { key: "role", label: "Role", value: (x) => roleName(x.roleId) },
            { key: "for", label: "For", value: (x) => clientName(x.clientId) },
            { key: "remove", label: "Take away", width: "100px", value: () => "", render: (x) => <Button appearance="subtle" size="small" icon={<Delete20Regular />} aria-label={`Take ${roleName(x.roleId)} away from ${x.principal}`} disabled={x.principal === me.principal.id && x.roleId === "org-admin"} onClick={() => review.open({ title: "Take away role", detail: `${x.principal} · ${roleName(x.roleId)} · ${clientName(x.clientId)}`, action: "Take away", submit: () => remove(x) })} /> }
          ]}
        />
      </State>
    </section>
  );
}

function Modules({ me, client, reload }: Readonly<PageProps>) {
  const ent = useData<{ addOns: string[]; modulesOff?: string[] }>(client ? "/api/admin/entitlement" : null);
  const review = useReview();
  const a = useAction();
  const [addOns, setAddOns] = useState<string[]>([]);
  const [off, setOff] = useState<string[]>([]);
  useEffect(() => {
    if (ent.data) {
      setAddOns(ent.data.addOns);
      setOff(ent.data.modulesOff ?? []);
    }
  }, [ent.data]);
  const toggle = (list: string[], id: string, on: boolean) => (on ? [...new Set([...list, id])] : list.filter((x) => x !== id));
  const save = async () => {
    if (await a.run(() => api("/api/admin/entitlement", { method: "PUT", body: { addOns, modulesOff: off } }))) reload();
  };
  const ADDONS = [
    ["business-central", "Business Central"],
    ["sharepoint", "SharePoint"],
    ["assistant-mcp", "Assistant & MCP"]
  ];
  return (
    <section>
      <Head title="Modules" lede="What this client has. A module that's off is hidden everywhere for them: menu, pages, jobs, tools and reports." />
      {review.dialog}
      {a.note}
      {!client ? (
        <NeedClient me={me} />
      ) : (
        <State loading={ent.loading} error={ent.error}>
          {[...new Set(me.modules.map((m) => m.group ?? "Other"))].map((g) => {
            const mods = me.modules.filter((m) => (m.group ?? "Other") === g);
            const on = mods.filter((m) => !off.includes(m.id)).length;
            return <Section key={g} title={g} sub={`${on} of ${mods.length} on.`}>
              <div className="module-tiles">
                {mods.map((m) => {
                  const isOn = !off.includes(m.id);
                  const valueFor = () => {
                    if (m.reports) return `${m.reports} report${m.reports > 1 ? "s" : ""}`;
                    return "";
                  };
                  const valueFor2 = () => {
                    if (m.jobs) return `${m.jobs} job${m.jobs > 1 ? "s" : ""}`;
                    return "";
                  };
                  const valueFor3 = () => {
                    if (m.pages?.length) return `${m.pages.length} page${m.pages.length > 1 ? "s" : ""}`;
                    return "";
                  };
                  const bits = [valueFor3(), valueFor2(), valueFor()].filter(Boolean);
                  return <div key={m.id} className={`module-tile${isOn ? " on" : ""}`}>
                    <div className="module-tile-body">
                      <span className="module-tile-icon" aria-hidden>{m.name.slice(0, 1)}</span>
                      <div><strong>{m.name}</strong><div className="tile-sub">{bits.join(" · ") || "Runs behind the scenes"}</div></div>
                    </div>
                    <Switch label={(() => {
                      if (m.id === "admin") return "Always on";
                      if (isOn) return "On";
                      return "Off";
                    })()} checked={isOn} disabled={m.id === "admin"} onChange={(_, d) => setOff(toggle(off, m.id, !d.checked))} aria-label={`${m.name} on`} />
                  </div>;
                })}
              </div>
            </Section>;
          })}
          <Section title="Add-ons" sub="Bought separately from the plan.">
          <div className="checks">
            {ADDONS.map(([id, name]) => (
              <Switch key={id} label={name} checked={addOns.includes(id as string)} onChange={(_, d) => setAddOns(toggle(addOns, id as string, d.checked))} />
            ))}
          </div>
          </Section>
          <Button appearance="primary" onClick={() => review.open({ title: "Save module settings", detail: `Update modules and add-ons for ${me.clients.find((x) => x.id === client)?.name}?`, action: "Save", submit: save })} disabled={a.busy}>
            Save
          </Button>
        </State>
      )}
    </section>
  );
}

function BrandingPage({ me, reload }: Readonly<PageProps>) {
  const review = useReview();
  const a = useAction();
  const { palette } = usePrefs();
  const personal = PALETTES.find(([, colour]) => colour === palette)?.[0];
  const [b, setB] = useState<Branding>(me.branding);
  const ok = /^#[0-9a-f]{6}$/i.test(b.colour.trim());
  const shown = ok ? b.colour.trim() : me.branding.colour;
  const textOn = onBrand(shown), buttons = textOnLight(shown);
  const root = document.documentElement.dataset.theme;
  const pageDark = root === "slate" || root === "dark" || (!root && matchMedia("(prefers-color-scheme: dark)").matches);
  const save = async () => {
    if (await a.run(() => api("/api/admin/branding", { method: "PUT", body: b }))) reload();
  };
  const validationMessageValue = () => {
    if (ok) return `Text on it: ${textOn === "#ffffff" ? "white" : "dark"} (${contrast(shown, textOn).toFixed(1)}:1).${buttons.toLowerCase() !== shown.toLowerCase() ? (" Buttons and links use the darker " + buttons + " so they read on white.") : ""}`;
    return "A colour looks like #1b3a5c.";
  };
  return (
    <section>
      <Head title="Branding" lede="How the console looks for everyone in your organisation. Any colour works: text on it is white or dark, whichever reads better, and buttons and links use a shade of it that reads on white. In dark mode a lighter shade is used for text and links." />
      {review.dialog}
      {a.note}
      {personal && (
        <MessageBar intent="warning">
          <MessageBarBody>
            Your {personal} palette overrides the organisation’s colour in this browser. Saving branding leaves your personal choice in place.{" "}
            <Button size="small" onClick={() => setPref("palette", "")}>Use organisation colour</Button>
          </MessageBarBody>
        </MessageBar>
      )}
      <div className="split">
        <div className="stack-form">
          <Field label="Product name">
            <Input value={b.productName} onChange={(_, d) => setB({ ...b, productName: d.value })} />
          </Field>
          <fieldset className="swatches">
            <legend>Colour</legend>
            {PALETTES.map(([n, c]) => (
              <button key={n} type="button" className={`swatch${b.colour.toLowerCase() === c ? " on" : ""}`} aria-pressed={b.colour.toLowerCase() === c} onClick={() => setB({ ...b, colour: c })}>
                <span style={{ background: c }} aria-hidden="true" />
                {n}
              </button>
            ))}
          </fieldset>
          <Field label="Or your own colour" validationState={ok ? "none" : "error"}
            validationMessage={validationMessageValue()}>
            <div className="colour-pick">
              <input type="color" aria-label="Pick a colour" value={shown} onChange={(e) => setB({ ...b, colour: e.target.value })} />
              <Input value={b.colour} onChange={(_, d) => setB({ ...b, colour: d.value })} />
            </div>
          </Field>
          <Field label="How much colour">
            <RadioGroup value={b.level} onChange={(_, d) => setB({ ...b, level: d.value as Branding["level"] })}>
              <Radio value="tinted" label="Tinted menu" />
              <Radio value="header" label="Brand colour header" />
              <Radio value="neutral" label="Neutral" />
            </RadioGroup>
          </Field>
          <Field label="Support link" hint="Starts with https://">
            <Input value={b.supportUrl ?? ""} onChange={(_, d) => setB({ ...b, supportUrl: d.value || undefined })} />
          </Field>
          <div>
            <Button appearance="primary" onClick={() => review.open({ title: "Save branding", detail: `Apply ${b.productName} and ${b.colour} for everyone in this organisation?`, action: "Save", submit: save })} disabled={!ok || a.busy}>
              Save branding
            </Button>
          </div>
        </div>
        <div className={`preview lvl-${b.level}`} style={{ ["--brand" as string]: shown, ["--on-brand" as string]: textOn }} aria-label="Preview">
          <div className="pv-top">
            <span className="logo mark">{initials(b.productName)}</span>
            {b.productName || "Admin Console"}
          </div>
          <div className="pv-body">
            <div className="pv-nav">
              <i className="on" />
              <i />
              <i />
              <i />
            </div>
            <div className="pv-panel">
              <b />
              <span />
              <span />
              <FluentProvider theme={brandThemes(shown)[(() => {
                if (root === "slate" || root === "sepia") return root;
                if (pageDark) return "dark";
                return "light";
              })()]} className="pv-sample" style={{ ["--link" as string]: accentColours(shown)[pageDark ? "dark" : "light"] }}>
                <Button appearance="primary" size="small" tabIndex={-1}>Save</Button>
                <a href="#/admin/branding" tabIndex={-1} onClick={(e) => e.preventDefault()}>A link</a>
              </FluentProvider>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

interface AuditEntry {
  seq: number;
  at: string;
  who: string;
  what: string;
  clientId?: string;
  result: "ok" | "refused" | "failed";
  reason?: string;
}

function Audit(_: Readonly<PageProps>) {
  const now = new Date();
  const [month, setMonth] = useState(`${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`);
  const m = month.replace("-", "");
  const [scope,filter] = useState("all");
  const list = useData<AuditEntry[]>(/^\d{6}$/.test(m) ? `/api/admin/audit?month=${m}&scope=${scope}` : null);
  const a = useAction();
  const verify = () =>
    a.run(async () => {
      const r = await api<{ ok: boolean; entries: number; brokenAt?: { seq: number; reason: string } }>(`/api/admin/audit/verify?month=${m}`);
      if (!r.ok) throw new Error(`Entry ${r.brokenAt?.seq}: ${r.brokenAt?.reason}`);
    }, "The chain is unbroken: no entry was changed or removed.");
  return (
    <section>
      <Head title="Audit log" lede="Everything changed in the console, and every refusal. Entries are chained, so a changed or missing one shows." />
      {a.note}
      <div className="row-form">
        <Field label="Month">
          <Input type="month" value={month} onChange={(_, d) => setMonth(d.value)} />
        </Field>
        <Choice label="Audit events" value={scope} onChange={filter} options={[{value:"all",label:"All events"},{value:"signins",label:"Sign-ins and sign-outs"},{value:"access",label:"Console access history"}]}/>
        <Button onClick={list.again}>Refresh</Button>
        <Button icon={<CheckmarkCircle20Regular />} onClick={() => void verify()} disabled={a.busy}>
          Check the chain
        </Button>
        <Button icon={<ArrowDownload20Regular />} onClick={() => void a.run(() => download(`/api/admin/audit/export?month=${m}&scope=${scope}`, `audit-${m}.csv`), "Downloaded.")}>
          Export CSV
        </Button>
      </div>
      <State loading={list.loading} error={list.error} empty={list.data?.length === 0 && "No matching events this month."}>
        <DataTable
          rows={list.data ?? []}
          label="Audit entries"
          rowKey={(e) => String(e.seq)}
          initialSort={{ key: "when", desc: true }}
          columns={[
            { key: "when", label: "When", width: "200px", value: (e) => e.at, render: (e) => (<><span className={`dot ${(() => {
              if (e.result === "ok") return "good";
              if (e.result === "refused") return "amber";
              return "red";
            })()}`} title={e.result} /><span className="sr">{e.result} </span>{when(e.at)}</>) },
            { key: "who", label: "Who", mono: true, value: (e) => e.who },
            { key: "what", label: "What", value: (e) => e.what },
            { key: "result", label: "Result", value: (e) => e.result, width: "100px" },
            { key: "client", label: "Client", value: (e) => e.clientId ?? "" }
          ]}
        />
      </State>
    </section>
  );
}

function Billing({ me, reload }: Readonly<PageProps>) {
  const places = useData<{ used: number; clients: string[] }>("/api/admin/places");
  const review = useReview();
  const a = useAction();
  const setPlan = async (plan: string) => {
    if (await a.run(() => api("/api/admin/plan", { method: "PUT", body: { plan, ...(me.plan.trialEndsAt ? { trialEndsAt: me.plan.trialEndsAt } : {}) } }))) reload();
  };
  return (
    <section>
      <Head title="Licences & billing" lede="Your plan, and the client places in use. Test clients and non-production environments never use a place." />
      {review.dialog}
      {a.note}
      <div className="tiles">
        <div className="tile">
          <div className="tile-label">Client places in use</div>
          <div className="tile-value">{places.loading ? "…" : places.data?.used ?? "–"}</div>
          <div className="tile-sub">Clients with a production environment</div>
        </div>
      </div>
      <Field label="Plan">
        <Choice value={me.plan.plan} onChange={(v) => review.open({ title: "Change plan", detail: `Switch the organisation to ${v}?`, action: "Change plan", submit: () => setPlan(v) })} options={[{ value: "essentials", label: "Essentials" }, { value: "professional", label: "Professional" }]} />
      </Field>
    </section>
  );
}

/** The pages the shell can show, by menu route. */
export const PAGES: Record<string, { component: (p: PageProps) => ReactNode }> = {
  "#/admin/clients": { component: Clients },
  "#/admin/roles": { component: Roles },
  "#/admin/people": { component: People },
  "#/admin/modules": { component: Modules },
  "#/admin/branding": { component: BrandingPage },
  "#/admin/audit": { component: Audit },
  "#/admin/billing": { component: Billing }
};
