import { Input } from "@fluentui/react-components";
import { Fragment, useEffect, useState, type ReactNode } from "react";
import guide from "../../../docs/USER-GUIDE.md";
import { Head, type PageProps } from "./pages.js";
import { Section } from "./kit.js";

const topics: Record<string, string> = {
  "#/digest": "weekly-digest",
  "#/releasewave": "release-wave-impact",
  "#/": "home-and-overview",
  "#/overview": "home-and-overview",
  "#/me": "appearance",
  "#/components": "flows-plug-ins",
  "#/variables": "connections-variables",
  "#/capacity": "capacity",
  "#/bc": "business-central",
  "#/azure": "azure",
  "#/sharepoint": "sharepoint",
  "#/assistant": "assistant",
  "#/mcp": "mcp-connector",
  "#/jobs": "background-jobs",
  "#/runs": "run-history",
  "#/solutions": "solutions",
  "#/appsfeatures": "apps-features",
  "#/envcompare": "environment-compare",
  "#/solutioncompare": "solution-compare",
  "#/readiness": "deployment-readiness",
  "#/whatchanged": "what-changed",
  "#/monthly": "monthly-service",
  "#/alerts": "alerts",
  "#/exec": "executive-dashboard",
  "#/functions": "functions-and-api-calls",
  "#/delivery": "report-delivery",
  "#/risks": "risk-register",
  "#/investigate": "record-investigation",
  "#/supportview": "support-view",
  "#/dependencies": "dependency-impact",
  "#/datamodel": "data-model",
  "#/cascade": "delete-update-check",
  "#/forget": "right-to-be-forgotten",
  "#/linked": "linked-records",
  "#/duplicates": "duplicate-records",
  "#/merge": "merge-records",
  "#/lifecycle": "backups-copies",
  "#/storage": "free-up-storage",
  "#/adminmode": "administration-mode",
  "#/mailboxes": "mailbox-health",
  "#/pipelines": "deployment-pipelines",
  "#/clientscript": "deprecated-client-script",
  "#/colsecurity": "column-security-sharing",
  "#/aiusage": "copilot-studio-ai",
  "#/managedenv": "managed-environments",
  "#/codereview": "code-review",
  "#/adminsecurity": "tenant-security",
  "#/doclocations": "document-locations",
  "#/azurespend": "cost-and-secure-score",
  "#/datacheck": "data-checks",
  "#/handover": "connection-handover",
  "#/security": "security-roles",
  "#/usersettings": "user-settings",
  "#/auditexplorer": "audit-explorer",
  "#/usage": "usage-performance",
  "#/powerpages": "usage-performance",
  "#/expiring": "expiring-broken",
  "#/journeys": "customer-insights-journeys",
  "#/quotas": "quotas-limits",
  "#/updates": "updates-hotfixes",
  "#/roadmap": "roadmap",
  "#/versions": "versions-changelog",
  "#/reports": "reports",
  "#/roles": "role-builder",
  "#/servicehealth": "microsoft-service-health",
  "#/vulnerabilities": "security-advisories-msrc",
  "#/governance": "environments-and-dlp",
  "#/registrations": "app-registrations-and-guests",
  "#/licences": "licences",
  "#/admin/health-score": "health-score",
  "#/health": "dataverse-health-check",
  "#/value": "value-delivered",
  "#/admin/clients": "sign-in-and-environments",
  "#/admin/roles": "roles-and-permissions",
  "#/admin/people": "users-and-groups",
  "#/admin/modules": "modules",
  "#/admin/branding": "branding",
  "#/admin/approvals": "approvals",
  "#/admin/schedules": "schedules",
  "#/admin/audit": "audit-log",
  "#/admin/billing": "licences-and-billing"
};

/** A page's help topic and the first sentence of its explanation, for page lists. */
export function helpSummary(route: string): { topic: string; title: string; summary: string } | undefined {
  const topic = topics[route];
  const s = topic ? sections.find((x) => x.id === topic) : undefined;
  if (!s || !topic) return undefined;
  return { topic, title: s.title, summary: helpSummaryOf(s) };
}

/** The help text a page is explained in (lower case), so search can find a page by what it does. */
export function helpText(route: string): string {
  const topic = topics[route];
  return (topic && sections.find((x) => x.id === topic)?.text) || "";
}

