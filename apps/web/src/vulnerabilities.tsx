/**
 * Security advisories (MSRC) and authorised disclosure tracking page.
 * Public MSRC CVRF v3.0 advisories are read-only (GET only). Authorised disclosures
 * are tracked in the console store and never write to any client system.
 */
import { Button, Field, Input, Textarea } from "@fluentui/react-components";
import { useMemo, useState } from "react";
import { api } from "./api.js";
import { Choice } from "./choice.js";
import { ActionDialog } from "./dialog.js";
import { DataTable, Section } from "./kit.js";
import { Head, NeedClient, State, useAction, useData, type PageProps } from "./pages.js";

type Platform = "dataverse" | "business-central" | "sharepoint" | "azure" | "tenant";
type Severity = "Critical" | "Important" | "Moderate" | "Low" | "Unknown";
type DisclosureStatus = "investigating" | "mitigated" | "patched" | "accepted" | "closed";

interface MsrcUpdate {
  id: string;
  alias: string;
  title: string;
  severity: string;
  currentReleaseDate: string;
}

interface AdvisoryRow {
  cve: string;
  title: string;
  severity: Severity;
  impact: string;
  cvss: number | null;
  exploited: boolean;
  publiclyDisclosed: boolean;
  products: string[];
  platforms: Platform[];
  remediationUrl: string;
  publishedAt: string;
  matched: boolean;
}

interface AdvisoriesAnswer {
  releaseId: string;
  title: string;
  fetchedAt: string | null;
  clientPlatforms: Platform[];
  updates: MsrcUpdate[];
  advisories: AdvisoryRow[];
  summary: { total: number; matched: number; critical: number; important: number; exploited: number };
  notes: string[];
  canChange: boolean;
}

interface Disclosure {
  id: string;
  cve: string;
  reference: string;
  title: string;
  platform: Platform | "other";
  severity: "Critical" | "Important" | "Moderate" | "Low";
  status: DisclosureStatus;
  authorisedBy: string;
  owner: string;
  dueDate: string;
  notes: string;
  updatedAt: string;
  updatedBy: string;
}

interface DisclosuresAnswer {
  disclosures: Disclosure[];
  canChange: boolean;
}

const PLATFORM_LABELS: Record<Platform | "other", string> = {
  dataverse: "Dataverse",
  "business-central": "Business Central",
  sharepoint: "SharePoint",
  azure: "Azure",
  tenant: "Tenant / M365",
  other: "Other"
};

const sevChip = (s: Severity) => {
  if (s === "Critical") return "bad";
  if (s === "Important") return "warn";
  if (s === "Moderate") return "info";
  return "";
};
const statusChip = (s: DisclosureStatus) => {
  if (s === "investigating") return "warn";
  if (s === "patched" || s === "closed") return "ok";
  return "info";
};

const EMPTY_FORM = {
  id: "",
  cve: "",
  reference: "",
  title: "",
  platform: "dataverse" as Platform | "other",
  severity: "Important" as Disclosure["severity"],
  status: "investigating" as DisclosureStatus,
  authorisedBy: "",
  owner: "",
  dueDate: "",
  notes: ""
};

