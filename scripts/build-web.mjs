// Bundles the web shell (React + Fluent UI) into dist/web with its page and styles.
import { build } from "esbuild";
import { copyFile, cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";

// Shown in the person menu, so it's easy to tell which copy is running.
const pkg = JSON.parse(await readFile("package.json", "utf8"));
let commit = "unknown";
try { commit = execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { /* no git */ }

await mkdir("dist/web", { recursive: true });
await build({
  entryPoints: ["apps/web/src/main.tsx"],
  bundle: true,
  loader: { ".md": "text" },
  minify: true,
  format: "esm",
  target: "es2022",
  outfile: "dist/web/app.js",
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"', __VERSION__: JSON.stringify(`${pkg.version} · ${commit}`) },
  legalComments: "linked",
  logLevel: "warning"
});
await copyFile("apps/web/index.html", "dist/web/index.html");
await copyFile("apps/web/app.css", "dist/web/app.css");
// Help screenshots (made from the fictional demo by scripts/help-shots.mjs), when there are any.
await cp("apps/web/help", "dist/web/help", { recursive: true }).catch(() => {});
// The installable app: manifest, icons and the service worker, stamped with this build's version.
await copyFile("apps/web/manifest.webmanifest", "dist/web/manifest.webmanifest");
await cp("apps/web/icons", "dist/web/icons", { recursive: true });
await writeFile("dist/web/sw.js", (await readFile("apps/web/sw.js", "utf8")).replace("__SW_VERSION__", `${pkg.version}-${commit}-${Date.now().toString(36)}`));
