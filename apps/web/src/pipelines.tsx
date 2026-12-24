/**
 * Deployment pipelines: Power Platform Pipelines in a host environment, with stages and run history,
 * and asking Microsoft's pipeline to deploy a validated run (always a reason and approval).
 */
import { Button } from "@fluentui/react-components";
import { Rocket20Regular } from "@fluentui/react-icons";
import { useReview } from "./dialog.js";
import { DataTable, Section, useChange, useEnvironment } from "./kit.js";
import { Head, NeedClient, State, useData, type PageProps } from "./pages.js";

interface Pipeline { id: string; name: string; description: string; stages: { id: string; name: string; target: string }[] }
interface Run { id: string; pipeline: string; stage: string; target: string; solution: string; version: string; status: string; requestedBy: string; started?: string; ended?: string; error: string; notes: string; deployable: boolean }
interface Answer { environment: { id: string; name: string }; runDays: number; pipelines: Pipeline[]; runs: Run[]; notHost?: boolean; canChange: boolean }

const when = (iso?: string) => (iso ? new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "");
const dot = (s: string) => {
  if (/fail|reject|cancel/i.test(s)) return "red";
  if (/succeeded$/i.test(s) && !/validation/i.test(s)) return "good";
  return "amber";
};

/** The Deployment pipelines page. */
export function PipelinesPage({ me, client }: Readonly<PageProps>) {
  const { env, picker, loading, error } = useEnvironment(client);
  const data = useData<Answer>(env ? `/api/pipelines/list?environment=${env.id}` : null);
  const review = useReview();
  const deploy = useChange("/api/pipelines/deploy", data.again);
  if (!client) return <NeedClient me={me} />;
  const a = data.data;
  const ask = (r: Run) => review.open({
    title: `Deploy ${r.solution} ${r.version}`, action: "Ask to deploy", field: "Reason", required: true,
    detail: <>
      <p>Asks the <strong>{r.pipeline}</strong> pipeline to deploy {r.solution} {r.version} to <strong>{r.target || r.stage}</strong> ({r.stage}). Microsoft has already validated this run.</p>
      <p>It waits for approval on Approvals; once approved, Microsoft's pipeline carries it out. The console doesn't import anything itself.</p>
    </>,
    submit: (reason) => deploy.send({ environment: a!.environment.id, run: r.id, reason })
  });
  return (
    <section>
      <Head crumb="Dataverse & Power Platform" title="Deployment pipelines" lede="Power Platform Pipelines in a pipelines host environment: each pipeline's stages and recent runs. A run that Microsoft has validated can be deployed from here, with a reason and approval." />
      <State loading={loading} error={error} empty={!env && "This client has no Dataverse environments yet."}>
        {picker}
        <State loading={data.loading && !a} error={data.error} empty={a && !a.pipelines.length && (a.notHost ? `${a.environment.name} isn't a pipelines host. Choose the environment where Pipelines is installed.` : `No pipelines in ${a.environment.name}.`)}>
          {a && <>
            <Section title="Pipelines" sub="Stages in the order a solution moves through them.">
              <DataTable label="Pipelines" rows={a.pipelines} rowKey={(p) => p.id} columns={[
                { key: "name", label: "Pipeline", head: true, value: (p) => p.name, render: (p) => <><strong>{p.name}</strong>{p.description ? <div className="tile-sub">{p.description}</div> : null}</> },
                { key: "stages", label: "Stages", value: (p) => p.stages.map((s) => s.name).join(" → "), render: (p) => p.stages.map((s) => `${s.name}${s.target ? ` (${s.target})` : ""}`).join(" → ") }
              ]} />
            </Section>
            <Section title="Runs" sub={`Deployments asked for in the last ${a.runDays} days, newest first.`}>
              {deploy.outcome}
              <DataTable label="Pipeline runs" rows={a.runs} rowKey={(r) => r.id} columns={[
                { key: "solution", label: "Solution", head: true, value: (r) => r.solution, render: (r) => <><strong>{r.solution}</strong> {r.version}<div className="tile-sub">{r.pipeline} · {r.stage}{r.target ? ` → ${r.target}` : ""}</div></> },
                { key: "status", label: "Status", value: (r) => r.status, render: (r) => <><span className={`dot ${dot(r.status)}`} aria-hidden="true" />{r.status}{r.error ? <div className="tile-sub">{r.error}</div> : null}</> },
                { key: "by", label: "Asked by", value: (r) => r.requestedBy },
                { key: "started", label: "Started", value: (r) => r.started ?? "", render: (r) => when(r.started) },
                { key: "ended", label: "Finished", value: (r) => r.ended ?? "", render: (r) => when(r.ended) },
                ...(a.canChange ? [{ key: "deploy", label: "", width: "120px", value: () => "", render: (r: Run) => (r.deployable ? <Button size="small" icon={<Rocket20Regular />} disabled={deploy.busy} onClick={() => ask(r)}>Deploy</Button> : null) }] : [])
              ]} />
            </Section>
          </>}
        </State>
      </State>
      {review.dialog}
    </section>
  );
}
