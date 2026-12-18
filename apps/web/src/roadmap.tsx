/**
 * Roadmap: month by month, what Microsoft is changing that affects this client. Features from the AI at
 * Work roadmap matched to each environment, retirements, and changes Microsoft plans. Reads what the
 * console has kept; nothing is sent to the client's systems.
 */
import { Button } from "@fluentui/react-components";
import { useState } from "react";
import { download } from "./api.js";
import { Choice } from "./choice.js";
import { Section } from "./kit.js";
import { Head, NeedClient, State, useAction, useData, type PageProps } from "./pages.js";

type Kind = "feature" | "retirement" | "change";
interface Item { id: string; month: string; date?: string; kind: Kind; product: string; title: string; envs: string[]; detail?: string; automatic?: boolean; stage?: string; link?: string }
interface Answer { from: string; until: string; items: Item[]; sources: { roadmap?: { source: string; importedAt: string; count: number }; messageCenterAt?: string; snapshots: { env: string; at: string }[] }; missing: string[] }

const KIND: Record<Kind, [string, string]> = { feature: ["Feature", ""], retirement: ["Retirement", "bad"], change: ["Change", "warn"] };
const monthName = (m: string) => (m === "now" ? "Now: retired and still installed" : new Date(`${m}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }));
const day = (d?: string) => (d ? new Date(`${d.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }) : "");
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

/** One line on the timeline. */
function Line({ i }: Readonly<{ i: Item }>) {
  const [label, tone] = KIND[i.kind];
  return <li style={{ display: "grid", gridTemplateColumns: "minmax(4.5em,auto) minmax(0,1fr)", gap: "4px 12px", padding: "10px 0", borderTop: "1px solid var(--colorNeutralStroke2, #e5e5e5)" }}>
    <span className="muted small" style={{ whiteSpace: "nowrap" }}>{day(i.date)}</span>
    <div style={{ minWidth: 0 }}>
      <div><span className={`chip ${tone}`}>{label}</span> {i.automatic && <span className="chip warn">Turns on automatically</span>} {i.link ? <a href={i.link} target="_blank" rel="noreferrer"><strong>{i.title}</strong></a> : <strong>{i.title}</strong>}</div>
      <div className="tile-sub">{[i.product, i.stage, i.envs.length ? `Affects ${i.envs.join(", ")}` : ""].filter(Boolean).join(" · ")}</div>
      {i.detail && <div className="tile-sub" style={{ overflowWrap: "anywhere" }}>{i.detail}</div>}
    </div>
  </li>;
}

/** The Roadmap page. */
export function RoadmapPage({ me, client }: Readonly<PageProps>) {
  const [months, setMonths] = useState("12");
  const [kind, setKind] = useState<"" | Kind>("");
  const path = `/api/supportview/updates/roadmap?months=${months}`;
  const { data, loading, error } = useData<Answer>(client ? path : null);
  const dl = useAction();
  if (!client) return <NeedClient me={me} />;
  const items = (data?.items ?? []).filter((i) => !kind || i.kind === kind);
  const groups = [...new Set(items.map((i) => i.month))].map((m) => ({ m, list: items.filter((i) => i.month === m) }));
  const count = (k: Kind) => data?.items.filter((i) => i.kind === k).length ?? 0;
  return <section>
    <Head crumb="Change & release" title="Roadmap" lede="Month by month, what Microsoft is changing that affects this client: features from Microsoft's AI at Work roadmap (which replaced release plans and release waves) matched to each environment's apps and components, retirements, and changes Microsoft plans from Message Center. Retired products still installed are at the top." />
    <div className="row-form wrap">
      <Choice label="Period" value={months} onChange={setMonths} options={[["6", "6 months"], ["12", "12 months"], ["18", "18 months"], ["24", "24 months"]].map(([value, label]) => ({ value: value!, label: label! }))} />
      <Choice label="Show" value={kind} onChange={(v) => setKind(v as "" | Kind)} options={[{ value: "", label: "Everything" }, { value: "feature", label: "Features" }, { value: "retirement", label: "Retirements" }, { value: "change", label: "Changes" }]} />
      <Button disabled={dl.busy || !data} onClick={() => dl.run(() => download(path + "&format=xlsx", "roadmap.xlsx"), "Downloaded.")}>Download Excel</Button>
      {dl.note}
    </div>
    <State loading={loading} error={error}>
      {data && <>
        <div className="tiles">
          <div className="tile"><div className="tile-label">Features</div><div className="tile-value">{count("feature")}</div><div className="tile-sub">{data.items.filter((i) => i.automatic).length} turn on automatically</div></div>
          <div className="tile"><div className="tile-label">Retirements</div><div className="tile-value">{count("retirement")}</div><div className="tile-sub">{data.items.filter((i) => i.month === "now").length} already retired and still installed</div></div>
          <div className="tile"><div className="tile-label">Changes</div><div className="tile-value">{count("change")}</div><div className="tile-sub">Planned by Microsoft</div></div>
        </div>
        <p className="muted small">
          {data.sources.roadmap ? `Roadmap: ${plural(data.sources.roadmap.count, "item")} from ${data.sources.roadmap.source}, loaded ${day(data.sources.roadmap.importedAt)}. ` : "No roadmap loaded: load it on Release wave impact. "}
          {data.sources.messageCenterAt ? `Message Center read ${day(data.sources.messageCenterAt)}. ` : "Message Center not read yet. "}
          {data.missing.length > 0 && <>No discovery snapshot for {data.missing.join(", ")}, so features aren't matched there: run discovery in <a href="#/supportview">Support view</a>.</>}
        </p>
        {!groups.length && <Section title="Nothing coming up"><p className="tile-sub">Nothing in this period affects this client, or the roadmap and Message Center haven't been loaded yet.</p></Section>}
        {groups.map(({ m, list }) => <Section key={m} title={monthName(m)} sub={(["retirement", "change", "feature"] as Kind[]).map((k) => [k, list.filter((i) => i.kind === k).length] as const).filter(([, n]) => n).map(([k, n]) => plural(n, KIND[k][0].toLowerCase())).join(", ")}>
          <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>{list.map((i) => <Line key={i.id} i={i} />)}</ul>
        </Section>)}
      </>}
    </State>
  </section>;
}
