/**
 * Connection handover (function 6): move one person's cloud flows onto another account's
 * connections, for example when they leave. Checking reads only; handing over and undoing go
 * through the change route with a reason, approval in production and the audit log.
 * Content follows the original's public/pages/handover.js; the layout uses the Fluent kit.
 */
import { Button, Checkbox, Field, Input } from "@fluentui/react-components";
import { ArrowDownload20Regular, ArrowUndo20Regular, PersonSwap20Regular, Search20Regular } from "@fluentui/react-icons";
import { useEffect, useState } from "react";
import { api, download } from "./api.js";
import { Choice } from "./choice.js";
import { DataTable, Reason, Section, useChange, useEnvironment, type Column } from "./kit.js";
import { Head, NeedClient, State, useAction, useData, type PageProps } from "./pages.js";

const CRUMB = "Dataverse & Power Platform";

interface Conn { name: string; displayName: string; connected: boolean; createdAt?: string }
interface Plan {
  environment: { id: string; name: string; production: boolean; reasonRequired?: boolean };
  from: { name: string; login: string };
  to: { name: string; login: string; app?: true };
  connectors: { connector: string; connectorName: string; from: Conn[]; to?: Conn; choices: Conn[] }[];
  references: { id: string; logicalName: string; displayName: string; connector: string; from: string; to?: string; flows: { id: string; name: string }[] }[];
  flows: { id: string; name: string; on: boolean; swaps: { key: string; connector: string; from: string; to?: string }[] }[];
  referenceFlows: { id: string; name: string; on: boolean }[];
  owned?: { id: string; name: string; on: boolean }[];
  missing: string[];
  capped?: boolean;
}
interface Past { id: string; at: string; actor: string; reason: string; from: string; to: string; owner: boolean; references: number; flows: number; failed: number; undoneAt?: string }

const short = (c: string) => c.replace(/^shared_/, "");
const when = (s: string) => s.slice(0, 16).replace("T", " ");
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

const REF_COLUMNS: Column<Plan["references"][number]>[] = [
  { key: "name", label: "Connection reference", value: (r) => r.displayName, render: (r) => <>{r.displayName}<div className="tile-sub mono">{r.logicalName}</div></> },
  { key: "connector", label: "Connector", value: (r) => short(r.connector) },
  { key: "flows", label: "Flows using it", value: (r) => r.flows.map((f) => f.name).join(", "), render: (r) => (r.flows.length ? r.flows.map((f) => f.name).join(", ") : <span className="tile-sub">None found</span>) },
  { key: "to", label: "Moves", value: (r) => (r.to ? "Yes" : "No"), render: (r) => (r.to ? <span className="chip ok">Moves</span> : <span className="chip warn">Skipped</span>) }
];
const FLOW_COLUMNS: Column<Plan["flows"][number]>[] = [
  { key: "name", label: "Flow", value: (f) => f.name },
  { key: "on", label: "State", value: (f) => (f.on ? "On" : "Off"), render: (f) => <span className={`chip${f.on ? " ok" : ""}`}>{f.on ? "On" : "Off"}</span> },
  { key: "connectors", label: "Connections it names", value: (f) => f.swaps.map((s) => short(s.connector)).join(", ") },
  { key: "to", label: "Moves", value: (f) => `${f.swaps.filter((s) => s.to).length}/${f.swaps.length}`, render: (f) => {
    const n = f.swaps.filter((s) => s.to).length;
    const content2 = () => {
      if (n === f.swaps.length) return "Moves";
      if (n) return `${n} of ${f.swaps.length}`;
      return "Skipped";
    };
    const textPart = () => {
      if (n === f.swaps.length) return "ok";
      if (n) return "warn";
      return "bad";
    };
    return <span className={`chip ${textPart()}`}>{content2()}</span>;
  } }
];

