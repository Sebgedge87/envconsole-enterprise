/**
 * Dependency impact (function 9): what a solution needs from other solutions before it can be
 * imported, what outside it would stop it being removed, and what uses any one of its components.
 * Content follows the original's public/pages/dependencies.js; the layout uses the Fluent kit, and the
 * one-component view is drawn as three columns (used by, the component, what it uses). Reads only.
 */
import { useState } from "react";
import { DataTable, Section, useEnvironment, type Column } from "./kit.js";
import { Labelled } from "./dataversearea.js";
import { Head, NeedClient, State, useData, type PageProps } from "./pages.js";
import { ModelDiagram, type ModelTable, type Rel } from "./datamodel.js";

const CRUMB = "Dataverse & Power Platform";

interface Comp { objectId: string; type: number; typeName: string; name: string; parent?: string; solution?: string }
interface Link { dependent: Comp; required: Comp }
interface NeedGroup { solution: string; links: Link[]; microsoft: boolean; name?: string }
interface Report {
  solution: { uniqueName: string; id: string; version: string; managed: boolean };
  components: Comp[]; checked: number; total: number; needs: NeedGroup[]; blocksRemoval: Link[]; removalError?: string;
}
interface SolChoice { uniqueName: string; friendlyName: string; version: string; isManaged: boolean; microsoft: boolean }

const full = (c: Comp) => `${c.parent ? (String(c.parent) + ".") : ""}${c.name}`;
const plural = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
const count = (list: NeedGroup[]) => list.reduce((t, g) => t + g.links.length, 0);

/** A component as its type, name and the solution it came from. */
function CompCell({ c }: Readonly<{ c: Comp }>) {
  return <><span className="tile-sub">{c.typeName} · </span>{full(c)}{c.solution && <div className="tile-sub">from {c.solution}</div>}</>;
}

/** Table columns for a list of links: which side shows first, and their headings. */
function linkColumns(left: string, right: string, first: "dependent" | "required"): Column<Link>[] {
  const second = first === "dependent" ? "required" : "dependent";
  return [
    { key: "a", label: left, value: (l) => `${l[first].typeName} ${full(l[first])}`, render: (l) => <CompCell c={l[first]} /> },
    { key: "b", label: right, value: (l) => `${l[second].typeName} ${full(l[second])}`, render: (l) => <CompCell c={l[second]} /> }
  ];
}
/** Fills in a component's name from the solution's own list where Dataverse only gave its ID. */
function namer(known: Comp[]) {
  const byId = new Map(known.map((c) => [c.objectId, c]));
  const one = (c: Comp): Comp => { const k = byId.get(c.objectId); return k && c.name === c.objectId ? { ...c, name: k.name, parent: c.parent ?? k.parent } : c; };
  return (l: Link): Link => ({ dependent: one(l.dependent), required: one(l.required) });
}
const linkKey = (l: Link) => `${l.dependent.type}:${l.dependent.objectId}>${l.required.type}:${l.required.objectId}`;

/** The chosen component in the middle, what uses it on the left and what it uses on the right. */
function ImpactMap({ chosen, usedBy, uses }: Readonly<{ chosen: Comp; usedBy: Comp[]; uses: Comp[] }>) {
  const column = (title: string, list: Comp[], empty: string) => (
    <div className="impact-col">
      <div className="impact-head">{title} <span className="tile-sub">({list.length})</span></div>
      {list.length ? list.slice(0, 40).map((c) => <div className="impact-node" key={`${c.type}:${c.objectId}`}><CompCell c={c} /></div>) : <p className="tile-sub">{empty}</p>}
      {list.length > 40 && <p className="tile-sub">and {list.length - 40} more in the table below.</p>}
    </div>
  );
  return (
    <div className="impact-map" role="group" aria-label={`What uses ${full(chosen)}, and what it uses`}>
      {column("Uses this component", usedBy, "Nothing uses it.")}
      <div className="impact-arrow" aria-hidden="true">→</div>
      <div className="impact-col"><div className="impact-head">This component</div><div className="impact-node this"><CompCell c={chosen} /></div></div>
      <div className="impact-arrow" aria-hidden="true">→</div>
      {column("Used by it", uses, "It doesn't use anything else.")}
    </div>
  );
}

