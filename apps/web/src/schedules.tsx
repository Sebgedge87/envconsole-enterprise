/**
 * Settings › Schedules: every scheduled job for the current client, on or off, the hour it runs,
 * the last run and the next, with Run now. `ScheduleNote` shows one job's schedule on the page it
 * feeds (What changed, Capacity), with a link here.
 */
import { Button, Switch } from "@fluentui/react-components";
import { Play20Regular } from "@fluentui/react-icons";
import { api } from "./api.js";
import { Choice } from "./choice.js";
import { DataTable, type Column } from "./kit.js";
import { Head, NeedClient, State, useAction, useData, type PageProps } from "./pages.js";

interface RunRecord { period: string; at: string; finishedAt?: string; ok?: boolean; summary?: string; error?: string; byHand?: boolean }
interface Job { key: string; moduleName: string; name: string; description: string; schedule: "hourly" | "daily" | "monthly"; setting: { on: boolean; hour: number }; available: boolean; last?: RunRecord; next?: string }
interface Schedules { jobs: Job[]; canManage: boolean }

const HOURS = Array.from({ length: 24 }, (_, h) => ({ value: String(h), label: `${String(h).padStart(2, "0")}:00` }));
const OFTEN: Record<string, string> = { hourly: "Every hour", daily: "Every day", monthly: "On the 1st of each month" };
const hh = (h: number) => `${String(h).padStart(2, "0")}:00`;
const when = (iso?: string) => (iso ? new Date(iso).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "");

/** What a job's next run looks like in words. */
function nextWords(j: Job): string {
  if (!j.available) return "Not available yet";
  if (!j.setting.on) return "Off";
  if (!j.next) return "";
  return new Date(j.next).getTime() <= Date.now() + 60_000 ? "Within five minutes" : when(j.next);
}

/** How the last run went, in words. */
function lastWords(r?: RunRecord): { text: string; tone: "good" | "red" | "grey" } {
  if (!r) return { text: "Not run yet", tone: "grey" };
  if (r.ok === undefined) return { text: `Running since ${when(r.at)}`, tone: "grey" };
  return { text: `${when(r.at)}${r.byHand ? " (run by hand)" : ""}`, tone: r.ok ? "good" : "red" };
}

/** The Settings › Schedules page. */
export function SchedulesPage({ me, client }: Readonly<PageProps>) {
  const data = useData<Schedules>(client ? "/api/admin/schedules" : null);
  const act = useAction();
  if (!client) return <NeedClient me={me} />;
  const can = !!data.data?.canManage;
  const save = (j: Job, on: boolean, hour: number) => act.run(async () => { await api("/api/admin/schedules", { method: "PUT", body: { key: j.key, on, hour } }); data.again(); }, on ? `${j.name}: on, from ${hh(hour)}.` : `${j.name}: off.`);
  const runNow = (j: Job) => act.run(async () => {
    const r = await api<RunRecord>("/api/admin/schedules/run", { method: "POST", body: { key: j.key } });
    data.again();
    if (!r.ok) throw new Error(`${j.name} didn't finish: ${r.error}`);
  }, `${j.name} has run.`);
  const columns: Column<Job>[] = [
    { key: "name", label: "Job", value: (j) => j.name, render: (j) => <><strong>{j.name}</strong><div className="tile-sub">{j.description}</div></> },
    { key: "on", label: "On", value: (j) => (j.setting.on ? "On" : "Off"), render: (j) => <Switch aria-label={`${j.name} on`} checked={j.setting.on} disabled={!can || act.busy || !j.available} onChange={(_, d) => save(j, !!d.checked, j.setting.hour)} label={j.setting.on ? "On" : "Off"} /> },
    { key: "when", label: "When", value: (j) => `${j.schedule} ${j.setting.hour}`, render: (j) => (
      <>
        <div className="tile-sub">{OFTEN[j.schedule]}</div>
        {j.schedule !== "hourly" && (can && j.available
          ? <Choice list label={`${j.name} hour`} value={String(j.setting.hour)} options={HOURS} onChange={(v) => save(j, j.setting.on, Number(v))} />
          : <span>from {hh(j.setting.hour)}</span>)}
      </>
    ) },
    { key: "last", label: "Last run", value: (j) => j.last?.at ?? "", render: (j) => {
      const l = lastWords(j.last);
      return <><span className={`dot ${l.tone}`} aria-hidden="true" />{l.text}{j.last?.ok === false && <div className="small">{j.last.error}</div>}{j.last?.ok && j.last.summary && <div className="tile-sub">{j.last.summary}</div>}</>;
    } },
    { key: "next", label: "Next run", value: (j) => j.next ?? "", render: (j) => nextWords(j) },
    { key: "run", label: "", value: () => "", render: (j) => (can && j.available ? <Button size="small" icon={<Play20Regular />} disabled={act.busy} onClick={() => runNow(j)}>Run now</Button> : null) }
  ];
  return (
    <section>
      <Head title="Schedules" lede="Jobs that run by themselves for this client: a daily picture of each environment for What changed, a daily capacity reading, and more as pages are added. Each job only reads the client's systems. On your own PC, jobs run while the console is running; one missed while it was closed runs when it next starts." />
      {act.note}
      <State loading={data.loading} error={data.error} empty={data.data && !data.data.jobs.length && "No scheduled jobs for this client: the modules that have them aren't on."}>
        {!can && <p className="tile-sub">You can see the schedules. Changing them needs a client admin.</p>}
        <DataTable rows={data.data?.jobs ?? []} columns={columns} viewOwner={me} label="Schedules" rowKey={(j) => j.key} empty="No scheduled jobs." />
      </State>
    </section>
  );
}

/** One job's schedule on the page it feeds, with a link to Settings › Schedules. */
export function ScheduleNote({ client, jobKey, what }: Readonly<{ client: string; jobKey: string; what: string }>) {
  const data = useData<Schedules>(client ? "/api/admin/schedules" : null);
  const j = data.data?.jobs.find((x) => x.key === jobKey);
  if (!j) return null;
  const l = lastWords(j.last);
  const content = () => {
    if (j.setting.on) return `${what} ${j.schedule === "daily" ? ("every day from " + hh(j.setting.hour)) : OFTEN[j.schedule]?.toLowerCase()}.`;
    return `${what} automatically is off.`;
  };
  return (
    <p className="schedule-note">
      <span className={`dot ${j.setting.on ? "good" : "grey"}`} aria-hidden="true" />
      {content()}{" "}
      {j.last && <>Last: {l.text}{j.last.ok === false ? " (failed)" : ""}. </>}
      {j.setting.on && j.next && <>Next: {nextWords(j).toLowerCase()}. </>}
      {data.data?.canManage ? <a href="#/admin/schedules">Change in Settings › Schedules</a> : "A client admin can change this in Settings › Schedules."}
    </p>
  );
}
