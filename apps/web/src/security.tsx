/**
 * Security roles (function 16): people, roles (with their privileges) and teams (with members and
 * the Entra group behind them) in every Dataverse environment side by side; and giving or taking
 * roles from a team or person, through the change route, with the record and undo.
 * Content follows the original's public/pages/security.js and roleassign.js; the layout uses the Fluent kit.
 */
import { Button, Checkbox, Field, Input, Textarea } from "@fluentui/react-components";
import { ArrowDownload20Regular, ArrowUndo20Regular, Dismiss20Regular, Search20Regular } from "@fluentui/react-icons";
import { useMemo, useState } from "react";
import { api, download } from "./api.js";
import { Choice } from "./choice.js";
import { DataTable, EnvMatrix, Reason, Section, useChange, useEnvironment, type Column, type MatrixEnv } from "./kit.js";
import { Head, NeedClient, State, useAction, useData, type PageProps } from "./pages.js";

const CRUMB = "Dataverse & Power Platform";
interface Every<T> { environments: MatrixEnv[]; results: Record<string, T>; errors: Record<string, string>; canChange?: boolean }
interface UserRoles { login: string; name: string; businessUnit?: string; roles: string[]; teamRoles: string[]; teams?: { name: string; group: boolean; roles: string[] }[] }
interface RoleInfo { id: string; name: string; managed: boolean; users: number; teams?: number }
interface TeamInfo { name: string; kind: string; groupId?: string; membership?: string; businessUnit?: string; isDefault: boolean; roles: string[]; members: number }
interface TeamDetail extends Omit<TeamInfo, "members"> { members: { name: string; login: string; disabled: boolean; app: boolean }[] }
interface Plan { environment: MatrixEnv; targets: { id: string; kind: string; name: string; businessUnit: string; group?: boolean; isDefault?: boolean; current: string[]; add: { role: string; status: string }[]; remove: { role: string; status: string }[] }[]; problems: string[]; warnings: string[] }
interface Past { id: string; at: string; actor: string; reason: string; kind: string; name: string; undoneAt?: string; changes: { op: string; role: string; target: string; ok: boolean }[] }

const TABS = [{ value: "users", label: "People" }, { value: "roles", label: "Roles" }, { value: "teams", label: "Teams" }, { value: "access", label: "Access report" }, { value: "change", label: "Change roles" }];
const when = (s: string) => s.slice(0, 16).replace("T", " ");
const readable = (d?: Every<unknown>) => (d?.environments ?? []).filter((e) => !d?.errors[e.id]);
const same = (lists: string[][]) => new Set(lists.map((l) => [...l].sort((a, b) => {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}).join("|"))).size <= 1;
const DEPTH: Record<string, [string, string]> = { User: ["User", "d1"], "Business unit": ["BU", "d2"], "Parent: child BUs": ["Parent", "d3"], Organization: ["Org", "d4"] };
const depth = (d?: string) => (d ? <span className={`depth ${DEPTH[d]?.[1] ?? ""}`} title={d}>{DEPTH[d]?.[0] ?? d}</span> : <span className="depth d0" title="None">–</span>);

/** Errors for environments that couldn't be read. */
function Errors({ d }: { d?: Every<unknown> }) {
  const bad = (d?.environments ?? []).filter((e) => d?.errors[e.id]);
  return bad.length ? <p className="banner warn" role="status">Couldn't read {bad.map((e) => `${e.name} (${d!.errors[e.id]})`).join("; ")}.</p> : null;
}

