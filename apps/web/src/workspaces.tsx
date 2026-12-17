import { AssistantChat } from "./assistantChat.js";
import { AssistantTools } from "./assistantTools.js";
import { SiteReview } from "./sitereview.js";
import { Button, Input } from "@fluentui/react-components";
import { useState } from "react";
import { api } from "./api.js";
import { Head, State, useAction, useData, type PageProps } from "./pages.js";
import { BcReview } from "./bcreview.js";
import { DataTable, Section } from "./kit.js";

interface Environment { name: string; type: string; country: string; status: string; version: string }
interface Site { owner?:string;used?:string;lastActivity?:string;inactive?:boolean; id: string; name: string; url: string; modified?: string; created?: string }

/** Business Central workspace, using the client's admin centre connection. */
export function BusinessCentral() {
  const { data, loading, error, again } = useData<Environment[]>("/api/business-central/environments");
  return <>
    <Head crumb="Business Central" title="Environments" lede="Check which environments are online and compare their application versions." />
    <Section title="Business Central environments" actions={<Button onClick={again} disabled={loading}>Refresh</Button>}>
      <State loading={loading} error={error}>
        <DataTable rows={data ?? []} rowKey={r => r.name} label="Business Central environments" columns={[
          { key: "name", label: "Environment", head: true, value: r => r.name },
          { key: "type", label: "Type", value: r => r.type },
          { key: "status", label: "Status", value: r => r.status },
          { key: "country", label: "Country", value: r => r.country },
          { key: "version", label: "Version", value: r => r.version }
        ]} />
      </State>
    </Section>
    {!!data?.length && <BcReview names={data.map(r=>r.name)}/>}
  </>;
}

/** SharePoint workspace, limited to sites the client connection can see. */
export function SharePoint() {
  const [selected,pick] = useState("");
  const { data, loading, error, again } = useData<Site[]>("/api/sharepoint/sites");
  return <>
    <Head crumb="SharePoint" title="Sites" lede="Find sites visible to the client connection and review when they last changed." />
    <Section title="SharePoint sites" actions={<Button onClick={again} disabled={loading}>Refresh</Button>}>
      <State loading={loading} error={error}>
        <DataTable rows={data ?? []} rowKey={r => r.url} label="SharePoint sites" columns={[
          { key: "name", label: "Site", head: true, value: r => r.name },
          { key:"inspect",label:"Details",value:r=>r.id,render:r=><Button disabled={!r.id} onClick={()=>pick(r.id)}>Review site</Button> },
          { key:"owner",label:"Owner",value:r=>r.owner || "Unknown" },
          { key:"storage",label:"Storage",value:r=>r.used ?? "Unknown" },
          { key:"activity",label:"Last activity",value:r=>r.lastActivity ?? "Unknown",render:r=>r.inactive?r.lastActivity+" · Over six months":r.lastActivity ?? "Unknown" },
          { key: "url", label: "Address", value: r => r.url, render: r => /^https:\/\//i.test(r.url) ? <a target="_blank" rel="noreferrer" href={r.url}>{r.url}</a> : r.url },
          { key: "created", label: "Created", value: r => r.created?.slice(0, 10) ?? "—" },
          { key: "modified", label: "Last changed", value: r => r.modified?.slice(0, 10) ?? "—" }
        ]} />
      </State>
    </Section>
    {selected && data?.some(r=>r.id===selected) && <SiteReview key={selected} id={selected}/>}
  </>;
}

interface Reading { name: string; route: string; value?: string | number; sub?: string; tone?: string }

/** Answer common questions locally from the same readings as Overview. */
export function Assistant({me}: Readonly<PageProps>) {
  const { data, loading, error, again } = useData<Reading[]>("/api/assistant/readings");
  const [question, ask] = useState("");
  const words = question.toLowerCase().match(/[a-z]{3,}/g)?.filter(w => !["how","many","what","the","are","our","show","does","have","any","which"].includes(w)) ?? [];
  const matches = (data ?? []).filter(r => {
    if (/attention|urgent|priorit/i.test(question)) return r.tone === "bad" || r.tone === "warn";
    if (/fail|error/i.test(question)) return /fail|error/i.test(r.name);
    return !words.length || words.some(w => (r.name + " " + (r.sub ?? "")).toLowerCase().includes(w.replace(/s$/, "")));
  });
  return <>
    <Head crumb="Assistant & MCP" title="Assistant" lede="Ask about saved readings for this client. This local assistant matches topics and flags warnings without sending data to an AI provider." />
    <Section title="Ask about this client" actions={<Button onClick={again}>Refresh</Button>}>
      <Input className="ask-input" type="search" aria-label="Question" placeholder="Ask about health, failures or storage" value={question} onChange={(_, d) => ask(d.value)} />
      <div className="pills">{["What needs attention?", "Failures", "Health", "Storage"].map(q =>
        <Button key={q} aria-pressed={q === question} onClick={() => ask(q)}>{q}</Button>)}</div>
      <State loading={loading} error={error}>
        {!matches.length && <p>No matching readings. Try another topic or open Overview to check coverage.</p>}
        {matches.map(r => <p key={r.route + r.name}><a href={r.route}>{r.name}</a> · <strong>{r.value ?? "No reading"}</strong><br />{r.sub}</p>)}
      </State>
    <AssistantChat/>
    <AssistantTools/>
    {me.menu.some(p=>p.route==="#/investigate") && <Section title="Live record investigation"><a href="#/investigate">Find flow runs, failed steps and plug-in logs for a record</a></Section>}
    </Section>
  </>;
}

/** Connection details and an authenticated, read-only MCP discovery test. */
export function Mcp({ client }: Readonly<PageProps>) {
  const test = useAction();
  const [tools,list]=useState<string[]>([]);
  const path = "/api/assistant/mcp";
  const check = async () => {
    list([]);
    const response = await api<{ result?: { tools: { name: string }[] } }>(path, { method: "POST", body: { jsonrpc: "2.0", id: 1, method: "tools/list" } });
    if (!response.result?.tools.some(t => t.name === "client_overview")) throw new Error("The overview tool isn't available.");
    list(response.result.tools.map(t=>t.name));
  };
  return <>
    <Head crumb="Assistant & MCP" title="MCP connector" lede="Connect a trusted MCP client to client tools using the same permissions as the console." />
    <Section title="Read-only connection" sub="Use Streamable HTTP with the console’s authentication and the client header below.">
      <p>Endpoint</p><code>{location.origin + path}</code>
      <p>Client header</p><code>x-client: {client}</code>
      <p>The client_overview tool takes no arguments. It reads saved figures and cannot make changes.</p>
      <Button appearance="primary" disabled={test.busy} onClick={() => test.run(check, "Connected. Available tools are listed below.")}>Test connection</Button>
      {test.note}
      {!!tools.length && <ul>{tools.map(t=><li key={t}><code>{t}</code>{t==="compare_environments"?" · Live Dataverse reads":" · Saved data"}</li>)}</ul>}
    </Section>
  </>;
}
