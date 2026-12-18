/**
 * Updates & hotfixes: Microsoft's solution updates applied to each Dataverse environment, the Dataverse
 * version of each, Business Central updates waiting and their take-by dates, and Message Center posts
 * that plan a change or need action. What's new since the last check is marked. Reads only.
 */
import { Button } from "@fluentui/react-components";
import { ArrowSync20Regular } from "@fluentui/react-icons";
import { useState } from "react";
import { api } from "./api.js";
import { DataTable, Section } from "./kit.js";
import { Head, NeedClient, State, useAction, useData, type PageProps } from "./pages.js";

interface MsUpdate { envId: string; env: string; solution: string; version: string; at: string; kind?: string; ok?: boolean; error?: string; isNew?: boolean }
interface BcUpdates { env: string; version: string; update?: { targetVersion: string; date?: string; latestDate?: string }; window?: { start: string; end: string; timeZone: string }; appUpdates: { name: string; publisher: string; version: string }[]; error?: string; isNew?: boolean }
interface Message { id: string; title: string; services: string[]; category: string; isMajorChange: boolean; start?: string; actBy?: string; link?: string; isNew?: boolean }
interface Check { at: string; microsoft: MsUpdate[]; dataverse: { envId: string; env: string; version?: string; error?: string }[]; businessCentral: BcUpdates[]; messages: Message[]; errors: { source: string; error: string }[] }
interface Answer { check: Check | null; canCheck?: boolean }

const day = (iso?: string) => (iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "");
const DAY = 86_400_000;
const NEW = <span className="chip warn">New</span>;
const nowrap = (t: string) => <span style={{ whiteSpace: "nowrap" }}>{t}</span>;

/** How the take-by or act-by date reads: red when past or within 14 days, amber within 30. */
function due(iso?: string): { text: string; tone: string } {
  if (!iso) return { text: "", tone: "" };
  const days = Math.ceil((Date.parse(iso) - Date.now()) / DAY);
  if (days < 0) return { text: `${day(iso)} (passed)`, tone: "bad" };
  if (days <= 14) return { text: `${day(iso)} (${days} days)`, tone: "bad" };
  return { text: day(iso), tone: days <= 30 ? "warn" : "" };
}

/** What a Microsoft update's result reads as. */
function result(m: MsUpdate) {
  if (m.ok === false) return <span className="chip bad" {...(m.error ? { title: m.error } : {})}>Failed</span>;
  if (m.ok) return <span className="chip ok">Done</span>;
  return <span className="muted">—</span>;
}

