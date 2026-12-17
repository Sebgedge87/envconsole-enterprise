/**
 * User settings (function 18): everyone's formats, time zone, language and page size in every
 * Dataverse environment side by side; then one standard applied to many people at once, through the
 * change route, with a record of what each person had before and undo.
 * Content follows the original's public/pages/usersettings.js; the layout uses the Fluent kit.
 */
import { Button, Checkbox, Field, Input } from "@fluentui/react-components";
import { ArrowDownload20Regular, ArrowUndo20Regular, Search20Regular } from "@fluentui/react-icons";
import { useMemo, useState } from "react";
import { api, download } from "./api.js";
import { Choice } from "./choice.js";
import { DataTable, EnvMatrix, Reason, Section, useChange, useEnvironment, type Column, type MatrixEnv } from "./kit.js";
import { Head, NeedClient, State, useAction, useData, type PageProps } from "./pages.js";

const CRUMB = "Dataverse & Power Platform";
type Settings = Partial<Record<"localeid" | "uilanguageid" | "helplanguageid" | "timezonecode" | "negativeformatcode" | "currencyformatcode" | "paginglimit", number> & Record<"dateformatstring" | "dateseparator" | "timeformatstring" | "timeseparator" | "decimalsymbol" | "numberseparator", string> & { issendasallowed: boolean }>;
interface Options { regions: Record<string, Settings & { label: string }>; timeZones: Record<string, string>; languages: Record<string, string>; canChange: boolean }
interface Person { name: string; login: string; settings: Settings; onDefaults: boolean }
interface Every { environments: MatrixEnv[]; results: Record<string, { defaults: Settings; users: Person[] }>; errors: Record<string, string> }
interface Plan { environment: MatrixEnv; error?: string; inScope?: number; toChange?: number; kept?: number; alreadyMatching?: number; sample?: { name: string; login: string; before: string; after: string }[] }
interface Past { id: string; at: string; actor: string; reason: string; scope: string; settings: string; people: number; failed: number; defaults: boolean; undoneAt?: string }

const when = (s: string) => s.slice(0, 16).replace("T", " ");
const TABS = [{ value: "now", label: "Current settings" }, { value: "apply", label: "Apply settings" }];
const KEEP = { value: "", label: "Don't change" };

/** How dates, times and numbers will look with these settings, the way Dataverse shows them. */
function sample(t: Settings) {
  const d: Record<string, string> = { yyyy: "2026", MM: "10", M: "10", dd: "30", d: "30" };
  const date = (t.dateformatstring || "dd/MM/yyyy").replace(/yyyy|MM|M|dd|d/g, (m) => d[m]!);
  const time = (t.timeformatstring || "HH:mm").replace(/HH|H|hh|h|mm|tt/g, (m) => ({ HH: "14", H: "14", hh: "02", h: "2", mm: "05", tt: "PM" })[m]!);
  const dec = t.decimalsymbol ?? ".", grp = t.numberseparator ?? ",";
  const num = `1${grp}234${grp}567${dec}89`;
  const sym = ({ 2057: "£", 1033: "$", 6153: "€", 1031: "€", 1036: "€" } as Record<number, string>)[t.localeid ?? 0] ?? "¤";
  const money = [`${sym}${num}`, `${num}${sym}`, `${sym} ${num}`, `${num} ${sym}`][t.currencyformatcode ?? 0];
  const n = `50${dec}00`;
  const neg = [`(${n})`, `-${n}`, `- ${n}`, `${n}-`, `${n} -`][t.negativeformatcode ?? 1];
  return { date, time, num, money, neg };
}

/** A person's settings in a few words. */
function brief(s: Settings, o?: Options): string {
  const tz = s.timezonecode !== undefined ? (o?.timeZones[s.timezonecode]?.replace(/^\((GMT[^)]*)\).*/, "$1") ?? `zone ${s.timezonecode}`) : "";
  return [s.dateformatstring, s.timeformatstring, tz, s.uilanguageid !== undefined ? o?.languages[s.uilanguageid] ?? `language ${s.uilanguageid}` : "", s.paginglimit ? `${s.paginglimit} per page` : ""].filter(Boolean).join(" · ");
}

