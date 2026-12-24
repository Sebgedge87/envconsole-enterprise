/** Document locations: the SharePoint folders Dataverse records point at, checked for folders that are gone. Reads only. */
import { Button } from "@fluentui/react-components";
import { ArrowDownload20Regular } from "@fluentui/react-icons";
import { download } from "./api.js";
import { DataTable, Section, useEnvironment } from "./kit.js";
import { Head, NeedClient, State, useAction, useData, type PageProps } from "./pages.js";

type StateId = "ok" | "missing" | "no-access" | "unknown" | "no-address";
interface Problem { id: string; name: string; table: string; record: string; recordId: string; url: string | null; state: StateId; detail: string }
interface Answer {
  totals: { locations: number; withRecord: number; checked: number; ok: number; missing: number; noAccess: number; unknown: number; noAddress: number };
  problems: Problem[]; duplicates: { table: string; record: string; recordId: string; locations: string[] }[];
  sites: { name: string; url: string; active: boolean }[]; capped: boolean;
}
const LABEL: Record<StateId, string> = { ok: "Found", missing: "Missing", "no-access": "No access", unknown: "Couldn't check", "no-address": "No address" };
const DOT: Record<StateId, string> = { ok: "good", missing: "red", "no-access": "grey", unknown: "grey", "no-address": "amber" };
/** An address that may wrap after "/" rather than mid-word. */
const path = (p: string) => p.split(/(?<=\/)/).flatMap((part, i) => (i ? [<wbr key={i} />, part] : [part]));

/** The Document locations page. */
export function DocLocationsPage({ me, client }: Readonly<PageProps>) {
  const { env, picker, loading, error } = useEnvironment(client);
  const data = useData<Answer>(env ? `/api/doclocations/check?environment=${env.id}` : null);
  const save = useAction();
  if (!client) return <NeedClient me={me} />;
  const a = data.data;
  const t = a?.totals;
  const summary = t && `${t.checked} of ${t.withRecord} record folders checked: ${t.ok} found, ${t.missing} missing${t.noAddress ? `, ${t.noAddress} with no address` : ""}${t.noAccess + t.unknown ? `, ${t.noAccess + t.unknown} couldn't be checked` : ""}.${a.capped ? " Only the first 300 are checked in one run." : ""}`;
  return (
    <section>
      <Head crumb="Dataverse & Power Platform" title="Document locations" lede="The SharePoint folders Dataverse records point at, checked to see whether each is still there, plus records with more than one active location. A missing folder means the Documents tab on that record shows an error. Reads only." />
      <State loading={loading} error={error} empty={!env && "This client has no Dataverse environments yet."}>
        {picker}
        <State loading={data.loading && !a} error={data.error} empty={a && !a.totals.locations && "This environment has no document locations: SharePoint document management isn't set up."}>
          {a && env && <>
            <Section title="Folders" sub={summary} actions={<Button icon={<ArrowDownload20Regular />} disabled={save.busy} onClick={() => save.run(() => download(`/api/doclocations/check?environment=${env.id}&format=xlsx`, `document-locations-${env.name}.xlsx`))}>Download Excel</Button>}>
              {save.note}
              {a.problems.length ? <DataTable label="Document locations with a problem" rows={a.problems} rowKey={(p) => p.id} noExport columns={[
                { key: "record", label: "Record and folder", head: true, value: (p) => `${p.record} ${p.url ?? p.name}`, render: (p) => <><span className={`dot ${DOT[p.state]}`} aria-hidden="true" /><strong>{p.record || p.recordId}</strong> <span className="tile-sub">{p.table}</span><div className="tile-sub" style={{ overflowWrap: "anywhere", fontWeight: 400 }}>{p.url ? path(p.url) : p.name}</div></> },
                { key: "state", label: "State", value: (p) => LABEL[p.state], render: (p) => <>{LABEL[p.state]}<div className="tile-sub">{p.detail}</div></> }
              ]} /> : <p>Every folder checked is there.</p>}
            </Section>
            <Section title="Records with more than one location" sub={a.duplicates.length ? "The Documents tab shows one folder at a time, so files saved in the others are easy to miss. Move the files into one folder and deactivate the other locations." : "No record has more than one active location."}>
              {a.duplicates.length ? <DataTable label="Records with more than one location" rows={a.duplicates} rowKey={(d) => d.recordId} noExport columns={[
                { key: "record", label: "Record", head: true, value: (d) => d.record, render: (d) => <><strong>{d.record}</strong><div className="tile-sub">{d.table}</div></> },
                { key: "locations", label: "Folders", value: (d) => d.locations.join(" "), render: (d) => <>{d.locations.map((l) => <div key={l} style={{ overflowWrap: "anywhere" }}>{path(l)}</div>)}</> }
              ]} /> : null}
            </Section>
            <Section title="Sites" sub={`${a.sites.length} SharePoint ${a.sites.length === 1 ? "site" : "sites"} set up for document management.`}>
              <DataTable label="SharePoint sites" rows={a.sites} rowKey={(s) => s.url + s.name} noExport columns={[
                { key: "name", label: "Site", head: true, value: (s) => s.name, render: (s) => <><span className={`dot ${s.active ? "good" : "grey"}`} aria-hidden="true" /><strong>{s.name}</strong>{s.active ? null : <div className="tile-sub">Inactive</div>}</> },
                { key: "url", label: "Address", value: (s) => s.url, render: (s) => <span style={{ overflowWrap: "anywhere" }}>{path(s.url)}</span> }
              ]} />
            </Section>
          </>}
        </State>
      </State>
    </section>
  );
}
