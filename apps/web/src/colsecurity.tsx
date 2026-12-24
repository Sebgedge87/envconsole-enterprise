/** Column security & sharing: field security profiles, secured columns and direct sharing by table. Reads only. */
import { Button } from "@fluentui/react-components";
import { ArrowDownload20Regular } from "@fluentui/react-icons";
import { download } from "./api.js";
import { DataTable, Section, useEnvironment } from "./kit.js";
import { Head, NeedClient, State, useAction, useData, type PageProps } from "./pages.js";

interface Profile { id: string; name: string; description: string; system: boolean; people: string[]; disabledPeople: number; teams: string[]; columns: number }
interface Column { table: string; column: string; profiles: { name: string; read: boolean; create: boolean; update: boolean }[] }
interface Shares { table: string; people: number; teams: number; total: number; level: "good" | "amber" | "red" }
interface Answer { environment: { id: string; name: string }; shareWarn: number; shareBad: number; profiles: Profile[]; columns: Column[]; unopened: string[]; shares: Shares[]; sharesCounted: boolean; sharesTotal: number | null; columnShares: number | null }

const num = (n: number) => n.toLocaleString("en-GB");
const rights = (p: { read: boolean; create: boolean; update: boolean }) => [p.read && "read", p.create && "create", p.update && "update"].filter(Boolean).join(", ") || "none";
const names = (list: string[], more = 0) => {
  if (!list.length) return more ? `${more} disabled` : "None";
  const shown = list.slice(0, 6).join(", ");
  const extra = list.length > 6 ? ` and ${list.length - 6} more` : "";
  return `${shown}${extra}${more ? ` (+${more} disabled)` : ""}`;
};

function sharingSub(a: Answer): string {
  if (!a.sharesCounted) return `${a.sharesTotal === null ? "Sharing" : `${num(a.sharesTotal)} shares`} couldn't be counted by table (Dataverse counts up to 50,000 at a time). Large numbers of shares slow down access checks and use storage.`;
  const cols = a.columnShares ? ` ${num(a.columnShares)} individual column values are also shared.` : "";
  return `Records shared directly with people or teams. Over ${num(a.shareWarn)} on one table is amber; over ${num(a.shareBad)} red. Heavy sharing slows access checks and uses storage; teams or business units usually work better.${cols}`;
}

/** The Column security & sharing page. */
export function ColSecurityPage({ me, client }: Readonly<PageProps>) {
  const { env, picker, loading, error } = useEnvironment(client);
  const data = useData<Answer>(env ? `/api/colsecurity/report?environment=${env.id}` : null);
  const save = useAction();
  if (!client) return <NeedClient me={me} />;
  const a = data.data;
  return (
    <section>
      <Head crumb="Dataverse & Power Platform" title="Column security & sharing" lede="Field security profiles, who they cover and which secured columns they open, and how many records are shared directly with people or teams. Reads only." />
      <State loading={loading} error={error} empty={!env && "This client has no Dataverse environments yet."}>
        {picker}
        <State loading={data.loading && !a} error={data.error}>
          {a && <>
            <Section title="Field security profiles" sub="Each profile opens secured columns to the people and teams in it. System Administrator opens every secured column." actions={<Button icon={<ArrowDownload20Regular />} disabled={save.busy} onClick={() => save.run(() => download(`/api/colsecurity/report?environment=${a.environment.id}&format=xlsx`, `column-security-${a.environment.id}.xlsx`))}>Download Excel</Button>}>
              {save.note}
              <DataTable label="Field security profiles" rows={a.profiles} rowKey={(p) => p.id} noExport columns={[
                { key: "name", label: "Profile", head: true, value: (p) => p.name, render: (p) => <><strong>{p.name}</strong>{p.description ? <div className="tile-sub">{p.description}</div> : null}</> },
                { key: "people", label: "People", value: (p) => p.people.length, render: (p) => (p.system ? <span className="tile-sub">Everyone with the System Administrator role</span> : names(p.people, p.disabledPeople)) },
                { key: "teams", label: "Teams", value: (p) => p.teams.length, render: (p) => names(p.teams) },
                { key: "columns", label: "Columns opened", value: (p) => p.columns }
              ]} />
            </Section>
            <Section title="Secured columns" sub={a.unopened.length ? `${a.unopened.length} secured ${a.unopened.length === 1 ? "column isn't" : "columns aren't"} opened by any profile, so only system administrators can see ${a.unopened.length === 1 ? "it" : "them"}.` : "Columns with column security turned on, and what each profile allows."}>
              <DataTable label="Secured columns" rows={a.columns} rowKey={(c) => `${c.table}.${c.column}`} noExport columns={[
                { key: "col", label: "Column", head: true, value: (c) => `${c.table}.${c.column}`, render: (c) => <>{c.column}<div className="tile-sub">{c.table}</div></> },
                { key: "profiles", label: "Profiles", value: (c) => c.profiles.length, render: (c) => (c.profiles.some((p) => p.read || p.create || p.update)
                  ? c.profiles.filter((p) => p.read || p.create || p.update).map((p) => `${p.name}: ${rights(p)}`).join("; ")
                  : <span style={{ whiteSpace: "nowrap" }}><span className="dot amber" aria-hidden="true" />No profile opens it</span>) }
              ]} />
            </Section>
            <Section title="Sharing" sub={sharingSub(a)}>
              {a.shares.length ? <DataTable label="Records shared directly" rows={a.shares} rowKey={(s) => s.table} noExport columns={[
                { key: "table", label: "Table", head: true, value: (s) => s.table },
                { key: "people", label: "With people", value: (s) => s.people, render: (s) => num(s.people) },
                { key: "teams", label: "With teams", value: (s) => s.teams, render: (s) => num(s.teams) },
                { key: "total", label: "Total", value: (s) => s.total, render: (s) => <span style={{ whiteSpace: "nowrap" }}><span className={`dot ${s.level}`} aria-hidden="true" />{num(s.total)}</span> }
              ]} /> : null}
            </Section>
          </>}
        </State>
      </State>
    </section>
  );
}
