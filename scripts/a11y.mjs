// Checks every page of the fictional demo (never a real client) with axe-core: missing labels,
// contrast, keyboard and ARIA problems, in light and dark. Writes scratch/a11y-report.json and
// prints a summary; exits 1 when a page has a serious or critical problem.
// Needs Playwright with Chromium. Run: npm run a11y   (add --all to fail on moderate ones too)
import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require("playwright")); } catch { ({ chromium } = await import("/opt/node-tools/node_modules/playwright/index.js").then((m) => m.default ?? m)); }
const axeSource = await readFile(require.resolve("axe-core/axe.min.js"), "utf8");

const PORT = 4852;
const base = `http://127.0.0.1:${PORT}`;
const failOn = process.argv.includes("--all") ? ["moderate", "serious", "critical"] : ["serious", "critical"];
const only = process.argv.find((a) => a.startsWith("#/"));

const demo = spawn(process.execPath, ["dist/apps/local/demo.js", String(PORT)], { stdio: ["ignore", "pipe", "inherit"] });
await new Promise((ok, fail) => { demo.stdout.on("data", (d) => String(d).includes(String(PORT)) && ok()); demo.on("exit", () => fail(new Error("The demo stopped."))); setTimeout(() => fail(new Error("The demo didn't start.")), 20000); });

const browser = await chromium.launch();
const report = [];
let bad = 0;
try {
  const clients = await (await fetch(`${base}/api/admin/clients`)).json().catch(() => []);
  const client = Array.isArray(clients) ? clients[0]?.id : undefined;
  const me = await (await fetch(`${base}/api/me`, { headers: client ? { "x-client": client } : {} })).json().catch(() => ({}));
  const routes = [...new Set(["#/", ...(me.menu ?? []).map((p) => p.route)])].filter((r) => !only || r === only);
  for (const scheme of ["light", "dark"]) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, colorScheme: scheme, bypassCSP: true });
    await page.addInitScript((c) => { try { if (c) localStorage.setItem("ece.client", c); } catch {} }, client);
    for (const route of routes) {
      await page.goto("about:blank");
      await page.goto(`${base}/${route}`);
      await page.waitForLoadState("networkidle").catch(() => {});
      await page.locator("main h1, main h2").first().waitFor({ timeout: 8000 }).catch(() => {});
      await page.waitForTimeout(800);
      await page.addScriptTag({ content: axeSource });
      const result = await page.evaluate(async () => {
        // eslint-disable-next-line no-undef
        // Fluent UI's focus guards (data-tabster-dummy) are hidden, focusable on purpose: a known false positive.
        const r = await axe.run({ include: [document], exclude: [["[data-tabster-dummy]"]] }, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"] }, resultTypes: ["violations"] });
        return r.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.slice(0, 5).map((n) => ({ target: n.target.join(" "), summary: n.failureSummary?.split("\n")[1]?.trim() ?? "" })), count: v.nodes.length }));
      });
      const failing = result.filter((v) => failOn.includes(v.impact));
      bad += failing.length;
      report.push({ route, scheme, violations: result });
      console.log(`${failing.length ? "FAIL" : "ok  "} ${scheme.padEnd(5)} ${route}${result.length ? "  " + result.map((v) => `${v.id}(${v.impact},${v.count})`).join(" ") : ""}`);
    }
    await page.close();
  }
} finally {
  await browser.close();
  demo.kill();
}
await mkdir("scratch", { recursive: true });
await writeFile("scratch/a11y-report.json", JSON.stringify(report, null, 2));
console.log(`\n${bad} ${failOn.join("/")} problem(s). Full report: scratch/a11y-report.json`);
process.exit(bad ? 1 : 0);
