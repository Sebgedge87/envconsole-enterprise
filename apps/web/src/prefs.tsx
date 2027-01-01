/**
 * Each person's own settings, kept in this browser as the current console keeps them: light or dark,
 * pinned pages, pages hidden from the menu, and recently opened pages. Also the Your settings page,
 * the pin button by a page's title, and the Ctrl+K go-to search.
 */
import { Button, Checkbox, Dialog, DialogSurface, Input } from "@fluentui/react-components";
import { Pin20Filled, Pin20Regular, Search20Regular } from "@fluentui/react-icons";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { api, remember, remembered, type Me, type MenuPage } from "./api.js";
import { Choice } from "./choice.js";
import { Section } from "./kit.js";
import { helpSummary, helpText, searchHelp } from "./help.js";
import { InstallApp } from "./installapp.js";

/** Light, dark, or the same as Windows. */
export type ThemeChoice = "system" | "light" | "slate" | "sepia" | "dark";
export const THEME_OPTIONS: { value: ThemeChoice; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "sepia", label: "Sepia" },
  { value: "slate", label: "Slate" },
  { value: "dark", label: "Dark" }
];

export const PALETTES: [string, string][] = [
  ["Navy", "#1b3a5c"],
  ["Ocean", "#0f548c"],
  ["Berry", "#8a1538"],
  ["Forest", "#0b5a2e"],
  ["Plum", "#5c2d91"],
  ["Charcoal", "#242424"]
];

/** A person's settings as kept in this browser. */
export interface Prefs {
  theme: ThemeChoice;
  palette: string;
  pinned: string[];
  hidden: string[];
  recent: string[];
}

const KEYS = { palette: "ece.palette", theme: "ece.theme", pinned: "ece.pinned", hidden: "ece.hiddenPages", recent: "ece.recent" } as const;
const EVENT = "ece-prefs";