function People({ me }: Readonly<{ me: PageProps["me"] }>) {
  const { data: d, loading, error, again } = useData<Every<UserRoles[]>>("/api/security/users");
  const [diff, setDiff] = useState(false);
  const [none, setNone] = useState(false);
  const envs = readable(d);
  const rows = useMemo(() => {
    const m = new Map<string, { login: string; name: string; cells: Record<string, UserRoles> }>();
    for (const e of envs) for (const u of d?.results[e.id] ?? []) {
      const r = m.get(u.login.toLowerCase()) ?? { login: u.login, name: u.name, cells: {} };
      r.cells[e.id] = u;
      m.set(u.login.toLowerCase(), r);
    }
    return [...m.values()];
  }, [d]);
  const differs = (r: (typeof rows)[number]) => envs.some((e) => !r.cells[e.id]) || !same(envs.map((e) => r.cells[e.id]?.roles ?? []));
  const shown = rows.filter((r) => (!diff || differs(r)) && (!none || envs.some((e) => r.cells[e.id] && !r.cells[e.id]!.roles.length && !r.cells[e.id]!.teamRoles.length)));
  return <State loading={loading} error={error}>
    <Errors d={d} />
    <Section title={`${rows.length} people`} sub="Enabled people and their roles: given directly, and through teams (in grey). — means the person isn't in that environment." flush
      actions={<Button disabled={loading} onClick={again}>Refresh</Button>}>
      <EnvMatrix rows={shown} envs={envs} label="People" rowKey={(r) => r.login} differs={differs} empty="Nobody matches these filters."
        toolbar={<><Checkbox label="Only where roles differ" checked={diff} onChange={(_, x) => setDiff(!!x.checked)} /><Checkbox label="Only people with no role" checked={none} onChange={(_, x) => setNone(!!x.checked)} /></>}
        columns={[{ key: "name", label: "Person", value: (r) => `${r.name} ${r.login}`, render: (r) => <>{r.name}<div className="tile-sub">{r.login}</div></> }]}
        cell={(r, e) => {
          const u = r.cells[e.id];
          if (!u) return <span className="tile-sub">—</span>;
          return <>{u.roles.length ? u.roles.join(", ") : <span className="chip warn">No direct role</span>}{u.teamRoles.length > 0 && <div className="tile-sub" title={(u.teams ?? []).map((t) => `${t.name}: ${t.roles.join(", ")}`).join("\n")}>Teams: {u.teamRoles.join(", ")}</div>}</>;
        }} />
    </Section>
  </State>;
}

function Privileges({ role, close }: Readonly<{ role: string; close: () => void }>) {
  const { data: d, loading, error } = useData<Every<{ name: string; depth: string }[] | null>>(`/api/security/privileges?role=${encodeURIComponent(role)}`);
  const [diff, setDiff] = useState(true);
  const envs = readable(d).filter((e) => Array.isArray(d?.results[e.id]));
  const missing = readable(d).filter((e) => d?.results[e.id] === null);
  const rows = useMemo(() => {
    const m = new Map<string, Record<string, string>>();
    for (const e of envs) for (const p of d?.results[e.id] ?? []) m.set(p.name, { ...(m.get(p.name) ?? {}), [e.id]: p.depth });
    return [...m].map(([name, cells]) => ({ name, cells }));
  }, [d]);
  const differs = (r: (typeof rows)[number]) => new Set(envs.map((e) => r.cells[e.id] ?? "-")).size > 1;
  return <Section title={`Privileges: ${role}`} sub={missing.length ? `Not in ${missing.map((e) => e.name).join(", ")}.` : "What the role allows in each environment."} flush
    actions={<Button size="small" icon={<Dismiss20Regular />} onClick={close}>Close</Button>}>
    <State loading={loading} error={error}>
      <EnvMatrix rows={envs.length > 1 && diff ? rows.filter(differs) : rows} envs={envs} label="Privileges" rowKey={(r) => r.name} differs={envs.length > 1 ? differs : undefined}
        empty={diff ? "The role allows the same in every environment." : "No privileges."}
        toolbar={envs.length > 1 ? <Checkbox label="Only where environments differ" checked={diff} onChange={(_, x) => setDiff(!!x.checked)} /> : undefined}
        columns={[{ key: "name", label: "Privilege", value: (r) => r.name, mono: true }]} cell={(r, e) => depth(r.cells[e.id])} />
    </State>
  </Section>;
}

