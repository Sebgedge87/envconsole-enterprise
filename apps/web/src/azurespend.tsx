/** Azure cost and secure score: monthly cost by resource group, integration resources separately, and the Defender for Cloud secure score. Reads only. */
import { Button } from "@fluentui/react-components";
import { ArrowDownload20Regular } from "@fluentui/react-icons";
import { download } from "./api.js";
import { StackedColumns } from "./charts.js";
import { DataTable, Section } from "./kit.js";
import { Head, NeedClient, State, useAction, useData, type PageProps } from "./pages.js";

interface Group { resourceGroup: string; last: number; before: number; change: number | null; integration: number; top: { type: string; cost: number }[] }
interface Sub {
  name: string; subscription: string;
  cost: { byMonth: { month: string; total: number; integration: number }[]; resourceGroups: Group[]; lastMonth: string; currency: string } | null; costError?: string;
  secureScore: { percentage: number; current: number; max: number } | null; scoreError?: string;
  controls: { control: string; percentage: number; gain: number; unhealthy: number }[];
}
interface Answer { months: number; subscriptions: Sub[] }

const monthName = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "short", year: "2-digit", timeZone: "UTC" });
const short = (type: string) => type.split("/").slice(1).join("/") || type;

function changeText(g: Group): string {
  if (g.change === null) return g.before ? "" : "New";
  const pct = Math.round(g.change * 100);
  return `${pct > 0 ? "+" : ""}${pct}%`;
}
function scoreDot(p: number): string {
  if (p >= 70) return "good";
  return p >= 50 ? "amber" : "red";
}

function Subscription({ s, money }: Readonly<{ s: Sub; money: (v: number) => string }>) {
  const c = s.cost;
  const thisMonth = c?.byMonth[c.byMonth.length - 1];
  return <>
    <Section title={`Cost · ${s.name}`} sub={c ? `${money(c.byMonth[c.byMonth.length - 2]?.total ?? 0)} in ${monthName(c.lastMonth)}, of which ${money(c.byMonth[c.byMonth.length - 2]?.integration ?? 0)} on integration. ${money(thisMonth?.total ?? 0)} so far this month.` : s.costError}>
      {c && <>
        <StackedColumns label={`Monthly cost for ${s.name}`} format={money} categories={c.byMonth.map((m) => monthName(m.month))} series={[
          { name: "Integration", tone: "accent", values: c.byMonth.map((m) => Math.round(m.integration)) },
          { name: "Everything else", tone: "muted", values: c.byMonth.map((m) => Math.round(m.total - m.integration)) }
        ]} />
        <DataTable label={`Cost by resource group for ${s.name}`} rows={c.resourceGroups} rowKey={(g) => g.resourceGroup} noExport columns={[
          { key: "rg", label: "Resource group", head: true, value: (g) => g.resourceGroup, render: (g) => <><strong>{g.resourceGroup}</strong><div className="tile-sub">{g.top.map((t) => short(t.type)).join(", ")}</div></> },
          { key: "last", label: monthName(c.lastMonth), numeric: true, value: (g) => g.last, render: (g) => <span style={{ whiteSpace: "nowrap" }}>{money(g.last)}</span> },
          { key: "change", label: "Change", numeric: true, value: (g) => g.change ?? 0, render: (g) => <span style={{ whiteSpace: "nowrap" }}>{changeText(g)}</span> },
          { key: "integration", label: "Integration", numeric: true, value: (g) => g.integration, render: (g) => (g.integration ? <span style={{ whiteSpace: "nowrap" }}>{money(g.integration)}</span> : <span className="tile-sub">None</span>) }
        ]} />
      </>}
    </Section>
    <Section title={`Secure score · ${s.name}`} sub={s.secureScore ? undefined : s.scoreError}>
      {s.secureScore && <>
        <p><span className={`dot ${scoreDot(s.secureScore.percentage)}`} aria-hidden="true" /><strong>{s.secureScore.percentage}%</strong> ({s.secureScore.current} of {s.secureScore.max} points). The controls below gain the most points when fixed.</p>
        {s.controls.length ? <DataTable label={`Weakest controls for ${s.name}`} rows={s.controls} rowKey={(k) => k.control} noExport columns={[
          { key: "control", label: "Control", head: true, value: (k) => k.control, render: (k) => <><strong>{k.control}</strong><div className="tile-sub">{k.unhealthy} unhealthy {k.unhealthy === 1 ? "resource" : "resources"}</div></> },
          { key: "score", label: "Score", numeric: true, value: (k) => k.percentage, render: (k) => `${k.percentage}%` },
          { key: "gain", label: "Points to gain", numeric: true, value: (k) => k.gain }
        ]} /> : <p>Every control is healthy.</p>}
      </>}
    </Section>
  </>;
}

/** The Cost and secure score page. */
export function AzureSpendPage({ me, client }: Readonly<PageProps>) {
  const data = useData<Answer>(client ? "/api/azurespend/report" : null);
  const save = useAction();
  if (!client) return <NeedClient me={me} />;
  const a = data.data;
  return (
    <section>
      <Head crumb="Azure" title="Cost and secure score" lede="Monthly actual cost for each of the client's subscriptions by resource group, with integration resources (Functions, Logic Apps, Service Bus, API Management, Data Factory, Event Grid) shown separately, and the Defender for Cloud secure score with the controls that would gain most. Reads only." />
      <State loading={data.loading && !a} error={data.error}>
        {a && <>
          <div style={{ marginBottom: 12 }}>
            <Button icon={<ArrowDownload20Regular />} disabled={save.busy} onClick={() => save.run(() => download("/api/azurespend/report?format=xlsx", "azure-cost-and-secure-score.xlsx"))}>Download Excel</Button>
            {save.note}
          </div>
          {a.subscriptions.map((s) => {
            const currency = s.cost?.currency || "GBP";
            const money = (v: number) => v.toLocaleString("en-GB", { style: "currency", currency, maximumFractionDigits: 0 });
            return <Subscription key={s.subscription} s={s} money={money} />;
          })}
        </>}
      </State>
    </section>
  );
}
