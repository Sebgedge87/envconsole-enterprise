// Starts Admin Console from the packaged Windows folder and opens it in the browser.
// Run by "Admin Console.cmd" (or "Admin Console demo.cmd" with --demo). Not part of the build.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const demo = process.argv.includes("--demo");
const port = Number(process.argv.find((a) => /^\d+$/.test(a)) ?? (demo ? 4851 : 4850));
const url = `http://127.0.0.1:${port}`;

/** Opens the console in the default browser. */
function openBrowser() {
  if (process.env.PCX_NO_BROWSER) return;
  spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore", windowsHide: true }).unref();
}

/** Whether a console already answers on the port. */
async function running() {
  try { const r = await fetch(url, { signal: AbortSignal.timeout(1500) }); return r.ok || r.status < 500; } catch { return false; }
}

if (await running()) {
  console.log(`Admin Console is already running on ${url}; opening it.`);
  openBrowser();
  process.exit(0);
}

if (demo) {
  // The demo never reaches a live service.
  globalThis.fetch = async () => new Response("Offline demo", { status: 403 });
  const { startDemo } = await import("./dist/apps/local/demo.js");
  await startDemo(port);
  console.log(`Admin Console demo (fictional data) on ${url}`);
} else {
  const dataDir = process.env.PCX_DATA ?? join(process.env.LOCALAPPDATA ?? ".", "Admin Console", "data");
  const fresh = !existsSync(dataDir);
  mkdirSync(dataDir, { recursive: true });
  const { startLocal } = await import("./dist/apps/local/main.js");
  await startLocal({ port, dataDir });
  console.log(`Admin Console on ${url}`);
  console.log(`Data folder: ${dataDir}`);
  if (fresh) console.log("This is a new data folder. To keep the clients you set up before, close this window, copy the contents of your old .data folder into it, and start again.");
}
console.log("Leave this window open while you use the console. Close it to stop.");
openBrowser();
