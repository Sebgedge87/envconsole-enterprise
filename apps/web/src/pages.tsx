/** Home and the admin pages. Each reads and writes through the admin module's API routes. */
import { Button, Checkbox, Field, Input, MessageBar, MessageBarBody, Radio, RadioGroup, Select, Spinner, Switch, Table, TableBody, TableCell, TableHeader, TableHeaderCell, TableRow, Textarea } from "@fluentui/react-components";
import { Add20Regular, ArrowDownload20Regular, CheckmarkCircle20Regular, Delete20Regular } from "@fluentui/react-icons";
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { api, contrastWithWhite, currentClientId, download, type Branding, type Me } from "./api.js";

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
  // Read again when the chosen client changes, even if the address doesn't name it.
  const client = currentClientId();
  useEffect(() => {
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
  return { data, error, loading, again: useCallback(() => setN((x) => x + 1), []) };
}

/** Runs a change and shows how it went. */
export function useAction(): { run: (f: () => Promise<unknown>, done?: string) => Promise<boolean>; note: ReactNode; busy: boolean; clear: () => void } {
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (f: () => Promise<unknown>, done = "Saved.") => {
    setBusy(true);
    try {
      await f();
      setMsg({ ok: true, text: done });
      return true;
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
      return false;
    } finally {
      setBusy(false);
    }
  };
  const note = msg ? (
    <MessageBar intent={msg.ok ? "success" : "error"} className="note">
      <MessageBarBody>{msg.text}</MessageBarBody>
    </MessageBar>
  ) : null;
  const clear = useCallback(() => setMsg(null), []);
  return { run, note, busy, clear };
}

export function Head({ title, lede, crumb = "Settings" }: { title: string; lede: string; crumb?: string }) {
  return (
    <>
      <div className="crumb">{crumb}</div>
      <h1 className="title">{title}</h1>
      <p className="lede">{lede}</p>
    </>
  );
}

export function State({ loading, error, empty, children }: { loading: boolean; error: string; empty?: string | false; children: ReactNode }) {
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

export function NeedClient({ me }: { me: Me }) {
  return <p className="empty">{me.clients.length ? "Choose a client in the switcher at the top first." : "Add a client in Settings › Clients first."}</p>;
}

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
const when = (iso: string) => `${day(iso)}, ${new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}`;
const KINDS: Record<string, string> = { dataverse: "Dataverse", "business-central": "Business Central", sharepoint: "SharePoint site", azure: "Azure subscription" };
const initials = (name: string) => name.split(/\s+/).filter(Boolean).map((w) => w[0]).join("").slice(0, 2).toUpperCase() || "EC";
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);

/** Home: the plan, the client and what's on for it. */
export function Home({ me, client }: { me: Me; client: string }) {
  const c = me.clients.find((x) => x.id === client);
  const trial = me.plan.trialEndsAt && new Date(me.plan.trialEndsAt) > new Date() ? new Date(me.plan.trialEndsAt) : null;
  return (
    <section>
      <Head crumb="Home" title={c ? c.name : `Welcome, ${me.principal.name ?? me.principal.id}`} lede={c ? "What's set up for this client." : "Choose a client at the top, or set up your organisation in Settings (the gear at the top right)."} />
      {!me.clients.length && me.menu.some((p) => p.route === "#/admin/clients") && (
        <div className="callout">
          <div>
            <strong>No clients yet.</strong> Sign in with Microsoft and the console finds the tenants and environments you can reach, ready to add as clients.
          </div>
          <a className="callout-link" href="#/admin/clients">
            Find your clients
          </a>
        </div>
      )}
      <div className="tiles">
        <div className="tile">
          <div className="tile-label">Plan</div>
          <div className="tile-value">{me.plan.plan === "professional" ? "Professional" : "Essentials"}</div>
          {trial && <div className="tile-sub">Professional trial until {day(trial.toISOString())}</div>}
        </div>
        <div className="tile">
          <div className="tile-label">Clients you can see</div>
          <div className="tile-value">{me.clients.length}</div>
        </div>
        <div className="tile tint">
          <div className="tile-label">Pages available</div>
          <div className="tile-value">{me.menu.length + 1}</div>
          <div className="tile-sub">{c ? `for ${c.name}` : "across the organisation"}</div>
        </div>
      </div>
      <h2 className="h2">Modules</h2>
      <p className="lede">Modules arrive as each design pack is built. Today: {me.modules.map((m) => m.name).join(", ")}.</p>
    </section>
  );
}

interface Client {
  id: string;
  name: string;
  isTest?: boolean;
  createdAt: string;
}
interface Env {
  id: string;
  name: string;
  kind: string;
  address: string;
  production: boolean;
  group?: string;
}

function Clients({ me, client, reload }: PageProps) {
  const list = useData<Client[]>("/api/admin/clients");
  const envs = useData<Env[]>(client ? "/api/admin/environments" : null);
  const a = useAction();
  const [name, setName] = useState("");
  const [isTest, setTest] = useState(false);
  const [env, setEnv] = useState({ name: "", kind: "dataverse", address: "", production: false });
  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (await a.run(() => api("/api/admin/clients", { method: "POST", body: { id: slug(name), name, isTest } }), `${name} added.`)) {
      setName("");
      setTest(false);
      list.again();
      reload();
    }
  };
  const addEnv = async (e: FormEvent) => {
    e.preventDefault();
    if (await a.run(() => api("/api/admin/environments", { method: "POST", body: { ...env, id: slug(`${client}-${env.name}`) } }), `${env.name} added.`)) {
      setEnv({ name: "", kind: "dataverse", address: "", production: false });
      envs.again();
    }
  };
  const current = me.clients.find((c) => c.id === client);
  return (
    <section>
      <Head title="Clients" lede="The organisations you look after, and their environments." />
      <FindClients reload={reload} onAdded={() => (list.again(), envs.again())} />
      {a.note}
      <form className="row-form" onSubmit={add}>
        <Field label="Client name" required>
          <Input value={name} onChange={(_, d) => setName(d.value)} placeholder="Example Manufacturing Ltd" />
        </Field>
        <Checkbox label="Test client (doesn't use a place)" checked={isTest} onChange={(_, d) => setTest(!!d.checked)} />
        <Button appearance="primary" type="submit" icon={<Add20Regular />} disabled={!slug(name) || a.busy}>
          Add client
        </Button>
      </form>
      <State loading={list.loading} error={list.error} empty={list.data?.length === 0 && "No clients yet."}>
        <Table aria-label="Clients" size="small" className="grid">
          <TableHeader>
            <TableRow>
              <TableHeaderCell>Name</TableHeaderCell>
              <TableHeaderCell>Id</TableHeaderCell>
              <TableHeaderCell>Added</TableHeaderCell>
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.data?.map((c) => (
              <TableRow key={c.id}>
                <TableCell>
                  {c.name}
                  {c.isTest && <span className="chip">Test</span>}
                </TableCell>
                <TableCell className="mono">{c.id}</TableCell>
                <TableCell>{day(c.createdAt)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </State>
      <h2 className="h2">Environments{current ? ` of ${current.name}` : ""}</h2>
      {!client ? (
        <NeedClient me={me} />
      ) : (
        <>
          <form className="row-form" onSubmit={addEnv}>
            <Field label="Name" required>
              <Input value={env.name} onChange={(_, d) => setEnv({ ...env, name: d.value })} placeholder="PROD" />
            </Field>
            <Field label="Kind">
              <Select value={env.kind} onChange={(_, d) => setEnv({ ...env, kind: d.value })}>
                <option value="dataverse">Dataverse</option>
                <option value="business-central">Business Central</option>
                <option value="sharepoint">SharePoint site</option>
                <option value="azure">Azure subscription</option>
              </Select>
            </Field>
            <Field label="Address" required>
              <Input value={env.address} onChange={(_, d) => setEnv({ ...env, address: d.value })} placeholder="https://example.crm11.dynamics.com" />
            </Field>
            <Switch label="Production" checked={env.production} onChange={(_, d) => setEnv({ ...env, production: d.checked })} />
            <Button type="submit" icon={<Add20Regular />} disabled={!slug(env.name) || !env.address || a.busy}>
              Add environment
            </Button>
          </form>
          <State loading={envs.loading} error={envs.error} empty={envs.data?.length === 0 && "No environments yet."}>
            <Table aria-label="Environments" size="small" className="grid">
              <TableHeader>
                <TableRow>
                  <TableHeaderCell>Name</TableHeaderCell>
                  <TableHeaderCell>Kind</TableHeaderCell>
                  <TableHeaderCell>Address</TableHeaderCell>
                </TableRow>
              </TableHeader>
              <TableBody>
                {envs.data?.map((e) => (
                  <TableRow key={e.id}>
                    <TableCell>
                      <span className={`dot ${e.production ? "amber" : "grey"}`} aria-hidden="true" />
                      {e.name}
                      {e.production && <span className="chip">Production</span>}
                    </TableCell>
                    <TableCell>{KINDS[e.kind] ?? e.kind}</TableCell>
                    <TableCell className="mono wrap">{e.address}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </State>
          <ConnectionSection client={client} />
        </>
      )}
    </section>
  );
}

interface ConnectionInfo {
  connection: { tenantId: string; route: "partner-app" | "own-app" | "user"; appClientId?: string; credentialName?: string; credentialKind?: "secret" | "certificate" } | null;
  status: { checkedAt: string; states: { connector: string; state: string; message?: string; fix?: string }[] } | null;
  consentUrl: string | null;
}

const STATE_DOT: Record<string, string> = { connected: "good", "needs-consent": "amber", "missing-permission": "amber", off: "grey" };
const STATE_WORD: Record<string, string> = { connected: "Connected", "needs-consent": "Needs consent", "missing-permission": "Missing permission", "sign-in-failed": "Sign-in failed", unavailable: "Not answering", off: "Off" };

function ConnectionSection({ client }: { client: string }) {
  const info = useData<ConnectionInfo>("/api/admin/connection");
  const a = useAction();
  const [f, setF] = useState({ tenantId: "", route: "partner-app", appClientId: "", credentialName: "", credentialKind: "certificate" });
  useEffect(() => {
    const c = info.data?.connection;
    if (c) setF({ tenantId: c.tenantId, route: c.route, appClientId: c.appClientId ?? "", credentialName: c.credentialName ?? "", credentialKind: c.credentialKind ?? "certificate" });
  }, [info.data]);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    const body = f.route === "own-app" ? f : { tenantId: f.tenantId, route: f.route };
    if (await a.run(() => api("/api/admin/connection", { method: "PUT", body }), "Connection saved.")) info.again();
  };
  return (
    <>
      <h2 className="h2">Connection</h2>
      <p className="lede">How the console signs in to this client's tenant. Secrets and certificates stay in your Key Vault; only their names are kept here.</p>
      {a.note}
      <State loading={info.loading} error={info.error}>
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
                <Select value={f.credentialKind} onChange={(_, d) => setF({ ...f, credentialKind: d.value })}>
                  <option value="certificate">A certificate</option>
                  <option value="secret">A secret</option>
                </Select>
              </Field>
            </>
          )}
          <div>
            <Button appearance="primary" type="submit" disabled={!f.tenantId.trim() || a.busy}>
              Save connection
            </Button>
          </div>
        </form>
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
      <YourSignIn client={client} />
    </>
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
function YourSignIn(_: { client: string }) {
  const st = useData<SignInStatus>("/api/signin/status");
  const a = useAction();
  const c = st.data?.client;
  const tab = useSignInTab(st.again, !!c?.signedIn);
  if (/nothing here/i.test(st.error)) return null;
  return (
    <>
      <h2 className="h2">Your sign-in to this client</h2>
      <p className="lede">On this PC the console reads the client's systems with your own Microsoft account, so you see only what you can see in their tenant. Nothing is changed by signing in; your sign-in is kept encrypted on this PC.</p>
      {a.note}
      <State loading={st.loading} error={st.error}>
        {c && !c.connected && <p className="empty">Save the client's tenant above first.</p>}
        {c?.connected && (
          <div className="stack-form">
            <p>
              <span className={`dot ${c.signedIn ? "good" : "grey"}`} aria-hidden="true" />
              {c.signedIn ? (c.own ? `Signed in to this tenant${c.account ? ` as ${c.account}` : ""}.` : `Read with your sign-in${c.account ? ` as ${c.account}` : ""}. If this tenant asks for its own sign-in (for example multi-factor), sign in to it below.`) : tab.waiting ? "Waiting for the sign-in to finish in the other tab…" : "Not signed in. Sign in with Microsoft at the top of this page, or to this tenant on its own."}
            </p>
            <div className="row-form">
              <Button appearance={c.signedIn ? "secondary" : "primary"} disabled={a.busy} onClick={() => a.run(() => tab.open({ forClient: true }), "A Microsoft sign-in has opened in a new tab. Come back here when it says you're signed in.")}>
                Sign in to this tenant
              </Button>
            </div>
          </div>
        )}
      </State>
    </>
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
function FindClients({ reload, onAdded }: { reload: () => void; onAdded: () => void }) {
  const st = useData<SignInStatus>("/api/signin/status");
  const signedIn = !!st.data?.signedIn;
  const found = useData<Discovery>(signedIn ? "/api/signin/discover" : null);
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
        for (const e of t.environments) envs[e.url] = prev?.envs[e.url] ?? { on: false, name: e.suggestedName, production: e.production };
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
  const signIn = (body: { tenant?: string }) => (setOpened(body.tenant ?? "organizations"), a.run(() => tab.open(body), "A Microsoft sign-in has opened in a new tab. Come back here when it says you're signed in."));
  return (
    <div className="find">
      <h2 className="h2 first">Sign in with Microsoft</h2>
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
            <Button appearance="subtle" disabled={a.busy} onClick={async () => (await a.run(() => api("/api/signin/sign-out", { method: "POST", body: {} }), "Signed out.")) && st.again()}>
              Sign out
            </Button>
          </div>
        )}
        <p className="lede small">
          Signs in with {d?.appSource === "default" ? "Microsoft's Power Platform CLI app, so no app registration is needed" : d?.appSource === "organisation" ? `your organisation's app (${d.app})` : "this client's own app"}.{" "}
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
            <Button disabled={a.busy || (!!ownApp.trim() && !/^[0-9a-f-]{36}$/i.test(ownApp.trim()))} onClick={async () => (await a.run(() => api("/api/signin/app", { method: "PUT", body: { appClientId: ownApp.trim() } }), "Sign-in app saved.")) && (setOwnApp(null), st.again())}>
              Save
            </Button>
          </div>
        )}
      </State>
      {signedIn && (
        <State loading={found.loading && !found.data} error={found.error}>
          {found.data?.note && <p className="lede">{found.data.note}</p>}
          <div className="tenants">
            {found.data?.tenants.map((t) => {
              const p = picks[t.tenantId];
              if (!p) return null;
              const fresh = t.environments.filter((e) => !e.added);
              return (
                <div key={t.tenantId} className="tenant">
                  <div className="tenant-head">
                    <Checkbox
                      checked={p.on || Object.values(p.envs).some((e) => e.on)}
                      disabled={!fresh.length && !!t.clientId}
                      onChange={(_, v) => {
                        const on = !!v.checked;
                        const envs = Object.fromEntries(Object.entries(p.envs).map(([u, e]) => [u, { ...e, on: on && !t.environments.find((x) => x.url === u)?.added }]));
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
                  {t.needsSignIn ? (
                    <div className="row-form indent">
                      <span className="lede inline">This tenant asks for its own sign-in (for example multi-factor).</span>
                      <Button size="small" disabled={a.busy} onClick={() => signIn({ tenant: t.tenantId })}>
                        Sign in to this tenant
                      </Button>
                    </div>
                  ) : t.error ? (
                    <p className="lede indent">Couldn't list its environments: {t.error}</p>
                  ) : !t.environments.length ? (
                    <p className="lede indent">No Dataverse environments you can reach here.</p>
                  ) : (
                    <ul className="envs">
                      {t.environments.map((e) => {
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
                                <Input size="small" className="env-short" aria-label={`Short name for ${e.friendlyName}`} value={pe.name} onChange={(_, v) => setEnv(t.tenantId, e.url, { name: v.value })} />
                                <Switch label="Production" checked={pe.production} onChange={(_, v) => setEnv(t.tenantId, e.url, { production: !!v.checked })} />
                              </>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              );
            })}
          </div>
          {!!found.data?.more && <p className="lede">{found.data.more} more tenants aren't shown. Add one by its address below.</p>}
          <form
            className="row-form"
            onSubmit={async (e) => {
              e.preventDefault();
              if (await a.run(() => api("/api/signin/tenant", { method: "POST", body: { text: other } }), "Tenant added to the list.")) (setOther(""), found.again());
            }}
          >
            <Field label="Add another tenant" hint="An environment address (https://example.crm11.dynamics.com), a domain or a tenant id">
              <Input value={other} onChange={(_, v) => setOther(v.value)} />
            </Field>
            <Button type="submit" disabled={a.busy || !other.trim()}>
              Add to the list
            </Button>
          </form>
          <div className="row-form">
            <Button appearance="primary" disabled={a.busy || !chosen.length} onClick={add}>
              {newClients ? `Add ${newClients} ${newClients === 1 ? "client" : "clients"}` : "Add"}
              {newEnvs ? ` and ${newEnvs} ${newEnvs === 1 ? "environment" : "environments"}` : ""}
            </Button>
          </div>
        </State>
      )}
      <h2 className="h2">Or add a client yourself</h2>
      <p className="lede">For a client you can't sign in to from here.</p>
    </div>
  );
}

interface Role {
  id: string;
  name: string;
  permissions: string[];
  builtIn?: boolean;
  clientOnly?: boolean;
}

function Roles(_: PageProps) {
  const roles = useData<Role[]>("/api/admin/roles");
  const a = useAction();
  const [r, setR] = useState({ name: "", permissions: "", clientOnly: false });
  const save = async (e: FormEvent) => {
    e.preventDefault();
    const body = { id: slug(r.name), name: r.name, permissions: r.permissions.split(/[\s,]+/).filter(Boolean), clientOnly: r.clientOnly };
    if (await a.run(() => api("/api/admin/roles", { method: "PUT", body }), `${r.name} saved.`)) {
      setR({ name: "", permissions: "", clientOnly: false });
      roles.again();
    }
  };
  return (
    <section>
      <Head title="Roles & permissions" lede="Built-in roles can't be changed. Make your own from permissions; * covers everything, health.* a whole module, *.read every read." />
      {a.note}
      <State loading={roles.loading} error={roles.error}>
        <Table aria-label="Roles" size="small" className="grid">
          <TableHeader>
            <TableRow>
              <TableHeaderCell>Role</TableHeaderCell>
              <TableHeaderCell>Permissions</TableHeaderCell>
            </TableRow>
          </TableHeader>
          <TableBody>
            {roles.data?.map((x) => (
              <TableRow key={x.id}>
                <TableCell>
                  {x.name}
                  {x.builtIn && <span className="chip">Built in</span>}
                  {x.clientOnly && <span className="chip">One client</span>}
                </TableCell>
                <TableCell className="mono wrap">{x.permissions.join(", ")}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </State>
      <h2 className="h2">New role</h2>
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
    </section>
  );
}

interface Assignment {
  principal: string;
  roleId: string;
  clientId?: string;
}

function People({ me }: PageProps) {
  const list = useData<Assignment[]>("/api/admin/assignments");
  const roles = useData<Role[]>("/api/admin/roles");
  const a = useAction();
  const [f, setF] = useState({ principal: "", roleId: "viewer", clientId: "" });
  const roleName = (id: string) => roles.data?.find((r) => r.id === id)?.name ?? id;
  const clientName = (id?: string) => (id ? me.clients.find((c) => c.id === id)?.name ?? id : "Whole organisation");
  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (await a.run(() => api("/api/admin/assignments", { method: "POST", body: { principal: f.principal.trim(), roleId: f.roleId, ...(f.clientId ? { clientId: f.clientId } : {}) } }), "Role given.")) {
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
      {a.note}
      <form className="row-form" onSubmit={add}>
        <Field label="Person or group id" required>
          <Input value={f.principal} onChange={(_, d) => setF({ ...f, principal: d.value })} placeholder="sam.example" />
        </Field>
        <Field label="Role">
          <Select value={f.roleId} onChange={(_, d) => setF({ ...f, roleId: d.value })}>
            {roles.data?.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="For">
          <Select value={f.clientId} onChange={(_, d) => setF({ ...f, clientId: d.value })}>
            <option value="">Whole organisation</option>
            {me.clients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </Field>
        <Button appearance="primary" type="submit" icon={<Add20Regular />} disabled={!f.principal.trim() || a.busy}>
          Give role
        </Button>
      </form>
      <State loading={list.loading} error={list.error} empty={list.data?.length === 0 && "Nobody has a role yet."}>
        <Table aria-label="Roles given" size="small" className="grid">
          <TableHeader>
            <TableRow>
              <TableHeaderCell>Person</TableHeaderCell>
              <TableHeaderCell>Role</TableHeaderCell>
              <TableHeaderCell>For</TableHeaderCell>
              <TableHeaderCell>
                <span className="sr">Actions</span>
              </TableHeaderCell>
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.data?.map((x) => (
              <TableRow key={`${x.principal}|${x.roleId}|${x.clientId ?? ""}`}>
                <TableCell className="mono">{x.principal}</TableCell>
                <TableCell>{roleName(x.roleId)}</TableCell>
                <TableCell>{clientName(x.clientId)}</TableCell>
                <TableCell>
                  <Button appearance="subtle" size="small" icon={<Delete20Regular />} aria-label={`Take ${roleName(x.roleId)} away from ${x.principal}`} disabled={x.principal === me.principal.id && x.roleId === "org-admin"} onClick={() => void remove(x)} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </State>
    </section>
  );
}

function Modules({ me, client, reload }: PageProps) {
  const ent = useData<{ addOns: string[]; modulesOff?: string[] }>(client ? "/api/admin/entitlement" : null);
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
      {a.note}
      {!client ? (
        <NeedClient me={me} />
      ) : (
        <State loading={ent.loading} error={ent.error}>
          <h2 className="h2">Modules</h2>
          <div className="checks">
            {me.modules.map((m) => (
              <Switch key={m.id} label={m.name} checked={!off.includes(m.id)} disabled={m.id === "admin"} onChange={(_, d) => setOff(toggle(off, m.id, !d.checked))} />
            ))}
          </div>
          <h2 className="h2">Add-ons</h2>
          <div className="checks">
            {ADDONS.map(([id, name]) => (
              <Switch key={id} label={name} checked={addOns.includes(id as string)} onChange={(_, d) => setAddOns(toggle(addOns, id as string, d.checked))} />
            ))}
          </div>
          <Button appearance="primary" onClick={() => void save()} disabled={a.busy}>
            Save
          </Button>
        </State>
      )}
    </section>
  );
}

const PALETTES: [string, string][] = [
  ["Navy", "#1b3a5c"],
  ["Ocean", "#0f548c"],
  ["Berry", "#8a1538"],
  ["Forest", "#0b5a2e"],
  ["Plum", "#5c2d91"],
  ["Charcoal", "#242424"]
];

function BrandingPage({ me, reload }: PageProps) {
  const a = useAction();
  const [b, setB] = useState<Branding>(me.branding);
  const ratio = contrastWithWhite(b.colour);
  const ok = ratio >= 4.5;
  const save = async () => {
    if (await a.run(() => api("/api/admin/branding", { method: "PUT", body: b }))) reload();
  };
  return (
    <section>
      <Head title="Branding" lede="How the console looks for everyone in your organisation. Buttons and links stay blue so they always look clickable." />
      {a.note}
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
          <Field label="Or your own colour" validationState={ok ? "success" : "error"} validationMessage={ok ? `White text contrast ${ratio.toFixed(1)}:1` : `White text contrast ${ratio.toFixed(1)}:1; it needs 4.5:1. Pick a darker colour.`}>
            <Input value={b.colour} onChange={(_, d) => setB({ ...b, colour: d.value })} />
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
            <Button appearance="primary" onClick={() => void save()} disabled={!ok || a.busy}>
              Save branding
            </Button>
          </div>
        </div>
        <div className={`preview lvl-${b.level}`} style={{ ["--brand" as string]: ok ? b.colour : me.branding.colour }} aria-label="Preview">
          <div className="pv-top">
            <span className="logo mark">{initials(b.productName)}</span>
            {b.productName || "Env Console"}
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

function Audit(_: PageProps) {
  const now = new Date();
  const [month, setMonth] = useState(`${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`);
  const m = month.replace("-", "");
  const list = useData<AuditEntry[]>(/^\d{6}$/.test(m) ? `/api/admin/audit?month=${m}` : null);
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
        <Button icon={<CheckmarkCircle20Regular />} onClick={() => void verify()} disabled={a.busy}>
          Check the chain
        </Button>
        <Button icon={<ArrowDownload20Regular />} onClick={() => void a.run(() => download(`/api/admin/audit/export?month=${m}`, `audit-${m}.csv`), "Downloaded.")}>
          Export CSV
        </Button>
      </div>
      <State loading={list.loading} error={list.error} empty={list.data?.length === 0 && "Nothing was recorded this month."}>
        <Table aria-label="Audit entries" size="small" className="grid">
          <TableHeader>
            <TableRow>
              <TableHeaderCell>When</TableHeaderCell>
              <TableHeaderCell>Who</TableHeaderCell>
              <TableHeaderCell>What</TableHeaderCell>
              <TableHeaderCell>Client</TableHeaderCell>
            </TableRow>
          </TableHeader>
          <TableBody>
            {list.data?.map((e) => (
              <TableRow key={e.seq}>
                <TableCell>
                  <span className={`dot ${e.result === "ok" ? "good" : e.result === "refused" ? "amber" : "red"}`} title={e.result} />
                  <span className="sr">{e.result} </span>
                  {when(e.at)}
                </TableCell>
                <TableCell className="mono">{e.who}</TableCell>
                <TableCell className="wrap">{e.what}</TableCell>
                <TableCell>{e.clientId ?? ""}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </State>
    </section>
  );
}

function Billing({ me, reload }: PageProps) {
  const places = useData<{ used: number; clients: string[] }>("/api/admin/places");
  const a = useAction();
  const setPlan = async (plan: string) => {
    if (await a.run(() => api("/api/admin/plan", { method: "PUT", body: { plan, ...(me.plan.trialEndsAt ? { trialEndsAt: me.plan.trialEndsAt } : {}) } }))) reload();
  };
  return (
    <section>
      <Head title="Licences & billing" lede="Your plan, and the client places in use. Test clients and non-production environments never use a place." />
      {a.note}
      <div className="tiles">
        <div className="tile">
          <div className="tile-label">Client places in use</div>
          <div className="tile-value">{places.loading ? "…" : places.data?.used ?? "–"}</div>
          <div className="tile-sub">Clients with a production environment</div>
        </div>
      </div>
      <Field label="Plan">
        <Select value={me.plan.plan} onChange={(_, d) => void setPlan(d.value)}>
          <option value="essentials">Essentials</option>
          <option value="professional">Professional</option>
        </Select>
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