function Roles() {
  const { data: d, loading, error, again } = useData<Every<RoleInfo[]>>("/api/security/roles");
  const [custom, setCustom] = useState(true);
  const [diff, setDiff] = useState(false);
  const [unused, setUnused] = useState(false);
  const [open, setOpen] = useState<string>();
  const envs = readable(d);
  const rows = useMemo(() => {
    const m = new Map<string, Record<string, RoleInfo>>();
    for (const e of envs) for (const r of d?.results[e.id] ?? []) m.set(r.name, { ...(m.get(r.name) ?? {}), [e.id]: r });
    return [...m].map(([name, cells]) => ({ name, cells, managed: Object.values(cells).every((c) => c.managed) }));
  }, [d]);
  const differs = (r: (typeof rows)[number]) => envs.some((e) => !r.cells[e.id]);
  const shown = rows.filter((r) => (!custom || !r.managed) && (!diff || differs(r)) && (!unused || envs.every((e) => !r.cells[e.id] || (r.cells[e.id]!.users === 0 && !r.cells[e.id]!.teams))));
  return <State loading={loading} error={error}>
    <Errors d={d} />
    {open && <Privileges key={open} role={open} close={() => setOpen(undefined)} />}
    <Section title={`${rows.length} roles`} sub="People who hold each role directly, and teams that give it. Choose a role to compare its privileges." actions={<Button disabled={loading} onClick={again}>Refresh</Button>} flush>
      <EnvMatrix rows={shown} envs={envs} label="Roles" rowKey={(r) => r.name} differs={differs} empty="No roles match these filters."
        toolbar={<><Checkbox label="Only custom roles" checked={custom} onChange={(_, x) => setCustom(!!x.checked)} /><Checkbox label="Only where environments differ" checked={diff} onChange={(_, x) => setDiff(!!x.checked)} /><Checkbox label="Only unused" checked={unused} onChange={(_, x) => setUnused(!!x.checked)} /></>}
        columns={[{ key: "name", label: "Role", value: (r) => r.name, render: (r) => <Button appearance="transparent" size="small" className="link-button" onClick={() => setOpen(r.name)}>{r.name}{r.managed && <span className="chip">Managed</span>}</Button> }]}
        cell={(r, e) => { const c = r.cells[e.id]; if (c) return <span className="nowrap">{c.users} {c.users === 1 ? "person" : "people"}{(() => {
          if (c.teams) return `, ${c.teams} team${c.teams === 1 ? "" : "s"}`;
          return "";
        })()}</span>;
        return <span className="tile-sub">—</span>; }} />
    </Section>
  </State>;
}

function GroupMembers({ id }: Readonly<{ id: string }>) {
  const { data, loading, error } = useData<{ members?: { name: string; login: string; kind: string }[]; error?: string }>(`/api/security/group?id=${id}`);
  return <State loading={loading} error={error}>
    {data?.error ? <p className="tile-sub">{data.error}</p> : <p className="tile-sub">Everyone in the Entra group ({data?.members?.length ?? 0}): {(data?.members ?? []).slice(0, 200).map((m) => m.name || m.login).join(", ")}</p>}
  </State>;
}

function Team({ name, close, me }: Readonly<{ name: string; close: () => void; me: PageProps["me"] }>) {
  const { data: d, loading, error } = useData<Every<TeamDetail[]>>(`/api/security/team?name=${encodeURIComponent(name)}`);
  const [group, setGroup] = useState<string>();
  const cols: Column<TeamDetail["members"][number]>[] = [
    { key: "name", label: "Name", value: (m) => m.name },
    { key: "login", label: "Sign-in", value: (m) => m.login },
    { key: "state", label: "", value: (m) => `${m.disabled ? "Disabled" : ""}${m.app ? "App" : ""}`, render: (m) => <>{m.disabled && <span className="chip warn">Disabled</span>}{m.app && <span className="chip">Application user</span>}</> }
  ];
  return <Section title={`Team: ${name}`} actions={<Button size="small" icon={<Dismiss20Regular />} onClick={close}>Close</Button>}>
    <State loading={loading} error={error}>
      {readable(d).map((e) => (d?.results[e.id] ?? []).map((t, i) => (
        <div key={`${e.id}${i}`} className="team-block">
          <h3>{e.name}{t.businessUnit ? ` · ${t.businessUnit}` : ""}</h3>
          <p className="tile-sub">{t.kind}{t.membership ? ` (${t.membership})` : ""}{t.isDefault ? ". Every user in the business unit is in it" : ""}. Roles: {t.roles.length ? t.roles.join(", ") : "none"}.</p>
          {t.groupId && (group === t.groupId ? <GroupMembers id={t.groupId} /> : <Button size="small" onClick={() => setGroup(t.groupId)}>Show everyone in the Entra group</Button>)}
          {t.groupId && <p className="tile-sub">Below: only people who have opened {e.name} since joining the group.</p>}
          <DataTable rows={t.members} columns={cols} viewOwner={me} label={`Members in ${e.name}`} rowKey={(m) => m.login || m.name} empty="No members." />
        </div>
      )))}
    </State>
  </Section>;
}