function Current({ options }: Readonly<{ options?: Options }>) {
  const { data: d, loading, error, again } = useData<Every>("/api/usersettings/users");
  const [own, setOwn] = useState(false);
  const [diff, setDiff] = useState(false);
  const envs = (d?.environments ?? []).filter((e) => !d?.errors[e.id]);
  const bad = (d?.environments ?? []).filter((e) => d?.errors[e.id]);
  const rows = useMemo(() => {
    const m = new Map<string, { login: string; name: string; cells: Record<string, Person> }>();
    for (const e of envs) for (const u of d?.results[e.id]?.users ?? []) {
      // Application and some system users have no sign-in name: key them by name instead.
      const key = (u.login || u.name || "").toLowerCase();
      const r = m.get(key) ?? { login: u.login ?? "", name: u.name, cells: {} };
      r.cells[e.id] = u;
      m.set(key, r);
    }
    return [...m.values()];
  }, [d]);
  const differs = (r: (typeof rows)[number]) => envs.some((e) => !r.cells[e.id]) || new Set(envs.map((e) => brief(r.cells[e.id]?.settings ?? {}, options))).size > 1;
  const shown = rows.filter((r) => (!own || Object.values(r.cells).some((c) => !c.onDefaults)) && (!diff || differs(r)));
  return <State loading={loading} error={error}>
    {bad.length > 0 && <p className="banner warn" role="status">Couldn't read {bad.map((e) => `${e.name} (${d!.errors[e.id]})`).join("; ")}.</p>}
    <div className="tiles">
      {envs.map((e) => {
        const r = d!.results[e.id]!;
        const mine = r.users.filter((u) => !u.onDefaults).length;
        return <div key={e.id} className="tile"><div className="tile-label">{e.name}</div><div className="tile-value">{r.users.length}</div><div className="tile-sub">{mine} with their own formats. New people start with {brief(r.defaults, options) || "Microsoft's defaults"}.</div></div>;
      })}
    </div>
    <Section title={`${rows.length} people`} sub="Enabled people and their date, time, time zone, language and page size. Own formats means the person changed them from the organisation's defaults." flush
      actions={<Button disabled={loading} onClick={again}>Refresh</Button>}>
      <EnvMatrix rows={shown} envs={envs} label="People" rowKey={(r) => r.login || r.name} differs={differs} empty="Nobody matches these filters."
        toolbar={<><Checkbox label="Only people with their own formats" checked={own} onChange={(_, x) => setOwn(!!x.checked)} /><Checkbox label="Only where environments differ" checked={diff} onChange={(_, x) => setDiff(!!x.checked)} /></>}
        columns={[{ key: "name", label: "Person", value: (r) => `${r.name} ${r.login}`, render: (r) => <>{r.name}<div className="tile-sub">{r.login}</div></> }]}
        cell={(r, e) => {
          const u = r.cells[e.id];
          if (!u) return <span className="muted">—</span>;
          return <>{brief(u.settings, options) || <span className="muted">Not set</span>}{!u.onDefaults && <div><span className="chip info">Own formats</span></div>}{u.settings.issendasallowed && <div className="tile-sub">Others can send on their behalf</div>}</>;
        }} />
    </Section>
  </State>;
}

function Apply({ me, client, options }: Pick<PageProps, "me" | "client"> & { options?: Options }) {
  const { env, list: envs, picker } = useEnvironment(client!);
  const [t, setT] = useState({ region: "en-GB", dateformatstring: "", timeformatstring: "", timezonecode: "", uilanguageid: "", paginglimit: "", sendas: "" });
  const [scope, setScope] = useState("all");
  const [scopeName, setScopeName] = useState("");
  const [overwrite, setOverwrite] = useState(false);
  const [newUsers, setNewUsers] = useState(false);
  const [picked, setPicked] = useState<string[]>();
  const chosen = picked ?? envs.map((e) => e.id);
  const [plans, setPlans] = useState<Plan[]>();
  const [applyEnv, setApplyEnv] = useState<string>();
  const [reason, setReason] = useState("");
  const [undoing, setUndoing] = useState<string>();
  const [undoReason, setUndoReason] = useState("");
  const history = useData<{ changes: Past[]; canChange: boolean }>(env ? `/api/usersettings/list?environment=${env.id}` : null);
  const check = useAction();
  const dl = useAction();
  const apply = useChange("/api/usersettings/apply", () => { history.again(); setPlans(undefined); });
  const undo = useChange("/api/usersettings/undo", () => { history.again(); setUndoing(undefined); });
  const set = (k: keyof typeof t) => (v: string) => { setT({ ...t, [k]: v }); setPlans(undefined); };
  const target = useMemo(() => {
    const out: Settings & { label?: string } = {};
    if (t.region && options) Object.assign(out, options.regions[t.region]);
    delete out.label;
    if (t.dateformatstring) out.dateformatstring = t.dateformatstring;
    if (t.timeformatstring) out.timeformatstring = t.timeformatstring;
    if (t.timezonecode) out.timezonecode = Number(t.timezonecode);
    if (t.uilanguageid) { out.uilanguageid = Number(t.uilanguageid); out.helplanguageid = Number(t.uilanguageid); }
    if (t.paginglimit) out.paginglimit = Number(t.paginglimit);
    if (t.sendas) out.issendasallowed = t.sendas === "on";
    return out as Settings;
  }, [t, options]);
  const pv = sample(target);
  const body = { target, scope: scope === "all" ? { kind: "all" } : { kind: scope, name: scopeName }, overwrite };
  const canChange = options?.canChange ?? false;
  const past: Column<Past>[] = [
    { key: "at", label: "When", value: (p) => p.at, render: (p) => <span className="nowrap">{when(p.at)}</span> },
    { key: "what", label: "Settings", value: (p) => p.settings, render: (p) => <>{p.settings}<div className="tile-sub">{p.scope}{p.defaults ? " · and the defaults for new people" : ""}</div></> },
    { key: "people", label: "People", value: (p) => p.people, render: (p) => <>{p.people}{p.failed ? <div className="tile-sub">{p.failed} failed</div> : null}</> },
    { key: "by", label: "By", value: (p) => p.actor, render: (p) => <>{p.actor}<div className="tile-sub">{p.reason}</div></> },
    { key: "do", label: "", value: (p) => p.undoneAt ?? "", render: (p) => <div className="row-form">
      <Button size="small" icon={<ArrowDownload20Regular />} disabled={dl.busy} onClick={() => dl.run(() => download(`/api/usersettings/record?environment=${env!.id}&id=${p.id}`, "user-settings.xlsx"), "Downloaded.")}>Download</Button>
      {p.undoneAt ? <span className="chip">Undone {when(p.undoneAt)}</span> : canChange && <Button size="small" icon={<ArrowUndo20Regular />} onClick={() => { setUndoing(p.id); setUndoReason(""); }}>Undo</Button>}
    </div> }
  ];
  if (!options) return <State loading error=""><span /></State>;
  const placeholderValue = () => {
    if (scope === "role") return "Salesperson";
    if (scope === "team") return "Service desk";
    return "Example UK";
  };
  const labelValue = () => {
    if (scope === "role") return "Role name";
    if (scope === "team") return "Team name";
    return "Business unit name";
  };
  const content = () => {
    if (target.issendasallowed === undefined) return "unchanged";
    if (target.issendasallowed) return "on";
    return "off";
  };
  return <>
    <div className="split">
      <Section title="Formats and language" sub="Leave a setting as Don't change to keep what people have.">
        <div className="model-grid">
          <div className="model-field"><span aria-hidden="true">Region (numbers and currency)</span><Choice list label="Region (numbers and currency)" value={t.region} onChange={set("region")} options={[KEEP, ...Object.entries(options.regions).map(([k, r]) => ({ value: k, label: r.label }))]} /></div>
          <div className="model-field"><span aria-hidden="true">Date format</span><Choice list label="Date format" value={t.dateformatstring} onChange={set("dateformatstring")} options={[{ value: "", label: "Region default" }, ...["dd/MM/yyyy", "MM/dd/yyyy", "M/d/yyyy", "yyyy-MM-dd", "dd.MM.yyyy"].map((x) => ({ value: x, label: x }))]} /></div>
          <div className="model-field"><span aria-hidden="true">Time format</span><Choice label="Time format" value={t.timeformatstring} onChange={set("timeformatstring")} options={[{ value: "", label: "Region default" }, { value: "HH:mm", label: "24-hour" }, { value: "h:mm tt", label: "12-hour" }]} /></div>
          <div className="model-field"><span aria-hidden="true">Time zone</span><Choice list label="Time zone" value={t.timezonecode} onChange={set("timezonecode")} options={[KEEP, ...Object.entries(options.timeZones).map(([k, v]) => ({ value: k, label: v }))]} /></div>
          <div className="model-field"><span aria-hidden="true">Interface language</span><Choice list label="Interface language" value={t.uilanguageid} onChange={set("uilanguageid")} options={[KEEP, ...Object.entries(options.languages).map(([k, v]) => ({ value: k, label: v }))]} /></div>
          <div className="model-field"><span aria-hidden="true">Records per page</span><Choice label="Records per page" value={t.paginglimit} onChange={set("paginglimit")} options={[KEEP, ...["25", "50", "100", "250"].map((x) => ({ value: x, label: x }))]} /></div>
          <div className="model-field"><span aria-hidden="true">Others can send email on their behalf</span><Choice label="Others can send email on their behalf" value={t.sendas} onChange={set("sendas")} options={[KEEP, { value: "on", label: "On" }, { value: "off", label: "Off" }]} /></div>
        </div>
        <p className="tile-sub">Send on behalf is Personal Options › Email in Dynamics 365. It goes to everyone chosen, even people with their own formats. For shared addresses a queue mailbox is usually better. An interface language must be installed in each environment.</p>
      </Section>
      <Section title="How it will look">
        <dl className="facts">
          <dt>Date and time</dt><dd className="mono">{pv.date} {pv.time}</dd>
          <dt>Number</dt><dd className="mono">{pv.num}</dd>
          <dt>Currency</dt><dd className="mono">{pv.money}</dd>
          <dt>Negative</dt><dd className="mono">{pv.neg}</dd>
          <dt>Records per page</dt><dd>{target.paginglimit ?? "unchanged"}</dd>
          <dt>Send on behalf</dt><dd>{content()}</dd>
        </dl>
      </Section>
    </div>
    <Section title="Who gets these settings" sub="Nothing changes until you apply it in an environment. Changing other people's settings needs the System Administrator role there.">
      <div className="row-form wrap">
        <Choice label="People" value={scope} onChange={(v) => { setScope(v); setPlans(undefined); }} options={[{ value: "all", label: "Everyone" }, { value: "role", label: "With a role" }, { value: "team", label: "In a team" }, { value: "businessunit", label: "In a business unit" }]} />
        {scope !== "all" && <Field label={labelValue()}><Input id="us-scope" value={scopeName} onChange={(_, x) => { setScopeName(x.value); setPlans(undefined); }} placeholder={placeholderValue()} /></Field>}
      </div>
      <div className="pills" role="group" aria-label="Environments">
        {envs.map((e) => <Checkbox key={e.id} label={e.name} checked={chosen.includes(e.id)} onChange={(_, x) => { setPicked(x.checked ? [...new Set([...chosen, e.id])] : chosen.filter((y) => y !== e.id)); setPlans(undefined); }} />)}
      </div>
      <Checkbox label="Also change formats people set themselves" checked={overwrite} onChange={(_, x) => { setOverwrite(!!x.checked); setPlans(undefined); }} />
      <Checkbox label="Make these the defaults for new people (organisation format settings)" checked={newUsers} onChange={(_, x) => setNewUsers(!!x.checked)} />
      <p className="tile-sub">Without the first box, only people still on the organisation's defaults get the new formats.</p>
      <Button appearance="primary" icon={<Search20Regular />} disabled={check.busy || !chosen.length || !Object.keys(target).length || (scope !== "all" && !scopeName.trim())}
        onClick={() => check.run(async () => setPlans((await api<{ plans: Plan[] }>("/api/usersettings/plan", { method: "POST", body: { ...body, environments: chosen } })).plans), "Checked. Nothing has changed yet.")}>{check.busy ? "Checking…" : "Check who would change"}</Button>
      {check.note}
    </Section>
    {plans?.map((p) => <Section key={p.environment.id} title={p.environment.name} sub={p.error ? undefined : `${p.inScope} people chosen: ${p.toChange} will change, ${p.alreadyMatching} already match, ${p.kept} keep their own formats.`} flush>
      {p.error ? <p className="banner bad pad">{p.error}</p> : <>
        <DataTable rows={p.sample ?? []} label={`Who changes in ${p.environment.name}`} rowKey={(x) => x.login} empty="Nobody would change."
          columns={[{ key: "name", label: "Person", value: (x) => x.name, render: (x) => <>{x.name}<div className="tile-sub">{x.login}</div></> }, { key: "before", label: "Now", value: (x) => x.before || "Not set" }, { key: "after", label: "Will be", value: (x) => x.after }]} />
        {(p.toChange ?? 0) > 200 && <p className="tile-sub pad">Showing the first 200 of {p.toChange}.</p>}
        {((p.toChange ?? 0) > 0 || newUsers) && <div className="pad">{canChange ? <>
          <Reason value={applyEnv === p.environment.id ? reason : ""} onChange={(v) => { setApplyEnv(p.environment.id); setReason(v); }} production={p.environment.production} />
          <Button appearance="primary" disabled={apply.busy || applyEnv !== p.environment.id || reason.trim().length < 3} onClick={() => apply.send({ ...body, environment: p.environment.id, setOrgDefaults: newUsers, reason })}>Apply in {p.environment.name}</Button>
          {applyEnv === p.environment.id && apply.outcome}
        </> : <p className="tile-sub">Applying settings needs the Change user settings permission.</p>}</div>}
      </>}
    </Section>)}
    <Section title={`Changes made here (${history.data?.changes.length ?? 0})`} sub="Choose the environment to see its changes. Each one keeps what people had before, so it can be undone." flush>
      <div className="pad">{picker}</div>
      <State loading={history.loading && !history.data} error={history.error}>
        <DataTable rows={history.data?.changes ?? []} columns={past} viewOwner={me} label="User settings changes" rowKey={(p) => p.id} initialSort={{ key: "at", desc: true }} empty="No settings changes in this environment yet." />
      </State>
      {dl.note}
      {undoing && <div className="pad undo-box">
        <p><strong>Undo this change?</strong> Each person gets back the settings they had before.</p>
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

/** The User settings page. */
export function UserSettings({ me, client }: Readonly<PageProps>) {
  const [tab, setTab] = useState("now");
  const { data: options } = useData<Options>(client ? "/api/usersettings/options" : null);
  if (!client) return <NeedClient me={me} />;
  return <section>
    <Head crumb={CRUMB} title="User settings" lede="Everyone's date and time formats, time zone, language and page size in every environment, then one standard applied to many people at once. Every change gives a reason, is logged and can be undone." />
    <Choice label="View" value={tab} onChange={setTab} options={TABS} />
    {tab === "now" ? <Current options={options} /> : <Apply me={me} client={client} options={options} />}
  </section>;
}
