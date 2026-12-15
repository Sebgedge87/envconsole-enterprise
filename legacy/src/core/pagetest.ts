import { join } from "node:path";
import type { EnvConfig } from "./config.js";
import type { Store } from "./store.js";
import { dataHome } from "./secure.js";

/**
 * The page-open test: opens real Dynamics 365 pages in Microsoft Edge on your own PC, a few times each,
 * and times how long each takes until it's ready to use (a form with its record loaded, a view with its
 * grid, an app's home page). It only opens pages: it never clicks, types or saves. Results are kept by
 * month beside the Application Insights figures on Usage & performance.
 *
 * It needs `playwright-core` (`npm install playwright-core`, no browser download: it drives the Edge
 * already installed). The first run opens a visible Edge window to sign in; the sign-in is kept in a
 * browser profile in the console's data folder, so later runs open without a window.
 */

/** One page to open. */
export interface PageTarget {
  kind: "form" | "view" | "app" | "url";
  /** What the page is, in words ("Contact form", "Active contacts view"). */
  name: string;
  url: string;
}

/** What opening one page once measured. */
export interface PageOpen {
  /** Milliseconds from starting to open the page until it was ready. */
  ms?: number;
  /** Milliseconds spent waiting for the Dataverse Web API while it opened. */
  dataMs?: number;
  error?: string;
}

/** The browser the test drives (Edge through Playwright, or a stand-in in tests). */
export interface TestBrowser {
  /** Opens a page, waits until it's ready, and says how long it took. Never clicks or types. */
  open(target: PageTarget): Promise<PageOpen>;
  close(): Promise<void>;
}

/** One page's result over its runs. */
export interface PageResult {
  target: PageTarget;
  runs: PageOpen[];
  /** Average and median of the runs that worked; the first run is also shown on its own (a cold start). */
  avgMs?: number;
  medianMs?: number;
  firstMs?: number;
  dataAvgMs?: number;
  errors: string[];
}

/** One test: when, where, and each page's result. */
export interface PageTest {
  at: string;
  env: string;
  envUrl: string;
  runsEach: number;
  results: PageResult[];
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOGICAL = /^[a-z][a-z0-9_]{0,63}$/;

/** What to test in an environment: a table's form (for one record) and view, an app, or other addresses. */
export interface TestChoice {
  table?: string;
  record?: string;
  app?: string;
  urls?: string[];
}

/**
 * The pages to open for a choice. Forms need a record (its ID); a table on its own gives its default view.
 * Other addresses must be on the environment's own host or a Power Pages or Business Central address.
 */
export function pageTargets(env: EnvConfig, c: TestChoice): PageTarget[] {
  const base = env.url.replace(/\/+$/, "");
  const app = c.app ? (GUID.test(c.app) ? `&appid=${c.app}` : undefined) : "";
  if (app === undefined) throw new Error("The app must be its ID (a GUID): open the app and copy appid= from the address.");
  const out: PageTarget[] = [];
  if (c.table) {
    const t = c.table.trim().toLowerCase();
    if (!LOGICAL.test(t)) throw new Error("The table must be its logical name, such as contact or account.");
    if (c.record) {
      const id = c.record.trim().replace(/[{}]/g, "");
      if (!GUID.test(id)) throw new Error("The record must be its ID (a GUID): open the record and copy id= from the address.");
      out.push({ kind: "form", name: `${t} form`, url: `${base}/main.aspx?pagetype=entityrecord&etn=${t}&id=${id}${app}` });
    }
    out.push({ kind: "view", name: `${t} view`, url: `${base}/main.aspx?pagetype=entitylist&etn=${t}${app}` });
  }
  if (c.app && !c.table) out.push({ kind: "app", name: "App home", url: `${base}/main.aspx?appid=${c.app}` });
  for (const raw of c.urls ?? []) {
    let u: URL;
    try { u = new URL(raw); } catch { throw new Error(`${raw} isn't a web address.`); }
    const ok = u.protocol === "https:" && (u.host === new URL(base).host || /\.(powerappsportals\.com|powerpages\.microsoft\.com|businesscentral\.dynamics\.com)$/i.test(u.host));
    if (!ok) throw new Error(`${u.host} isn't this environment, a Power Pages site or Business Central.`);
    out.push({ kind: "url", name: u.pathname === "/" ? u.host : `${u.host}${u.pathname}`, url: u.toString() });
  }
  if (!out.length) throw new Error("Choose a table (and a record for its form), an app, or an address to open.");
  if (out.length > 10) throw new Error("Test up to 10 pages at a time.");
  return out;
}

const avg = (xs: number[]) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : undefined);
function median(xs: number[]): number | undefined {
  if (!xs.length) return undefined;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return Math.round(s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2);
}