/** The Connection handover page. */
export function ConnectionHandover({ me, client }: Readonly<PageProps>) {
  const { env, picker, loading, error } = useEnvironment(client);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [use, setUse] = useState<Record<string, string>>({});
  const [plan, setPlan] = useState<Plan>();
  const [restart, setRestart] = useState(true);
  const [owner, setOwner] = useState(false);
  const [reason, setReason] = useState("");
  const [undoing, setUndoing] = useState<string>();
  const [undoReason, setUndoReason] = useState("");
  const history = useData<{ handovers: Past[]; canChange: boolean }>(env ? `/api/handover/list?environment=${env.id}` : null);
  const check = useAction();
  const dl = useAction();
  const apply = useChange("/api/handover/apply", () => { setPlan(undefined); setReason(""); history.again(); });
  const undo = useChange("/api/handover/undo", () => { setUndoing(undefined); setUndoReason(""); history.again(); });
  useEffect(() => { setPlan(undefined); setUse({}); }, [env?.id]);
  const look = (choices = use) => check.run(async () => {
    setPlan(await api<Plan>("/api/handover/plan", { method: "POST", body: { environment: env!.id, from: from.trim(), to: to.trim(), use: choices } }));
  }, "Checked. Nothing has changed yet.");
  if (!client) return <NeedClient me={me} />;
  const p = plan;
  const canChange = history.data?.canChange ?? false;
  const moving = p ? p.references.filter((r) => r.to).length + p.flows.filter((f) => f.swaps.some((s) => s.to)).length : 0;
  const pastColumns: Column<Past>[] = [
    { key: "at", label: "When", value: (h) => h.at, render: (h) => <span className="nowrap">{when(h.at)}</span> },
    { key: "who", label: "From → to", value: (h) => `${h.from} ${h.to}`, render: (h) => <>{h.from} → {h.to}{h.owner && <div className="tile-sub">Owner changed too</div>}</> },
    { key: "what", label: "Changed", value: (h) => `${h.references} ${h.flows}`, render: (h) => <>{plural(h.references, "reference")}, {plural(h.flows, "flow")}{h.failed > 0 && <span className="chip bad">{h.failed} failed</span>}</> },
    { key: "by", label: "By", value: (h) => h.actor, render: (h) => <>{h.actor}<div className="tile-sub">{h.reason}</div></> },
    { key: "state", label: "", value: (h) => h.undoneAt ?? "", render: (h) => (
      <div className="row-form">
        <Button size="small" icon={<ArrowDownload20Regular />} disabled={dl.busy} onClick={() => dl.run(() => download(`/api/handover/record?environment=${env!.id}&id=${h.id}`, `handover-${h.at.slice(0, 10)}.xlsx`), "Downloaded.")}>Download</Button>
        {h.undoneAt ? <span className="chip">Undone {when(h.undoneAt)}</span> : canChange && <Button size="small" icon={<ArrowUndo20Regular />} onClick={() => { setUndoing(h.id); setUndoReason(""); }}>Undo</Button>}
      </div>
    ) }
  ];
  const target = history.data?.handovers.find((h) => h.id === undoing);
  return (
    <section>
      <Head crumb={CRUMB} title="Connection handover" lede="Move one person's cloud flows onto another account's connections, for example when they leave. Solution flows move through their connection references; flows outside solutions are changed one by one." />
      <State loading={loading} error={error} empty={!env && "This client has no Dataverse environments yet."}>
        {picker}
        <Section title="Who" sub="Reading every connection needs the Power Platform administrator role, or Environment Admin here. Connections can't be made for another account: the account taking over makes its own first (Power Automate › Connections), then they appear here. To hand over to a service principal, type its app (client) id or application user name.">
          <form className="row-form wrap" onSubmit={(e) => { e.preventDefault(); if (from.trim() && to.trim()) look({}); }}>
            <Field label="Person handing over"><Input id="ho-from" value={from} onChange={(_, d) => setFrom(d.value)} placeholder="sam@example.com" autoComplete="off" /></Field>
            <Field label="Account taking over"><Input id="ho-to" value={to} onChange={(_, d) => setTo(d.value)} placeholder="flows@example.com" autoComplete="off" /></Field>
            <Button type="submit" appearance="primary" icon={<Search20Regular />} disabled={check.busy || !from.trim() || !to.trim()}>{check.busy ? "Checking…" : "Check what would move"}</Button>
          </form>
          {check.note}
        </Section>
        {p && (
          <>
            <div className="tiles cards" aria-label="Summary">
              <div className="tile"><div className="tile-label">Connectors</div><div className="tile-value">{p.connectors.length}</div><div className="tile-sub">{p.from.name} made connections for</div></div>
              <div className="tile"><div className="tile-label">Connection references</div><div className="tile-value">{p.references.length}</div><div className="tile-sub">solution flows: {p.references.reduce((n, r) => n + r.flows.length, 0)}</div></div>
              <div className="tile"><div className="tile-label">Flows outside solutions</div><div className="tile-value">{p.flows.length}</div></div>
              <div className="tile"><div className="tile-label">Owned by {p.from.name}</div><div className="tile-value">{p.owned?.length ?? 0}</div><div className="tile-sub">cloud flows</div></div>
              <div className="tile"><div className="tile-label">Skipped</div><div className={`tile-value${p.missing.length ? " bad" : ""}`}>{p.missing.length}</div><div className="tile-sub">no connection for {p.to.name}</div></div>
            </div>
            {p.to.app && <p className="banner" role="status"><span className="chip info">Service principal</span> {p.to.name} is an application user. Most connectors can't use a connection made by an app, so those are skipped. Tick <strong>Also make {p.to.name} the owner</strong> to move the flows to it; they keep running on the connections they use now.</p>}
            {p.missing.length > 0 && !p.to.app && <p className="banner warn" role="status">Skipped (no connection for {p.to.login}): {p.missing.map(short).join(", ")}. Ask {p.to.name} to make a connection for each in Power Automate, then check again.</p>}
            {p.capped && <p className="tile-sub">Only the first 2,000 cloud flows were read; some may be missing.</p>}
            <Section title="Connectors" flush sub={`${p.from.name}'s connections, and the one of ${p.to.name}'s that will be used.`}>
              {p.connectors.length === 0 ? <p className="empty pad">{p.from.name} hasn't made any connections in {p.environment.name}.</p> : (
                <div className="scroll"><table className="tree-table">
                  <thead><tr><th>Connector</th><th>{p.from.name}'s</th><th>Use {p.to.name}'s</th></tr></thead>
                  <tbody>{p.connectors.map((c) => {
                    const content = () => {
                      if (c.choices.filter((x) => x.connected).length > 1) return <Choice label={`Connection for ${short(c.connectorName)}`} value={c.to?.name ?? ""} onChange={(v) => { const u = { ...use, [c.connector]: v }; setUse(u); look(u); }} options={c.choices.filter((x) => x.connected).map((x) => ({ value: x.name, label: `${x.displayName}${x.createdAt ? (" (" + x.createdAt.slice(0, 10) + ")") : ""}` }))} />;
                      if (c.to) return c.to.displayName;
                      return <span className="chip warn">None: skipped</span>;
                    };
                    return (
                    <tr key={c.connector}>
                      <td className="mono">{short(c.connectorName)}</td>
                      <td>{c.from.map((x) => x.displayName).join(", ")}</td>
                      <td>{content()}</td>
                    </tr>
                  );
                  })}</tbody>
                </table></div>
              )}
            </Section>
            <Section title={`Solution flows: ${plural(p.references.length, "connection reference")}`} flush sub="One change to a connection reference moves every flow that uses it.">
              <DataTable rows={p.references} columns={REF_COLUMNS} viewOwner={me} label="Connection references" rowKey={(r) => r.id} empty="None point at this person's connections." />
            </Section>
            <Section title={`Flows outside solutions: ${p.flows.length}`} flush sub="Each is turned off, given the other account's connections, and turned back on.">
              <DataTable rows={p.flows} columns={FLOW_COLUMNS} viewOwner={me} label="Flows outside solutions" rowKey={(f) => f.id} empty="None name this person's connections." />
            </Section>
            <Section title={`Hand ${p.from.name}'s flows over`} sub={`In ${p.environment.name}. What each item uses now is kept, so you can undo it.${p.environment.production ? " In production this waits for approval." : ""}`}>
              {!canChange ? <p className="tile-sub">You can check a handover, but handing flows over needs the Hand flows over permission.</p> : (
                <>
                  <Checkbox label="Turn the solution flows using a changed connection reference off and on again, so they pick up the new connection" checked={restart} onChange={(_, d) => setRestart(!!d.checked)} />
                  <Checkbox label={`Also make ${p.to.name} the owner of these flows and of every flow ${p.from.name} owns (${p.owned?.length ?? 0})`} checked={owner} onChange={(_, d) => setOwner(!!d.checked)} />
                  <Reason value={reason} onChange={setReason} production={p.environment.production} />
                  <div className="row-form">
                    <Button appearance="primary" icon={<PersonSwap20Regular />} disabled={apply.busy || reason.trim().length < 3 || (!moving && !owner)}
                      onClick={() => apply.send({ environment: p.environment.id, from: p.from.login, to: p.to.login, use, restart, owner, reason })}>
                      {apply.busy ? "Handing over…" : "Hand over"}
                    </Button>
                    <span className="tile-sub">{reason.trim().length < 3 ? "Give a reason first (kept in the audit log)." : "Needs the System Administrator role in this environment."}</span>
                  </div>
                </>
              )}
            </Section>
          </>
        )}
        {apply.outcome}
        <Section title={`Handovers made here (${history.data?.handovers.length ?? 0})`} flush
          actions={<Button disabled={history.loading} onClick={history.again}>Refresh</Button>}>
          <State loading={history.loading && !history.data} error={history.error}>
            <DataTable rows={history.data?.handovers ?? []} columns={pastColumns} viewOwner={me} label="Handovers made here" rowKey={(h) => h.id} initialSort={{ key: "at", desc: true }} empty="No handovers in this environment yet." />
          </State>
          {dl.note}
          {target && (
            <div className="pad undo-box" role="group" aria-label="Undo this handover">
              <p><strong>Undo this handover?</strong> Puts {target.from}'s connections, and the flows' owners and definitions, back as they were on {when(target.at)}.</p>
              <Reason value={undoReason} onChange={setUndoReason} production={env?.production} />
              <div className="row-form">
                <Button appearance="primary" icon={<ArrowUndo20Regular />} disabled={undo.busy || undoReason.trim().length < 3} onClick={() => undo.send({ environment: env!.id, id: target.id, reason: undoReason })}>{undo.busy ? "Undoing…" : "Undo"}</Button>
                <Button onClick={() => setUndoing(undefined)}>Cancel</Button>
              </div>
            </div>
          )}
          {undo.outcome}
        </Section>
      </State>
    </section>
  );
}
