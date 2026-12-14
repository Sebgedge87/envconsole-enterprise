// Bundles the web shell (React + Fluent UI) into dist/web with its page and styles.
import { build } from "esbuild";
import { copyFile, mkdir } from "node:fs/promises";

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
  define: { "process.env.NODE_ENV": '"production"' },
  legalComments: "linked",
  logLevel: "warning"
});
await copyFile("apps/web/index.html", "dist/web/index.html");
await copyFile("apps/web/app.css", "dist/web/app.css");
