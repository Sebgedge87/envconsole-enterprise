// Builds docs/admin-console-user-guide.docx from docs/USER-GUIDE.md, with the Help pages' screenshots
// (apps/web/help/<section>.jpg, taken from the fictional demo by `npm run help-shots`).
// Uses the console's own Word writer, so it needs `npm run build` first.
// Run: npm run build && node scripts/user-guide-docx.mjs
import { readFile, writeFile, access } from "node:fs/promises";
import { buildDocx } from "../dist/legacy/src/core/docx.js";

const OUT = "docs/admin-console-user-guide.docx";
const md = (await readFile("docs/USER-GUIDE.md", "utf8")).replace(/\r/g, "");

/** A section's id, the same way the Help page makes it (and names its screenshot). */
const idOf = (title) => title.toLowerCase().replace(/['’]/g, "").split(/[^a-z0-9]+/).filter(Boolean).join("-");

/** Markdown inline text as Word runs: **bold**, `code` (as bold) and [links](...) as their text. */
function runs(text) {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g).filter(Boolean).map((part) => {
    if (part.startsWith("**")) return { text: part.slice(2, -2), bold: true };
    if (part.startsWith("`")) return { text: part.slice(1, -1), bold: true };
    const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(part);
    return link ? link[1] : part;
  });
}

/** A JPEG's width and height, from its first frame header. */
function jpegSize(buf) {
  for (let i = 2; i < buf.length;) {
    if (buf[i] !== 0xff) return undefined;
    const marker = buf[i + 1], len = buf.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    i += 2 + len;
  }
  return undefined;
}

async function shot(id) {
  const file = `apps/web/help/${id}.jpg`;
  try { await access(file); } catch { return undefined; }
  const data = await readFile(file);
  const size = jpegSize(data);
  return size && { kind: "image", name: `${id}.jpg`, data, widthPx: size.width, heightPx: size.height, displayWidthCm: 16 };
}

const lines = md.split("\n");
const title = (lines[0] ?? "").replace(/^#\s+/, "") || "Admin Console user guide";
const blocks = [
  { kind: "p", style: "Title", runs: [title] },
  { kind: "p", style: "Subtitle", runs: [`How to use each page. Built from the user guide on ${new Date().toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}. Screenshots are from the fictional demo.`] },
  { kind: "toc" },
  { kind: "pagebreak" }
];
let shots = 0;
for (let i = 1; i < lines.length;) {
  const line = lines[i++];
  const t = line.trim();
  if (!t) continue;
  const h = /^(#{2,4})\s+(.*)$/.exec(t);
  if (h) {
    const level = Math.min(h[1].length - 1, 3);
    blocks.push({ kind: "h", level, text: h[2] });
    if (level === 1) { const img = await shot(idOf(h[2])); if (img) { blocks.push(img); shots++; } }
    continue;
  }
  if (t.startsWith("|")) {
    const rows = [t];
    while (i < lines.length && lines[i].trim().startsWith("|")) rows.push(lines[i++].trim());
    const cells = rows.filter((r) => !/^\|[\s:|-]+\|$/.test(r)).map((r) => r.replace(/^\||\|$/g, "").split("|").map((c) => c.trim()));
    const [header = [], ...body] = cells;
    blocks.push({ kind: "table", header, rows: body.map((r) => header.map((_, c) => runs(r[c] ?? ""))) });
    continue;
  }
  const bullet = /^(\s*)[-*]\s+(.*)$/.exec(line);
  const numbered = /^(\s*)(\d+)\.\s+(.*)$/.exec(line);
  if (bullet || numbered) {
    const indent = (bullet ?? numbered)[1].length;
    let text = bullet ? bullet[2] : `${numbered[2]}. ${numbered[3]}`;
    // A list item's wrapped lines carry on until the next item, heading or blank line.
    while (i < lines.length && lines[i].trim() && !/^\s*([-*]|\d+\.)\s+/.test(lines[i]) && !/^#/.test(lines[i].trim()) && /^\s{2,}/.test(lines[i])) text += " " + lines[i++].trim();
    blocks.push({ kind: "bullet", runs: runs(text), level: indent >= 2 ? 1 : 0 });
    continue;
  }
  let text = t;
  while (i < lines.length && lines[i].trim() && !/^(#|\||\s*[-*]\s|\s*\d+\.\s)/.test(lines[i].trim())) text += " " + lines[i++].trim();
  blocks.push({ kind: "p", runs: runs(text) });
}

await writeFile(OUT, buildDocx(blocks, { title, author: "Admin Console", footer: title }));
console.log(`${OUT}: ${blocks.filter((b) => b.kind === "h" && b.level === 1).length} sections, ${shots} screenshots`);
