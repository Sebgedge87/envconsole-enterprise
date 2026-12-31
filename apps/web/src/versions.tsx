/**
 * Versions & changelog: the last good version of each solution in each environment, versions side by
 * side, every import and uninstall, and how to go back. Reads only.
 */
import { Button } from "@fluentui/react-components";
import { ArrowDownload20Regular } from "@fluentui/react-icons";
import { useState } from "react";
import { download } from "./api.js";
import { Choice } from "./choice.js";
import { DataTable, Section } from "./kit.js";
import { Head, NeedClient, State, useAction, useData, type PageProps } from "./pages.js";

interface History { id: string; envId: string; env: string; solution: string; version: string; operation: string; kind?: string; managed?: boolean; publisher?: string; start: string; end?: string; ok?: boolean; error?: string }
interface Installed { solution: string; name: string; version: string; managed: boolean; publisher: string }
interface LastGood { envId: string; env: string; solution: string; latest: { version: string; at: string; ok?: boolean }; inPlace?: { version: string; at: string }; previous?: { version: string; at: string }; failedSince: number; previousIn: string[] }
interface Daily { id: string; envId: string; env: string; day: string; added: number; changed: number; removed: number; total: number; areas: string; errors: number }
interface Answer { at: string; environments: { id: string; name: string; production: boolean }[]; history: History[]; installed: Record<string, Installed[]>; lastGood: LastGood[]; errors: Record<string, string>; daily?: Daily[] }

const DAYS = [{ value: "30", label: "30 days" }, { value: "90", label: "90 days" }, { value: "365", label: "A year" }];
const day = (d?: string) => (d ? new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "");
/** A result chip. */
function Result({ ok }: Readonly<{ ok?: boolean }>) {
  if (ok === undefined) return <span className="chip">Running</span>;
  return ok ? <span className="chip ok">OK</span> : <span className="chip bad">Failed</span>;
}

/** Solutions as rows, environments as columns; rows that differ are marked. */
function Matrix({ a, me }: Readonly<{ a: Answer; me: PageProps["me"] }>) {
  const names = new Map<string, string>();
  for (const list of Object.values(a.installed)) for (const s of list) names.set(s.solution, s.name);
  const rows = [...names.keys()].sort().map((solution) => {
    const v = Object.fromEntries(a.environments.map((e) => [e.id, a.installed[e.id]?.find((s) => s.solution === solution)?.version ?? ""]));
    return { solution, name: names.get(solution)!, v, differs: new Set(Object.values(v)).size > 1 };
  });
  return <DataTable viewOwner={me} label="Versions by environment" rows={rows} rowKey={(r) => r.solution} initialSort={{ key: "differs" }} empty="No solutions read."
    columns={[
      { key: "differs", label: "Same everywhere", value: (r) => (r.differs ? 0 : 1), render: (r) => (r.differs ? <span className="chip warn">Differs</span> : <span className="chip ok">Same</span>) },
      { key: "name", label: "Solution", head: true, value: (r) => r.name, render: (r) => <><strong>{r.name}</strong><div className="tile-sub">{r.solution}</div></> },
      ...a.environments.map((e) => ({ key: `env-${e.id}`, label: e.name, value: (r: typeof rows[number]) => r.v[e.id] ?? "", render: (r: typeof rows[number]) => r.v[e.id] || <span className="muted">Not installed</span> }))
    ]} />;
}

