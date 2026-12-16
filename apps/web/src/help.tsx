import { Input } from "@fluentui/react-components";
import { useEffect, useRef, useState, type ReactNode } from "react";
import guide from "../../../docs/USER-GUIDE.md";
import { Head } from "./pages.js";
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
  "#/risks": "risk-register",
  "#/investigate": "record-investigation",
  "#/supportview": "support-view",
  "#/dependencies": "dependency-impact",
  "#/datamodel": "data-model",
  "#/cascade": "delete-update-check",
  "#/handover": "connection-handover",
  "#/security": "security-roles",
  "#/usersettings": "user-settings",
  "#/auditexplorer": "audit-explorer",
  "#/usage": "usage-performance",
  "#/expiring": "expiring-broken",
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

/** Link the current page to the same heading anchors used by the original console. */
export function helpLink(hash: string) {
  const topic = topics[hash.split("?")[0] ?? ""];
  return topic ? "#/help?s=" + topic : "#/help";
}

const sections = guide.replace(/\r/g, "").split(/^## /m).slice(1).map((part) => {
  const [title = "", ...lines] = part.trim().split("\n");
  const id = title.toLowerCase().replace(/['’]/g, "").split(/[^a-z0-9]+/).filter(Boolean).join("-");
  return { id, title, lines, text: part.toLowerCase() };
});

// Keep the shipped Markdown as text. Never insert raw HTML.
function inline(text: string) {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)\s]+\))/g).map((part, i) => {
    if (part.startsWith("**")) return <strong key={i}>{part.slice(2, -2)}</strong>;
    if (part.startsWith("`")) return <code key={i}>{part.slice(1, -1)}</code>;
    const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(part);
    if (link?.[2] && /^(#|https:\/\/)/.test(link[2]))
      return <a key={i} href={link[2].replace(/^#/, "#/help?s=")}>{link[1]}</a>;
    return part;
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

/** Search the bundled user guide or read the selected page's topic. */
export function Help() {
  const topic = new URLSearchParams(location.hash.split("?")[1]).get("s");
  const [search, setSearch] = useState("");
  const top = useRef<HTMLElement>(null);
  const showTopic = () => {
    setSearch("");
    top.current?.focus({ preventScroll: true });
    top.current?.scrollIntoView({ block: "start" });
  };
  useEffect(showTopic, [topic]);
  const q = search.trim().toLowerCase();
  const selected = sections.find((s) => s.id === topic);
  const shown = q ? sections.filter((s) => s.text.includes(q)) : selected ? [selected] : sections;
  return <section ref={top} tabIndex={-1} aria-label="User guide" className="guide">
    <Head crumb="Shared" title="Help" lede="Search the user guide or choose a topic." />
    <Input type="search" aria-label="Search the guide" placeholder="Search the guide" value={search} onChange={(_, d) => setSearch(d.value)} />
    <div className="guide-layout">
      <nav aria-label="Guide contents">
        <a href="#/help" onClick={showTopic}>All topics</a>
        {sections.map((s) => <a key={s.id} aria-current={!q && s === selected ? "page" : undefined}
          href={"#/help?s=" + s.id} onClick={showTopic}>{s.title}</a>)}
      </nav>
      <div>{!shown.length && <p role="status">No matching topics.</p>}
        {shown.map((s) => <Section key={s.id} title={s.title}>{content(s.lines)}</Section>)}
      </div>
    </div>
  </section>;
}
