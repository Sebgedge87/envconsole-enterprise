/**
 * Branding on reports: your logo, the client's logo and a "prepared for" line in your colour, added to
 * every Word (.docx) and HTML report the console makes, in one place (the web server), so no report needs
 * its own code for it. Logos come from Settings › Branding (yours) and Settings › Clients (the client's).
 */
import { createRequire } from "node:module";
import { zipFiles, zipStore } from "./zip.js";

/** What goes on a report. Logos are data: URLs (PNG, JPEG or SVG), as the console keeps them. */
export interface ReportBrand {
  productName: string;
  colour: string;
  logo?: string;
  clientName?: string;
  clientLogo?: string;
}

const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

interface Picture { data: Buffer; ext: "png" | "jpeg"; w: number; h: number }

type Resvg = new (svg: string, o: object) => { render(): { asPng(): Buffer; width: number; height: number } };
let resvg: Resvg | null | undefined;
const svgLib = (): Resvg | null => {
  if (resvg === undefined) {
    try { resvg = (createRequire(import.meta.url)("@resvg/resvg-js") as { Resvg: Resvg }).Resvg; } catch { resvg = null; }
  }
  return resvg;
};

/** A logo data: URL as a picture Word can show, with its size; undefined when it can't be read. */
function picture(url: string | undefined): Picture | undefined {
  const m = url ? /^data:image\/(png|jpeg|svg\+xml);base64,([A-Za-z0-9+/=]+)$/.exec(url) : null;
  if (!m) return undefined;
  const data = Buffer.from(m[2]!, "base64");
  try {
    if (m[1] === "png") return data.length > 24 && data.toString("ascii", 12, 16) === "IHDR" ? { data, ext: "png", w: data.readUInt32BE(16), h: data.readUInt32BE(20) } : undefined;
    if (m[1] === "jpeg") {
      // The frame header (SOF0–SOF15, except DHT/JPG/DAC) holds the size.
      for (let i = 2; i + 9 < data.length;) {
        if (data[i] !== 0xff) return undefined;
        const marker = data[i + 1]!, len = data.readUInt16BE(i + 2);
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { data, ext: "jpeg", w: data.readUInt16BE(i + 7), h: data.readUInt16BE(i + 5) };
        i += 2 + len;
      }
      return undefined;
    }
    const R = svgLib();
    if (!R) return undefined;
    const img = new R(data.toString("utf8"), { fitTo: { mode: "height", value: 160 }, background: "rgba(0,0,0,0)" }).render();
    return { data: img.asPng(), ext: "png", w: img.width, h: img.height };
  } catch {
    return undefined;
  }
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const hex = (c: string) => (/^#?([0-9a-f]{6})$/i.exec(c)?.[1] ?? "1B3A5C").toUpperCase();
const line = (b: ReportBrand) => b.clientName ? `Prepared by ${b.productName} for ${b.clientName}` : `Prepared by ${b.productName}`;

/** An inline picture run, 1.3 cm high and at most 5 cm wide. */
function drawing(p: Picture, rid: string, id: number): string {
  const EMU = 360000;
  let cy = 1.3 * EMU, cx = Math.round(cy * (p.w / p.h));
  if (cx > 5 * EMU) { cy = Math.round(cy * (5 * EMU / cx)); cx = 5 * EMU; }
  return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${Math.round(cy)}"/><wp:docPr id="${9000 + id}" name="Logo ${id}"/>` +
    `<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
    `<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${9000 + id}" name="Logo ${id}"/><pic:cNvPicPr/></pic:nvPicPr>` +
    `<pic:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
    `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${Math.round(cy)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>` +
    `</a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
}

const NS_W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const NS_R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const NS_WP = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing";
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const HEADER_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml";

/** Adds the namespaces a drawing needs to a part's root element, when it doesn't declare them already. */
function withNamespaces(xml: string, root: string): string {
  for (const [k, v] of [["xmlns:wp", NS_WP], ["xmlns:r", NS_R]] as const) if (!xml.includes(`${k}=`)) xml = xml.replace(new RegExp(`<${root}\\b`), `<${root} ${k}="${v}"`);
  return xml;
}

/**
 * A Word document with your logo and name in the page header (every page) and the client's logo and a
 * "prepared for" line at the top of the body (page 1 only). Returns it unchanged if it can't be read or is
 * already branded.
 */
export function brandDocx(file: Buffer, b: ReportBrand): Buffer {
  let files: { name: string; data: Buffer }[];
  try { files = zipFiles(file, () => true); } catch { return file; }
  const text = new Map(files.map((f) => [f.name, f.data]));
  const read = (n: string) => text.get(n)?.toString("utf8");
  const xml = read("word/document.xml"), relXml = read("word/_rels/document.xml.rels"), typeXml = read("[Content_Types].xml");
  if (!xml || !relXml || !typeXml || xml.includes("<!--brand-->") || !/<w:body>/.test(xml)) return file;
  const pkg: DocxPackage = { text, read, write: (n, v) => text.set(n, Buffer.isBuffer(v) ? v : Buffer.from(v, "utf8")), xml, relXml, typeXml };
  const colour = hex(b.colour);

  // Page header: your logo on the left, your name on the right, on every page.
  const mine = picture(b.logo);
  if (mine) addImage(pkg, mine, 1);
  const headerPara = `<!--brand--><w:p><w:pPr><w:tabs><w:tab w:val="right" w:pos="9306"/></w:tabs><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="4" w:color="${colour}"/></w:pBdr><w:spacing w:after="120"/></w:pPr>` +
    (mine ? drawing(mine, "rIdBrand1", 1) : "") +
    `<w:r><w:tab/></w:r><w:r><w:rPr><w:b/><w:color w:val="${colour}"/><w:sz w:val="18"/></w:rPr><w:t xml:space="preserve">${esc(b.productName)}</w:t></w:r></w:p>`;
  const sects = [...pkg.xml.matchAll(/<w:sectPr\b[^>]*?(\/>|>[\s\S]*?<\/w:sectPr>)/g)].map((m) => m[0]);
  if (!sects.length) { pkg.xml = pkg.xml.replace("</w:body>", "<w:sectPr></w:sectPr></w:body>"); sects.push("<w:sectPr></w:sectPr>"); }
  // Headers the document already has: put your line at the top of each.
  for (const name of existingHeaders(pkg, sects)) brandHeaderPart(pkg, name, headerPara, mine);
  addMissingHeaders(pkg, sects, headerPara, mine);

  // Page 1: the client's logo and the "prepared for" line, at the top of the body.
  const theirs = picture(b.clientLogo);
  if (theirs) { addImage(pkg, theirs, 2); pkg.relXml = pkg.relXml.replace("</Relationships>", `${imageRel(2, theirs)}</Relationships>`); }
  const band = `<!--brand-->` +
    (theirs ? `<w:p><w:pPr><w:spacing w:after="80"/></w:pPr>${drawing(theirs, "rIdBrand2", 2)}</w:p>` : "") +
    `<w:p><w:pPr><w:spacing w:after="240"/></w:pPr>` +
    `<w:r><w:rPr><w:b/><w:color w:val="${colour}"/><w:sz w:val="20"/></w:rPr><w:t xml:space="preserve">${esc(line(b))}</w:t></w:r></w:p>`;
  pkg.xml = withNamespaces(pkg.xml, "w:document").replace(/<w:body>/, `<w:body>${band}`);
  pkg.write("word/document.xml", pkg.xml); pkg.write("word/_rels/document.xml.rels", pkg.relXml); pkg.write("[Content_Types].xml", pkg.typeXml);
  return zipStore([...text.entries()]);
}

/** The parts of a Word file being branded: every file, plus the main document, its relationships and the content types. */
interface DocxPackage {
  text: Map<string, Buffer>;
  read: (name: string) => string | undefined;
  write: (name: string, value: string | Buffer) => void;
  xml: string;
  relXml: string;
  typeXml: string;
}

const EMPTY_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>`;

/** The relationship that points at a brand image. */
const imageRel = (n: number, p: Picture) => `<Relationship Id="rIdBrand${n}" Type="${REL}/image" Target="media/brand${n}.${p.ext}"/>`;

/** Store a brand image and make sure its file type is declared. */
function addImage(pkg: DocxPackage, p: Picture, n: number): void {
  pkg.write(`word/media/brand${n}.${p.ext}`, p.data);
  if (!new RegExp(`Extension="${p.ext}"`, "i").test(pkg.typeXml)) pkg.typeXml = pkg.typeXml.replace("</Types>", `<Default Extension="${p.ext}" ContentType="image/${p.ext}"/></Types>`);
}

/** The default and first-page header parts the document's sections already use. */
function existingHeaders(pkg: DocxPackage, sects: string[]): Set<string> {
  const target = (rid: string) => new RegExp(`Id="${rid}"[^>]*Target="([^"]+)"|Target="([^"]+)"[^>]*Id="${rid}"`).exec(pkg.relXml);
  const existing = new Set<string>();
  for (const s of sects) for (const tag of s.matchAll(/<w:headerReference\b[^>]*>/g)) {
    const type = /\bw:type="([^"]+)"/.exec(tag[0])?.[1];
    const rid = /\br:id="([^"]+)"/.exec(tag[0])?.[1];
    if ((type !== "default" && type !== "first") || !rid) continue;
    const t = target(rid);
    const name = t ? "word/" + (t[1] ?? t[2])!.replace(/^\/?word\//, "") : "";
    if (name && pkg.read(name)) existing.add(name);
  }
  return existing;
}

/** Put the brand line at the top of an existing header part, with the logo's relationship. */
function brandHeaderPart(pkg: DocxPackage, name: string, headerPara: string, mine: Picture | undefined): void {
  const h = withNamespaces(pkg.read(name)!, "w:hdr");
  if (h.includes("<!--brand-->")) return;
  pkg.write(name, h.replace(/(<w:hdr\b[^>]*>)/, `$1${headerPara}`));
  if (!mine) return;
  const rn = name.replace(/^word\//, "word/_rels/") + ".rels";
  pkg.write(rn, (pkg.read(rn) ?? EMPTY_RELS).replace("</Relationships>", `${imageRel(1, mine)}</Relationships>`));
}

/** Sections with no default header (or no first-page header when the first page differs) get the brand header. */
function addMissingHeaders(pkg: DocxPackage, sects: string[], headerPara: string, mine: Picture | undefined): void {
  const needs = sects.map((s) => ({ s, def: !/<w:headerReference\b[^>]*w:type="default"/.test(s), first: /<w:titlePg\b/.test(s) && !/<w:headerReference\b[^>]*w:type="first"/.test(s) }));
  if (!needs.some((n) => n.def || n.first)) return;
  pkg.write("word/headerBrand.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:hdr xmlns:w="${NS_W}" xmlns:r="${NS_R}" xmlns:wp="${NS_WP}">${headerPara}</w:hdr>`);
  if (mine) pkg.write("word/_rels/headerBrand.xml.rels", EMPTY_RELS.replace("</Relationships>", `${imageRel(1, mine)}</Relationships>`));
  pkg.relXml = pkg.relXml.replace("</Relationships>", `<Relationship Id="rIdBrandHeader" Type="${REL}/header" Target="headerBrand.xml"/></Relationships>`);
  pkg.typeXml = pkg.typeXml.replace("</Types>", `<Override PartName="/word/headerBrand.xml" ContentType="${HEADER_TYPE}"/></Types>`);
  for (const { s, def, first } of needs) {
    const refs = (def ? `<w:headerReference w:type="default" r:id="rIdBrandHeader"/>` : "") + (first ? `<w:headerReference w:type="first" r:id="rIdBrandHeader"/>` : "");
    if (!refs) continue;
    const next = s.endsWith("/>") ? s.replace(/\/>$/, `>${refs}</w:sectPr>`) : s.replace(/^(<w:sectPr\b[^>]*>)/, `$1${refs}`);
    pkg.xml = pkg.xml.replace(s, next);
  }
}

/** An HTML report with the brand band added at the top of its body. */
export function brandHtml(html: string, b: ReportBrand): string {
  if (html.includes("data-brand-band") || !/<body[^>]*>/i.test(html)) return html;
  const img = (u: string | undefined, alt: string) => u && /^data:image\/(png|jpeg|svg\+xml);base64,[A-Za-z0-9+/=]+$/.test(u) ? `<img src="${u}" alt="${esc(alt)}" style="height:40px;max-width:180px;object-fit:contain">` : "";
  const band = `<div data-brand-band style="display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;padding:12px 16px;margin:0 0 16px;border-bottom:3px solid #${hex(b.colour)};font:600 13px/1.4 'Segoe UI',Arial,sans-serif;color:#${hex(b.colour)}">` +
    `<span style="display:flex;align-items:center;gap:12px">${img(b.clientLogo, b.clientName ?? "Client")}<span>${esc(line(b))}</span></span>${img(b.logo, b.productName)}</div>`;
  return html.replace(/<body[^>]*>/i, (m) => m + band);
}

/** Brands a report file the server is about to send, by its type: Word and HTML; anything else is unchanged. */
export function brandReport(file: string | Buffer, type: string, b: ReportBrand): string | Buffer { // NOSONAR: returns the file in the form it was given
  const t = type.split(";")[0]!.trim().toLowerCase();
  if (t === DOCX) return brandDocx(Buffer.isBuffer(file) ? file : Buffer.from(file), b);
  if (t === "text/html") return brandHtml(Buffer.isBuffer(file) ? file.toString("utf8") : file, b);
  return file;
}