/** The Versions & changelog page. */
export function VersionsPage({ me, client }: Readonly<PageProps>) {
  const [days, setDays] = useState("90");
  const [solution, setSolution] = useState("all");
  const { data: a, loading, error } = useData<Answer>(client ? `/api/versions/history?days=${days}` : null);
  const dl = useAction();
  if (!client) return <NeedClient me={me} />;
  const failing = a?.lastGood.filter((g) => g.failedSince > 0) ?? [];
  const sols = [...new Set(a?.history.map((h) => h.solution) ?? [])].sort();
  const shown = (a?.history ?? []).filter((h) => solution === "all" || h.solution === solution);
  return <section>
    <Head crumb="Change & release" title="Versions & changelog" lede="Every solution import, upgrade, update and uninstall in each Dataverse environment, solution versions side by side, and the last good version of each solution: what to go back to if the latest import goes wrong, and which environment still has it. Reads only: going back is done in Power Platform." />
    <div className="row-form wrap">
      <Choice label="History" value={days} onChange={setDays} options={DAYS} />
      <Button icon={<ArrowDownload20Regular />} disabled={!a || dl.busy} onClick={() => dl.run(() => download(`/api/versions/workbook?days=${days}`, "versions-and-changelog.xlsx"), "Downloaded.")}>Download Excel</Button>
      {dl.note}
    </div>
    <State loading={loading} error={error}>
      {a && <>
        {Object.keys(a.errors).length > 0 && <div className="banner warn" role="status"><strong>Not read:</strong> {Object.entries(a.errors).map(([id, e]) => `${a.environments.find((x) => x.id === id)?.name ?? id} (${e})`).join("; ")}</div>}
        <div className="tiles">
          <div className="tile"><div className="tile-label">Imports failing</div><div className="tile-value">{failing.length}</div><div className="tile-sub">Solutions whose latest import failed</div></div>
          <div className="tile"><div className="tile-label">Operations</div><div className="tile-value">{a.history.length}</div><div className="tile-sub">In the last {days} days, {a.history.filter((h) => h.ok === false).length} failed</div></div>
          <div className="tile"><div className="tile-label">Can go back</div><div className="tile-value">{a.lastGood.filter((g) => g.previous && g.previousIn.length).length}</div><div className="tile-sub">Previous version still installed elsewhere</div></div>
        </div>
        <Section title="Last good versions" sub="For each solution in each environment: the latest import, the version in place (the latest that worked) and the one before it, to go back to." flush>
          <DataTable viewOwner={me} label="Last good versions" rows={a.lastGood} rowKey={(g) => `${g.envId}|${g.solution}`} empty="No imports in the solution history."
            columns={[
              { key: "solution", label: "Solution", head: true, value: (g) => g.solution },
              { key: "env", label: "Environment", value: (g) => g.env },
              { key: "latest", label: "Latest import", value: (g) => g.latest.at, render: (g) => <>{g.latest.version} <Result ok={g.latest.ok} /><div className="tile-sub">{day(g.latest.at)}{g.failedSince > 1 ? `, ${g.failedSince} failed in a row` : ""}</div></> },
              { key: "inplace", label: "In place", value: (g) => g.inPlace?.version ?? "", render: (g) => (g.inPlace ? <>{g.inPlace.version}<div className="tile-sub">{day(g.inPlace.at)}</div></> : <span className="muted">No successful import in the history</span>) },
              { key: "previous", label: "Go back to", value: (g) => g.previous?.version ?? "", render: (g) => (g.previous ? <>{g.previous.version}<div className="tile-sub">{day(g.previous.at)}</div></> : <span className="muted">No earlier version</span>) },
              { key: "in", label: "Previous version is in", value: (g) => g.previousIn.join(", "), render: (g) => (g.previous ? g.previousIn.join(", ") || <span className="muted">No other environment</span> : "") }
            ]} />
        </Section>
        <Section title="Versions by environment" sub="Your solutions in each environment. Microsoft's own are on Updates & hotfixes." flush><Matrix a={a} me={me} /></Section>
        <Section title="History" sub={`Every operation in the last ${days} days, newest first.`} flush>
          <div className="pad row-form wrap"><Choice label="Solution" value={solution} onChange={setSolution} options={[{ value: "all", label: "All" }, ...sols.map((s) => ({ value: s, label: s }))]} /></div>
          <DataTable viewOwner={me} label="Solution history" rows={shown} rowKey={(h) => h.id} pageSize={25} initialSort={{ key: "start", desc: true }} empty="Nothing in this period."
            columns={[
              { key: "start", label: "When", value: (h) => h.start, render: (h) => day(h.start) },
              { key: "env", label: "Environment", value: (h) => h.env },
              { key: "solution", label: "Solution", head: true, value: (h) => h.solution },
              { key: "version", label: "Version", value: (h) => h.version },
              { key: "operation", label: "What", value: (h) => `${h.operation}${h.kind ? ` (${h.kind})` : ""}` },
              { key: "result", label: "Result", value: (h) => (h.ok === false ? 0 : 1), render: (h) => <><Result ok={h.ok} />{h.error && <div className="tile-sub">{h.error}</div>}</> },
              { key: "publisher", label: "Publisher", value: (h) => h.publisher ?? "" }
            ]} />
        </Section>
        <Section title="Daily picture" sub={`What changed's daily comparison of each environment, for the days with changes in the last ${days} days. Open What changed for the detail of a day.`} flush>
          <DataTable viewOwner={me} label="Daily picture" rows={a.daily ?? []} rowKey={(d) => d.id} pageSize={25} initialSort={{ key: "day", desc: true }} empty="No daily pictures with changes in this period. What changed records one a day for each environment."
            columns={[
              { key: "day", label: "Day", value: (d) => d.day, render: (d) => <a href={`#/whatchanged?month=${d.day.slice(0, 7)}`}>{day(d.day)}</a> },
              { key: "env", label: "Environment", value: (d) => d.env },
              { key: "total", label: "Changes", value: (d) => d.total },
              { key: "added", label: "Added", value: (d) => d.added },
              { key: "changed", label: "Changed", value: (d) => d.changed },
              { key: "removed", label: "Removed", value: (d) => d.removed },
              { key: "areas", label: "Areas", head: true, value: (d) => d.areas, render: (d) => <>{d.areas}{d.errors > 0 && <div className="tile-sub">{d.errors} part{d.errors === 1 ? "" : "s"} couldn't be read</div>}</> }
            ]} />
        </Section>
        <Section title="Going back to a last good version">
          <ol className="plain-list numbered">
            <li>In an environment listed under <strong>Previous version is in</strong>, export that solution as managed from Power Apps (Solutions › Export).</li>
            <li>For a managed solution, import the export into the target environment as an upgrade. Dataverse won't import a lower version over a higher one: raise the version number when exporting, or uninstall and reinstall (which deletes the solution's data, so take a backup first).</li>
            <li>For production, take an environment backup first and go through your change process. The console doesn't do this for you: it only reads.</li>
          </ol>
        </Section>
      </>}
    </State>
  </section>;
}