/** The one-component check: pick a component of the solution, see what uses it and what it uses. */
function OneComponent({ me, env, report }: Readonly<{ me: PageProps["me"]; env: string; report: Report }>) {
  const [pick, setPick] = useState("");
  const chosen = report.components.find((c) => `${c.type}:${c.objectId}` === pick);
  const data = useData<{ usedBy: Link[]; uses: Link[] }>(chosen ? `/api/dependencies/component?env=${env}&id=${chosen.objectId}&type=${chosen.type}` : null);
  const opts = report.components.map((c) => ({ value: `${c.type}:${c.objectId}`, label: full(c), group: c.typeName }));
  return (
    <Section title="One component: what uses it, what it uses" sub="Before deleting or changing a column, form, flow or other component, see what would be affected.">
      <Labelled label="Component" value={pick} onChange={setPick} options={opts} list placeholder="Choose a component…" />
      {chosen && (
        <State loading={data.loading && !data.data} error={data.error}>
          {data.data && (() => {
            const name = namer(report.components);
            const usedBy = data.data.usedBy.map(name), uses = data.data.uses.map(name);
            return (
              <>
                <ImpactMap chosen={chosen} usedBy={usedBy.map((l) => l.dependent)} uses={uses.map((l) => l.required)} />
                {usedBy.length > 0 && <><h3 className="sub-head">Used by ({usedBy.length})</h3>
                  <DataTable rows={usedBy} columns={linkColumns("Component", "Uses", "dependent")} viewOwner={me} label="Used by" rowKey={linkKey} /></>}
                {uses.length > 0 && <><h3 className="sub-head">Uses ({uses.length})</h3>
                  <DataTable rows={uses} columns={linkColumns("Component", "Used by", "required")} viewOwner={me} label="Uses" rowKey={linkKey} /></>}
              </>
            );
          })()}
        </State>
      )}
    </Section>
  );
}

/**
 * The solution as a diagram: the solutions it needs on the left, it in the middle, and the solutions whose
 * components would stop it being removed on the right. Each line says how many components. Uses the Data
 * model page's layered layout. Click a solution to pick out its lines.
 */
function SolutionMap({ r, own, msft }: Readonly<{ r: Report; own: NeedGroup[]; msft: NeedGroup[] }>) {
  const [focus, setFocus] = useState("");
  const me = `this:${r.solution.uniqueName}`;
  const nodes: ModelTable[] = [{ requested: me, found: true, logicalName: me, displayName: r.solution.uniqueName, sub: `This solution, ${r.solution.version}`, custom: true }];
  const links: Rel[] = [];
  const many = (n: number) => plural(n, "component");
  for (const g of [...own, ...msft]) {
    const id = `needs:${g.solution}`;
    nodes.push({ requested: id, found: true, logicalName: id, displayName: g.name ?? g.solution, sub: g.microsoft ? "Microsoft app" : g.solution, custom: !g.microsoft });
    links.push({ schemaName: `${id}>${me}`, type: "1:N", from: id, to: me, via: many(g.links.length), custom: false, withinList: true });
  }
  const blockers = new Map<string, number>();
  for (const l of r.blocksRemoval) blockers.set(l.dependent.solution ?? "", (blockers.get(l.dependent.solution ?? "") ?? 0) + 1);
  for (const [sol, n] of [...blockers].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) {
    const id = `blocks:${sol}`;
    nodes.push({ requested: id, found: true, logicalName: id, displayName: sol || "Not in a solution", sub: "Uses it: stops removal", custom: false });
    links.push({ schemaName: `${me}>${id}`, type: "1:N", from: me, to: id, via: `${n} use${n === 1 ? "s" : ""} it`, custom: false, withinList: true });
  }
  if (nodes.length === 1) return <p className="tile-sub">It needs nothing from another solution, and nothing outside it uses it.</p>;
  return (
    <>
      <ModelDiagram tables={nodes} rels={links} focus={focus} onFocus={setFocus} label="solutions" gap={130} />
      <p className="tile-sub">Left: solutions it needs, with how many of their components; import them first. Right: solutions with components that use it, which stop it being removed. Select one to pick out its line.</p>
    </>
  );
}

/** One group of needed components, folded unless open. */
function NeedGroupView({ me, g, open }: Readonly<{ me: PageProps["me"]; g: NeedGroup; open: boolean }>) {
  return (
    <details className="need-group" open={open}>
      <summary><strong>{g.name && g.name !== g.solution ? `${g.name} (${g.solution})` : g.solution}</strong> · {plural(g.links.length, "component")}</summary>
      <DataTable rows={g.links} columns={linkColumns("Needs", "Used by", "required")} viewOwner={me} label={`Needs from ${g.solution}`} rowKey={linkKey} />
    </details>
  );
}