function Teams({ me }: Readonly<{ me: PageProps["me"] }>) {
  const { data: d, loading, error, again } = useData<Every<TeamInfo[]>>("/api/security/teams");
  const [groups, setGroups] = useState(false);
  const [diff, setDiff] = useState(false);
  const [open, setOpen] = useState<string>();
  const envs = readable(d);
  const rows = useMemo(() => {
    const m = new Map<string, Record<string, TeamInfo>>();
    for (const e of envs) for (const t of d?.results[e.id] ?? []) m.set(t.name, { ...(m.get(t.name) ?? {}), [e.id]: t });
    return [...m].map(([name, cells]) => ({ name, cells, group: Object.values(cells).some((t) => !!t.groupId) }));
  }, [d]);
  const differs = (r: (typeof rows)[number]) => envs.some((e) => !r.cells[e.id]) || !same(envs.map((e) => r.cells[e.id]?.roles ?? []));
  const shown = rows.filter((r) => (!groups || r.group) && (!diff || differs(r)));
  return <State loading={loading} error={error}>
    <Errors d={d} />
    {open && <Team key={open} name={open} close={() => setOpen(undefined)} me={me} />}
    <Section title={`${rows.length} teams`} sub="Owner teams and teams linked to Entra groups, with the roles they give. Choose a team to see its members." actions={<Button disabled={loading} onClick={again}>Refresh</Button>} flush>
      <EnvMatrix rows={shown} envs={envs} label="Teams" rowKey={(r) => r.name} differs={differs} empty="No teams match these filters."
        toolbar={<><Checkbox label="Only Entra group teams" checked={groups} onChange={(_, x) => setGroups(!!x.checked)} /><Checkbox label="Only where roles differ" checked={diff} onChange={(_, x) => setDiff(!!x.checked)} /></>}
        columns={[{ key: "name", label: "Team", value: (r) => r.name, render: (r) => <Button appearance="transparent" size="small" className="link-button" onClick={() => setOpen(r.name)}>{r.name}{r.group && <span className="chip info">Entra group</span>}</Button> }]}
        cell={(r, e) => { const t = r.cells[e.id]; if (t) return <>{t.roles.length ? t.roles.join(", ") : <span className="tile-sub">No roles</span>}<div className="tile-sub">{t.members} member{t.members === 1 ? "" : "s"}</div></>;
        return <span className="tile-sub">—</span>; }} />
    </Section>
  </State>;
}

const STATUS: Record<string, [string, string]> = { add: ["Will be given", "ok"], has: ["Already has it", ""], missing: ["No such role", "bad"], remove: ["Will be taken away", "warn"], absent: ["Doesn't have it", ""] };

