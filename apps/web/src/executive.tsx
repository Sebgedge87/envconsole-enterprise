/**
 * Executive dashboard: every client you can see, side by side, from the readings the console keeps (the same
 * tiles as each client's Overview). Nothing is read from client systems here. Exports to Excel.
 */
import { Button } from "@fluentui/react-components";
import { ArrowDownload20Regular } from "@fluentui/react-icons";
import { download } from "./api.js";
import { BarChart, DataTable, Section, Sparkline, type Tone } from "./kit.js";
import { Head, State, useAction, useData, type PageProps } from "./pages.js";

interface Tile { id: string; name: string; route: string; value?: number | string; sub?: string; tone?: "bad" | "warn" | "good" | "neutral"; trend?: { at: string; v: number }[]; empty?: boolean }
interface Row { id: string; name: string; isTest: boolean; tiles: Tile[] }

const toneOf = (t?: Tile["tone"]): Tone => {
  if (t === "bad") return "bad";
  if (t === "warn") return "warn";
  if (t === "good") return "good";
  return "accent";
};
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** The Executive dashboard page. */
export function ExecutivePage({ pick }: PageProps & { pick?: (id: string) => void }) {
  const { data, loading, error, again } = useData<Row[]>("/api/overview/executive");
  const dl = useAction();
  const rows = data ?? [];
  const columns = [...new Map(rows.flatMap((r) => r.tiles.map((t) => [t.id, t.name] as const))).entries()];
  const score = (r: Row) => num(r.tiles.find((t) => t.id === "health/score")?.value);
  const scored = rows.map(score).filter((v): v is number => v !== undefined);
  const attention = rows.filter((r) => r.tiles.some((t) => t.tone === "bad")).length;
  const watch = rows.filter((r) => !r.tiles.some((t) => t.tone === "bad") && r.tiles.some((t) => t.tone === "warn")).length;
  const kpis: [string, string, string][] = [
    ["Clients", String(rows.length), `${rows.filter((r) => r.isTest).length} test`],
    ["Average health score", scored.length ? String(Math.round(scored.reduce((a, b) => a + b, 0) / scored.length)) : "—", `${scored.length} of ${rows.length} clients scored`],
    ["Need attention", String(attention), "a reading is red"],
    ["Worth watching", String(watch), "a reading is amber"]
  ];
  const open = (id: string, route: string) => { pick?.(id); location.hash = route; };
  return <section>
    <Head crumb="Shared" title="Executive dashboard" lede="Every client you can see, side by side, from the readings the console keeps. Nothing is read from client systems here; open a figure to see its page." />
    {dl.note}
    <State loading={loading && !data} error={error} empty={!rows.length && "No clients to show yet."}>
      <div className="row-form">
        <Button appearance="primary" icon={<ArrowDownload20Regular />} disabled={dl.busy} onClick={() => dl.run(() => download("/api/overview/executive?format=xlsx", "executive-dashboard.xlsx"), "Downloaded.")}>Excel</Button>
        <Button onClick={again}>Refresh</Button>
      </div>
      <div className="tiles exec-kpis">
        {kpis.map(([label, value, sub]) => <div className="tile" key={label}><span className="tile-sub">{label}</span><span className="tile-value">{value}</span><span className="tile-sub">{sub}</span></div>)}
      </div>
      {scored.length > 0 && <Section title="Health score by client" sub="The lowest latest score across each client's Dataverse environments.">
        <BarChart label="Health score by client" rows={rows.filter((r) => score(r) !== undefined).map((r) => ({ name: r.name, v: score(r)!, tone: toneOf(r.tiles.find((t) => t.id === "health/score")?.tone) })).sort((a, b) => a.v - b.v)} />
      </Section>}
      <Section title="Every client" sub="Each figure is the client's Overview tile. Red and amber show where to look first.">
        <DataTable label="Every client" rows={rows} rowKey={(r) => r.id} columns={[
          { key: "name", label: "Client", head: true, value: (r) => r.name, render: (r) => <>{r.name}{r.isTest && <span className="tile-sub"> · test</span>}</> },
          ...columns.map(([id, name]) => ({
            key: id, label: name,
            value: (r: Row) => { const t = r.tiles.find((x) => x.id === id); return String(t?.value ?? ""); },
            render: (r: Row) => {
              const t = r.tiles.find((x) => x.id === id);
              if (!t) return <span className="tile-sub">Not on</span>;
              if (t.empty || t.value === undefined) return <span className="tile-sub">Not run yet</span>;
              const textPart = () => {
                if (t.tone === "bad") return "red";
                if (t.tone === "warn") return "amber";
                if (t.tone === "good") return "good";
                return "grey";
              };
              return <button type="button" className="exec-cell" title={t.sub} onClick={() => open(r.id, t.route)}>
                <span className={`dot ${textPart()}`} />
                <strong>{t.value}</strong>
                {t.trend && t.trend.length > 1 && <Sparkline points={t.trend} label={`${name} for ${r.name}`} tone={toneOf(t.tone)} height={24} />}
              </button>;
            }
          }))
        ]} />
      </Section>
    </State>
  </section>;
}