/** The Updates & hotfixes page. */
export function UpdatesPage({ me, client }: Readonly<PageProps>) {
  const { data: got, loading, error } = useData<Answer>(client ? "/api/versions/updates" : null);
  const [fresh, setFresh] = useState<Answer>();
  const check = useAction();
  if (!client) return <NeedClient me={me} />;
  const d = fresh ?? got;
  const c = d?.check ?? undefined;
  const versions = new Set(c?.dataverse.map((v) => v.version).filter(Boolean));
  const newest = [...versions].sort((a, b) => b!.localeCompare(a!, undefined, { numeric: true }))[0];
  const failed = c?.microsoft.filter((m) => m.ok === false).length ?? 0;
  const fresh30 = c?.microsoft.filter((m) => Date.now() - Date.parse(m.at) <= 30 * DAY).length ?? 0;
  const dueSoon = (c?.businessCentral.filter((b) => b.update?.latestDate && Date.parse(b.update.latestDate) - Date.now() <= 30 * DAY).length ?? 0) + (c?.messages.filter((m) => m.actBy && Date.parse(m.actBy) - Date.now() <= 30 * DAY).length ?? 0);
  const isNew = (c?.microsoft.filter((m) => m.isNew).length ?? 0) + (c?.messages.filter((m) => m.isNew).length ?? 0) + (c?.businessCentral.filter((b) => b.isNew).length ?? 0);
  return <section>
    <Head crumb="Change & release" title="Updates & hotfixes" lede="What Microsoft has changed, or will change, in this client's environments: its own solution updates applied in each Dataverse environment, the Dataverse version of each, Business Central updates waiting and the date each must be taken by, and Message Center posts that plan a change or need action. The weekly check marks what's new and passes failed updates and close dates to Alerts. Reads only." />
    <div className="row-form wrap">
      {d?.canCheck && <Button appearance="primary" icon={<ArrowSync20Regular />} disabled={check.busy} onClick={() => check.run(async () => setFresh(await api<Answer>("/api/versions/updates/check", { method: "POST", body: {} })), "Checked.")}>{check.busy ? "Checking…" : "Check now"}</Button>}
      {check.note}
    </div>
    <State loading={loading && !fresh} error={fresh ? "" : error}>
      {d && !c && <Section title="Not checked yet"><p className="tile-sub">Choose <strong>Check now</strong>, or wait for the Monday check. Message Center needs ServiceMessage.Read.All in Microsoft Graph; Business Central updates need its administrator role.</p></Section>}
      {c && <>
        <div className="tiles">
          <div className="tile"><div className="tile-label">Microsoft updates, 30 days</div><div className="tile-value">{fresh30}</div><div className="tile-sub">{failed ? `${failed} failed` : "None failed"}</div></div>
          <div className="tile"><div className="tile-label">Due within 30 days</div><div className="tile-value">{dueSoon}</div><div className="tile-sub">Business Central updates and Message Center actions</div></div>
          <div className="tile"><div className="tile-label">Dataverse versions</div><div className="tile-value">{versions.size || "—"}</div><div className="tile-sub">{versions.size > 1 ? "Environments are on different versions" : "All on the same version"}</div></div>
          <div className="tile"><div className="tile-label">New since last check</div><div className="tile-value">{isNew}</div><div className="tile-sub">Checked {new Date(c.at).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}</div></div>
        </div>
        {c.errors.length > 0 && <div className="banner warn" role="status"><strong>Not read:</strong> {c.errors.map((e) => `${e.source} (${e.error})`).join("; ")}</div>}
        <Section title="Dataverse version by environment" sub="Microsoft updates each environment on its own schedule, so versions can differ for a while." flush>
          <DataTable viewOwner={me} label="Dataverse versions" rows={c.dataverse} rowKey={(r) => r.envId} empty="No Dataverse environments."
            columns={[
              { key: "env", label: "Environment", head: true, value: (r) => r.env },
              { key: "version", label: "Version", mono: true, value: (r) => r.version ?? "", render: (r) => r.version ?? <span className="muted">{r.error ?? "Not read"}</span> },
              { key: "state", label: "Compared", value: (r) => (r.version === newest ? 0 : 1), render: (r) => {
                if (!r.version) return "";
                return r.version === newest ? <span className="chip ok">Latest here</span> : <span className="chip warn">Behind</span>;
              } }
            ]} />
        </Section>
        <Section title="Business Central" sub="The version update selected or available, the date it must be taken by, the update window, and app updates waiting." flush>
          <DataTable viewOwner={me} label="Business Central updates" rows={c.businessCentral} rowKey={(r) => r.env} empty="No Business Central environments, or the add-on isn't on."
            columns={[
              { key: "env", label: "Environment", head: true, value: (r) => r.env, render: (r) => <>{r.env} {r.isNew && NEW}{r.error && <div className="tile-sub">{r.error}</div>}</> },
              { key: "version", label: "Now", mono: true, value: (r) => r.version, render: (r) => nowrap(r.version) },
              { key: "target", label: "Update to", mono: true, value: (r) => r.update?.targetVersion ?? "", render: (r) => nowrap(r.update?.targetVersion ?? "") },
              { key: "date", label: "Scheduled", value: (r) => r.update?.date ?? "", render: (r) => day(r.update?.date) },
              { key: "latest", label: "Take by", value: (r) => r.update?.latestDate ?? "", render: (r) => { const x = due(r.update?.latestDate); return <span className={x.tone ? `chip ${x.tone}` : ""}>{x.text}</span>; } },
              { key: "window", label: "Update window", value: (r) => r.window?.start ?? "", render: (r) => (r.window ? `${r.window.start}–${r.window.end} ${r.window.timeZone}`.trim() : "") },
              { key: "apps", label: "App updates", value: (r) => r.appUpdates.length, render: (r) => (r.appUpdates.length ? r.appUpdates.map((a) => `${a.name} ${a.version}`).join(", ") : <span className="muted">None</span>) }
            ]} />
        </Section>
        <Section title="Message Center" sub="Posts for this tenant that plan a change, need something fixed, are major changes or have a date to act by. Close dates first." flush>
          <DataTable viewOwner={me} label="Message Center posts" rows={[...c.messages].sort((a, b) => (a.actBy ?? "9").localeCompare(b.actBy ?? "9"))} rowKey={(r) => r.id} empty="No posts that need action."
            columns={[
              { key: "title", label: "Post", head: true, value: (r) => r.title, render: (r) => <>{r.link ? <a href={r.link} target="_blank" rel="noreferrer">{r.title}</a> : r.title} {r.isNew && NEW}{r.isMajorChange && <span className="chip">Major change</span>}</> },
              { key: "services", label: "Services", value: (r) => r.services.join(", ") },
              { key: "start", label: "Starts", value: (r) => r.start ?? "", render: (r) => day(r.start) },
              { key: "actBy", label: "Act by", value: (r) => r.actBy ?? "", render: (r) => { const x = due(r.actBy); return <span className={x.tone ? `chip ${x.tone}` : ""}>{x.text}</span>; } },
              { key: "id", label: "ID", mono: true, value: (r) => r.id, render: (r) => nowrap(r.id) }
            ]} />
        </Section>
        <Section title="Microsoft updates applied" sub="Microsoft's own solutions updated in each Dataverse environment, newest first: the latest update of each solution." flush>
          <DataTable viewOwner={me} label="Microsoft updates applied" rows={c.microsoft} rowKey={(r) => `${r.envId}|${r.solution}`} empty="No Microsoft solution updates in the solution history."
            columns={[
              { key: "at", label: "When", value: (r) => r.at, render: (r) => <>{day(r.at)} {r.isNew && NEW}</> },
              { key: "env", label: "Environment", value: (r) => r.env },
              { key: "solution", label: "Solution", head: true, value: (r) => r.solution },
              { key: "version", label: "Version", mono: true, value: (r) => r.version },
              { key: "kind", label: "Kind", value: (r) => r.kind ?? "" },
              { key: "result", label: "Result", value: (r) => (r.ok === false ? 0 : 1), render: result }
            ]} />
        </Section>
      </>}
    </State>
  </section>;
}
