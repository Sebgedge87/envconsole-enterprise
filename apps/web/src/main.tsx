import { PendingWork, ReadyDownloads, Toasts } from "./progress.js";
import { Help, helpLink } from "./help.js";
import { Reports } from "./reports.js";
import { AllPages } from "./allpages.js";
import { FunctionsPage } from "./functions.js";
/**
 * The web shell: header with the client switcher, a menu built from the modules' manifests (only
 * pages the person may open, for features the client has), and one white panel for the page.
 * Fluent UI React v9 for controls; the soft shell look from design direction 01.
 */
import { Menu as WorkspaceMenu, MenuTrigger, MenuPopover, MenuList, MenuItemRadio, Button, FluentProvider, MessageBar, MessageBarBody, OverlayDrawer, DrawerBody, DrawerHeader, DrawerHeaderTitle, Spinner } from "@fluentui/react-components";
import { Alert20Regular, MegaphoneLoud20Regular, DataPie20Regular, ArrowCircleUp20Regular, Timeline20Regular, BranchRequest20Regular, MailArrowForward20Regular, Globe20Regular, Warning20Regular, QuestionCircle20Regular, DocumentArrowDown20Regular, HeartPulse20Regular, Pin20Regular, Search20Regular, ArrowLeft20Regular, Apps20Regular, Settings20Regular, Checkmark20Regular, DataUsage20Regular, Key20Regular, Flow20Regular, Braces20Regular, PersonLock20Regular, Building20Regular, Dismiss20Regular, History20Regular, Home20Regular, Navigation20Regular, PaintBrush20Regular, People20Regular, Receipt20Regular, ShieldPerson20Regular, Document20Regular, Clock20Regular, Pulse20Regular, Box20Regular, AppGeneric20Regular, ArrowSwap20Regular, BranchCompare20Regular, Rocket20Regular, CalendarLtr20Regular, CalendarClock20Regular, DatabaseSearch20Regular, BranchFork20Regular, DatabaseLink20Regular, LockClosed20Regular, ArrowCounterclockwise20Regular, DeleteDismiss20Regular, PersonDelete20Regular, Link20Regular, TaskListSquareLtr20Regular, PersonSwap20Regular, ShieldKeyhole20Regular, PersonSettings20Regular, DocumentSearch20Regular, Gauge20Regular, CalendarError20Regular, AppsList20Regular, ChevronDown16Regular, ChevronRight16Regular, Bot20Regular, ShieldCheckmark20Regular, FolderLink20Regular, Money20Regular } from "@fluentui/react-icons";
import { StrictMode, useCallback, useEffect, useMemo, useState, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { startInstallable } from "./install.js";
import { api, ApiError, currentClientId, remember, remembered, setClient, type Me, type MenuPage } from "./api.js";
import { Home } from "./overview.js";
import { PAGES, type PageProps } from "./pages.js";
import { ClientSwitcher } from "./clientAccess.js";
import { MODULE_PAGES } from "./modules.js";
import { accentColours, brandThemes } from "./brandtheme.js";
import { ExecutivePage } from "./executive.js";
import { onBrand } from "../../../platform/branding/colour.js";
import { GoTo, YourSettings, noteRecent, usePrefs, type ThemeChoice } from "./prefs.js";
import { PersonMenu } from "./person.js";

const ICONS: Record<string, ReactElement> = {
  "#/admin/clients": <Building20Regular />,
  "#/admin/roles": <ShieldPerson20Regular />,
  "#/admin/people": <People20Regular />,
  "#/admin/modules": <Apps20Regular />,
  "#/admin/branding": <PaintBrush20Regular />,
  "#/admin/schedules": <CalendarClock20Regular />,
  "#/admin/audit": <History20Regular />,
  "#/admin/billing": <Receipt20Regular />,
  "#/admin/approvals": <Checkmark20Regular />,
  "#/overview": <Apps20Regular />,
  "#/help": <QuestionCircle20Regular />,
  "#/reports": <DocumentArrowDown20Regular />,
  "#/exec": <Gauge20Regular />,
  "#/health": <HeartPulse20Regular />,
  "#/capacity": <DataUsage20Regular />,
  "#/jobs": <Clock20Regular />,
  "#/runs": <Pulse20Regular />,
  "#/solutions": <Box20Regular />,
  "#/appsfeatures": <AppGeneric20Regular />,
  "#/envcompare": <ArrowSwap20Regular />,
  "#/solutioncompare": <BranchCompare20Regular />,
  "#/readiness": <Rocket20Regular />,
  "#/whatchanged": <CalendarLtr20Regular />,
  "#/monthly": <DocumentArrowDown20Regular />,
  "#/alerts": <Alert20Regular />,
  "#/delivery": <MailArrowForward20Regular />,
  "#/risks": <Warning20Regular />,
  "#/investigate": <Search20Regular />,
  "#/supportview": <DatabaseSearch20Regular />,
  "#/dependencies": <BranchFork20Regular />,
  "#/datamodel": <DatabaseLink20Regular />,
  "#/cascade": <DeleteDismiss20Regular />,
  "#/forget": <PersonDelete20Regular />,
  "#/linked": <Link20Regular />,
  "#/duplicates": <Link20Regular />,
  "#/merge": <ArrowSwap20Regular />,
  "#/lifecycle": <ArrowCounterclockwise20Regular />,
  "#/storage": <DeleteDismiss20Regular />,
  "#/adminmode": <LockClosed20Regular />,
  "#/mailboxes": <MailArrowForward20Regular />,
  "#/pipelines": <Rocket20Regular />,
  "#/clientscript": <Braces20Regular />,
  "#/colsecurity": <ShieldKeyhole20Regular />,
  "#/aiusage": <Bot20Regular />,
  "#/managedenv": <ShieldCheckmark20Regular />,
  "#/codereview": <DocumentSearch20Regular />,
  "#/adminsecurity": <ShieldPerson20Regular />,
  "#/doclocations": <FolderLink20Regular />,
  "#/azurespend": <Money20Regular />,
  "#/datacheck": <TaskListSquareLtr20Regular />,
  "#/handover": <PersonSwap20Regular />,
  "#/security": <ShieldKeyhole20Regular />,
  "#/usersettings": <PersonSettings20Regular />,
  "#/auditexplorer": <DocumentSearch20Regular />,
  "#/usage": <Gauge20Regular />,
  "#/powerpages": <Globe20Regular />,
  "#/expiring": <CalendarError20Regular />,
  "#/journeys": <MegaphoneLoud20Regular />,
  "#/quotas": <DataPie20Regular />,
  "#/updates": <ArrowCircleUp20Regular />,
  "#/roadmap": <Timeline20Regular />,
  "#/versions": <BranchRequest20Regular />,
  "#/servicehealth": <HeartPulse20Regular />,
  "#/governance": <Key20Regular />,
  "#/registrations": <Key20Regular />,
  "#/licences": <Key20Regular />,
  "#/components": <Flow20Regular />,
  "#/variables": <Braces20Regular />,
  "#/roles": <PersonLock20Regular />
};

function useHash(): string {
  const [hash, setHash] = useState(() => location.hash || "#/");
  useEffect(() => {
    const on = () => setHash(location.hash || "#/");
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  return hash === "#/?client" ? "#/overview" : hash;
}

/** The colour before the organisation's branding has loaded (Navy, the default). */
const BOOT_COLOUR = "#1b3a5c";

/** Applies the person's light or dark choice to the page, and says whether the page is dark now. */
function useDark(choice: ThemeChoice): boolean {
  const q = useMemo(() => matchMedia("(prefers-color-scheme: dark)"), []);
  const [system, setSystem] = useState(q.matches);
  useEffect(() => {
    const on = () => setSystem(q.matches);
    q.addEventListener("change", on);
    return () => q.removeEventListener("change", on);
  }, [q]);
  useEffect(() => {
    if (choice === "system") delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = choice;
  }, [choice]);
  return choice === "slate" || choice === "dark" || (choice === "system" && system);
}

function useNarrow(): boolean {
  const q = useMemo(() => matchMedia("(max-width: 760px)"), []);
  const [n, setN] = useState(q.matches);
  useEffect(() => {
    const on = () => setN(q.matches);
    q.addEventListener("change", on);
    return () => q.removeEventListener("change", on);
  }, [q]);
  return n;
}

/** Admin pages live behind the Settings button, not in the work menu; Approvals is available to everyone with client access, so it stays. */
const isSettings = (p: MenuPage) => p.group === "Admin" && p.route !== "#/admin/approvals";
const inSettingsArea = (hash: string) => hash === "#/admin" || (hash.startsWith("#/admin/") && hash.split("?")[0] !== "#/admin/approvals");

/** How many requests wait for a decision for the chosen client, read again when the page changes or an approval is decided. */
function useWaiting(show: boolean, hash: string): number {
  const [n, setN] = useState(0);
  const client = currentClientId();
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const on = () => setTick((t) => t + 1);
    addEventListener("ece-approvals", on);
    return () => removeEventListener("ece-approvals", on);
  }, []);
  useEffect(() => {
    if (!show || !client) return setN(0);
    let live = true;
    api<{ waiting: number }>("/api/admin/approvals/waiting")
      .then((r) => live && setN(r.waiting))
      .catch(() => live && setN(0));
    return () => {
      live = false;
    };
  }, [show, client, hash, tick]);
  return n;
}

/** Moves the page back to the top (the panel scrolls on wide screens, the window on narrow ones). */
function toTop(): void {
  document.getElementById("main")?.scrollTo({ top: 0 });
  scrollTo({ top: 0 });
}

const FOLDS = "ece.navOpen";
/** Which menu groups the person opened or closed, remembered in this browser. */
function useFolds(): [Record<string, boolean>, (group: string, open: boolean) => void] {
  const [folds, setFolds] = useState<Record<string, boolean>>(() => {
    try { return JSON.parse(remembered(FOLDS) ?? "{}") as Record<string, boolean>; } catch { return {}; }
  });
  const set = (group: string, open: boolean) => setFolds((f) => {
    const next = { ...f, [group]: open };
    remember(FOLDS, JSON.stringify(next));
    return next;
  });
  return [folds, set];
}

function Menu({ pages, hash, settings, onPick, more = [] }: Readonly<{ pages: MenuPage[]; hash: string; settings: boolean; onPick?: () => void; more?: { route: string; title: string; icon: ReactElement }[] }>) {
  const route = hash.split("?")[0];
  const prefs = usePrefs();
  const waiting = useWaiting(pages.some((p) => p.route === "#/admin/approvals"), hash);
  const [folds, setFold] = useFolds();
  const item = (r: string, title: string, icon: ReactElement) => (
    <a key={r} href={r} className={`nav-item${route === r ? " on" : ""}`} aria-current={route === r ? "page" : undefined} onClick={() => { if (route === r) { toTop(); } onPick?.(); }}>
      {icon}
      <span>{title}</span>
      {r === "#/admin/approvals" && waiting > 0 && (
        <span className="nav-count" aria-label={`${waiting} waiting`}>
          {waiting}
        </span>
      )}
    </a>
  );
  if (settings)
    return (
      <nav aria-label="Settings" className="nav">
        {item("#/", "Back to the console", <ArrowLeft20Regular />)}
        <div className="nav-group">
          <div className="nav-label">Settings</div>
          {pages.filter(isSettings).map((p) => item(p.route, p.title, ICONS[p.route] ?? <Document20Regular />))}
        </div>
      </nav>
    );
  const groups = new Map<string, MenuPage[]>();
  // Pages hidden in Your settings stay out of the menu, except the one open now.
  for (const p of pages.filter((x) => !isSettings(x) && (!prefs.hidden.includes(x.route) || x.route === route))) {
    const g = p.route === "#/admin/approvals" ? "" : (p.group ?? "");
    groups.set(g, [...(groups.get(g) ?? []), p]);
  }
  const top = groups.get("") ?? [];
  const pinned = prefs.pinned.map((r) => pages.find((p) => p.route === r)).filter((p): p is MenuPage => !!p);
  groups.delete("");
  return (
    <nav aria-label="Menu" className="nav">
      {item("#/", "Home", <Home20Regular />)}
      {top.map((p) => item(p.route, p.title, ICONS[p.route] ?? <Document20Regular />))}
      {pinned.length > 0 && (
        <div className="nav-group">
          <div className="nav-label">Pinned</div>
          {pinned.map((p) => item(p.route, p.title, <Pin20Regular />))}
        </div>
      )}
      {[...groups.entries()].map(([g, list]) => {
        // Folded unless it holds the open page or the person opened it; their choice is remembered.
        const here = list.some((p) => p.route === route);
        const open = here || (folds[g] ?? false);
        return (
          <div key={g} className="nav-group">
            <button type="button" className="nav-label nav-fold" aria-expanded={open} disabled={here} onClick={() => setFold(g, !open)}>
              <ChevronRight16Regular aria-hidden="true" className="chev" />
              <span>{g}</span>
              {!open && <span className="nav-n">{list.length}</span>}
            </button>
            {open && list.map((p) => item(p.route, p.title, ICONS[p.route] ?? <Document20Regular />))}
          </div>
        );
      })}
      {more.length > 0 && (
        <div className="nav-group nav-more">
          <div className="nav-label">More</div>
          {more.map((m) => item(m.route, m.title, m.icon))}
        </div>
      )}
    </nav>
  );
}

function App() {
  const hash = useHash();
  const prefs = usePrefs();
  const dark = useDark(prefs.theme);
  const [goTo, setGoTo] = useState(false);
  useEffect(() => noteRecent(hash.split("?")[0] ?? "#/"), [hash]);
  // A new page always starts at the top; a change to its query (a help topic, a filter) doesn't move it.
  useEffect(toTop, [hash.split("?")[0]]);
  const narrow = useNarrow();
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<string>("");
  const [client, setClientState] = useState<string>(() => {
    const c = remembered("ece.client") ?? "";
    setClient(c || null);
    return c;
  });
  const [drawer, setDrawer] = useState(false);

  const load = useCallback(async (c: string) => {
    setClient(c || null);
    try {
      const m = await api<Me>("/api/me",{client:c}).catch(async e=>{
        if (!c || !(e instanceof ApiError) || e.status!==403) throw e;
        return api<Me>("/api/me",{client:""});
      });
      if ((currentClientId()??"")!==c) return;
      if (c && !m.clients.some((x) => x.id === c)) {
        setClient(null);
        setClientState("");
        remember("ece.client","");
        setMe(m);
      } else setMe(m);
      setError("");
    } catch (e) {
      if ((currentClientId()??"")!==c) return;
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    void load(client);
  }, [client, load]);

  const pick = (id: string) => {
    // The header must be right before the pages for the new client render and fetch their data.
    setClient(id || null);
    remember("ece.client", id);
    if (id) {
      let recent: string[] = [];
      try {
        recent = JSON.parse(remembered("ece.recentClients") ?? "[]") as string[];
      } catch {
        recent = [];
      }
      remember("ece.recentClients", JSON.stringify([id, ...recent.filter((x) => x !== id)].slice(0, 5)));
    }
    setClientState(id);
  };

  const valueFor3 = () => {
    if (prefs.theme === "slate" || prefs.theme === "sepia") return prefs.theme;
    if (dark) return "dark";
    return "light";
  };
  if (!me)
    return (
      <FluentProvider theme={brandThemes(BOOT_COLOUR)[valueFor3()]}>
        <div className="boot">
        {error ? (
          <MessageBar intent="error">
            <MessageBarBody>{error}</MessageBarBody>
          </MessageBar>
        ) : (
          <Spinner label="Opening the console…" />
        )}
        </div>
      </FluentProvider>
    );

  const b = prefs.palette
    ? { ...me.branding, colour: prefs.palette, level: me.branding.level === "neutral" ? "tinted" : me.branding.level }
    : me.branding;
  const settingsPages = me.isAdmin ? me.menu.filter(isSettings) : [];
  const route = hash.split("?")[0]!;
  const workspaceGroups = ["Tenant", "Business Central", "SharePoint", "Azure", "Assistant & MCP"];
  const pageGroup = me.menu.find(p => p.route === route)?.group;
  const workspace = workspaceGroups.find(g => g === pageGroup) ?? "Power Platform";
  const workspaces = [{ label: "Power Platform", value: "#/overview" }];
  for (const group of workspaceGroups) {
    const first = me.menu.find(p => p.group === group);
    if (first) workspaces.push({ label: group, value: first.route });
  }
  const workspacePages = me.menu.filter(p => {
    if (isSettings(p)) return me.isAdmin;
    if (workspace !== "Power Platform") return p.group === workspace;
    return !workspaceGroups.includes(p.group ?? "");
  });
  // Everything else the person can open, so nothing is only behind the workspace switch or the profile menu.
  const more = [
    { route: "#/pages", title: "All pages", icon: <Apps20Regular /> },
    { route: "#/functions", title: "Functions and API calls", icon: <DataUsage20Regular /> },
    ...(settingsPages[0] ? [{ route: settingsPages[0].route, title: "Settings", icon: <Settings20Regular /> }] : [])
  ];
  const changeClient = (id: string) => {
    pick(id);
    location.hash = id ? "#/overview" : "#/";
  };
  const settings = inSettingsArea(hash) && settingsPages.length > 0;
  // #/admin on its own opens the first settings page the person can see.
  if (hash === "#/admin" && settingsPages[0]) location.replace(settingsPages[0].route);
  let page;
  if (route === "#/exec") page = { component: (p: PageProps) => <ExecutivePage {...p} pick={pick} /> };
  else if (route === "#/pages") page = { component: (p: PageProps) => <AllPages me={p.me} groups={workspaceGroups} icons={ICONS} /> };
  else if (route === "#/functions") page = { component: FunctionsPage };
  else if (route.startsWith("#/help")) page = { component: Help };
  else if (hash.split("?")[0] === "#/reports") page = { component: Reports };
  else page = PAGES[hash.split("?")[0] as string] ?? MODULE_PAGES[hash.split("?")[0] as string];
  const allowed = hash === "#/" || route === "#/pages" || route === "#/functions" || route.startsWith("#/help/") || workspacePages.some(p => p.route === route);
  const Page = page && allowed ? page.component : null;
  const initials = b.productName.split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase();

  const content = () => {
    if (hash === "#/" || hash === "#/overview") return <Home key={client} me={me} client={client} pick={pick} detail={hash === "#/overview"} />;
    if (hash === "#/me") return <YourSettings me={me} />;
    if (Page) return <Page key={client + route} me={me} client={client} reload={() => load(client)} />;
    return <NotHere />;
  };
  const valueFor = () => {
    if (prefs.theme === "slate") return "color-mix(in srgb, " + b.colour + " 18%, white)";
    if (prefs.theme === "sepia") return "color-mix(in srgb, " + b.colour + " 70%, black)";
    return accentColours(b.colour)[dark ? "dark" : "light"];
  };
  const valueFor2 = () => {
    if (prefs.theme === "slate" || prefs.theme === "sepia") return prefs.theme;
    if (dark) return "dark";
    return "light";
  };
  return (
    <FluentProvider theme={brandThemes(b.colour)[valueFor2()]} style={{ ["--brand" as string]: b.colour, ["--on-brand" as string]: onBrand(b.colour), ["--link" as string]: valueFor() }}>
      <PendingWork/>
      <Toasts/>
      <div className={`shell lvl-${b.level}`}>
      <a className="skip" href="#main">Skip to the page</a>
      <header className="top">
        <a href="#/" className="brand">
          {b.logo ? <img src={b.logo} alt="" className="logo" /> : <span className="logo mark" aria-hidden="true">{initials}</span>}
          <span className="product">{b.productName}</span>
        </a>
        {narrow && <Button appearance="subtle" className="menubtn" icon={<Navigation20Regular />} aria-label="Open the menu" onClick={() => setDrawer(true)} />}
        <button type="button" className="searchbtn" onClick={() => setGoTo(true)} aria-haspopup="dialog" aria-keyshortcuts="Control+K /" aria-label="Go to a page or environment… (Ctrl K)">
          <Search20Regular aria-hidden="true" />
          <span className="searchbtn-text">Go to a page or environment…</span>
          <kbd>Ctrl K</kbd>
        </button>
        <div className="workspace-controls">
          <ClientSwitcher me={me} value={client} onChange={changeClient} />
          {client && workspaces.length > 1 && <WorkspaceMenu checkedValues={{ workspace: [workspace] }} positioning="below-end">
            <MenuTrigger disableButtonEnhancement>
              <button type="button" className="tenantbtn workspacebtn" aria-label={`Area: ${workspace}. Switch area`} title="Switch area">
                <AppsList20Regular aria-hidden="true" /><span className="tenant-name">{workspace}</span><ChevronDown16Regular aria-hidden="true" className="chev" />
              </button>
            </MenuTrigger>
            <MenuPopover><MenuList aria-label="Areas">
              {workspaces.map(w => <MenuItemRadio key={w.value} name="workspace" value={w.label}
                onClick={() => { setDrawer(false); location.hash = w.value; }}>{w.label}</MenuItemRadio>)}
            </MenuList></MenuPopover>
          </WorkspaceMenu>}
        </div>
        <PersonMenu me={me} on={hash === "#/me"} canSignOut={me.menu.some((p) => p.route === "#/admin/clients")} clientName={me.clients.find((c) => c.id === client)?.name} clientKey={client} reload={() => void load(client)} />
        <GoTo me={me} client={client} onClient={changeClient} open={goTo} setOpen={setGoTo} />
      </header>
      <div className="body">
        {narrow ? (
          <OverlayDrawer open={drawer} onOpenChange={(_, d) => setDrawer(d.open)}>
            <DrawerHeader>
              <DrawerHeaderTitle action={<Button appearance="subtle" aria-label="Close the menu" icon={<Dismiss20Regular />} onClick={() => setDrawer(false)} />}>{settings ? "Settings" : b.productName}</DrawerHeaderTitle>
            </DrawerHeader>
            <DrawerBody>
              <Menu pages={workspacePages} hash={hash} settings={settings} more={more} onPick={() => setDrawer(false)} />
            </DrawerBody>
          </OverlayDrawer>
        ) : (
          <Menu pages={workspacePages} hash={hash} settings={settings} more={more} />
        )}
        <main id="main" className="panel" tabIndex={-1}>
          {!route.startsWith("#/help") && me.menu.some((p) => p.route === "#/help") && (
            <Button as="a" className="page-help" appearance="subtle" size="small" icon={<QuestionCircle20Regular />} href={helpLink(hash)}>Help</Button>
          )}
          <ReadyDownloads />
          {error && (
            <MessageBar intent="error">
              <MessageBarBody>{error}</MessageBarBody>
            </MessageBar>
          )}
          {content()}
        </main>
      </div>
      </div>
    </FluentProvider>
  );
}

function NotHere() {
  return (
    <section>
      <h1 className="title">There's nothing here</h1>
      <p className="lede">The page doesn't exist, or it isn't available to you or this client.</p>
      <a href="#/">Go to Home</a>
    </section>
  );
}

startInstallable();
createRoot(document.getElementById("root") as HTMLElement).render(
  <StrictMode>
    <App />
  </StrictMode>
);
