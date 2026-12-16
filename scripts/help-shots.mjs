// Takes a screenshot of each page that has a help topic, from the fictional demo only (never a real
// client), and saves apps/web/help/<topic>.jpg for the Help pages. Needs Playwright with Chromium.
// Run: npm run help-shots
import { spawn } from "node:child_process";
import { mkdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require("playwright")); } catch { ({ chromium } = await import("/opt/node-tools/node_modules/playwright/index.js").then((m) => m.default ?? m)); }

const PORT = 4851;
const base = `http://127.0.0.1:${PORT}`;
// The route -> topic map, read from the Help page's source so it can't drift.
const src = await readFile("apps/web/src/help.tsx", "utf8");
const topics = [...src.matchAll(/^\s+"(#\/[^"]*)": "([a-z0-9-]+)",?$/gm)].map((m) => ({ route: m[1], topic: m[2] }));

const demo = spawn(process.execPath, ["dist/apps/local/demo.js", String(PORT)], { stdio: ["ignore", "pipe", "inherit"] });
await new Promise((ok, fail) => { demo.stdout.on("data", (d) => String(d).includes(String(PORT)) && ok()); demo.on("exit", () => fail(new Error("The demo stopped."))); setTimeout(() => fail(new Error("The demo didn't start.")), 20000); });

await mkdir("apps/web/help", { recursive: true });
const browser = await chromium.launch();
try {
  const clients = await (await fetch(`${base}/api/admin/clients`)).json().catch(() => []);
  const client = Array.isArray(clients) ? clients[0]?.id : undefined;
  console.log(`client: ${client ?? "none"}`);
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, colorScheme: "light" });
  await page.addInitScript((c) => { try { if (c) localStorage.setItem("ece.client", c); } catch {} }, client);
  const done = new Set();
  let current = "";
  page.on("pageerror", (e) => console.log(`page error on ${current}: ${e.message}`));
  for (const { route, topic } of topics) {
    if (done.has(topic)) continue;
    current = route;
    // A fresh load each time, so one page's error can't blank the next (a hash change alone doesn't reload).
    await page.goto("about:blank");
    await page.goto(`${base}/${route}`);
    await page.waitForLoadState("networkidle").catch(() => {});
    await page.locator("main h1, main h2").first().waitFor({ timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(1200);
    if (await page.getByText("There's nothing here").count()) { console.log(`skip ${route} (not in the demo)`); continue; }
    if (!(await page.locator("main h1, main h2").count())) { console.log(`skip ${route} (didn't draw)`); continue; }
    await page.screenshot({ path: `apps/web/help/${topic}.jpg`, type: "jpeg", quality: 70 });
    done.add(topic);
    console.log(`saved ${topic}.jpg from ${route}`);
  }
} finally {
  await browser.close();
  demo.kill();
}