/**
 * Opens each page `runs` times (1-10) and works out the average, median and first open. A page that
 * fails is noted and the others still run. Only opens pages.
 *
 * Called by: the usage test route (server/routes/usage.ts) and `pcx usage test`.
 */
export async function pageOpenTest(env: EnvConfig, targets: PageTarget[], browser: TestBrowser, o: { runs?: number; now?: Date; onStep?: (text: string) => void } = {}): Promise<PageTest> {
  const runs = Math.min(10, Math.max(1, Math.round(o.runs ?? 3)));
  const results: PageResult[] = [];
  try {
    for (const target of targets) {
      const opens: PageOpen[] = [];
      for (let i = 0; i < runs; i++) {
        o.onStep?.(`Opening ${target.name} (${i + 1} of ${runs})…`);
        opens.push(await browser.open(target).catch((e: Error) => ({ error: e.message.split("\n")[0] })));
        // A page that can't open won't open on the next try either.
        if (opens.at(-1)!.error && i === 0) break;
      }
      const good = opens.filter((r) => r.ms !== undefined).map((r) => r.ms!);
      results.push({
        target, runs: opens,
        avgMs: avg(good), medianMs: median(good), firstMs: opens[0]?.ms,
        dataAvgMs: avg(opens.filter((r) => r.dataMs !== undefined).map((r) => r.dataMs!)),
        errors: [...new Set(opens.filter((r) => r.error).map((r) => r.error!))]
      });
    }
  } finally {
    await browser.close().catch(() => undefined);
  }
  return { at: (o.now ?? new Date()).toISOString(), env: env.name, envUrl: env.url, runsEach: runs, results };
}

const host = (url: string) => new URL(url).host.toLowerCase();
const collection = (url: string) => `perf|test|${host(url)}`;
/** How many tests are kept per month. */
export const TESTS_KEPT = 50;

/** Keeps a test with the month's others (the newest first). */
export async function saveTest(store: Store, t: PageTest): Promise<void> {
  const month = t.at.slice(0, 7);
  const kept = (await store.getRecord<{ tests: PageTest[] }>(collection(t.envUrl), month))?.tests ?? [];
  await store.putRecord(collection(t.envUrl), month, { tests: [t, ...kept].slice(0, TESTS_KEPT) });
}

/** The tests kept for an environment, newest first, over the last few months. */
export async function keptTests(store: Store, envUrl: string, months = 3): Promise<PageTest[]> {
  const recs = await store.listRecords<{ tests: PageTest[] }>(collection(envUrl), 36);
  return recs.sort((a, b) => b.id.localeCompare(a.id)).slice(0, months).flatMap((r) => r.data.tests ?? []).sort((a, b) => b.at.localeCompare(a.at));
}

/** The browser profile the test signs in with (kept per client, in its data folder). */
export const profileDir = () => join(dataHome(), "edge-profile");

/** Loads Playwright: playwright-core (preferred, no browsers downloaded) or playwright. */
async function loadPlaywright(): Promise<{ chromium: { launchPersistentContext: (dir: string, o: Record<string, unknown>) => Promise<any> } }> {
  for (const name of ["playwright-core", "playwright"]) {
    try { return await import(name); } catch { /* try the next */ }
  }
  throw new Error("The page-open test needs Playwright: run npm install playwright-core in the console's folder (it uses the Edge already installed; nothing else is downloaded).");
}

