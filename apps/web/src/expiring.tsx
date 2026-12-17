/**
 * Expiring & broken (function 21), Dataverse & Power Platform part: trial environments ending and
 * connections that have stopped working, each with its owner, what stops and where to fix it, plus the
 * reminders now due. Reads only; checking keeps the result in the console.
 * Content follows the original's public/pages/expiring.js; the layout uses the Fluent kit.
 */
import { Button } from "@fluentui/react-components";
import { ArrowDownload20Regular, ArrowSync20Regular } from "@fluentui/react-icons";
import { useState } from "react";
import { api, download } from "./api.js";
import { Choice } from "./choice.js";
import { DataTable, Section } from "./kit.js";
import { Head, NeedClient, State, useAction, useData, type PageProps } from "./pages.js";

interface Item { key: string; kind: "Trial environment" | "Connection"; name: string; environment: string; owner?: string; date?: string; days?: number; status: "expired" | "soon" | "later" | "broken"; stops: string[]; detail?: string; fix: { label: string; url: string } }
interface Report { checkedAt: string; items: Item[]; errors: { source: string; error: string }[] }
interface Reminder { id: string; severity: "warning" | "critical"; title: string; detail: string; fix?: { label: string; url: string }; at: string }
interface Answer { report: Report | null; reminders: Reminder[]; reminderDays: number[]; canCheck?: boolean }

const STATUS: Record<Item["status"], [string, string]> = { expired: ["bad", "Ended"], broken: ["bad", "Not working"], soon: ["warn", "Soon"], later: ["ok", "Later"] };
const KINDS = [{ value: "all", label: "All" }, { value: "Trial environment", label: "Trials" }, { value: "Connection", label: "Connections" }];
const WITHIN = [{ value: "30", label: "30 days" }, { value: "90", label: "90 days" }, { value: "365", label: "A year" }, { value: "all", label: "Everything" }];
const day = (d?: string) => (d ? new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "");
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

/** When it ends, in words. */
function when(i: Item): string {
  if (i.status === "broken") return "Now";
  if (i.days === undefined) return i.status === "expired" ? "Ended" : "No end date given";
  let left;
  if (i.days < 0) left = `${plural(-i.days, "day")} ago`;
  else if (i.days === 0) left = "today";
  else left = `in ${plural(i.days, "day")}`;
  return `${day(i.date)} (${left})`;
}

/** What stops: the first few, the rest folded away. */
function Stops({ list }: Readonly<{ list: string[] }>) {
  if (!list.length) return <span className="muted">Nothing found that uses it</span>;
  const head = list.slice(0, 3);
  return <>
    <ul className="stops">{head.map((s) => <li key={s}>{s}</li>)}</ul>
    {list.length > 3 && <details className="fine-checks"><summary>{list.length - 3} more</summary><ul className="stops">{list.slice(3).map((s) => <li key={s}>{s}</li>)}</ul></details>}
  </>;
}

