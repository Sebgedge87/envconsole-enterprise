/**
 * What changed (function 10), with environment snapshots: a month of daily pictures of one Dataverse
 * environment as a calendar, a day's changes, the month rolled up, Excel, and the snapshot timeline.
 * Content follows the original's public/pages/changes.js and operations.js (baselines); the layout
 * uses the Fluent kit. Recording reads the environment only and keeps the result in the console.
 */
import { Button } from "@fluentui/react-components";
import { ArrowDownload20Regular, Camera20Regular, ChevronLeft20Regular, ChevronRight20Regular } from "@fluentui/react-icons";
import { useState } from "react";
import { api, download } from "./api.js";
import { DataTable, Section, useEnvironment, type Column } from "./kit.js";
import { ScheduleNote } from "./schedules.js";
import { Head, NeedClient, State, useAction, useData, type PageProps } from "./pages.js";

const CRUMB = "Dataverse & Power Platform";
const thisMonth = () => new Date().toISOString().slice(0, 7);
const shift = (m: string, by: number) => {
  const d = new Date(`${m}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + by);
  return d.toISOString().slice(0, 7);
};
const monthName = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString(undefined, { month: "long", year: "numeric", timeZone: "UTC" });
const dayName = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
const when = (iso?: string) => (iso ? new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "");
const n = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;

interface DayChange { area: string; change: "Added" | "Removed" | "Changed"; type: string; name: string; detail: string; before?: string; after?: string; solutions?: string; modifiedBy?: string; modifiedOn?: string }
interface DayRecord { id: string; capturedAt: string; since?: string; counts: { added: number; changed: number; removed: number; total: number }; byArea: Record<string, number>; changes: DayChange[]; more: number; errors: string[] }
interface MonthSummary { days: number; daysWithChanges: number; counts: DayRecord["counts"]; byArea: Record<string, number>; byPerson: { name: string; changes: number }[]; bySolution: { name: string; changes: number }[] }
interface Month { id: string; name: string; month: string; days: DayRecord[]; summary: MonthSummary }
interface Drift { category: "solution" | "component"; key: string; name: string; kind: "added" | "removed" | "changed"; before?: string; after?: string }
interface Point { capturedAt: string; solutions: { total: number; managed: number; unmanaged: number }; components: Record<string, { total: number; off: number }>; changes: Drift[]; changeCounts: Record<string, number> }

const CHANGE_CHIP: Record<string, string> = { Added: " ok", Removed: " bad", Changed: " warn", added: " ok", removed: " bad", changed: " warn" };
const CHANGE_COLUMNS: Column<DayChange>[] = [
  { key: "change", label: "Change", value: (c) => c.change, render: (c) => <span className={`chip${CHANGE_CHIP[c.change] ?? ""}`}>{c.change}</span> },
  { key: "area", label: "Area", value: (c) => c.area },
  { key: "type", label: "Type", value: (c) => c.type },
  { key: "name", label: "Name", value: (c) => c.name },
  { key: "detail", label: "Detail", value: (c) => `${c.detail} ${c.before ?? ""} ${c.after ?? ""}`, render: (c) => <span className="small">{c.detail}{c.before !== undefined || c.after !== undefined ? ` (${c.before ?? "—"} → ${c.after ?? "—"})` : ""}</span> },
  { key: "solutions", label: "Solution or publisher", value: (c) => c.solutions ?? "" },
  { key: "modifiedBy", label: "Changed by", value: (c) => c.modifiedBy ?? "", render: (c) => <>{c.modifiedBy ?? ""}{c.modifiedOn ? <div className="tile-sub">{when(c.modifiedOn)}</div> : null}</> }
];
const KIND_WORDS: Record<string, string> = { flow: "Cloud flows", workflow: "Workflows", rule: "Business rules", plugin: "Plug-in steps" };
const DRIFT_COLUMNS: Column<Drift>[] = [
  { key: "kind", label: "Change", value: (d) => d.kind, render: (d) => <span className={`chip${CHANGE_CHIP[d.kind] ?? ""}`}>{d.kind[0]!.toUpperCase() + d.kind.slice(1)}</span> },
  { key: "category", label: "What", value: (d) => (d.category === "solution" ? "Solution" : KIND_WORDS[d.key.split(":")[0] ?? ""] ?? "Component") },
  { key: "name", label: "Name", value: (d) => d.name },
  { key: "values", label: "Before → after", value: (d) => `${d.before ?? ""} ${d.after ?? ""}`, render: (d) => <span className="small">{d.before ?? "—"} → {d.after ?? "—"}</span> }
];

/** A month as a calendar (weeks from Monday), each recorded day with its number of changes. */
function Calendar({ month, days, chosen, onChoose }: Readonly<{ month: string; days: DayRecord[]; chosen?: string; onChoose: (d: string) => void }>) {
  const first = new Date(`${month}-01T00:00:00Z`);
  const count = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  const lead = (first.getUTCDay() + 6) % 7;
  const byDay = new Map(days.map((d) => [d.id, d]));
  const cells = [...Array(lead).fill(null), ...Array.from({ length: count }, (_, i) => `${month}-${String(i + 1).padStart(2, "0")}`)];
  return (
    <div className="calendar" role="grid" aria-label={`Changes in ${monthName(month)}`}>
      <div role="row" className="cal-row">{["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((w) => <div key={w} className="cal-head" role="columnheader">{w}</div>)}</div>
      {Array.from({ length: Math.ceil(cells.length / 7) }, (_, w) => cells.slice(w * 7, w * 7 + 7)).map((week, w) => <div role="row" className="cal-row" key={`w${w}`}>{week.map((d, j) => {
        const i = w * 7 + j;
        if (!d) return <div key={`x${i}`} className="cal-cell empty" role="gridcell" aria-label="" />;
        const r = byDay.get(d);
        const label = `${dayName(d)}: ${r ? n(r.counts.total, "change") : "no picture taken"}`;
        return r ? (
          <button key={d} type="button" role="gridcell" aria-label={label} aria-selected={chosen === d} className={`cal-cell rec${r.counts.total ? " has" : ""}${chosen === d ? " on" : ""}`} onClick={() => onChoose(d)}>
            <span className="cal-day">{Number(d.slice(8))}</span>
            <span className="cal-count">{r.counts.total || "–"}</span>
          </button>
        ) : (
          <div key={d} role="gridcell" aria-label={label} className="cal-cell"><span className="cal-day">{Number(d.slice(8))}</span></div>
        );
      })}</div>)}
    </div>
  );
}

/** The What changed page. */
export function WhatChanged({ me, client }: Readonly<PageProps>) {
  const { env, picker, loading, error } = useEnvironment(client);
  // A link can open a month: #/whatchanged?month=YYYY-MM (Versions & changelog's daily pictures).
  const [month, setMonth] = useState(() => {
    const m = new URLSearchParams(location.hash.split("?")[1] ?? "").get("month");
    return m && /^\d{4}-(0[1-9]|1[0-2])$/.test(m) ? m : thisMonth();
  });
  const [chosen, setChosen] = useState<string>();
  const run = useAction();
  const file = useAction();
  const snap = useAction();
  const data = useData<Month>(env ? `/api/whatchanged/month?env=${env.id}&month=${month}` : null);
  const snaps = useData<{ timeline: Point[] }>(env ? `/api/whatchanged/snapshots?env=${env.id}` : null);
  const [seen, setSeen] = useState<number>(0);
  if (!client) return <NeedClient me={me} />;
  const m = data.data && data.data.id === env?.id && data.data.month === month ? data.data : undefined;
  const days = m?.days ?? [];
  const day = days.find((d) => d.id === chosen) ?? [...days].reverse().find((d) => d.counts.total > 0) ?? days.at(-1);
  const timeline = [...(snaps.data?.timeline ?? [])].reverse();
  const point = timeline[seen] ?? timeline[0];
  const record = () => run.run(async () => { await api("/api/whatchanged/record", { method: "POST", body: { environment: env!.id } }); setMonth(thisMonth()); setChosen(new Date().toISOString().slice(0, 10)); data.again(); }, "Today's picture is taken.");
  const takeSnapshot = () => snap.run(async () => { await api("/api/whatchanged/snapshot", { method: "POST", body: { environment: env!.id } }); setSeen(0); snaps.again(); }, "Snapshot taken.");
  const s = m?.summary;
  return (
    <section>
      <Head crumb={CRUMB} title="What changed" lede="What changed in an environment each day: solutions, components, the data model, settings and apps, and processes turned on or off. Each picture of the environment is compared with the one before. It only reads the environment." />
      <State loading={loading} error={error} empty={!env && "This client has no Dataverse environments yet."}>
        <ScheduleNote client={client} jobKey="whatchanged/whatchanged.daily" what="A picture of each environment is taken" />
        {picker}
        <div className="row-form">
          <Button appearance="primary" icon={<Camera20Regular />} disabled={!env || run.busy} onClick={record}>{run.busy ? "Taking today's picture…" : "Take today's picture now"}</Button>
          <Button icon={<ArrowDownload20Regular />} disabled={!days.length || file.busy} onClick={() => file.run(() => download(`/api/whatchanged/xlsx?env=${env!.id}&month=${month}`, `changes-${month}.xlsx`), "Downloaded.")}>Download Excel</Button>
        </div>
        {run.note}
        {file.note}
        <Section title={monthName(month)} sub={days.length ? `${n(days.length, "day")} recorded, ${n(s?.daysWithChanges ?? 0, "day")} with changes.` : "No pictures taken this month."}
          actions={<>
            <Button appearance="subtle" icon={<ChevronLeft20Regular />} aria-label="Previous month" onClick={() => { setMonth(shift(month, -1)); setChosen(undefined); }} />
            <Button appearance="subtle" icon={<ChevronRight20Regular />} aria-label="Next month" disabled={month >= thisMonth()} onClick={() => { setMonth(shift(month, 1)); setChosen(undefined); }} />
          </>}>
          <State loading={data.loading && !m} error={data.error}>
            <Calendar month={month} days={days} chosen={day?.id} onChoose={setChosen} />
            {!days.length && <p className="tile-sub">The first picture is the starting point; changes show from the second day on. Take one now, or let the schedule take it.</p>}
          </State>
        </Section>
        {s && days.length > 0 && (
          <>
            <div className="tiles cards" aria-label="The month">
              <div className="tile"><div className="tile-label">Changes this month</div><div className="tile-value">{s.counts.total}</div><div className="tile-sub">{s.counts.added} added · {s.counts.changed} changed · {s.counts.removed} removed</div></div>
              {Object.entries(s.byArea).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([a, k]) => (
                <div className="tile" key={a}><div className="tile-label">{a}</div><div className="tile-value">{k}</div></div>
              ))}
            </div>
            {(s.byPerson.length > 0 || s.bySolution.length > 0) && (
              <div className="two-col">
                <Section title="Who changed most"><ol className="plain-list">{s.byPerson.map((p) => <li key={p.name}>{p.name} <span className="tile-sub">{n(p.changes, "change")}</span></li>)}</ol>{!s.byPerson.length && <p className="tile-sub">Not known for these changes.</p>}</Section>
                <Section title="Solutions changed most"><ol className="plain-list">{s.bySolution.map((p) => <li key={p.name}>{p.name} <span className="tile-sub">{n(p.changes, "change")}</span></li>)}</ol>{!s.bySolution.length && <p className="tile-sub">None.</p>}</Section>
              </div>
            )}
          </>
        )}
        {day && (
          <Section title={dayName(day.id)} sub={[day.since ? `Compared with ${when(day.since)}` : "The first picture: nothing to compare with yet", n(day.counts.total, "change"), day.more ? `${day.more} more not kept` : ""].filter(Boolean).join(". ")} flush>
            {day.errors.length > 0 && <p className="tile-sub matrix-note">Couldn't read: {day.errors.join("; ")}</p>}
            <DataTable rows={day.changes} columns={CHANGE_COLUMNS} viewOwner={me} label="Changes on the day" rowKey={(c) => `${c.area}:${c.change}:${c.type}:${c.name}:${c.detail}`} empty={day.since ? "Nothing changed on this day." : "This is the starting point."} />
          </Section>
        )}
        <Section title="Snapshots" sub="A lighter capture of solutions and custom processes (on or off), kept as a timeline of the last 30. Take one before and after a release to see exactly what it changed."
          actions={<Button icon={<Camera20Regular />} disabled={!env || snap.busy} onClick={takeSnapshot}>{snap.busy ? "Taking snapshot…" : "Take a snapshot"}</Button>}>
          {snap.note}
          <State loading={snaps.loading && !snaps.data} error={snaps.error} empty={!timeline.length && "No snapshots yet."}>
            <div className="snap-list" role="list">
              {timeline.map((p, i) => (
                <button key={p.capturedAt} type="button" role="listitem" className={`snap${i === seen ? " on" : ""}`} onClick={() => setSeen(i)} aria-pressed={i === seen}>
                  <strong>{when(p.capturedAt)}</strong>
                  <span className="tile-sub">{p.solutions.total} solutions · {Object.values(p.components).reduce((a, c) => a + c.total, 0)} processes{i < timeline.length - 1 ? ` · ${n(p.changes.length, "change")}` : " · first"}</span>
                </button>
              ))}
            </div>
            {point && (
              <>
                <p className="tile-sub">{point.solutions.managed} managed and {point.solutions.unmanaged} unmanaged solutions. {Object.entries(point.components).map(([k, c]) => `${KIND_WORDS[k] ?? k}: ${c.total - c.off} on${c.off ? (", " + c.off + " off") : ""}`).join(". ")}.</p>
                {point !== timeline.at(-1) && <DataTable rows={point.changes} columns={DRIFT_COLUMNS} viewOwner={me} label="Snapshot changes" rowKey={(d) => `${d.kind}:${d.key}`} empty="Nothing changed since the snapshot before." />}
              </>
            )}
          </State>
        </Section>
      </State>
    </section>
  );
}