/** True when the page is a Microsoft sign-in page rather than the one asked for. */
const isSignIn = (url: string) => /login\.microsoftonline\.com|login\.live\.com|login\.windows\.net/i.test(url);

/**
 * Microsoft Edge through Playwright, with the console's own browser profile. When the profile isn't
 * signed in, a visible window opens for you to sign in (up to 5 minutes), then the test carries on.
 * `channel` and `executablePath` are for tests and other machines; on Windows, Edge is found by itself.
 */
export async function edgeBrowser(o: { headless?: boolean; channel?: string; executablePath?: string; dir?: string } = {}): Promise<TestBrowser> {
  const { chromium } = await loadPlaywright();
  const dir = o.dir ?? profileDir();
  const launch = (headless: boolean) => chromium.launchPersistentContext(dir, { headless, ...(o.executablePath ? { executablePath: o.executablePath } : { channel: o.channel ?? "msedge" }), viewport: { width: 1440, height: 900 } });
  let ctx = await launch(o.headless !== false);
  let signedIn = false;
  return {
    async open(target) {
      let page = await ctx.newPage();
      try {
        const started = Date.now();
        await page.goto(target.url, { waitUntil: "domcontentloaded", timeout: 120_000 });
        if (isSignIn(page.url())) {
          if (signedIn) throw new Error("Microsoft asked to sign in again.");
          // Sign in once in a window you can see, then open the page again (the time to sign in isn't counted).
          await page.close();
          await ctx.close();
          ctx = await launch(false);
          page = await ctx.newPage();
          await page.goto(target.url, { waitUntil: "domcontentloaded", timeout: 120_000 });
          await page.waitForURL((u: URL) => !isSignIn(u.toString()), { timeout: 300_000 }).catch(() => { throw new Error("Not signed in: the sign-in window was closed or took more than 5 minutes."); });
          signedIn = true;
          await page.close();
          page = await ctx.newPage();
          return await timeOpen(page, target, Date.now());
        }
        signedIn = true;
        return await timeOpen(page, target, started, true);
      } finally {
        await page.close().catch(() => undefined);
      }
    },
    async close() { await ctx.close(); }
  };
}

/**
 * Waits until the page is ready, and reads how long the Web API calls took. Model-driven forms are ready
 * when the record is loaded; views when the grid has drawn; other pages when the network is quiet.
 */
async function timeOpen(page: any, target: PageTarget, started: number, already = false): Promise<PageOpen> {
  if (!already) await page.goto(target.url, { waitUntil: "domcontentloaded", timeout: 120_000 });
  const ready = target.kind === "form"
    ? () => { const x = (globalThis as any).Xrm; return !!x?.Page?.data?.entity?.getId?.() && !document.querySelector("[data-id='loadingIndicator'], .progressDotContainer"); }
    : target.kind === "view"
      ? () => !!document.querySelector("[role='grid'] [role='row'], [data-id='grid-container'] [role='row']") && !document.querySelector(".progressDotContainer")
      : target.kind === "app"
        ? () => !!document.querySelector("[data-id='navbar-container'], #navbar, [role='navigation']") && !document.querySelector(".progressDotContainer")
        : null;
  if (ready) await page.waitForFunction(ready, undefined, { timeout: 120_000, polling: 100 });
  else await page.waitForLoadState("networkidle", { timeout: 120_000 });
  const ms = Date.now() - started;
  const dataMs = await page.evaluate(() => {
    const api = performance.getEntriesByType("resource").filter((e) => e.name.includes("/api/data/")) as PerformanceResourceTiming[];
    return api.length ? Math.round(api.reduce((t, e) => t + e.duration, 0)) : undefined;
  }).catch(() => undefined);
  return { ms, dataMs };
}
