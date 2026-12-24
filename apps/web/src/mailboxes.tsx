/** Mailbox health: mailboxes with their approval, test and synchronisation status, recent errors, and email server profiles. Reads only. */
import { Button } from "@fluentui/react-components";
import { ArrowDownload20Regular } from "@fluentui/react-icons";
import { download } from "./api.js";
import { DataTable, Section, useEnvironment } from "./kit.js";
import { Head, NeedClient, State, useAction, useData, type PageProps } from "./pages.js";

interface Mailbox { id: string; name: string; email: string; active: boolean; forQueue: boolean; approval: string; incoming: string; outgoing: string; appointments: string; incomingVia: string; outgoingVia: string; profile: string; lastSync?: string; problem: "none" | "warning" | "error"; why: string[] }
interface SyncError { at: string; mailbox: string; level: string; text: string }
interface Profile { id: string; name: string; type: string; active: boolean; incoming: string; outgoing: string }
interface Answer { environment: { id: string; name: string }; errorDays: number; mailboxes: Mailbox[]; errors: SyncError[]; profiles: Profile[] }

const when = (iso?: string) => (iso ? new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "");
const DOT: Record<string, string> = { error: "red", warning: "amber", none: "good" };
const statusDot = (s: string) => {
  if (s === "Failure") return "red";
  return s === "Success" ? "good" : "grey";
};

/** The Mailbox health page. */
export function MailboxesPage({ me, client }: Readonly<PageProps>) {
  const { env, picker, loading, error } = useEnvironment(client);
  const path = env ? `/api/mailboxes/health?environment=${env.id}` : null;
  const data = useData<Answer>(path);
  const dl = useAction();
  if (!client) return <NeedClient me={me} />;
  const a = data.data;
  const bad = a?.mailboxes.filter((m) => m.problem !== "none").length ?? 0;
  return (
    <section>
      <Head crumb="Dataverse & Power Platform" title="Mailbox health" lede="Every mailbox in the environment with its approval and test status, server-side synchronisation errors from the last week, and the email server profiles. Reads only." />
      <State loading={loading} error={error} empty={!env && "This client has no Dataverse environments yet."}>
        {picker}
        <State loading={data.loading && !a} error={data.error}>
          {a && <>
            <Section title={`Mailboxes in ${a.environment.name}`} sub={bad ? `${bad} of ${a.mailboxes.length} need attention; they're listed first.` : `All ${a.mailboxes.length} mailboxes look fine.`}
              actions={<Button icon={<ArrowDownload20Regular />} disabled={dl.busy} onClick={() => dl.run(() => download(path! + "&format=xlsx", `mailbox-health-${a.environment.id}.xlsx`), "Downloaded.")}>Download Excel</Button>}>
              {dl.note}
              <DataTable label="Mailboxes" rows={a.mailboxes} rowKey={(m) => m.id} noExport columns={[
                { key: "name", label: "Mailbox", head: true, value: (m) => m.name, render: (m) => <><span className={`dot ${DOT[m.problem]}`} aria-hidden="true" /><strong>{m.name}</strong>{m.forQueue ? " (queue)" : ""}<div className="tile-sub">{m.email}</div>{m.why.length ? <div className="tile-sub">{m.why.join(" · ")}</div> : null}</> },
                { key: "approval", label: "Approval", value: (m) => m.approval },
                { key: "incoming", label: "Incoming", value: (m) => m.incoming, render: (m) => <span style={{ whiteSpace: "nowrap" }}><span className={`dot ${statusDot(m.incoming)}`} aria-hidden="true" />{m.incoming}</span> },
                { key: "outgoing", label: "Outgoing", value: (m) => m.outgoing, render: (m) => <span style={{ whiteSpace: "nowrap" }}><span className={`dot ${statusDot(m.outgoing)}`} aria-hidden="true" />{m.outgoing}</span> },
                { key: "act", label: "Appointments", value: (m) => m.appointments },
                { key: "sync", label: "Last synchronised", value: (m) => m.lastSync ?? "", render: (m) => when(m.lastSync) },
                { key: "profile", label: "Server profile", value: (m) => m.profile }
              ]} />
            </Section>
            <Section title="Synchronisation errors" sub={`Warnings and errors for mailboxes in the last ${a.errorDays} days, newest first.`}>
              {a.errors.length ? <DataTable label="Synchronisation errors" rows={a.errors} rowKey={(e) => e.at + e.mailbox + e.text.slice(0, 20)} columns={[
                { key: "at", label: "When", value: (e) => e.at, render: (e) => when(e.at) },
                { key: "mailbox", label: "Mailbox", head: true, value: (e) => e.mailbox },
                { key: "level", label: "Level", value: (e) => e.level },
                { key: "text", label: "Detail", value: (e) => e.text }
              ]} /> : <p className="tile-sub">No synchronisation errors in the last {a.errorDays} days.</p>}
            </Section>
            <Section title="Email server profiles">
              <DataTable label="Email server profiles" rows={a.profiles} rowKey={(p) => p.id} columns={[
                { key: "name", label: "Profile", head: true, value: (p) => p.name },
                { key: "type", label: "Type", value: (p) => p.type },
                { key: "active", label: "Active", value: (p) => (p.active ? "Yes" : "No") },
                { key: "in", label: "Incoming server", value: (p) => p.incoming },
                { key: "out", label: "Outgoing server", value: (p) => p.outgoing }
              ]} />
            </Section>
          </>}
        </State>
      </State>
    </section>
  );
}