function Change({ me, client }: Readonly<Pick<PageProps, "me" | "client">>) {
  const roles = useData<Every<RoleInfo[]>>("/api/security/roles");
  const envs = readable(roles.data);
  const [kind, setKind] = useState("user");
  const [name, setName] = useState("");
  const [add, setAdd] = useState("");
  const [remove, setRemove] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [plans, setPlans] = useState<Plan[]>();
  const [reason, setReason] = useState("");
  const check = useAction();
  const { env, picker } = useEnvironment(client);
  const history = useData<{ changes: Past[]; canChange: boolean }>(env ? `/api/security/assign/list?environment=${env.id}` : null);
  const [applyEnv, setApplyEnv] = useState<string>();
  const [undoing, setUndoing] = useState<string>();
  const apply = useChange("/api/security/assign/apply", () => { history.again(); setPlans(undefined); });
  const undo = useChange("/api/security/assign/undo", () => { history.again(); setUndoing(undefined); });
  const [undoReason, setUndoReason] = useState("");
  const dl = useAction();
  const lines = (s: string) => s.split(/[\n,]/).map((x) => x.trim()).filter(Boolean);
  const chosen = picked.length ? picked : envs.map((e) => e.id);
  const body = { kind, name: name.trim(), add: lines(add), remove: lines(remove) };
  const allRoles = [...new Set(envs.flatMap((e) => (roles.data?.results[e.id] ?? []).map((r) => r.name)))].sort((a, b) => a.localeCompare(b));
  const canChange = roles.data?.canChange ?? false;
  const past: Column<Past>[] = [
    { key: "at", label: "When", value: (p) => p.at, render: (p) => <span className="nowrap">{when(p.at)}</span> },
    { key: "who", label: "Team or person", value: (p) => p.name },
    { key: "what", label: "Changes", value: (p) => p.changes.map((x) => x.role).join(", "), render: (p) => <>{p.changes.map((x) => `${x.op === "add" ? "+" : "−"} ${x.role}${x.ok ? "" : " (failed)"}`).join(", ")}</> },
    { key: "by", label: "By", value: (p) => p.actor, render: (p) => <>{p.actor}<div className="tile-sub">{p.reason}</div></> },
    { key: "do", label: "", value: (p) => p.undoneAt ?? "", render: (p) => <div className="row-form">
      <Button size="small" icon={<ArrowDownload20Regular />} disabled={dl.busy} onClick={() => dl.run(() => download(`/api/security/assign/record?environment=${env!.id}&id=${p.id}`, "role-change.xlsx"), "Downloaded.")}>Download</Button>
      {p.undoneAt ? <span className="chip">Undone {when(p.undoneAt)}</span> : canChange && <Button size="small" icon={<ArrowUndo20Regular />} onClick={() => { setUndoing(p.id); setUndoReason(""); }}>Undo</Button>}
    </div> }
  ];
  return <>
    <Section title="Give or take away roles" sub="Plan the change in one or more environments first; nothing changes until you apply it in an environment. Changing roles needs the System Administrator role there.">
      <div className="row-form wrap">
        <Choice label="Who" value={kind} onChange={(v) => { setKind(v); setPlans(undefined); }} options={[{ value: "user", label: "A person" }, { value: "team", label: "A team" }]} />
        <Field label={kind === "team" ? "Team name" : "Sign-in name"}><Input id="sec-name" value={name} onChange={(_, d) => setName(d.value)} placeholder={kind === "team" ? "Sales team" : "sam@example.com"} /></Field>
      </div>
      <div className="row-form wrap">
        <Field label="Roles to give (one per line)"><Textarea id="sec-add" rows={3} value={add} onChange={(_, d) => setAdd(d.value)} placeholder={allRoles[0] ?? "Salesperson"} /></Field>
        <Field label="Roles to take away (one per line)"><Textarea id="sec-remove" rows={3} value={remove} onChange={(_, d) => setRemove(d.value)} /></Field>
      </div>
      <div className="pills" role="group" aria-label="Environments">
        {envs.map((e) => <Checkbox key={e.id} label={e.name} checked={chosen.includes(e.id)} onChange={(_, x) => setPicked(x.checked ? [...new Set([...chosen, e.id])] : chosen.filter((y) => y !== e.id))} />)}
      </div>
      <Button appearance="primary" icon={<Search20Regular />} disabled={check.busy || !name.trim() || (!body.add.length && !body.remove.length)}
        onClick={() => check.run(async () => setPlans((await api<{ plans: Plan[] }>("/api/security/assign/plan", { method: "POST", body: { ...body, environments: chosen } })).plans), "Checked. Nothing has changed yet.")}>{check.busy ? "Checking…" : "Check what would change"}</Button>
      {check.note}
      <p className="tile-sub">Known roles: {allRoles.length ? `${allRoles.length}, for example ${allRoles.slice(0, 4).join(", ")}` : "loading…"}</p>
    </Section>
    {plans?.map((p) => {
      const subValue = () => {
        if (p.problems.length) return undefined;
        if (p.targets.length) return `${p.targets.length} ${kind === "team" ? "team" : "person"} found.`;
        return undefined;
      };
      return <Section key={p.environment.id} title={p.environment.name} sub={subValue()}>
      {p.problems.map((x) => <p key={x} className="banner bad">{x}</p>)}
      {p.warnings.map((x) => <p key={x} className="banner warn">{x}</p>)}
      {p.targets.map((t) => <div key={t.id}>
        <p><strong>{t.name}</strong> · {t.businessUnit}{t.group ? " · Entra group team: everyone in the group gets these roles" : ""}{t.isDefault ? " · every user in the business unit" : ""}. Has now: {t.current.join(", ") || "no roles"}.</p>
        <ul className="plain-list">{[...t.add, ...t.remove].map((r) => <li key={r.role + r.status}><span className={`chip ${STATUS[r.status]?.[1] ?? ""}`}>{STATUS[r.status]?.[0] ?? r.status}</span> {r.role}</li>)}</ul>
      </div>)}
      {!p.problems.length && p.targets.some((t) => t.add.some((x) => x.status === "add") || t.remove.some((x) => x.status === "remove")) && (() => {
        if (canChange) return <>
        <Reason value={applyEnv === p.environment.id ? reason : ""} onChange={(v) => { setApplyEnv(p.environment.id); setReason(v); }} production={p.environment.production} />
        <Button appearance="primary" disabled={apply.busy || applyEnv !== p.environment.id || reason.trim().length < 3} onClick={() => apply.send({ ...body, environment: p.environment.id, reason })}>Apply in {p.environment.name}</Button>
        {applyEnv === p.environment.id && apply.outcome}
      </>;
        return <p className="tile-sub">Changing roles needs the Change role assignments permission.</p>;
      })()}
    </Section>;
    })}
    <Section title={`Role changes made here (${history.data?.changes.length ?? 0})`} sub="Choose the environment above to see its changes." flush>
      <div className="pad">{picker}</div>
      <State loading={history.loading && !history.data} error={history.error}>
        <DataTable rows={history.data?.changes ?? []} columns={past} viewOwner={me} label="Role changes" rowKey={(p) => p.id} initialSort={{ key: "at", desc: true }} empty="No role changes in this environment yet." />
      </State>
      {dl.note}
      {undoing && <div className="pad undo-box">
        <p><strong>Undo this change?</strong> Each role given is taken away again, and each role taken away is given back.</p>
        <Reason value={undoReason} onChange={setUndoReason} production={env?.production} />
        <div className="row-form">
          <Button appearance="primary" disabled={undo.busy || undoReason.trim().length < 3} onClick={() => undo.send({ environment: env!.id, id: undoing, reason: undoReason })}>Undo</Button>
          <Button onClick={() => setUndoing(undefined)}>Cancel</Button>
        </div>
      </div>}
      {undo.outcome}
    </Section>
  </>;
}