/** The Expiring & broken page. */
export function ExpiringPage({ me, client }: Readonly<PageProps>) {
  const { data: got, loading, error } = useData<Answer>(client ? "/api/expiring/report" : null);
  const [fresh, setFresh] = useState<Answer>();
  const [kind, setKind] = useState("all");
  const [within, setWithin] = useState("90");
  const check = useAction();
  const dl = useAction();
  if (!client) return <NeedClient me={me} />;
  const d = fresh ?? got;
  const r = d?.report ?? undefined;
  const dated = r?.items.filter((i) => typeof i.days === "number") ?? [];
  const limit = Number(within);
  const shown = (r?.items ?? []).filter((i) => (kind === "all" || i.kind === kind) && (i.status === "broken" || i.days === undefined || within === "all" || i.days! <= limit));
  return <section>
    <Head crumb="Dataverse & Power Platform" title="Expiring & broken" lede="Trial environments that are ending and connections that have stopped working, with who made each one, what stops if nothing is done and where to fix it. The daily check works out reminders at 60, 30, 14, 7 and 1 days. Reads only." />
    <div className="row-form wrap">
      {(d?.canCheck ?? got?.canCheck) && <Button appearance="primary" icon={<ArrowSync20Regular />} disabled={check.busy} onClick={() => check.run(async () => setFresh(await api<Answer>("/api/expiring/check", { method: "POST", body: {} })), "Checked.")}>{check.busy ? "Checking…" : "Check now"}</Button>}
      <Button icon={<ArrowDownload20Regular />} disabled={!r || dl.busy} onClick={() => dl.run(() => download("/api/expiring/workbook", "expiring.xlsx"), "Downloaded.")}>Download Excel</Button>
      {check.note}{dl.note}
    </div>
    <State loading={loading && !fresh} error={fresh ? "" : error}>
      {d && !r && <Section title="Not checked yet"><p className="tile-sub">Choose <strong>Check now</strong>, or wait for the daily check. Trials need the Power Platform administrator or Dynamics 365 administrator role; connections need that role or Environment Admin in each environment.</p></Section>}
      {r && <>
        <div className="tiles">
          <div className="tile"><div className="tile-label">Ended</div><div className="tile-value">{dated.filter((i) => i.days! < 0).length}</div><div className="tile-sub">Trials past their end date</div></div>
          <div className="tile"><div className="tile-label">Ending within 30 days</div><div className="tile-value">{dated.filter((i) => i.days! >= 0 && i.days! <= 30).length}</div><div className="tile-sub">{dated.filter((i) => i.days! >= 0 && i.days! <= 90).length} within 90 days</div></div>
          <div className="tile"><div className="tile-label">Connections not working</div><div className="tile-value">{r.items.filter((i) => i.status === "broken").length}</div><div className="tile-sub">{r.items.filter((i) => i.status === "broken" && (i.stops ?? []).some((s) => s.startsWith("Flow:") && !s.endsWith("(off)"))).length} stop flows that are on</div></div>
        </div>
        <p className="tile-sub">Checked {new Date(r.checkedAt).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}. {plural(r.items.length, "item")}.</p>
        {r.errors.length > 0 && <div className="banner warn" role="status"><strong>Not read:</strong> {r.errors.map((e) => `${e.source} (${e.error})`).join("; ")}</div>}
        <Section title="What needs doing" flush>
          <div className="pad row-form wrap">
            <Choice label="What" value={kind} onChange={setKind} options={KINDS} />
            <Choice label="Within" value={within} onChange={setWithin} options={WITHIN} />
          </div>
          <DataTable viewOwner={me} label="Expiring and broken" rows={shown} rowKey={(i) => i.key} empty="Nothing here for this choice."
            columns={[
              { key: "status", label: "Status", value: (i) => ["expired", "broken", "soon", "later"].indexOf(i.status), render: (i) => <span className={`chip ${STATUS[i.status][0]}`}>{STATUS[i.status][1]}</span> },
              { key: "when", label: "When", value: (i) => i.date ?? "", render: when },
              { key: "name", label: "What", value: (i) => i.name, render: (i) => <><strong>{i.name}</strong><div className="tile-sub">{i.kind}. {i.detail}</div></> },
              { key: "env", label: "Environment", value: (i) => i.environment, render: (i) => i.environment || <span className="muted">Not added here</span> },
              { key: "owner", label: "Made by", value: (i) => i.owner ?? "", render: (i) => i.owner ?? <span className="muted">Not known</span> },
              { key: "stops", label: "What stops", value: (i) => (i.stops ?? []).length, render: (i) => <Stops list={i.stops ?? []} /> },
              { key: "fix", label: "Fix", value: (i) => i.fix?.label ?? "", render: (i) => i.fix ? <a href={i.fix.url} target="_blank" rel="noopener noreferrer">{i.fix.label}</a> : "—" }
            ]} />
        </Section>
        <Section title="Reminders due" sub={`Worked out at ${d!.reminderDays.join(", ")} days before an end date, once it's past, and once when a connection stops working. Each is given once. Alerts will post them to Teams and email.`}>
          {d!.reminders.length ? <ul className="plain-list reminders">{d!.reminders.map((x) => <li key={x.id + x.at}><span className={`chip ${x.severity === "critical" ? "bad" : "warn"}`}>{x.severity === "critical" ? "Urgent" : "Reminder"}</span> <strong>{x.title}</strong><div className="tile-sub">{day(x.at)}.{x.detail ? ` ${x.detail}` : ""}{x.fix && <> <a href={x.fix.url} target="_blank" rel="noopener noreferrer">{x.fix.label}</a></>}</div></li>)}</ul>
            : <p className="tile-sub">No reminders yet.</p>}
        </Section>
      </>}
    </State>
  </section>;
}
