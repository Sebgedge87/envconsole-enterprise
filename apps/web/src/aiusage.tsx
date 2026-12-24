/** Copilot Studio & AI: agents with owners, sign-in and conversations; AI Builder models with credits used. Reads only. */
import { Button } from "@fluentui/react-components";
import { ArrowDownload20Regular } from "@fluentui/react-icons";
import { download } from "./api.js";
import { DataTable, Section, useEnvironment } from "./kit.js";
import { Head, NeedClient, State, useAction, useData, type PageProps } from "./pages.js";

interface Agent { id: string; name: string; owner: string; state: string; signIn: string; open: boolean; published?: string; conversations: number | null; lastConversation?: string; problems: string[] }
interface AiModel { id: string; name: string; type: string; state: string; owner: string; modified?: string; credits: number; runs: number }
interface Answer { environment: { id: string; name: string }; days: number; agents: Agent[]; models: AiModel[]; conversationsCounted: boolean; creditsCounted: boolean; totalCredits: number }

const day = (iso?: string) => (iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "");
const num = (n: number) => n.toLocaleString("en-GB");

/** The Copilot Studio & AI page. */
export function AiUsagePage({ me, client }: Readonly<PageProps>) {
  const { env, picker, loading, error } = useEnvironment(client);
  const data = useData<Answer>(env ? `/api/aiusage/report?environment=${env.id}` : null);
  const save = useAction();
  if (!client) return <NeedClient me={me} />;
  const a = data.data;
  const open = a ? a.agents.filter((x) => x.open).length : 0;
  return (
    <section>
      <Head crumb="Dataverse & Power Platform" title="Copilot Studio & AI" lede="Copilot Studio agents in one environment with their owners, how they sign people in and how much they're used, and AI Builder models with the credits they used. Reads only." />
      <State loading={loading} error={error} empty={!env && "This client has no Dataverse environments yet."}>
        {picker}
        <State loading={data.loading && !a} error={data.error} empty={a && !a.agents.length && !a.models.length && `No Copilot Studio agents or AI Builder models in ${a.environment.name}.`}>
          {a && <>
            <Section title="Agents" sub={`${a.agents.length} ${a.agents.length === 1 ? "agent" : "agents"}${open ? `, ${open} with no sign-in` : ""}. Conversations over the last ${a.days} days${a.conversationsCounted ? "" : " couldn't be counted"}.`} actions={<Button icon={<ArrowDownload20Regular />} disabled={save.busy} onClick={() => save.run(() => download(`/api/aiusage/report?environment=${a.environment.id}&format=xlsx`, `copilot-ai-${a.environment.id}.xlsx`))}>Download Excel</Button>}>
              {save.note}
              <DataTable label="Copilot Studio agents" rows={a.agents} rowKey={(x) => x.id} noExport columns={[
                { key: "name", label: "Agent", head: true, value: (x) => x.name, render: (x) => <><strong>{x.name}</strong><div className="tile-sub">{[x.owner, x.state].filter(Boolean).join(" · ")}</div></> },
                { key: "signin", label: "Sign-in", value: (x) => x.signIn, render: (x) => <><span className={`dot ${x.open ? "red" : "good"}`} aria-hidden="true" />{x.signIn || "Unknown"}</> },
                { key: "published", label: "Published", value: (x) => x.published ?? "", render: (x) => day(x.published) || <span className="tile-sub">Never</span> },
                { key: "talks", label: "Conversations", value: (x) => x.conversations ?? -1, render: (x) => (x.conversations === null ? "" : <>{num(x.conversations)}{x.lastConversation ? <div className="tile-sub">last {day(x.lastConversation)}</div> : null}</>) },
                { key: "attention", label: "Needs attention", value: (x) => x.problems.join("; "), render: (x) => (x.problems.length ? x.problems.join("; ") : <span className="tile-sub">Nothing</span>) }
              ]} />
            </Section>
            <Section title="AI Builder" sub={a.creditsCounted ? `${num(a.totalCredits)} credits used in the last ${a.days} days. The tenant's included credits are on the admin centre's licensing pages; the console can't read them.` : "Credit use couldn't be read in this environment."}>
              <DataTable label="AI Builder models" rows={a.models} rowKey={(m) => m.id} noExport columns={[
                { key: "name", label: "Model", head: true, value: (m) => m.name, render: (m) => <><strong>{m.name}</strong><div className="tile-sub">{[m.type, m.owner].filter(Boolean).join(" · ")}</div></> },
                { key: "state", label: "Status", value: (m) => m.state },
                { key: "credits", label: "Credits", value: (m) => m.credits, render: (m) => num(m.credits) },
                { key: "runs", label: "Runs", value: (m) => m.runs, render: (m) => num(m.runs) }
              ]} />
            </Section>
          </>}
        </State>
      </State>
    </section>
  );
}
