/**
 * Code review: findings in the client's own code (plug-ins, scripts, flows, workflows, custom APIs
 * and connectors, Solution Checker, Azure Functions) by component, with severity and the fix.
 * Optionally limited to one solution. Reads only.
 */
import { Button, Field } from "@fluentui/react-components";
import { ArrowDownload20Regular, DocumentArrowDown20Regular } from "@fluentui/react-icons";
import { useState } from "react";
import { download } from "./api.js";
import { Choice } from "./choice.js";
import { DataTable, Section, useEnvironment } from "./kit.js";
import { Head, NeedClient, State, useAction, useData, type PageProps } from "./pages.js";

type Severity = "high" | "medium" | "low" | "info";
interface Finding { area: string; component: string; where?: string; rule: string; severity: Severity; detail: string; fix: string }
interface Answer {
  environment: { id: string; name: string }; solution: { id: string; name: string } | null; solutions: { id: string; name: string; managed: boolean }[];
  findings: Finding[]; counts: Record<string, Record<Severity, number>>; notes: string[]; notCovered: string[];
  inventory: { flows: number; classicWorkflows: number; businessRules: number; customApis: number; connectors: number; scripts: number | null; functionApps: number | null };
}

const DOT: Record<Severity, string> = { high: "red", medium: "amber", low: "grey", info: "grey" };
const LABEL: Record<Severity, string> = { high: "High", medium: "Medium", low: "Low", info: "Information" };

/** The Code review page. */
export function CodeReviewPage({ me, client }: Readonly<PageProps>) {
  const { env, picker, loading, error } = useEnvironment(client);
  const [solution, setSolution] = useState("");
  const [area, setArea] = useState("all");
  const [showInfo, setShowInfo] = useState("no");
  const query = env ? `/api/codereview/report?environment=${env.id}${solution ? `&solution=${solution}` : ""}` : null;
  const data = useData<Answer>(query);
  const save = useAction();
  if (!client) return <NeedClient me={me} />;
  const a = data.data;
  const areas = a ? Object.keys(a.counts) : [];
  const rows = (a?.findings ?? []).filter((f) => (area === "all" || f.area === area) && (showInfo === "yes" || f.severity !== "info"));
  const sum = (s: Severity) => (a ? a.findings.filter((f) => f.severity === s).length : 0);
  const file = a ? `code-review-${a.environment.id}` : "";
  return (
    <section>
      <Head crumb="Dataverse & Power Platform" title="Code review" lede="A review of the client's own code in one environment: plug-ins, JavaScript, cloud flows, classic workflows, custom APIs and connectors, Solution Checker results and the Azure Functions in their subscriptions. Each finding has its severity and the fix. Reads only; nothing is changed." />
      <State loading={loading} error={error} empty={!env && "This client has no Dataverse environments yet."}>
        {picker}
        {a && a.solutions.length ? <Field label="Solution" style={{ maxWidth: 420, marginBlock: 8 }}>
          <Choice list value={solution} onChange={(v) => { setSolution(v); setArea("all"); }} options={[{ value: "", label: "Whole environment" }, ...a.solutions.map((s) => ({ value: s.id, label: `${s.name}${s.managed ? " (managed)" : ""}` }))]} />
        </Field> : null}
        <State loading={data.loading && !a} error={data.error}>
          {a && <>
            <Section title="Summary" sub={`${sum("high")} high, ${sum("medium")} medium and ${sum("low")} low findings in ${a.solution ? a.solution.name : a.environment.name}.`} actions={<>
              <Button icon={<ArrowDownload20Regular />} disabled={save.busy} onClick={() => save.run(() => download(`${query}&format=xlsx`, `${file}.xlsx`))}>Excel</Button>
              <Button icon={<DocumentArrowDown20Regular />} disabled={save.busy} onClick={() => save.run(() => download(`${query}&format=docx`, `${file}.docx`))}>Word</Button>
            </>}>
              {save.note}
              <DataTable label="Findings by area" rows={areas} rowKey={(x) => x} noExport columns={[
                { key: "area", label: "Area", head: true, value: (x) => x },
                ...(["high", "medium", "low"] as Severity[]).map((s) => ({ key: s, label: LABEL[s], value: (x: string) => a.counts[x]?.[s] ?? 0, render: (x: string) => { const n = a.counts[x]?.[s] ?? 0; return n ? <span style={{ whiteSpace: "nowrap" }}><span className={`dot ${DOT[s]}`} aria-hidden="true" />{n}</span> : "0"; } }))
              ]} />
              <p className="tile-sub">Read: {a.inventory.scripts ?? "?"} scripts, {a.inventory.flows} cloud flows, {a.inventory.classicWorkflows} classic workflows, {a.inventory.businessRules} business rules, {a.inventory.customApis} custom APIs, {a.inventory.connectors} custom connectors{a.inventory.functionApps === null ? "" : `, ${a.inventory.functionApps} function apps`}.</p>
            </Section>
            <Section title="Findings" sub="Most serious first within each area. Filter rows to find a component.">
              <div className="pad" style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
                <Choice label="Area" value={area} onChange={setArea} options={[{ value: "all", label: "All areas" }, ...areas.map((x) => ({ value: x, label: x }))]} />
                <Choice label="Information" value={showInfo} onChange={setShowInfo} options={[{ value: "no", label: "Hide information" }, { value: "yes", label: "Show information" }]} />
              </div>
              <DataTable label="Code review findings" rows={rows} rowKey={(f) => `${f.area}|${f.component}|${f.where ?? ""}|${f.rule}|${f.detail}`} noExport columns={[
                { key: "sev", label: "Severity", value: (f) => ["high", "medium", "low", "info"].indexOf(f.severity), render: (f) => <span style={{ whiteSpace: "nowrap" }}><span className={`dot ${DOT[f.severity]}`} aria-hidden="true" />{LABEL[f.severity]}</span> },
                { key: "component", label: "Component", head: true, value: (f) => f.component, render: (f) => <><span style={{ overflowWrap: "anywhere" }}>{f.component}</span>{f.where ? <div className="tile-sub" style={{ overflowWrap: "anywhere" }}>{f.where}</div> : null}<div className="tile-sub">{f.area}</div></> },
                { key: "rule", label: "Finding", value: (f) => f.rule, render: (f) => <><strong>{f.rule}</strong><div className="tile-sub">{f.detail}</div></> },
                { key: "fix", label: "Fix", value: (f) => f.fix }
              ]} />
            </Section>
            <Section title="Not covered" sub="What the review can't read, and anything that couldn't be read this time.">
              <ul>{[...a.notes, ...a.notCovered].map((n) => <li key={n}>{n}</li>)}</ul>
            </Section>
          </>}
        </State>
      </State>
    </section>
  );
}
