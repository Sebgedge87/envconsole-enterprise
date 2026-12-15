/**
 * A small Word (.docx) writer: headings, paragraphs with bold/italic/coloured runs, bullet lists,
 * tables, page breaks, a table of contents field and one image. No dependencies: the document is
 * WordprocessingML zipped with the "stored" method.
 */

export type Run = string | { text: string; bold?: boolean; italic?: boolean; color?: string; highlight?: string };
/** A table cell: its text, or its text with a background colour (a rating, say). */
export type Cell = Run[] | { runs: Run[]; fill?: string; center?: boolean };
export type Block =
  | { kind: "p"; runs: Run[]; style?: string; align?: "center" | "right"; keepNext?: boolean }
  | { kind: "h"; level: 1 | 2 | 3; text: string }
  | { kind: "bullet"; runs: Run[]; level?: 0 | 1 }
  /** caption: shown above the table as "Table N: caption". plain: no header shading (key/value tables). */
  | { kind: "table"; header: string[]; rows: Cell[][]; widths?: number[]; caption?: string; keyColumn?: boolean }
  | { kind: "pagebreak" }
  | { kind: "toc" }
  | { kind: "image"; name: string; data: Buffer; widthPx: number; heightPx: number; displayWidthCm: number };

const x = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

function runXml(r: Run): string {
  const o = typeof r === "string" ? { text: r } : r;
  const props = [o.bold ? "<w:b/>" : "", o.italic ? "<w:i/>" : "", o.color ? `<w:color w:val="${o.color}"/>` : "", o.highlight ? `<w:shd w:val="clear" w:color="auto" w:fill="${o.highlight}"/>` : ""].join("");
  // Keep line breaks inside a run.
  const parts = o.text.split("\n").map((t) => `<w:t xml:space="preserve">${x(t)}</w:t>`).join("<w:br/>");
  return `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ""}${parts}</w:r>`;
}

const para = (runs: Run[], style?: string, extra = "") => `<w:p>${style || extra ? `<w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ""}${extra}</w:pPr>` : ""}${runs.map(runXml).join("")}</w:p>`;

const HEAD_FILL = "0A4873";
const BAND_FILL = "F4F7FA";
const KEY_FILL = "ECF1F5";