/** Security advisories (MSRC) and authorised disclosure tracking page. */
export function VulnerabilitiesPage({ me, client }: Readonly<PageProps>) {
  const [tab, setTab] = useState<"advisories" | "disclosures">("advisories");
  const [release, setRelease] = useState("");
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [scope, setScope] = useState<"client" | "all" | Platform>("client");
  const [sevFilter, setSevFilter] = useState<"" | "Critical" | "Important" | "exploited">("");

  const advUrl = `/api/vulnerabilities/advisories${release || refreshNonce ? ("?" + new URLSearchParams({ ...(release ? { release } : {}), ...(refreshNonce ? { refresh: "1", _n: String(refreshNonce) } : {}) }).toString()) : ""}`;
  const adv = useData<AdvisoriesAnswer>(advUrl);
  const disc = useData<DisclosuresAnswer>(client ? "/api/vulnerabilities/disclosures" : null);

  const [editing, setEditing] = useState<typeof EMPTY_FORM | null>(null);
  const action = useAction();

  const filteredAdvisories = useMemo(() => {
    const rows = adv.data?.advisories ?? [];
    return rows.filter((r) => {
      if (scope === "client" && !r.matched) return false;
      if (scope !== "client" && scope !== "all" && !r.platforms.includes(scope)) return false;
      if (sevFilter === "Critical" && r.severity !== "Critical") return false;
      if (sevFilter === "Important" && r.severity !== "Critical" && r.severity !== "Important") return false;
      if (sevFilter === "exploited" && !r.exploited) return false;
      return true;
    });
  }, [adv.data, scope, sevFilter]);

  const openNew = (prefill?: Partial<typeof EMPTY_FORM>) => {
    action.clear();
    setEditing({ ...EMPTY_FORM, ...prefill });
  };

  const saveDisclosure = () => {
    if (!editing) return;
    void action.run(async () => {
      await api("/api/vulnerabilities/disclosures", { method: "POST", body: editing });
      setEditing(null);
      disc.again();
    }, "Disclosure saved.");
  };

  const removeDisclosure = (id: string) => {
    void action.run(async () => {
      await api(`/api/vulnerabilities/disclosures?id=${encodeURIComponent(id)}`, { method: "DELETE" });
      disc.again();
    }, "Disclosure removed.");
  };

  if (!client) return <NeedClient me={me} />;

  return (
    <section>
      <Head
        crumb="Shared"
        title="Security advisories (MSRC)"
        lede="Read-only Microsoft Security Response Center (CVRF v3.0) advisories matched to this client's platforms, alongside authorised private disclosure tracking kept inside the console. Nothing is written to client systems."
      />
      <div className="pills" role="group" aria-label="Security advisories sections">
        <Button appearance={tab === "advisories" ? "primary" : "secondary"} aria-pressed={tab === "advisories"} onClick={() => setTab("advisories")}>MSRC advisories</Button>
        <Button appearance={tab === "disclosures" ? "primary" : "secondary"} aria-pressed={tab === "disclosures"} onClick={() => setTab("disclosures")}>
          Authorised disclosures{disc.data ? ` (${disc.data.disclosures.length})` : ""}
        </Button>
      </div>

      {tab === "advisories" ? (
        <Section
          title="Microsoft Security Update Guide (MSRC)"
          sub={adv.data ? `Release ${adv.data.releaseId || "latest"} · Client platforms: ${adv.data.clientPlatforms.map((p) => PLATFORM_LABELS[p]).join(", ")}` : "Reading public MSRC CVRF advisories (GET only)."}
          actions={<Button disabled={adv.loading} onClick={() => setRefreshNonce((n) => n + 1)}>Refresh from MSRC</Button>}
        >
          <State loading={adv.loading && !adv.data} error={adv.error}>
            {adv.data && <>
              <div className="tiles">
                <div className="tile">
                  <div className="tile-name">Matched to client</div>
                  <div className="tile-value">{adv.data.summary.matched}</div>
                  <div className="tile-sub">of {adv.data.summary.total} in {adv.data.releaseId || "release"}</div>
                </div>
                <div className="tile">
                  <div className="tile-name">Critical (matched)</div>
                  <div className="tile-value">{adv.data.summary.critical}</div>
                  <div className="tile-sub">Also raised in Alerts</div>
                </div>
                <div className="tile">
                  <div className="tile-name">Important (matched)</div>
                  <div className="tile-value">{adv.data.summary.important}</div>
                  <div className="tile-sub">Review remediation</div>
                </div>
                <div className="tile">
                  <div className="tile-name">Actively exploited</div>
                  <div className="tile-value">{adv.data.summary.exploited}</div>
                  <div className="tile-sub">Across matched platforms</div>
                </div>
              </div>
              {adv.data.notes.map((n, i) => <p key={i} role="status" className="banner warn">{n}</p>)}
              <div className="row-form">
                {adv.data.updates.length > 0 && (
                  <Choice
                    label="Monthly release"
                    value={release || adv.data.releaseId}
                    onChange={(v) => setRelease(v)}
                    options={adv.data.updates.map((u) => ({ value: u.id, label: `${u.id} — ${u.title}` }))}
                  />
                )}
              </div>
              <div className="pills" role="group" aria-label="Platform filter">
                {([
                  ["client", "Client platforms"],
                  ["all", "All Microsoft"],
                  ["dataverse", "Dataverse"],
                  ["business-central", "Business Central"],
                  ["sharepoint", "SharePoint"],
                  ["azure", "Azure"],
                  ["tenant", "Tenant / M365"]
                ] as const).map(([k, l]) => (
                  <Button key={k} size="small" appearance={scope === k ? "primary" : "secondary"} aria-pressed={scope === k} onClick={() => setScope(k)}>{l}</Button>
                ))}
              </div>
              <div className="pills" role="group" aria-label="Severity filter">
                {([
                  ["", "All severities"],
                  ["Critical", "Critical only"],
                  ["Important", "Critical & Important"],
                  ["exploited", "Exploited only"]
                ] as const).map(([k, l]) => (
                  <Button key={k} size="small" appearance={sevFilter === k ? "primary" : "secondary"} aria-pressed={sevFilter === k} onClick={() => setSevFilter(k)}>{l}</Button>
                ))}
              </div>
              <DataTable
                label="MSRC security advisories"
                rows={filteredAdvisories}
                rowKey={(r) => r.cve}
                pageSize={50}
                empty="No MSRC advisories match the current filter."
                columns={[
                  { key: "cve", label: "CVE", head: true, mono: true, value: (r) => r.cve },
                  { key: "severity", label: "Severity", value: (r) => r.severity, render: (r) => <span className={`chip ${sevChip(r.severity)}`}>{r.severity}</span> },
                  { key: "cvss", label: "CVSS", numeric: true, value: (r) => r.cvss ?? undefined, render: (r) => r.cvss === null ? "—" : r.cvss.toFixed(1) },
                  { key: "exploited", label: "Exploit status", value: (r) => {
                    if (r.exploited) return "Exploited";
                    if (r.publiclyDisclosed) return "Public";
                    return "None";
                  }, render: (r) =>
                    {
                    if (r.exploited) return <span className="chip bad">Exploited</span>;
                    if (r.publiclyDisclosed) return <span className="chip warn">Public</span>;
                    return "—";
                  } },
                  { key: "platforms", label: "Platforms", value: (r) => r.platforms.map((p) => PLATFORM_LABELS[p]).join(", ") || "Other" },
                  { key: "title", label: "Advisory", value: (r) => r.title },
                  { key: "impact", label: "Impact", value: (r) => r.impact },
                  { key: "actions", label: "Guidance", value: (r) => r.remediationUrl, render: (r) => (
                    <span className="row-actions">
                      <a href={r.remediationUrl} target="_blank" rel="noreferrer">MSRC</a>
                      {adv.data?.canChange && (
                        <Button size="small" appearance="subtle" onClick={() => {
                          setTab("disclosures");
                          openNew({
                            cve: r.cve,
                            title: r.title,
                            platform: r.platforms[0] ?? "tenant",
                            severity: r.severity === "Unknown" ? "Important" : r.severity
                          });
                        }}>Track</Button>
                      )}
                    </span>
                  ) }
                ]}
              />
            </>}
          </State>
        </Section>
      ) : (
        <Section
          title="Authorised disclosures"
          sub="Track private, embargoed or client-specific security disclosures and remediation progress inside the console. Only record disclosures you are authorised to hold."
          actions={<>
            <Button disabled={disc.loading} onClick={disc.again}>Refresh</Button>
            {disc.data?.canChange && <Button appearance="primary" onClick={() => openNew()}>Record disclosure</Button>}
          </>}
        >
          {action.note}
          <State loading={disc.loading && !disc.data} error={disc.error}>
            {disc.data && (
              <DataTable
                label="Authorised security disclosures"
                rows={disc.data.disclosures}
                rowKey={(r) => r.id}
                empty="No authorised disclosures recorded for this client yet."
                columns={[
                  { key: "cve", label: "CVE / Ref", head: true, mono: true, value: (r) => r.cve || r.reference || r.id },
                  { key: "title", label: "Title", value: (r) => r.title },
                  { key: "platform", label: "Platform", value: (r) => PLATFORM_LABELS[r.platform] ?? r.platform },
                  { key: "severity", label: "Severity", value: (r) => r.severity, render: (r) => <span className={`chip ${sevChip(r.severity)}`}>{r.severity}</span> },
                  { key: "status", label: "Status", value: (r) => r.status, render: (r) => <span className={`chip ${statusChip(r.status)}`}>{r.status}</span> },
                  { key: "authorisedBy", label: "Authorised by", value: (r) => r.authorisedBy },
                  { key: "owner", label: "Owner", value: (r) => r.owner || "—" },
                  { key: "dueDate", label: "Target date", value: (r) => r.dueDate || "—" },
                  { key: "updatedAt", label: "Updated", value: (r) => r.updatedAt.slice(0, 10) },
                  ...(disc.data.canChange ? [{
                    key: "manage", label: "Manage", value: (r: Disclosure) => r.id, render: (r: Disclosure) => (
                      <span className="row-actions">
                        <Button size="small" onClick={() => openNew({ ...r })}>Edit</Button>
                        <Button size="small" appearance="subtle" disabled={action.busy} onClick={() => removeDisclosure(r.id)}>Remove</Button>
                      </span>
                    )
                  }] : [])
                ]}
              />
            )}
          </State>
        </Section>
      )}

      {editing && (
        <ActionDialog
          title={editing.id ? "Edit authorised disclosure" : "Record authorised disclosure"}
          busy={action.busy}
          close={() => setEditing(null)}
          actions={<Button appearance="primary" disabled={action.busy || !editing.title.trim() || !editing.authorisedBy.trim()} onClick={saveDisclosure}>Save disclosure</Button>}
        >
          <Field label="Title" required>
            <Input value={editing.title} onChange={(_, d) => setEditing({ ...editing, title: d.value })} placeholder="e.g. SharePoint Server update required" />
          </Field>
          <Field label="CVE (optional)">
            <Input value={editing.cve} onChange={(_, d) => setEditing({ ...editing, cve: d.value })} placeholder="CVE-2026-0001" />
          </Field>
          <Field label="Private advisory reference (optional)">
            <Input value={editing.reference} onChange={(_, d) => setEditing({ ...editing, reference: d.value })} placeholder="MSRC case or vendor reference" />
          </Field>
          <Field label="Authorised by" required hint="Name or team authorising this disclosure to be tracked here (e.g. Sam Example, Security Lead).">
            <Input value={editing.authorisedBy} onChange={(_, d) => setEditing({ ...editing, authorisedBy: d.value })} placeholder="Sam Example" />
          </Field>
          <Choice
            label="Platform"
            value={editing.platform}
            onChange={(v) => setEditing({ ...editing, platform: v as Platform | "other" })}
            options={Object.entries(PLATFORM_LABELS).map(([value, label]) => ({ value, label }))}
          />
          <Choice
            label="Severity"
            value={editing.severity}
            onChange={(v) => setEditing({ ...editing, severity: v as Disclosure["severity"] })}
            options={["Critical", "Important", "Moderate", "Low"].map((v) => ({ value: v, label: v }))}
          />
          <Choice
            label="Status"
            value={editing.status}
            onChange={(v) => setEditing({ ...editing, status: v as DisclosureStatus })}
            options={[
              { value: "investigating", label: "Investigating" },
              { value: "mitigated", label: "Mitigated" },
              { value: "patched", label: "Patched" },
              { value: "accepted", label: "Risk accepted" },
              { value: "closed", label: "Closed" }
            ]}
          />
          <Field label="Remediation owner (optional)">
            <Input value={editing.owner} onChange={(_, d) => setEditing({ ...editing, owner: d.value })} placeholder="Sam Example" />
          </Field>
          <Field label="Target date (YYYY-MM-DD, optional)">
            <Input value={editing.dueDate} onChange={(_, d) => setEditing({ ...editing, dueDate: d.value })} placeholder="2026-12-31" />
          </Field>
          <Field label="Notes (avoid pasting secrets or exploit payloads)">
            <Textarea rows={4} value={editing.notes} onChange={(_, d) => setEditing({ ...editing, notes: d.value })} />
          </Field>
          {action.note}
        </ActionDialog>
      )}
    </section>
  );
}