type Lvl = "n/a" | "None" | "User" | "Business unit" | "Parent: child business units" | "Organisation";
const ACTS = ["Create", "Read", "Write", "Delete", "Append", "AppendTo", "Assign", "Share"] as const;
const ACT_LABEL: Record<string, string> = { AppendTo: "Append To" };
interface AccessRow { role: string; managed: boolean; table: string; name: string; custom: boolean; levels: Record<string, Lvl>; allows: string }
interface AccessData { environment: string; at: string; roles: { name: string; managed: boolean; tables: Omit<AccessRow, "role" | "managed">[]; other: { privilege: string; name: string; level: Lvl; note?: string }[] }[] }
const LV: Record<Lvl, [string, string]> = { "n/a": ["n/a", "d0"], None: ["–", "d0"], User: ["User", "d1"], "Business unit": ["BU", "d2"], "Parent: child business units": ["Parent", "d3"], Organisation: ["Org", "d4"] };
const lvl = (l: Lvl) => <span className={`depth ${LV[l][1]}`} title={l}>{LV[l][0]}</span>;

/** Role access report: what each role can do in each table, in plain words, on screen or as HTML or Excel. */
type RoleChoice = { name: string; builtIn: boolean; managed: boolean };

function Access({ client }: Readonly<{ client: string }>) {
  const { env, picker } = useEnvironment(client);
  const [which, setWhich] = useState("custom");
  const [picked, setPicked] = useState<string[]>([]);
  const [find, setFind] = useState("");
  const [shown, setShown] = useState<AccessData>();
  const sh = useAction();
  const dl = useAction();
  const list = useData<{ environment: string; roles: RoleChoice[] }>(env ? `/api/security/access/roles?environment=${env.id}` : null);
  const all = list.data?.roles ?? [];
  const custom = all.filter((r) => !r.builtIn).length;
  const roles = which === "pick" ? picked.join("\n") : which;
  const q = env ? `/api/security/access?environment=${env.id}&roles=${encodeURIComponent(roles)}` : "";
  const ready = !!env && !!roles;
  const matches = all.filter((r) => !find.trim() || r.name.toLowerCase().includes(find.trim().toLowerCase()));
  const pick = (names: string[]) => { setPicked(names.slice(0, 100)); setShown(undefined); };
  const rows: AccessRow[] = (shown?.roles ?? []).flatMap((r) => r.tables.map((t) => ({ ...t, role: r.name, managed: r.managed })));
  const other = (shown?.roles ?? []).flatMap((r) => r.other.map((o) => ({ ...o, role: r.name })));
  const cols: Column<AccessRow>[] = [
    { key: "role", label: "Role", value: (r) => r.role },
    { key: "table", label: "Table", value: (r) => r.name, render: (r) => <span>{r.name} <span className="tile-sub mono">{r.table}</span>{r.custom && <span className="chip">Custom</span>}</span> },
    ...ACTS.map((a): Column<AccessRow> => ({ key: a, label: ACT_LABEL[a] ?? a, value: (r) => r.levels[a] ?? "None", render: (r) => lvl(r.levels[a] ?? "None") })),
    { key: "allows", label: "What it allows", value: (r) => r.allows, render: (r) => <span className="allows">{r.allows}</span> }
  ];
  const hintValue = () => {
    if (list.loading) return "Reading the roles…";
    if (list.error) return "Couldn't read the roles.";
    return `${picked.length} of ${all.length} roles chosen in ${list.data?.environment ?? "this environment"}. Tick as many as you need.`;
  };
  const content2 = () => {
    if (which === "custom") return "Roles your organisation made, including copies of Microsoft's. Leaves out Microsoft's built-in roles.";
    if (which === "all") return "Microsoft's built-in roles and your own.";
    return "Pick up to 100 roles.";
  };
  return <>
    {picker}
    <Section title="Role access report" sub="For each role, every table it reaches, the level for each action, and what that allows in plain words. Reads only.">
      <Choice label="Roles" value={which} onChange={(v) => { setWhich(v); setShown(undefined); }} options={[
        { value: "custom", label: list.data ? `Custom roles (${custom})` : "Custom roles" },
        { value: "all", label: list.data ? `Every role (${all.length})` : "Every role" },
        { value: "pick", label: which === "pick" && picked.length ? `Choose roles (${picked.length})` : "Choose roles" }]} />
      <p className="tile-sub">{content2()}</p>
      {which === "pick" && <div className="role-pick">
        <Field label="Find a role" hint={hintValue()}>
          <Input type="search" value={find} onChange={(_, d) => setFind(d.value)} placeholder="Type to filter the list" />
        </Field>
        <div className="role-list" role="group" aria-label="Roles to include">
          {matches.map((r) => <Checkbox key={r.name} checked={picked.includes(r.name)} disabled={!picked.includes(r.name) && picked.length >= 100}
            onChange={(_, d) => pick(d.checked ? [...picked, r.name] : picked.filter((x) => x !== r.name))}
            label={<span>{r.name}{r.builtIn && <span className="chip">Built-in</span>}</span>} />)}
          {!matches.length && <p className="tile-sub">{list.loading ? "Reading the roles…" : "No roles match."}</p>}
        </div>
        <div className="row-form">
          <Button size="small" disabled={!matches.length || matches.every((r) => picked.includes(r.name))} onClick={() => pick([...new Set([...picked, ...matches.map((r) => r.name)])])}>{find.trim() ? `Select shown (${matches.length})` : "Select all"}</Button>
          <Button size="small" disabled={!custom} onClick={() => pick(all.filter((r) => !r.builtIn).map((r) => r.name))}>All custom</Button>
          <Button size="small" disabled={!picked.length} onClick={() => pick([])}>Clear</Button>
        </div>
      </div>}
      <div className="row-form">
        <Button appearance="primary" disabled={!ready || sh.busy} onClick={() => sh.run(async () => setShown(await api<AccessData>(q)), "Read.")}>{sh.busy ? "Reading…" : "Show"}</Button>
        <Button icon={<ArrowDownload20Regular />} disabled={!ready || dl.busy} onClick={() => dl.run(() => download(`${q}&format=html`, "role-access.html"), "Downloaded.")}>HTML report</Button>
        <Button icon={<ArrowDownload20Regular />} disabled={!ready || dl.busy} onClick={() => dl.run(() => download(`${q}&format=xlsx`, "role-access.xlsx"), "Downloaded.")}>Excel</Button>
      </div>
      {sh.note}{dl.note}
      <p className="tile-sub">Levels: <b>User</b> their own records and ones shared with them · <b>BU</b> their business unit · <b>Parent</b> their business unit and the ones below it · <b>Org</b> every record.</p>
    </Section>
    {shown && <Section title={`${shown.roles.length} role${shown.roles.length === 1 ? "" : "s"} in ${shown.environment}`} sub={`${rows.length.toLocaleString()} role and table pairs.`} flush>
      <DataTable rows={rows} columns={cols} label="Role access" rowKey={(r) => `${r.role}|${r.table}`} pageSize={50} empty="These roles reach no tables." />
    </Section>}
    {shown && other.length > 0 && <Section title="Other privileges" sub="Privileges that aren't for one table, such as Export to Excel." flush>
      <DataTable rows={other} label="Other privileges" rowKey={(o) => `${o.role}|${o.privilege}`} pageSize={25} columns={[
        { key: "role", label: "Role", value: (o) => o.role },
        { key: "name", label: "Privilege", value: (o) => o.name, render: (o) => <span>{o.name} <span className="tile-sub mono">{o.privilege}</span></span> },
        { key: "level", label: "Level", value: (o) => o.level, render: (o) => lvl(o.level) },
        { key: "note", label: "Note", value: (o) => o.note ?? "", render: (o) => o.note ? <span className="chip warn">{o.note}</span> : null }
      ]} />
    </Section>}
  </>;
}

/** The Security roles page. */
export function SecurityRoles({ me, client }: Readonly<PageProps>) {
  const [tab, setTab] = useState(() => { const t = new URLSearchParams(location.hash.split("?")[1] ?? "").get("tab"); return TABS.some((x) => x.value === t) ? t as string : "users"; });
  if (!client) return <NeedClient me={me} />;
  const content = () => {
    if (tab === "users") return <People me={me} />;
    if (tab === "roles") return <Roles />;
    if (tab === "teams") return <Teams me={me} />;
    if (tab === "access") return <Access client={client} />;
    return <Change me={me} client={client} />;
  };
  return <section>
    <Head crumb={CRUMB} title="Security roles" lede="Who has which security role, what each role allows, and which teams give roles, in every environment side by side. Give or take away roles with a reason; every change is logged and can be undone." />
    <Choice label="View" value={tab} onChange={setTab} options={TABS} />
    {content()}
  </section>;
}
