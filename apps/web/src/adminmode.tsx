/**
 * Administration mode: each Dataverse environment's mode and background operations, with on and off
 * through the change route. An alert is raised when an environment is left in it.
 */
import { Button, Checkbox } from "@fluentui/react-components";
import { LockClosed20Regular, LockOpen20Regular } from "@fluentui/react-icons";
import { useReview } from "./dialog.js";
import { DataTable, EnvBadge, Section, useChange } from "./kit.js";
import { Head, NeedClient, State, useData, type PageProps } from "./pages.js";
import { useState } from "react";

interface Row { id: string; name: string; production: boolean; ppId?: string; adminMode: boolean | null; background: boolean | null; since?: string }
interface Answer { environments: Row[]; leftOnHours: number; canChange: boolean }

const modeWords = (r: Row) => {
  if (r.adminMode === null) return "Not found in the admin centre";
  return r.adminMode ? "On" : "Off";
};
const bgWords = (r: Row) => {
  if (r.background === null) return "";
  return r.background ? "Running" : "Stopped";
};
const sinceWords = (iso?: string) => (iso ? new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "");

/** The Administration mode page. */
export function AdminModePage({ me, client }: Readonly<PageProps>) {
  const data = useData<Answer>(client ? "/api/adminmode/status" : null);
  const review = useReview();
  const change = useChange("/api/adminmode/status", data.again);
  const [stop, setStop] = useState(false);
  if (!client) return <NeedClient me={me} />;
  const a = data.data;
  const turnOn = (r: Row) => review.open({
    title: `Administration mode on in ${r.name}`, action: r.production ? "Ask to turn on" : "Turn on", field: "Reason", required: true,
    detail: <>
      <p>Only System Administrators and System Customizers can sign in to {r.name} until it's turned off. Everyone else is signed out.</p>
      <Checkbox label="Also stop background operations (flows, plug-ins on async steps and system jobs wait until it's off)" onChange={(_, d) => setStop(!!d.checked)} />
      {r.production && <p>This is production, so it waits for approval on Approvals.</p>}
    </>,
    submit: (reason) => change.send({ environment: r.id, on: true, stopBackground: stop, reason })
  });
  const turnOff = (r: Row) => review.open({
    title: `Administration mode off in ${r.name}`, action: "Turn off", field: "Reason", required: r.production,
    detail: <p>Everyone with access can sign in to {r.name} again, and background operations run again.</p>,
    submit: (reason) => change.send({ environment: r.id, on: false, ...(reason ? { reason } : {}) })
  });
  const action = (r: Row) => {
    if (!a?.canChange || r.adminMode === null) return null;
    return r.adminMode
      ? <Button size="small" icon={<LockOpen20Regular />} disabled={change.busy} onClick={() => turnOff(r)}>Turn off</Button>
      : <Button size="small" icon={<LockClosed20Regular />} disabled={change.busy} onClick={() => { setStop(false); turnOn(r); }}>Turn on</Button>;
  };
  return (
    <section>
      <Head crumb="Dataverse & Power Platform" title="Administration mode" lede="Which environments are in administration mode, for a deployment or maintenance, and whether background operations run. Turn it on and off here; an alert is raised when an environment is left in it." />
      <State loading={data.loading && !a} error={data.error}>
        {a && <Section title="Environments" sub={`Alerts centre warns when an environment has been in administration mode for ${a.leftOnHours} hours or more (critical in production).`}>
          {change.outcome}
          <DataTable label="Administration mode" rows={a.environments} rowKey={(r) => r.id} columns={[
            { key: "name", label: "Environment", head: true, value: (r) => r.name, render: (r) => <EnvBadge env={r} /> },
            { key: "mode", label: "Administration mode", value: modeWords, render: (r) => <><span className={`dot ${r.adminMode ? "amber" : "good"}`} aria-hidden="true" />{modeWords(r)}</> },
            { key: "bg", label: "Background operations", value: bgWords },
            { key: "since", label: "On since (first seen)", value: (r) => r.since ?? "", render: (r) => sinceWords(r.since) },
            { key: "act", label: "", width: "130px", value: () => "", render: action }
          ]} />
        </Section>}
      </State>
      {review.dialog}
    </section>
  );
}
