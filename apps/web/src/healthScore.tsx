import { Button, Checkbox, Field, Input } from "@fluentui/react-components";
import { useState } from "react";
import { api } from "./api.js";
import { useReview } from "./dialog.js";
import { DataTable, Section, useEnvironment } from "./kit.js";
import { Head, State, useAction, useData, type PageProps } from "./pages.js";

type Rule = { red?: number; amber?: number; off?: boolean };
type Model = { red: number; amber: number; securityCap: number | null; weights: Record<string, number>; checks?: Record<string, Rule> };
type Settings = { model: Model; defaults: Model; catalogue: { id: string; name: string; area: string }[] };
type Preview = { at: string; saved: number | null; preview: number | null };
const path = "/api/health/model";

export function HealthScore({ client }: PageProps) {
  const { data, loading, error } = useData<Settings>(path);
  return <section>
    <Head crumb="Admin" title="Health score" lede="Set the Dataverse scoring rules for all clients in your organisation. Saved reviews keep their original scores." />
    <State loading={loading} error={error}>{data && <Editor settings={data} client={client} />}</State>
  </section>;
}

function Editor({ settings, client }: { settings: Settings; client: string }) {
  const [model, setModel] = useState(settings.model);
  const action = useAction();
  const review = useReview();
  const change = (patch: Partial<Model>) => {
    action.clear();
    setModel({ ...model, ...patch });
  };
  const rule = (id: string, patch: Rule) => change({ checks: { ...model.checks, [id]: { ...model.checks?.[id], ...patch } } });
  const points = (label: string, value: number | undefined, update: (n: number | undefined) => void, fallback?: number) =>
    <Input aria-label={label} type="number" min={0} max={100} step={1} style={{width: 105}} disabled={action.busy}
      placeholder={fallback?.toString()} value={value === undefined || Number.isNaN(value) ? "" : String(value)}
      onChange={(_, d) => update(d.value === "" ? undefined : Number(d.value))} />;
  return <>
    {review.dialog}
    <Section title="Scoring rules" sub="Enter whole numbers from 0 to 100. Each measured area starts at 100. A weight of zero leaves an area out.">
      <div style={{display:"flex", flexWrap:"wrap", gap:16}}>
        {(["red", "amber"] as const).map(k => <Field key={k} label={k === "red" ? "Red deduction" : "Amber deduction"}>
          {points(k + " deduction", model[k], n => change({ [k]: n ?? NaN }))}
        </Field>)}
        <Field label="Security cap">{points("Security cap", model.securityCap ?? undefined, n => change({securityCap: n ?? null}))}</Field>
        {Object.entries(model.weights).map(([k, v]) => <Field key={k} label={k[0]!.toUpperCase() + k.slice(1)}>
          {points(k + " weight", v, n => change({weights: {...model.weights, [k]: n ?? NaN}}))}
        </Field>)}
      </div>
      <p>Leave the cap blank to remove the limit for red security findings.</p>
    </Section>
    <Section title="Individual checks" sub="Blank deductions inherit the organisation defaults. Excluded checks still run and appear in findings.">
      <DataTable label="Check scoring" rows={settings.catalogue} rowKey={r => r.id} columns={[
        { key:"name", label:"Check", head:true, value:r => r.name },
        { key:"area", label:"Area", value:r => r.area },
        { key:"red", label:"Red", numeric:true, value:r => model.checks?.[r.id]?.red ?? model.red,
          render:r => points(r.name + " red", model.checks?.[r.id]?.red, red => rule(r.id, {red}), model.red) },
        { key:"amber", label:"Amber", numeric:true, value:r => model.checks?.[r.id]?.amber ?? model.amber,
          render:r => points(r.name + " amber", model.checks?.[r.id]?.amber, amber => rule(r.id, {amber}), model.amber) },
        { key:"off", label:"Exclude", value:r => model.checks?.[r.id]?.off ? "Excluded" : "Included",
          render:r => <Checkbox aria-label={"Exclude " + r.name} disabled={action.busy} checked={!!model.checks?.[r.id]?.off} onChange={(_, d) => rule(r.id, {off: !!d.checked})} /> }
      ]} />
    </Section>
    <ScorePreview client={client} model={model} />
    {action.note}
    <Button disabled={action.busy} onClick={() => change({...settings.defaults, checks:{}})}>Restore defaults</Button>
    <Button appearance="primary" disabled={action.busy} onClick={() => review.open({title:"Save health score", detail:"Apply these rules to future Dataverse runs for every client in this organisation?", action:"Save",
      submit:() => action.run(() => api(path, {method:"PUT", body:model}))})}>Save scoring rules</Button>
  </>;
}

function ScorePreview({ client, model }: { client: string; model: Model }) {
  const { env, picker, loading, error } = useEnvironment(client);
  return <Section title="Preview" sub="Compare the latest complete review with these rules without saving or reading Dataverse.">
    <State loading={loading} error={error} empty={!env && "Choose a client with a Dataverse environment to preview."}>
      {picker}
      {env && <Comparison key={JSON.stringify([client, env.id, model])} id={env.id} model={model} />}
    </State>
  </Section>;
}

function Comparison({ id, model }: { id: string; model: Model }) {
  const a = useAction();
  const [result, set] = useState<Preview>();
  return <>
    <Button disabled={a.busy} onClick={() => void a.run(async () => {
      set(undefined);
      set(await api<Preview>("/api/health/preview?environment=" + encodeURIComponent(id), {method:"POST", body:model}));
    }, "Preview calculated.")}>Preview score</Button>
    {a.note}
    {result && <p>{new Date(result.at).toLocaleString("en-GB")} · Saved score {result.saved ?? "unavailable"} · Proposed score {result.preview ?? "unavailable"}</p>}
  </>;
}
