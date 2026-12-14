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
export function useAction(): { run: (f: () => Promise<unknown>, done?: string) => Promise<boolean>; note: ReactNode; busy: boolean } {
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
  return { run, note, busy };
}

export function Head({ title, lede, crumb = "Admin" }: { title: string; lede: string; crumb?: string }) {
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
  return <p className="empty">{me.clients.length ? "Choose a client in the switcher at the top first." : "Add a client in Admin › Clients first."}</p>;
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
      <Head crumb="Home" title={c ? c.name : `Welcome, ${me.principal.name ?? me.principal.id}`} lede={c ? "What's set up for this client." : "Choose a client at the top, or set up your organisation from the menu."} />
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
  connection: { tenantId: string; route: "partner-app" | "own-app"; appClientId?: string; credentialName?: string; credentialKind?: "secret" | "certificate" } | null;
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
  connected: boolean;
  app: string | null;
  appSource: "client" | "organisation";
  signedIn: boolean;
  account?: string | null;
  at?: string;
  stale?: boolean;
}

/** Local mode: the person's own sign-in to this client's tenant (hidden where the console doesn't offer it). */
function YourSignIn({ client }: { client: string }) {
  const st = useData<SignInStatus>("/api/signin/status");
  const a = useAction();
  const [app, setApp] = useState("");
  const [waiting, setWaiting] = useState(false);
  const again = st.again;
  // While the Microsoft tab is open, look every two seconds for the sign-in to land (for up to five minutes).
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(again, 2000);
    const stop = setTimeout(() => setWaiting(false), 300_000);
    return () => (clearInterval(t), clearTimeout(stop));
  }, [waiting, again]);
  useEffect(() => {
    if (waiting && st.data?.signedIn) setWaiting(false);
  }, [waiting, st.data]);
  if (/nothing here/i.test(st.error)) return null;
  const start = () =>
    a.run(async () => {
      const r = await api<{ url: string }>("/api/signin/start", { method: "POST", body: {} });
      window.open(r.url, "_blank", "noopener");
      setWaiting(true);
    }, "A Microsoft sign-in has opened in a new tab. Come back here when it says you're signed in.");
  const saveApp = async () => {
    if (await a.run(() => api("/api/signin/app", { method: "PUT", body: { appClientId: app.trim() } }), "Sign-in app saved.")) st.again();
  };
  const d = st.data;
  return (
    <>
      <h2 className="h2">Your sign-in to this client</h2>
      <p className="lede">On this PC the console reads the client's systems with your own account, so you see only what you can see in their tenant. Nothing is changed by signing in; your sign-in is kept encrypted on this PC.</p>
      {a.note}
      <State loading={st.loading} error={st.error}>
        {d && !d.connected && <p className="empty">Save the client's tenant above first.</p>}
        {d?.connected && !d.app && (
          <div className="stack-form">
            <p className="lede">Set the app to sign in with: your organisation's app registration, set up as a public client with the redirect address http://localhost (Mobile and desktop applications) and "Allow public client flows" turned on.</p>
            <div className="row-form">
              <Field label="Sign-in app (client) id">
                <Input value={app} onChange={(_, v) => setApp(v.value)} placeholder="00000000-0000-0000-0000-000000000000" />
              </Field>
              <Button disabled={a.busy || !/^[0-9a-f-]{36}$/i.test(app.trim())} onClick={saveApp}>
                Save sign-in app
              </Button>
            </div>
          </div>
        )}
        {d?.connected && d.app && (
          <div className="stack-form">
            <p>
              <span className={`dot ${d.signedIn && !d.stale ? "good" : "grey"}`} aria-hidden="true" />
              {d.signedIn ? (d.stale ? "The client's tenant changed since you signed in: sign in again." : `Signed in${d.account ? ` as ${d.account}` : ""}${d.at ? ` on ${new Date(d.at).toLocaleDateString()}` : ""}.`) : waiting ? "Waiting for the sign-in to finish in the other tab…" : "Not signed in to this client."}
            </p>
            <div className="row-form">
              <Button appearance={d.signedIn ? "secondary" : "primary"} disabled={a.busy} onClick={start}>
                {d.signedIn ? "Sign in again" : "Sign in to this client"}
              </Button>
              {d.signedIn && (
                <Button appearance="subtle" disabled={a.busy} onClick={async () => (await a.run(() => api("/api/signin/sign-out", { method: "POST", body: {} }), "Signed out of this client.")) && st.again()}>
                  Sign out
                </Button>
              )}
            </div>
            <p className="lede">Signs in with {d.appSource === "client" ? "the client's own app" : "your organisation's sign-in app"} ({d.app}).</p>
          </div>
        )}
      </State>
    </>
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