/** The Dependency impact page. */
export function DependencyImpact({ me, client }: Readonly<PageProps>) {
  const { env, picker, loading, error } = useEnvironment(client);
  const [picked, setSolution] = useState("");
  const sols = useData<{ solutions: SolChoice[] }>(env ? `/api/dependencies/solutions?env=${env.id}` : null);
  const solution = (sols.data?.solutions ?? []).some((s) => s.uniqueName === picked) ? picked : "";
  const report = useData<Report>(env && solution ? `/api/dependencies/solution?env=${env.id}&solution=${encodeURIComponent(solution)}` : null);
  if (!client) return <NeedClient me={me} />;
  const list = sols.data?.solutions ?? [];
  const opts = [...list.filter((s) => !s.microsoft), ...list.filter((s) => s.microsoft)].map((s) => ({ value: s.uniqueName, label: `${s.friendlyName} (${s.version}${s.isManaged ? ", managed" : ""})`, group: s.microsoft ? "Microsoft" : "Your solutions" }));
  const raw = report.data && report.data.solution.uniqueName === solution ? report.data : undefined;
  const r = raw && (() => { const name = namer(raw.components); return { ...raw, needs: raw.needs.map((g) => ({ ...g, links: g.links.map(name) })), blocksRemoval: raw.blocksRemoval.map(name) }; })();
  const own = r?.needs.filter((g) => !g.microsoft) ?? [];
  const msft = r?.needs.filter((g) => g.microsoft) ?? [];
  return (
    <section>
      <Head crumb={CRUMB} title="Dependency impact" lede="What a solution needs from other solutions before it can be imported, what would stop it being removed, and what uses any one of its components. Reads only." />
      <State loading={loading} error={error} empty={!env && "This client has no Dataverse environments yet."}>
        {picker}
        <Section title="Solution">
          <State loading={sols.loading && !sols.data} error={sols.error}>
            <Labelled label="Solution" value={solution} onChange={setSolution} options={opts} list placeholder="Choose a solution…" />
          </State>
        </Section>
        {solution && (
          <State loading={report.loading && !r} error={report.error}>
            {report.loading && !r && <p className="tile-sub">Checking each component in turn, so a large solution takes a minute.</p>}
            {r && env && (
              <>
                <p className="tile-sub">{r.solution.uniqueName} {r.solution.version}, {r.solution.managed ? "managed" : "unmanaged"}. {r.checked < r.total ? `The first ${r.checked} of ${r.total} components were checked.` : `All ${plural(r.total, "component")} checked.`}</p>
                <div className="tiles cards" aria-label="Summary">
                  <div className="tile"><div className="tile-label">Needs from your solutions</div><div className="tile-value">{count(own)}</div><div className="tile-sub">from {plural(own.length, "solution")}</div></div>
                  <div className="tile"><div className="tile-label">Uses from Microsoft apps</div><div className="tile-value">{count(msft)}</div><div className="tile-sub">from {plural(msft.length, "app")}</div></div>
                  <div className="tile"><div className="tile-label">Stops it being removed</div><div className="tile-value">{r.removalError ? "?" : r.blocksRemoval.length}</div><div className="tile-sub">{r.removalError ? "couldn't check" : "outside components"}</div></div>
                </div>
                <Section title="Impact diagram"><SolutionMap r={r} own={own} msft={msft} /></Section>
                <Section title={own.length ? `Needs ${plural(count(own), "component")} from ${plural(own.length, "of your other solutions", "of your other solutions")}` : "Needs nothing from your other solutions"}
                  sub={own.length ? "Import these solutions first (at least the version in this environment), or this one fails to import." : "As far as its components go, it doesn't depend on any other solution of yours or another publisher's."}>
                  {own.map((g) => <NeedGroupView key={g.solution} me={me} g={g} open={own.length <= 3} />)}
                </Section>
                {msft.length > 0 && (
                  <Section title={`Uses ${plural(count(msft), "component")} from ${plural(msft.length, "Microsoft app")}`} sub="The target environment needs the same Dynamics 365 apps installed, normally when it's set up. Open one to see what uses it.">
                    {msft.map((g) => <NeedGroupView key={g.solution} me={me} g={g} open={false} />)}
                  </Section>
                )}
                <Section title={(() => {
                  if (r.removalError) return "The removal check couldn't run";
                  if (r.blocksRemoval.length) return `${plural(r.blocksRemoval.length, "component")} outside it would stop it being removed`;
                  return "Nothing outside it stops it being removed";
                })()}
                  sub={r.removalError ?? (r.blocksRemoval.length ? "Change or remove these first, or remove the solutions they're in, before deleting this solution." : undefined)} flush={r.blocksRemoval.length > 0}>
                  {r.blocksRemoval.length > 0 && <DataTable rows={r.blocksRemoval} columns={linkColumns("Outside component", "Uses this, in the solution", "dependent")} viewOwner={me} label="Stops removal" rowKey={linkKey} />}
                </Section>
                <OneComponent key={`${env.id}:${r.solution.uniqueName}`} me={me} env={env.id} report={r} />
              </>
            )}
          </State>
        )}
      </State>
    </section>
  );
}