const list = (key: string): string[] => {
  try {
    const v = JSON.parse(remembered(key) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
};

/** Reads the settings now. */
export function readPrefs(): Prefs {
  const t = remembered(KEYS.theme);
  const colour = remembered(KEYS.palette);
  return { palette: PALETTES.find(([, c]) => c === colour)?.[1] ?? "", theme: t === "light" || t === "dark" || t === "slate" || t === "sepia" ? t : "system", pinned: list(KEYS.pinned), hidden: list(KEYS.hidden), recent: list(KEYS.recent) };
}

/** Changes one setting and tells every part of the shell that uses it. */
export function setPref<K extends keyof Prefs>(key: K, value: Prefs[K]): void {
  remember(KEYS[key], typeof value === "string" ? value : JSON.stringify(value));
  dispatchEvent(new Event(EVENT));
}

/** The settings, kept up to date when they change anywhere in the page. */
export function usePrefs(): Prefs {
  const [p, setP] = useState(readPrefs);
  useEffect(() => {
    const on = () => setP(readPrefs());
    addEventListener(EVENT, on);
    return () => removeEventListener(EVENT, on);
  }, []);
  return p;
}

/** Pins a page to the top of the menu, or unpins it. */
export function togglePin(route: string): void {
  const { pinned } = readPrefs();
  setPref("pinned", pinned.includes(route) ? pinned.filter((r) => r !== route) : [...pinned, route]);
}

/** Notes a page as opened, for the Recent list in the go-to search. */
export function noteRecent(route: string): void {
  if (route === "#/" || route === "#/me") return;
  const { recent } = readPrefs();
  if (recent[0] === route) return;
  remember(KEYS.recent, JSON.stringify([route, ...recent.filter((r) => r !== route)].slice(0, 8)));
}

/** The pin by a page's title. */
export function PinButton({ route, title }: Readonly<{ route: string; title: string }>) {
  const { pinned } = usePrefs();
  const on = pinned.includes(route);
  return (
    <Button
      className="pinbtn"
      appearance="subtle"
      size="small"
      icon={on ? <Pin20Filled /> : <Pin20Regular />}
      aria-pressed={on}
      aria-label={`${on ? "Unpin" : "Pin"} ${title}`}
      title={on ? "Unpin from the menu" : "Pin to the top of the menu"}
      onClick={() => togglePin(route)}
    />
  );
}

/** Your settings: everyone's own page, whatever their role. */
export function YourSettings({ me }: Readonly<{ me: Me }>) {
  const p = usePrefs();
  const pages = me.menu.filter((x) => !(x.group === "Admin" && x.route !== "#/admin/approvals"));
  const groups = new Map<string, MenuPage[]>();
  for (const x of pages) {
    const group = x.route === "#/admin/approvals" ? "" : x.group ?? "";
    groups.set(group, [...(groups.get(group) ?? []), x]);
  }
  const title = (r: string) => me.menu.find((x) => x.route === r)?.title ?? r;
  const hide = (r: string, off: boolean) => setPref("hidden", off ? [...p.hidden, r] : p.hidden.filter((x) => x !== r));
  return (
    <section>
      <div className="crumb">You</div>
      <h1 className="title">Your settings</h1>
      <p className="lede">How the console looks and what your menu shows. Kept in this browser, for you only.</p>
      <Section title="Appearance" sub="System follows your Windows setting.">
        <Choice label="Theme" value={p.theme} onChange={(v) => setPref("theme", v as ThemeChoice)} options={THEME_OPTIONS} />
        <fieldset className="swatches personal">
          <legend>Colour palette</legend>
          {[[ "Organisation", "" ], ...PALETTES].map(([name, colour = ""]) => (
            <button key={name} type="button" className={`swatch${p.palette === colour ? " on" : ""}`}
              aria-pressed={p.palette === colour} onClick={() => setPref("palette", colour)}>
              <span style={{ background: colour || me.branding.colour }} aria-hidden="true" />{name}
            </button>
          ))}
        </fieldset>
      </Section>
      <InstallApp />
      <Section title="Pinned pages" sub="Pinned pages sit at the top of the menu. Pin a page with the pin by its title, or from Ctrl+K.">
        {p.pinned.length === 0 ? (
          <p className="empty">Nothing pinned yet.</p>
        ) : (
          <ul className="pinned-list">
            {p.pinned.map((r) => (
              <li key={r}>
                <a href={r}>{title(r)}</a>
                <Button size="small" appearance="subtle" onClick={() => togglePin(r)}>
                  Unpin
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section
        title="Menu"
        sub="Untick a page to leave it out of your menu. It still opens from links and Ctrl+K."
        actions={
          p.hidden.length > 0 && (
            <Button size="small" onClick={() => setPref("hidden", [])}>
              Show everything
            </Button>
          )
        }
      >
        <div className="menu-prefs">
          {[...groups.entries()].map(([g, items]) => (
            <fieldset key={g}>
              <legend>{!g || g === "Admin" ? "Work" : g}</legend>
              {items.map((x) => (
                <Checkbox key={x.route} label={x.title} checked={!p.hidden.includes(x.route)} onChange={(_, d) => hide(x.route, !d.checked)} />
              ))}
            </fieldset>
          ))}
        </div>
      </Section>
    </section>
  );
}

interface Hit {
  key: string;
  name: string;
  area: string;
  run: () => void;
  /** Extra words a page is found by, and the text of its help section. */
  words?: string;
  help?: string;
  /** Why it matched, when not by its name. */
  why?: string;
}

/** Other words people use for a page, beyond its title and its help text. */
const SYNONYMS: Record<string, string> = {
  "#/functions": "api calls requests usage load impact throttling limits service protection function list what each page does explainer",
  "#/pages": "every page list all functions directory",
  "#/security": "role access report security report privileges permissions table access create read write delete share",
  "#/datacheck": "validate validation data quality pre-run renewal membership exceptions dry run before after fetchxml flow workflow plug-in",
  "#/linked": "linked related associated records account contact children child",
  "#/azurespend": "azure cost spend billing resource group secure score defender for cloud integration logic apps functions",
  "#/doclocations": "document locations sharepoint folders documents tab broken missing moved deleted document management",
  "#/adminsecurity": "tenant security admins mfa conditional access cyber essentials service accounts flow owners tenant isolation",
  "#/codereview": "code review plug-ins plugins javascript scripts cloud flows workflows custom api connectors solution checker azure functions runtime quality",
  "#/managedenv": "managed environments governance sharing limits solution checker usage insights ip firewall protection level",
  "#/aiusage": "copilot studio agents bots ai builder credits models gen ai usage conversations authentication",
  "#/colsecurity": "column security field security profile secured columns sharing shared records principalobjectaccess poa access",
  "#/clientscript": "deprecated client script javascript js web resource xrm.page getserverurl formcontext clientglobalcontext odata 2011 upgrade",
  "#/pipelines": "pipelines deployment deploy release stage run alm power platform pipelines host",
  "#/mailboxes": "mailbox mailboxes email server-side sync synchronisation exchange approve test profile queue",
  "#/adminmode": "administration mode admin mode maintenance deployment background operations lock sign in",
  "#/storage": "free up storage clean up delete audit logs system jobs attachments trace logs bulk delete capacity",
  "#/lifecycle": "backup backups restore copy sandbox refresh environment lifecycle",
  "#/duplicates": "duplicate duplicates same name email phone merge dedupe account contact",
  "#/merge": "merge combine dedupe duplicate account contact keep",
  "#/datamodel": "erd entity relationship diagram data model explorer dictionary tables apps columns mermaid schema",
  "#/forget": "gdpr erase erasure anonymise anonymize delete personal data pii subject access dsar",
  "#/cascade": "bulk delete cascade restrict",
  "#/governance": "dlp data policy policies data loss prevention",
  "#/registrations": "app registration service principal guest secret",
  "#/servicehealth": "outage incident microsoft status",
  "#/versions": "version control history rollback last good import upgrade uninstall changelog drift",
  "#/quotas": "quota limit capacity storage throttling 429 licences allowance",
  "#/roadmap": "roadmap ai at work timeline release plan wave retirement deprecation feature coming month",
  "#/updates": "update hotfix patch microsoft version business central message center act by maintenance wave",
  "#/journeys": "cij marketing journey email segment consent domain customer insights",
  "#/vulnerabilities": "cve security patch msrc",
  "#/health": "score checklist best practice",
  "#/admin/approvals": "approve request waiting sign off",
  "#/admin/audit": "audit log history who changed",
  "#/admin/clients": "tenant customer connection",
  "#/admin/branding": "logo colour color brand",
  "#/me": "theme dark light colour pinned hidden pages appearance"
};

/** Tabs inside a page that Go to can open directly: route with ?tab=, name, the page it belongs to, other words. */
const TABS: { route: string; name: string; parent: string; words: string }[] = [
  { route: "#/health?tab=checklist", name: "Build checklist", parent: "#/health", words: "checklist build standard environment template manual confirm" },
  { route: "#/health?tab=layers", name: "Unmanaged layers", parent: "#/health", words: "layer active customisation solution managed" },
  { route: "#/health?tab=audit", name: "Auditing settings", parent: "#/health", words: "audit table column retention" },
  { route: "#/health?tab=checker", name: "Solution Checker", parent: "#/health", words: "solution checker analysis" },
  { route: "#/health?tab=synapse", name: "Synapse Link", parent: "#/health", words: "synapse fabric export data lake" },
  { route: "#/health?tab=advisor", name: "Advisor", parent: "#/health", words: "recommendation advisor" },
  { route: "#/health?tab=rules", name: "Health rules", parent: "#/health", words: "custom rule threshold" },
  { route: "#/health?tab=trend", name: "Health trend", parent: "#/health", words: "trend score over time" }
];

type GoToEnv = { id: string; name: string; kind: string; production: boolean };
/** What the Go to box needs to list its choices. */
interface HitContext { me: Me; client: string; envs: GoToEnv[]; p: ReturnType<typeof usePrefs>; route: string; onClient: (id: string) => void }

const goTo = (r: string) => () => (location.hash = r);

/** Every choice the Go to box can offer: recent and all pages, clients, environments, pin and theme actions. */
function everyHit({ me, client, envs, p, route, onClient }: HitContext, withRecent: boolean): Hit[] {
  const title = (r: string) => me.menu.find((x) => x.route === r)?.title;
  // Shell pages that aren't in a module's menu, so search finds them too.
  const extra = [...(client ? [{ route: "#/functions", title: "Functions and API calls", group: "Pages" }] : []), { route: "#/pages", title: "All pages", group: "Pages" }] as (typeof me.menu)[number][];
  const out: Hit[] = [];
  if (withRecent) for (const r of p.recent) if (title(r)) out.push({ key: "recent:" + r, name: title(r)!, area: "Recent", run: goTo(r) });
  out.push({ key: "page:#/", name: "Home", area: "All clients", run: goTo("#/") });
  for (const x of [...me.menu, ...extra]) {
    const area = x.group === "Admin" && x.route !== "#/admin/approvals" ? "Settings" : (x.group ?? "Pages");
    out.push({ key: "page:" + x.route, name: x.title, area, run: goTo(x.route), words: SYNONYMS[x.route] ?? "", help: helpText(x.route) });
  }
  if (!withRecent) for (const t of TABS) if (title(t.parent)) out.push({ key: "tab:" + t.route, name: t.name, area: title(t.parent)!, run: goTo(t.route), words: t.words });
  out.push({ key: "page:#/me", name: "Your settings", area: "You", run: goTo("#/me"), words: SYNONYMS["#/me"]!, help: helpText("#/me") });
  for (const c of me.clients) if (c.id !== client) out.push({ key: "client:" + c.id, name: c.name, area: "Clients", run: () => onClient(c.id) });
  if (title("#/overview")) for (const e of envs.filter((x) => x.kind === "dataverse")) {
    const run = () => { remember("ece.env." + client, e.id); dispatchEvent(new Event("ece-env")); };
    out.push({ key: "env:" + e.id, name: e.name + (e.production ? " (production)" : ""), area: "Environments", run });
  }
  if (title(route)) out.push({ key: "pin", name: (p.pinned.includes(route) ? "Unpin" : "Pin") + " this page: " + title(route), area: "Actions", run: () => togglePin(route) });
  for (const t of THEME_OPTIONS) if (t.value !== p.theme) out.push({ key: "theme:" + t.value, name: "Theme: " + t.label, area: "Appearance", run: () => setPref("theme", t.value) });
  return out;
}

/** Rank how well a choice matches every typed word: 0 name start, 1 name, 2 other words, 3 help text; null when it does not match. */
function matchRank(h: Hit, words: string[], text: string, q: string): [number, Hit] | null {
  const all = (s: string) => words.every((w) => s.includes(w));
  const name = (h.name + " " + h.area).toLowerCase();
  if (all(name)) return [name.startsWith(text) ? 0 : 1, h];
  if (h.words && all(name + " " + h.words)) return [2, { ...h, why: "Also called “" + q.trim() + "”" }];
  if (h.help && text.length >= 3 && all(h.help)) return [3, { ...h, why: "Mentioned in its help" }];
  return null;
}

/** Filter and order the choices for typed text, adding matching help sections. */
function rankHits(out: Hit[], q: string): Hit[] {
  const text = q.trim().toLowerCase();
  // Every word must match. Names first, then other words for the page, then its help text, then help sections.
  const words = text.split(/\s+/).filter(Boolean);
  const ranked = out.map((h) => matchRank(h, words, text, q)).filter((x): x is [number, Hit] => x !== null);
  // A page already listed stands in for its own help section.
  const shown = new Set(ranked.map(([, h]) => "help:" + (helpSummary(h.key.replace(/^page:/, ""))?.topic ?? "")));
  if (text.length >= 3) for (const s of searchHelp(words)) {
    const key = "help:" + s.id;
    if (!shown.has(key)) ranked.push([s.inTitle ? 2 : 4, { key, name: s.title, area: "Help", run: goTo("#/help/" + s.id), why: s.inTitle ? undefined : "Help topic" }]);
  }
  return ranked.sort((a, b) => a[0] - b[0]).map(([, h]) => h).slice(0, 40);
}

/**
 * Ctrl+K (or / when not typing): go to a page, client or environment, or pin this page, or change
 * light and dark. Type, arrows to move, Enter to go, Esc to close.
 */
export function GoTo({ me, client, onClient, open, setOpen }: Readonly<{ me: Me; client: string; onClient: (id: string) => void; open: boolean; setOpen: (open: boolean) => void }>) {
  const p = usePrefs();
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const [envs, setEnvs] = useState<GoToEnv[]>([]);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const key = (e: globalThis.KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && (/^(input|textarea|select)$/i.test(e.target.tagName) || e.target.isContentEditable);
      if ((e.key === "k" && (e.ctrlKey || e.metaKey)) || (e.key === "/" && !typing)) {
        e.preventDefault();
        setOpen(true);
      }
    };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, [setOpen]);
  useEffect(() => {
    if (!open) return;
    setQ("");
    setAt(0);
    if (client) api<typeof envs>("/api/admin/environments").then(setEnvs, () => setEnvs([]));
    else setEnvs([]);
  }, [open, client]);
  const route = (location.hash || "#/").split("?")[0] ?? "#/";
  const hits = useMemo<Hit[]>(() => {
    const out = everyHit({ me, client, envs, p, route, onClient }, !q.trim());
    return q.trim() ? rankHits(out, q) : out.slice(0, 40);
  }, [q, me, client, envs, p, route, onClient]);
  const pick = (h: Hit | undefined) => {
    if (!h) return;
    setOpen(false);
    h.run();
  };
  const key = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown") (e.preventDefault(), setAt((a) => Math.min(hits.length - 1, a + 1)));
    else if (e.key === "ArrowUp") (e.preventDefault(), setAt((a) => Math.max(0, a - 1)));
    else if (e.key === "Enter") { e.preventDefault(); pick(hits[at]); }
  };
  return (
    <Dialog open={open} onOpenChange={(_, d) => setOpen(d.open)}>
      <DialogSurface className="goto" aria-label="Go to a page, client or environment">
        <Input
          ref={input}
          autoFocus
          contentBefore={<Search20Regular />}
          placeholder="Go to a page, client or environment…"
          value={q}
          onChange={(_, d) => (setQ(d.value), setAt(0))}
          onKeyDown={key}
          aria-controls="goto-list"
          aria-activedescendant={hits[at] ? `goto-${at}` : undefined}
          role="combobox"
          aria-expanded
        />
        <ul id="goto-list" role="listbox" className="goto-list" aria-label="Results">
          {hits.length === 0 && <li className="empty">Nothing matches “{q}”.</li>}
          {hits.map((h, i) => (
            <li key={h.key} id={`goto-${i}`} role="option" aria-selected={i === at} className={i === at ? "on" : ""} onMouseEnter={() => setAt(i)} onClick={() => pick(h)}>
              <span>{h.name}{h.why && <span className="goto-why"> · {h.why}</span>}</span>
              <span className="goto-area">{h.area}</span>
            </li>
          ))}
        </ul>
        <p className="fine">↑ ↓ to move · Enter to go · Esc to close</p>
      </DialogSurface>
    </Dialog>
  );
}
