/** Managed Environments: governance settings of each environment against good practice. Reads only. */
import { Button } from "@fluentui/react-components";
import { ArrowDownload20Regular } from "@fluentui/react-icons";
import { download } from "./api.js";
import { DataTable, EnvBadge, Section } from "./kit.js";
import { Head, NeedClient, State, useAction, useData, type PageProps } from "./pages.js";

interface Check { setting: string; value: string; level: "good" | "amber" | "grey"; advice: string }
interface Row { id: string; name: string; type: string; production: boolean; managed: boolean; found: boolean; checks: Check[] }
interface Answer { environments: Row[] }

const SETTINGS = ["Managed Environment", "Sharing limits", "Solution checker", "Usage insights", "IP firewall"];

function cell(r: Row, setting: string) {
  const c = r.checks.find((k) => k.setting === setting);
  if (!c) return <span className="tile-sub">{r.found ? "" : "Not in the admin list"}</span>;
  return <><span className={`dot ${c.level}`} aria-hidden="true" />{c.value}</>;
}

/** The Managed Environments page. */
export function ManagedEnvPage({ me, client }: Readonly<PageProps>) {
  const data = useData<Answer>(client ? "/api/managedenv/settings" : null);
  const save = useAction();
  if (!client) return <NeedClient me={me} />;
  const rows = data.data?.environments ?? [];
  const advice = rows.flatMap((r) => r.checks.filter((c) => c.level === "amber").map((c) => ({ key: `${r.id}:${c.setting}`, env: r, ...c })));
  const managed = rows.filter((r) => r.managed).length;
  return (
    <section>
      <Head crumb="Tenant" title="Managed Environments" lede="Which environments are Managed Environments, and their sharing limits, solution checker enforcement, usage insights and IP firewall, compared with good practice. Production is held to the full standard. Reads only." />
      <State loading={data.loading && !data.data} error={data.error} empty={data.data && !rows.length && "This client has no Dataverse environments yet."}>
        <Section title="Settings" sub={`${managed} of ${rows.length} environments are Managed Environments.`} actions={<Button icon={<ArrowDownload20Regular />} disabled={save.busy} onClick={() => save.run(() => download("/api/managedenv/settings?format=xlsx", "managed-environments.xlsx"))}>Download Excel</Button>}>
          {save.note}
          <DataTable label="Managed Environments settings" rows={rows} rowKey={(r) => r.id} noExport columns={[
            { key: "env", label: "Environment", head: true, value: (r) => r.name, render: (r) => <><EnvBadge env={r} />{r.type ? <div className="tile-sub">{r.type}</div> : null}</> },
            ...SETTINGS.map((s) => ({ key: s, label: s === "Managed Environment" ? "Managed" : s, value: (r: Row) => r.checks.find((k) => k.setting === s)?.value ?? "", render: (r: Row) => cell(r, s) }))
          ]} />
        </Section>
        <Section title="Advice" sub={advice.length ? "What to change, environment by environment. Change these in the Power Platform admin centre." : "Nothing to change against good practice."}>
          {advice.length ? <DataTable label="Advice" rows={advice} rowKey={(a) => a.key} noExport columns={[
            { key: "env", label: "Environment", head: true, value: (a) => a.env.name, render: (a) => <EnvBadge env={a.env} /> },
            { key: "setting", label: "Setting", value: (a) => a.setting },
            { key: "advice", label: "Advice", value: (a) => a.advice }
          ]} /> : null}
        </Section>
      </State>
    </section>
  );
}
