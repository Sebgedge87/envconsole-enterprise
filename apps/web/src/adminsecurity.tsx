/** Tenant security: admins and the accounts that own flows against MFA and Conditional Access, and tenant isolation. Reads only. */
import { Button } from "@fluentui/react-components";
import { ArrowDownload20Regular } from "@fluentui/react-icons";
import { download } from "./api.js";
import { DataTable, Section } from "./kit.js";
import { Head, NeedClient, State, useAction, useData, type PageProps } from "./pages.js";

interface Account { id: string; name: string; upn: string; enabled: boolean; why: string[]; flows: number; mfaRegistered: boolean | null; methods: string[]; ca: string[]; caAllApps: boolean; looksLikeService: boolean; level: "good" | "amber" | "red"; advice: string }
interface Answer { accounts: Account[]; policiesRead: boolean; mfaRead: boolean; isolation: { on: boolean | null; allowed: number; detail: string }; notes: string[] }

function mfaText(a: Account): string {
  if (a.mfaRegistered === null) return "Unknown";
  return a.mfaRegistered ? "Registered" : "Not registered";
}
function isolationText(i: Answer["isolation"]): string {
  if (i.on === null) return `Tenant isolation couldn't be read${i.detail ? `: ${i.detail}` : "."}`;
  if (!i.on) return "Tenant isolation is off: makers can connect to other tenants' services through connectors. Turn it on, allowing only the tenants you work with.";
  return `Tenant isolation is on, with ${i.allowed} allowed ${i.allowed === 1 ? "tenant" : "tenants"}.`;
}

/** The Tenant security page. */
export function AdminSecurityPage({ me, client }: Readonly<PageProps>) {
  const data = useData<Answer>(client ? "/api/adminsecurity/report" : null);
  const save = useAction();
  if (!client) return <NeedClient me={me} />;
  const a = data.data;
  const red = a ? a.accounts.filter((x) => x.level === "red").length : 0;
  const amber = a ? a.accounts.filter((x) => x.level === "amber").length : 0;
  return (
    <section>
      <Head crumb="Tenant" title="Tenant security" lede="Admins and the accounts that own cloud flows and connections, checked for MFA registration and Conditional Access that requires MFA (what Cyber Essentials asks for), and Power Platform tenant isolation. Reads only." />
      <State loading={data.loading && !a} error={data.error}>
        {a && <>
          <Section title="Accounts" sub={`${a.accounts.length} accounts: ${red} need MFA set up, ${amber} partly covered.`} actions={<Button icon={<ArrowDownload20Regular />} disabled={save.busy} onClick={() => save.run(() => download("/api/adminsecurity/report?format=xlsx", "tenant-security.xlsx"))}>Download Excel</Button>}>
            {save.note}
            <DataTable label="Admins and flow owners" rows={a.accounts} rowKey={(x) => x.id} noExport columns={[
              { key: "name", label: "Account", head: true, value: (x) => x.name, render: (x) => <><span style={{ whiteSpace: "nowrap" }}><span className={`dot ${x.level}`} aria-hidden="true" /><strong>{x.name || x.upn}</strong></span><div className="tile-sub" style={{ overflowWrap: "anywhere" }}>{x.upn}{x.looksLikeService ? " · looks like a service account" : ""}{x.enabled ? "" : " · disabled"}</div>{x.advice ? <div style={{ marginTop: 4, fontWeight: 400 }}>{x.advice}</div> : null}</> },
              { key: "why", label: "Why it matters", value: (x) => x.why.join("; "), render: (x) => <>{x.why.join("; ")}{x.flows ? <div className="tile-sub">{x.flows} {x.flows === 1 ? "flow" : "flows"}</div> : null}</> },
              { key: "mfa", label: "MFA", value: mfaText, render: (x) => <>{mfaText(x)}{x.methods.length ? <div className="tile-sub">{x.methods.join(", ")}</div> : null}</> },
              { key: "ca", label: "Conditional Access", value: (x) => x.ca.join("; "), render: (x) => (x.ca.length ? <>{x.ca.join("; ")}{x.caAllApps ? null : <div className="tile-sub">Some apps only</div>}</> : <span className="tile-sub">None requires MFA</span>) },
            ]} />
          </Section>
          <Section title="Power Platform" sub={isolationText(a.isolation)}>
            {a.notes.length ? <ul>{a.notes.map((n) => <li key={n}>{n}</li>)}</ul> : null}
          </Section>
        </>}
      </State>
    </section>
  );
}