/** Help sections whose title or text holds every word, for search: id, title and whether the title matched. */
export function searchHelp(words: string[]): { id: string; title: string; inTitle: boolean }[] {
  return sections
    .filter((s) => words.every((w) => s.text.includes(w)))
    .map((s) => ({ id: s.id, title: s.title, inTitle: words.every((w) => s.title.toLowerCase().includes(w)) }));
}

/** Link the current page to the same heading anchors used by the original console. */
export function helpLink(hash: string) {
  const topic = topics[hash.split("?")[0] ?? ""];
  return topic ? "#/help/" + topic : "#/help";
}

const sections = guide.replace(/\r/g, "").split(/^## /m).slice(1).map((part) => {
  const [title = "", ...lines] = part.trim().split("\n");
  const id = title.toLowerCase().replace(/['’]/g, "").split(/[^a-z0-9]+/).filter(Boolean).join("-");
  return { id, title, lines, text: part.toLowerCase() };
});

// Keep the shipped Markdown as text. Never insert raw HTML.
function inline(text: string) {
  return text.split(/(\*\*[^*]{1,300}\*\*|`[^`]{1,300}`|\[[^\]]{1,300}\]\([^)\s]{1,500}\))/g).map((part, i) => {
    if (part.startsWith("**")) return <strong key={i}>{part.slice(2, -2)}</strong>;
    if (part.startsWith("`")) return <code key={i}>{part.slice(1, -1)}</code>;
    const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(part);
    if (link?.[2] && /^(#|https:\/\/)/.test(link[2]))
      return <a key={i} href={link[2].replace(/^#/, "#/help/")}>{link[1]}</a>;
    return <Fragment key={i}>{part}</Fragment>;
  });
}

function content(lines: string[]) {
  const out: ReactNode[] = [];
  for (let i = 0; i < lines.length;) {
    const line = lines[i++]!.trim();
    if (!line) continue;
    if (line.startsWith("### ")) out.push(<h3 key={i}>{inline(line.slice(4))}</h3>);
    else if (line.startsWith("|")) {
      // Render the guide's two-column reference tables as term and description pairs.
      const [term, description] = line.split("|").slice(1).map((s) => s.trim());
      if (term && description && !term.startsWith("---")) out.push(<p key={i}><strong>{inline(term)}</strong> · {inline(description)}</p>);
    } else if (line.startsWith("- ")) {
      const items = [line.slice(2)];
      while (lines[i]?.startsWith("- ")) items.push(lines[i++]!.slice(2));
      out.push(<ul key={i}>{items.map((text, n) => <li key={n}>{inline(text)}</li>)}</ul>);
    } else out.push(<p key={i}>{inline(line)}</p>);
  }
  return out;
}

/** The route a help topic belongs to (the first page that links to it). */
const routeOf = (id: string) => Object.entries(topics).find(([r, t]) => t === id && r !== "#/")?.[0];
const shotFor = (id: string) => `help/${id}.jpg`;

/** A screenshot of the page, made from the demo by scripts/help-shots.mjs; hidden if there isn't one. */
function Shot({ id, title, thumb }: Readonly<{ id: string; title: string; thumb?: boolean }>) {
  const [gone, setGone] = useState(false);
  if (gone) return thumb ? <div className="help-thumb none" aria-hidden="true" /> : null;
  return <img className={thumb ? "help-thumb" : "help-shot"} src={shotFor(id)} alt={thumb ? "" : `The ${title} page`} loading="lazy" onError={() => setGone(true)} />;
}

/** Help: an index of topics by menu section, and a page for each topic with its screenshot and explanation. */
export function Help({ me }: Readonly<PageProps>) {
  const path = location.hash.split("?")[0] ?? "";
  // Old links (#/help?s=topic) still open the topic.
  const old = new URLSearchParams(location.hash.split("?")[1]).get("s");
  useEffect(() => { if (old && path === "#/help") location.replace(`#/help/${old}`); }, [old, path]);
  const id = path.startsWith("#/help/") ? path.slice(7) : "";
  const [search, setSearch] = useState("");
  const groupOf = (sid: string) => {
    const r = routeOf(sid);
    const page = r ? me.menu.find((p) => p.route === r) : undefined;
    if (page?.group === "Admin") return "Settings";
    return page?.group ?? (r ? "Pages" : "Getting started");
  };
  const selected = sections.find((s) => s.id === id);
  if (selected) {
    const i = sections.indexOf(selected);
    const prev = sections[i - 1], next = sections[i + 1];
    const route = routeOf(selected.id);
    const related = sections.filter((s) => s !== selected && groupOf(s.id) === groupOf(selected.id)).slice(0, 8);
    return <section className="guide">
      <Head crumb={`Help · ${groupOf(selected.id)}`} title={selected.title} lede={helpSummaryOf(selected)} />
      <div className="row-form">
        <a className="open-link" href="#/help">← All help</a>
        {route && me.menu.some((p) => p.route === route) && <a className="open-link" href={route}>Open this page →</a>}
      </div>
      <div className="help-page">
        <div className="help-main">
          <Shot id={selected.id} title={selected.title} />
          <Section title="How it works">{content(selected.lines)}</Section>
          <nav className="help-prevnext" aria-label="Previous and next topics">
            {prev ? <a href={`#/help/${prev.id}`}>← {prev.title}</a> : <span />}
            {next && <a href={`#/help/${next.id}`}>{next.title} →</a>}
          </nav>
        </div>
        {related.length > 0 && <aside className="help-related" aria-label="Related topics"><Section title={`Also in ${groupOf(selected.id)}`}>
          {related.map((s) => <a key={s.id} href={`#/help/${s.id}`}>{s.title}</a>)}
        </Section></aside>}
      </div>
    </section>;
  }
  const q = search.trim().toLowerCase();
  const shown = q ? sections.filter((s) => s.text.includes(q)) : sections;
  const groups = [...new Set(shown.map((s) => groupOf(s.id)))].sort((a, b) => Number(b === "Getting started") - Number(a === "Getting started") || Number(a === "Settings") - Number(b === "Settings"));
  return <section className="guide">
    <Head crumb="Shared" title="Help" lede="A page for each part of the console, with a picture of it and how it works. Search, or choose a topic. All pages lists everything you can open." />
    <div className="row-form">
      <Input type="search" aria-label="Search the guide" placeholder="Search the guide" value={search} onChange={(_, d) => setSearch(d.value)} />
      <a className="open-link" href="#/pages">All pages →</a>
    </div>
    {!shown.length && <p role="status">No matching topics.</p>}
    {groups.map((g) => <Section key={g} title={g}>
      <div className="help-grid">
        {shown.filter((s) => groupOf(s.id) === g).map((s) => <a key={s.id} className="help-card" href={`#/help/${s.id}`}>
          <Shot id={s.id} title={s.title} thumb />
          <strong>{s.title}</strong>
          <span className="tile-sub">{helpSummaryOf(s)}</span>
        </a>)}
      </div>
    </Section>)}
  </section>;
}

/** The first sentence of a topic, as its one-line summary. */
/** Splits text into sentences at ".", "!" or "?" followed by a space or the end, without a regular expression. */
function sentencesOf(text: string): string[] {
  const out: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if ((ch === "." || ch === "!" || ch === "?") && (i + 1 === text.length || text[i + 1] === " ")) {
      out.push(text.slice(start, i + 1));
      start = i + 1;
    }
  }
  if (start < text.length) out.push(text.slice(start));
  return out;
}

function helpSummaryOf(s: { lines: string[] }): string {
  const lines = s.lines.map((l) => l.trim()).filter((l) => l && !l.startsWith("#") && !l.startsWith("|") && !l.startsWith("<!--")).slice(0, 4);
  const plain = (l: string) => l.replace(/^- /, "").replace(/\*\*|`/g, "").replace(/\[([^\]]{1,300})\]\([^)]{1,500}\)/g, "$1");
  const sentences = lines.flatMap((l) => sentencesOf(plain(l))).map((x) => x.trim()).filter(Boolean);
  // Prefer a sentence saying what the page does over one saying where to find it ("Open …", "Under Tenant, …").
  const where = /^(open|choose|go to|under|in|from|select)\b/i;
  const about = sentences.find((x) => !where.test(x) && x.length > 25) ?? sentences.find((x) => x.length > 25 && !/^open\b/i.test(x)) ?? sentences[0] ?? "";
  if (about.length <= 220) return about;
  const cut = about.slice(0, 217);
  const space = cut.lastIndexOf(" ");
  return `${(space > 0 ? cut.slice(0, space) : cut).trimEnd()}…`;
}
