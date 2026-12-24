/** Deprecated client script: deprecated client API in custom scripts, by file and line, with the replacement. Reads only. */
import { Button } from "@fluentui/react-components";
import { ArrowDownload20Regular } from "@fluentui/react-icons";
import { download } from "./api.js";
import { DataTable, Section, useEnvironment } from "./kit.js";
import { Head, NeedClient, State, useAction, useData, type PageProps } from "./pages.js";

interface FileRow { name: string; hits: number; removed: number; forms: string[] }
interface Hit { file: string; line: number; api: string; replacement: string; removed: boolean; code: string }
/** A path that may wrap after "/" and "." rather than mid-word. */
const path = (p: string) => p.split(/(?<=[/.])/).flatMap((part, i) => (i ? [<wbr key={i} />, part] : [part]));

interface Answer { environment: { id: string; name: string }; maxScripts: number; scripts: number; scanned: number; files: FileRow[]; hits: Hit[] }

/** The Deprecated client script page. */
export function ClientScriptPage({ me, client }: Readonly<PageProps>) {
  const { env, picker, loading, error } = useEnvironment(client);
  const data = useData<Answer>(env ? `/api/clientscript/scan?environment=${env.id}` : null);
  const save = useAction();
  if (!client) return <NeedClient me={me} />;
  const a = data.data;
  const removed = a ? a.hits.filter((h) => h.removed).length : 0;
  const summary = a && `${a.files.length} of ${a.scripts} custom scripts use deprecated client API (${a.hits.length} calls${removed ? `, ${removed} already removed by Microsoft` : ""}).${a.scripts > a.scanned ? ` The first ${a.scanned} were read.` : ""}`;
  return (
    <section>
      <Head crumb="Dataverse & Power Platform" title="Deprecated client script" lede="Custom JavaScript web resources scanned for client API that Microsoft has deprecated or removed, by file and line, with what to use instead and the forms that load each file. Reads only." />
      <State loading={loading} error={error} empty={!env && "This client has no Dataverse environments yet."}>
        {picker}
        <State loading={data.loading && !a} error={data.error} empty={a && !a.files.length && `No deprecated client API found in ${a.scripts} custom scripts in ${a.environment.name}.`}>
          {a && <>
            <Section title="Scripts" sub={summary || ""} actions={<Button icon={<ArrowDownload20Regular />} disabled={save.busy} onClick={() => save.run(() => download(`/api/clientscript/scan?environment=${a.environment.id}&format=xlsx`, `deprecated-client-script-${a.environment.id}.xlsx`))}>Download Excel</Button>}>
              {save.note}
              <DataTable label="Scripts with deprecated calls" rows={a.files} rowKey={(f) => f.name} noExport columns={[
                { key: "name", label: "Script", head: true, value: (f) => f.name, render: (f) => path(f.name) },
                { key: "hits", label: "Calls", value: (f) => f.hits },
                { key: "removed", label: "Removed", value: (f) => f.removed, render: (f) => (f.removed ? <span style={{ whiteSpace: "nowrap" }}><span className="dot red" aria-hidden="true" />{f.removed}</span> : "0") },
                { key: "forms", label: "Forms that load it", value: (f) => f.forms.join("; "), render: (f) => f.forms.join("; ") || <span className="tile-sub">No form (ribbon, web resource page or unused)</span> }
              ]} />
            </Section>
            <Section title="Calls" sub="Each deprecated call, with the line it's on and what replaces it. Removed calls already fail.">
              <DataTable label="Deprecated calls" rows={a.hits} rowKey={(h) => `${h.file}:${h.line}:${h.api}`} noExport columns={[
                { key: "file", label: "Script and line", head: true, value: (h) => `${h.file}:${h.line}`, render: (h) => <>{path(h.file)}<div className="tile-sub">line {h.line}</div></> },
                { key: "api", label: "Call", value: (h) => h.api, render: (h) => <><span className={`dot ${h.removed ? "red" : "amber"}`} aria-hidden="true" />{h.api}{h.removed ? <div className="tile-sub">Removed</div> : null}</> },
                { key: "use", label: "Use instead", value: (h) => h.replacement },
                { key: "code", label: "Code", value: (h) => h.code, render: (h) => <code style={{ overflowWrap: "anywhere", fontSize: 12 }}>{h.code}</code> }
              ]} />
            </Section>
          </>}
        </State>
      </State>
    </section>
  );
}
