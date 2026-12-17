/**
 * All pages: every page the person can open for this client, in one place, grouped by workspace and
 * menu section, with what each is for and a link to its help. Nothing here depends on the workspace
 * switch or the profile menu, so every page can be found from here or with Ctrl+K.
 */
import { Input } from "@fluentui/react-components";
import { Document20Regular } from "@fluentui/react-icons";
import { useState, type ReactElement } from "react";
import type { Me, MenuPage } from "./api.js";
import { helpSummary } from "./help.js";
import { Section } from "./kit.js";
import { Head } from "./pages.js";

const isSettings = (p: MenuPage) => p.group === "Admin" && p.route !== "#/admin/approvals";

/** The All pages page. `groups` are the menu groups that have a workspace of their own. */
export function AllPages({ me, groups, icons }: Readonly<{ me: Me; groups: string[]; icons: Record<string, ReactElement> }>) {
  const [q, setQ] = useState("");
  const find = q.trim().toLowerCase();
  const fixed: MenuPage[] = [{ route: "#/overview", title: "Overview" } as MenuPage, { route: "#/me", title: "Your settings" } as MenuPage];
  const all = [...fixed, ...me.menu.filter((p) => !isSettings(p) || me.isAdmin)];
  const where = (p: MenuPage) => {
    if (isSettings(p)) return "Settings";
    if (groups.includes(p.group ?? "")) return p.group!;
    return "Power Platform";
  };
  const section = (p: MenuPage) => {
    if (isSettings(p)) return "Settings";
    if (groups.includes(p.group ?? "")) return "";
    return p.group ?? "General";
  };
  const rows = all.map((p) => ({ p, help: helpSummary(p.route), ws: where(p), sec: section(p) }))
    .filter((r) => !find || [r.p.title, r.ws, r.sec, r.help?.summary ?? ""].join(" ").toLowerCase().includes(find));
  const spaces = [...new Set(rows.map((r) => r.ws))];
  return <section>
    <Head crumb="Shared" title="All pages" lede="Every page you can open for this client, by workspace and section. Ctrl+K finds any of them from anywhere." />
    <div className="row-form"><Input type="search" aria-label="Find a page" placeholder="Find a page" value={q} onChange={(_, d) => setQ(d.value)} /></div>
    {!rows.length && <p role="status">No pages match.</p>}
    {spaces.map((ws) => {
      const mine = rows.filter((r) => r.ws === ws);
      const secs = [...new Set(mine.map((r) => r.sec))];
      return <Section key={ws} title={ws} sub={`${mine.length} page${mine.length === 1 ? "" : "s"}`}>
        {secs.map((sec) => <div key={sec} className="allpages-group">
          {sec && secs.length > 1 && <h3>{sec}</h3>}
          <div className="allpages-grid">
            {mine.filter((r) => r.sec === sec).map(({ p, help }) => <div key={p.route} className="allpages-tile">
              <a href={p.route} className="allpages-link">
                <span className="allpages-icon" aria-hidden="true">{icons[p.route] ?? <Document20Regular />}</span>
                <span><strong>{p.title}</strong>{help?.summary && <span className="tile-sub">{help.summary}</span>}</span>
              </a>
              {help && <a className="open-link" href={`#/help/${help.topic}`} aria-label={`Help for ${p.title}`}>Help</a>}
            </div>)}
          </div>
        </div>)}
      </Section>;
    })}
  </section>;
}
