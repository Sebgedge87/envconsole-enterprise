// Draws the console's "AC" mark (the favicon in apps/web/index.html) as the installable app's PNG icons:
// 192 and 512 px, and a 512 px maskable one with room around the mark. Needs Playwright with Chromium.
// Run once when the mark changes: node scripts/pwa-icons.mjs (the icons are committed).
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

/** The mark as SVG: rounded square (or full bleed when maskable) with the white "E" lines. */
const mark = (maskable) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
  <rect width="32" height="32" rx="${maskable ? 0 : 7}" fill="#0a4873"/>
  <g transform="${maskable ? "translate(6.4 6.4) scale(0.6)" : ""}"><path d="M24 7H9v18h15M9 16h12" stroke="white" fill="none" stroke-width="3"/></g>
</svg>`;

await mkdir("apps/web/icons", { recursive: true });
const browser = await chromium.launch();
try {
  for (const [name, size, maskable] of [["icon-192.png", 192, false], ["icon-512.png", 512, false], ["icon-maskable-512.png", 512, true]]) {
    const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
    await page.setContent(`<style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${mark(maskable)}`);
    await page.locator("svg").screenshot({ path: `apps/web/icons/${name}`, omitBackground: true });
    await page.close();
    console.log(`apps/web/icons/${name}`);
  }
} finally { await browser.close(); }