function blockXml(b: Block, images: { name: string; rid: string }[], counters: { table: number }): string {
  switch (b.kind) {
    case "p":
      return para(b.runs, b.style, `${b.keepNext ? "<w:keepNext/>" : ""}${b.align ? `<w:jc w:val="${b.align}"/>` : ""}`);
    case "h":
      return para([b.text], `Heading${b.level}`);
    case "bullet":
      return para(b.runs, "ListBullet", `<w:numPr><w:ilvl w:val="${b.level ?? 0}"/><w:numId w:val="1"/></w:numPr>`);
    case "pagebreak":
      return `<w:p><w:r><w:br w:type="page"/></w:r></w:p>`;
    case "toc":
      return (
        `<w:p><w:pPr><w:pStyle w:val="TOCHeading"/></w:pPr><w:r><w:t>Contents</w:t></w:r></w:p>` +
        `<w:p><w:r><w:fldChar w:fldCharType="begin" w:dirty="true"/></w:r><w:r><w:instrText xml:space="preserve"> TOC \\o "1-2" \\h \\z \\u </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>` +
        `<w:r><w:rPr><w:i/><w:color w:val="5B7086"/></w:rPr><w:t>Right-click here and choose Update Field to build the contents.</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>`
      );
    case "table": {
      const cols = b.header.length;
      const widths = b.widths ?? Array(cols).fill(Math.floor(9300 / cols));
      const shd = (fill?: string) => (fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${fill}"/>` : "");
      // Short tables stay on one page: each row keeps with the next.
      const together = b.rows.length <= 4;
      const cellXml = (c: Cell, w: number, fill: string | undefined, head: boolean, keep: boolean) => {
        const o = Array.isArray(c) ? { runs: c } : c;
        const runs = head ? o.runs.map((r) => (typeof r === "string" ? { text: r, bold: true, color: "FFFFFF" } : { ...r, bold: true, color: "FFFFFF" })) : o.runs;
        return `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/>${shd(("fill" in o && o.fill) || fill)}<w:vAlign w:val="center"/></w:tcPr>${para(runs, "TableText", `${keep ? "<w:keepNext/>" : ""}${"center" in o && o.center ? `<w:jc w:val="center"/>` : ""}`)}</w:tc>`;
      };
      const caption = b.caption ? `<w:p><w:pPr><w:pStyle w:val="Caption"/><w:keepNext/></w:pPr><w:r><w:t xml:space="preserve">Table ${++counters.table}: ${x(b.caption)}</w:t></w:r></w:p>` : "";
      const head = b.header.some((h) => h) ? `<w:tr><w:trPr><w:tblHeader/><w:cantSplit/></w:trPr>${b.header.map((hd, i) => cellXml([hd], widths[i]!, HEAD_FILL, true, true)).join("")}</w:tr>` : "";
      return (
        caption +
        `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="${widths.reduce((a, c) => a + c, 0)}" w:type="dxa"/><w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="1" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/></w:tblPr>` +
        `<w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${w}"/>`).join("")}</w:tblGrid>` +
        head +
        b.rows
          .map((r, ri) => `<w:tr><w:trPr><w:cantSplit/></w:trPr>${Array.from({ length: cols }, (_, i) => cellXml(r[i] ?? [""], widths[i]!, b.keyColumn && i === 0 ? KEY_FILL : ri % 2 === 1 ? BAND_FILL : undefined, false, together && ri < b.rows.length - 1)).join("")}</w:tr>`)
          .join("") +
        `</w:tbl><w:p><w:pPr><w:spacing w:after="60"/></w:pPr></w:p>`
      );
    }
    case "image": {
      const img = images.find((i) => i.name === b.name)!;
      const cx = Math.round(b.displayWidthCm * 360000);
      const cy = Math.round((cx * b.heightPx) / b.widthPx);
      return (
        `<w:p><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${images.indexOf(img) + 1}" name="${x(b.name)}"/>` +
        `<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
        `<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${images.indexOf(img) + 1}" name="${x(b.name)}"/><pic:cNvPicPr/></pic:nvPicPr>` +
        `<pic:blipFill><a:blip r:embed="${img.rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
        `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`
      );
    }
  }
}

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Aptos" w:hAnsi="Aptos" w:eastAsia="Aptos" w:cs="Segoe UI"/><w:color w:val="22384E"/><w:sz w:val="21"/><w:szCs w:val="21"/><w:lang w:val="en-GB"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:before="1200" w:after="240"/></w:pPr><w:rPr><w:b/><w:color w:val="0A4873"/><w:sz w:val="56"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Subtitle"><w:name w:val="Subtitle"/><w:basedOn w:val="Normal"/><w:qFormat/><w:rPr><w:color w:val="BB1C73"/><w:sz w:val="28"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="360" w:after="120"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:color w:val="0A4873"/><w:sz w:val="32"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="80"/><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:color w:val="0A4873"/><w:sz w:val="26"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="160" w:after="60"/><w:outlineLvl w:val="2"/></w:pPr><w:rPr><w:b/><w:color w:val="BB1C73"/><w:sz w:val="22"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="ListBullet"><w:name w:val="List Bullet"/><w:basedOn w:val="Normal"/><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr><w:spacing w:after="80"/></w:pPr></w:style>
<w:style w:type="paragraph" w:styleId="TableText"><w:name w:val="Table Text"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:before="40" w:after="40" w:line="240" w:lineRule="auto"/></w:pPr><w:rPr><w:sz w:val="19"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Placeholder"><w:name w:val="Placeholder"/><w:basedOn w:val="Normal"/><w:rPr><w:i/><w:color w:val="8A6D00"/><w:shd w:val="clear" w:color="auto" w:fill="FFF4CC"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Caption"><w:name w:val="caption"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="120" w:after="60"/></w:pPr><w:rPr><w:b/><w:color w:val="5B7086"/><w:sz w:val="18"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Footer"><w:name w:val="footer"/><w:basedOn w:val="Normal"/><w:pPr><w:tabs><w:tab w:val="right" w:pos="9300"/></w:tabs><w:spacing w:after="0"/></w:pPr><w:rPr><w:color w:val="5B7086"/><w:sz w:val="16"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="TOCHeading"><w:name w:val="TOC Heading"/><w:basedOn w:val="Heading1"/><w:pPr><w:outlineLvl w:val="9"/></w:pPr></w:style>
<w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="DCE3EA"/><w:left w:val="single" w:sz="4" w:space="0" w:color="DCE3EA"/><w:bottom w:val="single" w:sz="4" w:space="0" w:color="DCE3EA"/><w:right w:val="single" w:sz="4" w:space="0" w:color="DCE3EA"/><w:insideH w:val="single" w:sz="4" w:space="0" w:color="DCE3EA"/><w:insideV w:val="single" w:sz="4" w:space="0" w:color="DCE3EA"/></w:tblBorders><w:tblCellMar><w:left w:w="100" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>
</w:styles>`;

const NUMBERING = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>
<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="360" w:hanging="360"/></w:pPr><w:rPr><w:color w:val="0A4873"/></w:rPr></w:lvl>
<w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="–"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl>
</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`;

/** Builds a Word document (.docx) from blocks (headings, paragraphs, tables, images, page breaks), with a title, author and footer. No dependencies. The health check's Word report uses it. */
export function buildDocx(blocks: Block[], meta: { title: string; author?: string; footer?: string }): Buffer {
  const imageBlocks = blocks.filter((b): b is Extract<Block, { kind: "image" }> => b.kind === "image");
  const images = imageBlocks.map((b, i) => ({ name: b.name, rid: `rIdImg${i + 1}`, data: b.data }));
  const counters = { table: 0 };
  const body = blocks.map((b) => blockXml(b, images, counters)).join("");
  // A footer on every page but the cover: the document's name on the left, "Page N of M" on the right.
  const fld = (code: string) => `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> ${code} </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`;
  const footer = meta.footer
    ? `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:pPr><w:pStyle w:val="Footer"/><w:pBdr><w:top w:val="single" w:sz="4" w:space="6" w:color="DCE3EA"/></w:pBdr></w:pPr><w:r><w:t xml:space="preserve">${x(meta.footer)}</w:t></w:r><w:r><w:tab/><w:t xml:space="preserve">Page </w:t></w:r>${fld("PAGE")}<w:r><w:t xml:space="preserve"> of </w:t></w:r>${fld("NUMPAGES")}</w:p></w:ftr>`
    : undefined;
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">
<w:body>${body}<w:sectPr>${footer ? `<w:footerReference w:type="default" r:id="rIdFooter"/>` : ""}<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1300" w:right="1300" w:bottom="1300" w:left="1300" w:header="709" w:footer="709" w:gutter="0"/>${footer ? "<w:titlePg/>" : ""}</w:sectPr></w:body></w:document>`;
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
<Relationship Id="rIdNumbering" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>
<Relationship Id="rIdSettings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>
${footer ? `<Relationship Id="rIdFooter" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>` : ""}
${images.map((i, n) => `<Relationship Id="${i.rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image${n + 1}.png"/>`).join("\n")}
</Relationships>`;
  const now = new Date().toISOString().replace(/\.\d+Z$/, "Z");
  const files: [string, string | Buffer][] = [
    ["[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Default Extension="png" ContentType="image/png"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>
<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>
${footer ? `<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>` : ""}
<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
</Types>`],
    ["_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
</Relationships>`],
    ["docProps/core.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<dc:title>${x(meta.title)}</dc:title><dc:creator>${x(meta.author ?? "Env Console")}</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified>
</cp:coreProperties>`],
    ["word/document.xml", document],
    ["word/_rels/document.xml.rels", rels],
    ["word/styles.xml", STYLES],
    ["word/numbering.xml", NUMBERING],
    // Ask Word to refresh the table of contents when the document is opened.
    ["word/settings.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:updateFields w:val="true"/></w:settings>`],
    ...(footer ? [["word/footer1.xml", footer] as [string, string]] : []),
    ...images.map((i, n): [string, Buffer] => [`word/media/image${n + 1}.png`, i.data])
  ];
  return zipStore(files);
}

// ------------------------------------------------------------------ zip (stored, no compression)

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Puts files into a zip without compressing them (Word and Excel files are zips). Returns the zip's bytes. */
export function zipStore(files: [string, string | Buffer][]): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of files) {
    const data = typeof content === "string" ? Buffer.from(content, "utf8") : content;
    const fname = Buffer.from(name, "utf8");
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(0, 8); // stored
    local.writeUInt32LE(0, 10); // time/date
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(fname.length, 26);
    local.writeUInt16LE(0, 28);
    parts.push(local, fname, data);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(0x0800, 8);
    cen.writeUInt16LE(0, 10);
    cen.writeUInt32LE(0, 12);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(data.length, 20);
    cen.writeUInt32LE(data.length, 24);
    cen.writeUInt16LE(fname.length, 28);
    cen.writeUInt32LE(offset, 42);
    central.push(cen, fname);
    offset += 30 + fname.length + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, end]);
}
