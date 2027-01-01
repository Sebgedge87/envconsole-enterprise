import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, it } from "node:test";
import { MemoryBackend } from "../platform/storage/store.js";
import { startLocal } from "../apps/local/main.js";

// The installable app (apps/web/manifest.webmanifest and apps/web/sw.js): it must never keep client data.
const web = join(process.cwd(), "apps/web");
const workerSource = readFileSync(join(web, "sw.js"), "utf8");

/** Loads the worker with a stand-in `self`, and returns its route rule. */
function loadRoute(): (url: string, origin: string, method?: string) => string {
  const self: Record<string, unknown> = { addEventListener: () => undefined, location: { origin: "http://127.0.0.1:4850" } };
  runInNewContext(workerSource, { self, URL, caches: {}, fetch: () => undefined });
  return self.swRoute as (url: string, origin: string, method?: string) => string;
}

describe("installable app", () => {
  it("leaves the console's API, App Service sign-in, other sites and non-GET requests to the network", () => {
    const route = loadRoute(), o = "http://127.0.0.1:4850";
    for (const [url, method] of [[`${o}/api/me`, "GET"], [`${o}/api/health/report?format=docx`, "GET"], [`${o}/.auth/login/aad`, "GET"], [`${o}/index.html`, "POST"], ["https://login.microsoftonline.com/x", "GET"], [`${o}/unknown.bin`, "GET"]])
      assert.equal(route(url!, o, method), "network", `${method} ${url}`);
    for (const url of [`${o}/`, `${o}/app.js`, `${o}/icons/icon-192.png`, `${o}/help/alerts.jpg`, `${o}/overview`])
      assert.equal(route(url, o, "GET"), "shell", url);
    const list = /const SHELL = \[([^\]]*)\]/.exec(workerSource)?.[1] ?? "";
    assert.ok(list.length > 0 && !list.includes("/api") && !list.includes("/.auth"), "the files kept never include the API");
    assert.ok(workerSource.includes("__SW_VERSION__"), "the build stamps the version");
  });

  it("has a manifest with the name, start address, window and icons browsers need to install it", () => {
    const m = JSON.parse(readFileSync(join(web, "manifest.webmanifest"), "utf8")) as { name: string; start_url: string; display: string; icons: { src: string; sizes: string; purpose?: string }[] };
    assert.equal(m.name, "Admin Console");
    assert.equal(m.start_url, "/");
    assert.equal(m.display, "standalone");
    assert.ok(m.icons.some((i) => i.sizes === "192x192") && m.icons.some((i) => i.sizes === "512x512") && m.icons.some((i) => i.purpose === "maskable"));
    for (const i of m.icons) assert.ok(existsSync(join(web, i.src)), i.src);
    assert.match(readFileSync(join(web, "index.html"), "utf8"), /<link rel="manifest" href="\/manifest\.webmanifest">/);
  });

  it("serves the manifest and the worker with the right types", async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "pwa-"));
    writeFileSync(join(dir, "index.html"), "<!doctype html>");
    writeFileSync(join(dir, "manifest.webmanifest"), "{}");
    writeFileSync(join(dir, "sw.js"), "// worker");
    const s = await startLocal({ backend: new MemoryBackend(), port: 0, staticDir: dir });
    t.after(() => { s.server.close(); rmSync(dir, { recursive: true, force: true }); });
    const m = await fetch(`${s.url}/manifest.webmanifest`);
    assert.equal(m.headers.get("content-type"), "application/manifest+json");
    const w = await fetch(`${s.url}/sw.js`);
    assert.match(w.headers.get("content-type") ?? "", /^text\/javascript/);
    assert.equal(w.headers.get("service-worker-allowed"), "/");
  });
});
