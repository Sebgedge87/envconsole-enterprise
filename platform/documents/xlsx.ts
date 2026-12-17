import { zipFiles, zipStore } from "./zip.js";

/**
 * A small Excel (.xlsx) writer: several sheets of text, numbers and live formulas, with a few styles
 * (headers, money, percentages, inputs to change, ratings), named cells, dropdown lists, frozen header
 * rows and filters. No dependencies. Excel (and LibreOffice) work the formulas out when it's opened.
 * Ported from the current console (core/xlsx.ts); the header colour can follow the organisation's brand.
 */

/** A cell style: text, headers, numbers, inputs to change, ratings and notes. */
export type Style = "text" | "wrap" | "head" | "title" | "subtitle" | "bold" | "money" | "moneyBold" | "pct" | "num" | "dec" | "date" | "input" | "inputMoney" | "inputPct" | "inputNum" | "red" | "amber" | "green" | "info" | "muted" | "note" | "dateTime" | "link" | "general";

/** One cell: text, a number, empty, or a value or formula with a style and an optional name. */
export type XCell =
  | string
  | number
  | null
  | undefined
  | { v?: string | number; f?: string; s?: Style; name?: string };

/** A native Excel bar/column chart embedded on a worksheet. */
export interface XChart {
  title: string;
  /** "stacked" for stacked bar/column, "clustered" for grouped. */
  grouping?: "stacked" | "clustered";
  /** "bar" (horizontal) or "col" (vertical). */
  direction?: "bar" | "col";
  /** Category labels formula, e.g. "Environments!$A$2:$A$15". */
  categories: string;
  /** Data series: label, values range formula, optional hex colour (6 chars, no #). */
  series: { name: string; values: string; color?: string }[];
  /** Anchor rectangle (0-based column and row indices). */
  fromCol: number;
  fromRow: number;
  toCol: number;
  toRow: number;
}

/** A sheet to write: its rows of cells and how it is laid out. */
export interface XSheet {
  name: string;
  rows: XCell[][];
  /** Column widths, in characters. */
  widths?: number[];
  /** Freeze the rows above this one (1-based), e.g. 2 keeps a header row in view. */
  freezeRow?: number;
  /** A filter over this range, e.g. "A3:N40". */
  filter?: string;
  /** Dropdown lists: range (e.g. "M4:M200") and the choices. */
  lists?: { range: string; values: string[] }[];
  /** Shown in Excel's sheet tab colour (hex, no #). */
  tab?: string;
  /** Optional native Excel chart anchored on this sheet. */
  chart?: XChart;
}

const x = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");

/** Column letters: 0 → A, 26 → AA. */
export function col(i: number): string {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}
/** A cell reference from a column and row number, both from 0 (0, 0 is A1). */
export const ref = (c: number, r: number) => `${col(c)}${r + 1}`;

/** Style index in styles.xml (the order of cellXfs below). */
const STYLE_INDEX: Record<Style, number> = { text: 0, wrap: 1, head: 2, title: 3, subtitle: 4, bold: 5, money: 6, moneyBold: 7, pct: 8, num: 9, dec: 10, date: 11, input: 12, inputMoney: 13, inputPct: 14, inputNum: 15, red: 16, amber: 17, green: 18, info: 19, muted: 20, note: 21, dateTime: 22, link: 23, general: 24 };

function stylesXml(currency: string, brand: string): string {
  const money = `&quot;${x(currency)}&quot;#,##0`;
  // Fonts: 0 normal, 1 bold, 2 white bold, 3 title, 4 subtitle, 5 muted, 6 red bold, 7 amber bold, 8 green bold, 9 info bold, 10 italic muted
  const fonts = [
    `<font><sz val="10"/><color rgb="FF22384E"/><name val="Aptos"/></font>`,
    `<font><b/><sz val="10"/><color rgb="FF22384E"/><name val="Aptos"/></font>`,
    `<font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Aptos"/></font>`,
    `<font><b/><sz val="16"/><color rgb="FF${brand}"/><name val="Aptos"/></font>`,
    `<font><b/><sz val="11"/><color rgb="FFBB1C73"/><name val="Aptos"/></font>`,
    `<font><sz val="9"/><color rgb="FF5B7086"/><name val="Aptos"/></font>`,
    `<font><b/><sz val="10"/><color rgb="FFC62828"/><name val="Aptos"/></font>`,
    `<font><b/><sz val="10"/><color rgb="FFB26A00"/><name val="Aptos"/></font>`,
    `<font><b/><sz val="10"/><color rgb="FF16794C"/><name val="Aptos"/></font>`,
    `<font><b/><sz val="10"/><color rgb="FF5B7086"/><name val="Aptos"/></font>`,
    `<font><i/><sz val="9"/><color rgb="FF5B7086"/><name val="Aptos"/></font>`,
    `<font><u/><sz val="10"/><color rgb="FF0A4873"/><name val="Aptos"/></font>`
  ];
  const fill = (rgb: string) => `<fill><patternFill patternType="solid"><fgColor rgb="FF${rgb}"/><bgColor indexed="64"/></patternFill></fill>`;
  // Fills: 0 none, 1 gray125 (required), 2 navy, 3 input yellow, 4 red, 5 amber, 6 green, 7 info
  const fills = [`<fill><patternFill patternType="none"/></fill>`, `<fill><patternFill patternType="gray125"/></fill>`, fill(brand), fill("FFF4CC"), fill("FDECEC"), fill("FFF3DE"), fill("E7F5EE"), fill("EEF2F6")];
  const borders = [`<border><left/><right/><top/><bottom/><diagonal/></border>`, `<border><left style="thin"><color rgb="FFDCE3EA"/></left><right style="thin"><color rgb="FFDCE3EA"/></right><top style="thin"><color rgb="FFDCE3EA"/></top><bottom style="thin"><color rgb="FFDCE3EA"/></bottom><diagonal/></border>`];
  // numFmts: 164 money, 165 percent, 166 number, 167 one decimal, 168 date
  const numFmts = `<numFmts count="6"><numFmt numFmtId="164" formatCode="${money}"/><numFmt numFmtId="165" formatCode="0%"/><numFmt numFmtId="166" formatCode="#,##0"/><numFmt numFmtId="167" formatCode="#,##0.0#"/><numFmt numFmtId="168" formatCode="dd/mm/yyyy"/><numFmt numFmtId="169" formatCode="dd/mm/yyyy hh:mm"/></numFmts>`;
  const xf = (font: number, fillId: number, border: number, numFmt = 0, wrap = false, center = false) =>
    `<xf numFmtId="${numFmt}" fontId="${font}" fillId="${fillId}" borderId="${border}" xfId="0"${numFmt ? ' applyNumberFormat="1"' : ""} applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="top"${wrap ? ' wrapText="1"' : ""}${center ? ' horizontal="center"' : ""}/></xf>`;
  const xfs = [
    xf(0, 0, 1), // text
    xf(0, 0, 1, 0, true), // wrap
    xf(2, 2, 1, 0, true), // head
    xf(3, 0, 0), // title
    xf(4, 0, 0), // subtitle
    xf(1, 0, 1, 0, true), // bold
    xf(0, 0, 1, 164), // money
    xf(1, 0, 1, 164), // moneyBold
    xf(0, 0, 1, 165), // pct
    xf(0, 0, 1, 166), // num
    xf(0, 0, 1, 167), // dec
    xf(0, 0, 1, 168), // date
    xf(0, 3, 1, 0, true), // input
    xf(0, 3, 1, 164), // inputMoney
    xf(0, 3, 1, 165), // inputPct
    xf(0, 3, 1, 167), // inputNum
    xf(6, 4, 1, 0, false, true), // red
    xf(7, 5, 1, 0, false, true), // amber
    xf(8, 6, 1, 0, false, true), // green
    xf(9, 7, 1, 0, false, true), // info
    xf(5, 0, 0, 0, true), // muted
    xf(10, 0, 0, 0, true), // note
    xf(0, 0, 1, 169), // dateTime
    xf(11, 0, 1), // link
    xf(0, 0, 1) // general (numbers as typed, no rounding)
  ];
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${numFmts}<fonts count="${fonts.length}">${fonts.join("")}</fonts><fills count="${fills.length}">${fills.join("")}</fills><borders count="${borders.length}">${borders.join("")}</borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${xfs.length}">${xfs.join("")}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
}

function sheetXml(s: XSheet, names: Map<string, string>, sheetIndex: number): string {
  const rows = s.rows
    .map((row, r) => {
      const cells = row
        .map((c, ci) => {
          if (c === null || c === undefined || c === "") return "";
          const o = typeof c === "object" ? c : { v: c };
          const at = ref(ci, r);
          if (o.name) names.set(o.name, `'${s.name.replace(/'/g, "''")}'!$${col(ci)}$${r + 1}`);
          let st;
          if (o.s) st = ` s="${STYLE_INDEX[o.s]}"`;
          else if (typeof o.v === "number") st = ` s="${STYLE_INDEX.num}"`;
          else st = ` s="${STYLE_INDEX.text}"`;
          // A formula with a known text result keeps it, so previews that don't calculate still show it.
          if (o.f && typeof o.v === "string") return `<c r="${at}"${st} t="str"><f>${x(o.f.replace(/^=/, ""))}</f><v>${x(o.v)}</v></c>`;
          if (o.f) return `<c r="${at}"${st}><f>${x(o.f.replace(/^=/, ""))}</f></c>`;
          if (typeof o.v === "number") return `<c r="${at}"${st}><v>${Number.isFinite(o.v) ? o.v : 0}</v></c>`;
          if (o.v === undefined) return `<c r="${at}"${st}/>`;
          return `<c r="${at}"${st} t="inlineStr"><is><t xml:space="preserve">${x(String(o.v))}</t></is></c>`;
        })
        .join("");
      return `<row r="${r + 1}">${cells}</row>`;
    })
    .join("");
  const cols = s.widths?.length ? `<cols>${s.widths.map((w, i) => "<col min=\"" + (i + 1) + "\" max=\"" + (i + 1) + "\" width=\"" + w + "\" customWidth=\"1\"/>").join("")}</cols>` : "";
  let pane;
  if (s.freezeRow) pane = `<sheetViews><sheetView workbookViewId="0"${sheetIndex === 0 ? ' tabSelected="1"' : ""}><pane ySplit="${s.freezeRow - 1}" topLeftCell="A${s.freezeRow}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`;
  else pane = `<sheetViews><sheetView workbookViewId="0"${sheetIndex === 0 ? ' tabSelected="1"' : ""}/></sheetViews>`;
  const tab = s.tab ? `<sheetPr><tabColor rgb="FF${s.tab}"/></sheetPr>` : "";
  const filter = s.filter ? `<autoFilter ref="${s.filter}"/>` : "";
  const lists = s.lists?.length
    ? `<dataValidations count="${s.lists.length}">${s.lists.map((l) => "<dataValidation type=\"list\" allowBlank=\"1\" showErrorMessage=\"1\" sqref=\"" + l.range + "\"><formula1>\"" + x(l.values.join(",")) + "\"</formula1></dataValidation>").join("")}</dataValidations>`
    : "";
  const drawing = s.chart ? `<drawing r:id="rIdDrawing1"/>` : "";
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${tab}${pane}<sheetFormatPr defaultRowHeight="15"/>${cols}<sheetData>${rows}</sheetData>${filter}${lists}<pageMargins left="0.5" right="0.5" top="0.6" bottom="0.6" header="0.3" footer="0.3"/><pageSetup orientation="landscape" paperSize="9" fitToWidth="1" fitToHeight="0"/>${drawing}</worksheet>`;
}

const CHART_PALETTE = ["0F6CBD", "2B88D8", "E8862B", "107C10", "C50F1F"];

function chartXml(c: XChart): string {
  const dir = c.direction ?? "bar";
  const grp = c.grouping ?? "stacked";
  const overlap = grp === "stacked" ? `<c:overlap val="100"/>` : "";
  const series = c.series.map((s, idx) => {
    const clr = /^[0-9a-f]{6}$/i.test(s.color ?? "") ? s.color!.toUpperCase() : CHART_PALETTE[idx % CHART_PALETTE.length]!;
    return `<c:ser><c:idx val="${idx}"/><c:order val="${idx}"/><c:tx><c:v>${x(s.name)}</c:v></c:tx><c:spPr><a:solidFill><a:srgbClr val="${clr}"/></a:solidFill></c:spPr><c:invertIfNegative val="0"/><c:cat><c:strRef><c:f>${x(c.categories)}</c:f></c:strRef></c:cat><c:val><c:numRef><c:f>${x(s.values)}</c:f></c:numRef></c:val></c:ser>`;
  }).join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><c:chart><c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>${x(c.title)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title><c:plotArea><c:layout/><c:barChart><c:barDir val="${dir}"/><c:grouping val="${grp}"/><c:varyColors val="0"/>${series}${overlap}<c:axId val="1001"/><c:axId val="1002"/></c:barChart><c:catAx><c:axId val="1001"/><c:scaling><c:orientation val="maxMin"/></c:scaling><c:delete val="0"/><c:axPos val="l"/><c:tickLblPos val="nextTo"/><c:crossAx val="1002"/><c:crosses val="autoZero"/></c:catAx><c:valAx><c:axId val="1002"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="b"/><c:majorGridlines/><c:tickLblPos val="nextTo"/><c:crossAx val="1001"/><c:crosses val="autoZero"/></c:valAx></c:plotArea><c:legend><c:legendPos val="b"/><c:overlay val="0"/></c:legend><c:plotVisOnly val="1"/></c:chart></c:chartSpace>`;
}

function drawingXml(c: XChart, chartId: number): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><xdr:twoCellAnchor><xdr:from><xdr:col>${c.fromCol}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${c.fromRow}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:to><xdr:col>${c.toCol}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${c.toRow}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to><xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="${chartId + 1}" name="Chart ${chartId}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr><xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="rId1"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor></xdr:wsDr>`;
}

/** Builds an Excel workbook (.xlsx) from sheets of text, numbers and formulas, with styles, named cells, dropdowns, frozen rows, filters and optional native charts. No dependencies. */
export function buildXlsx(sheets: XSheet[], meta: { title: string; author?: string; currency?: string; brand?: string }): Buffer {
  const brand = /^[0-9a-f]{6}$/i.test(meta.brand ?? "") ? meta.brand!.toUpperCase() : "0A4873";
  const names = new Map<string, string>();
  const sheetFiles = sheets.map((s, i) => sheetXml(s, names, i));
  const now = new Date().toISOString().replace(/\.\d+Z$/, "Z");
  const defined = names.size ? `<definedNames>${[...names].map(([n, r]) => "<definedName name=\"" + x(n) + "\">" + x(r) + "</definedName>").join("")}</definedNames>` : "";
  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView/></bookViews><sheets>${sheets.map((s, i) => "<sheet name=\"" + x(s.name) + "\" sheetId=\"" + (i + 1) + "\" r:id=\"rIdSheet" + (i + 1) + "\"/>").join("")}</sheets>${defined}<calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`;
  const chartEntries: [string, string][] = [];
  const chartTypes: string[] = [];
  let chartNum = 0;
  sheets.forEach((s, i) => {
    if (!s.chart) return;
    chartNum++;
    chartTypes.push(`<Override PartName="/xl/drawings/drawing${chartNum}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>`);
    chartTypes.push(`<Override PartName="/xl/charts/chart${chartNum}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>`);
    chartEntries.push([`xl/worksheets/_rels/sheet${i + 1}.xml.rels`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdDrawing1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing${chartNum}.xml"/></Relationships>`]);
    chartEntries.push([`xl/drawings/drawing${chartNum}.xml`, drawingXml(s.chart, chartNum)]);
    chartEntries.push([`xl/drawings/_rels/drawing${chartNum}.xml.rels`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart${chartNum}.xml"/></Relationships>`]);
    chartEntries.push([`xl/charts/chart${chartNum}.xml`, chartXml(s.chart)]);
  });
  const files: [string, string | Buffer][] = [
    ["[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => "<Override PartName=\"/xl/worksheets/sheet" + (i + 1) + ".xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml\"/>").join("")}${chartTypes.join("")}<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`],
    ["_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`],
    ["docProps/core.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${x(meta.title)}</dc:title><dc:creator>${x(meta.author ?? "Admin Console")}</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified></cp:coreProperties>`],
    ["xl/workbook.xml", workbook],
    ["xl/_rels/workbook.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => "<Relationship Id=\"rIdSheet" + (i + 1) + "\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet\" Target=\"worksheets/sheet" + (i + 1) + ".xml\"/>").join("")}<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
    ["xl/styles.xml", stylesXml(meta.currency ?? "£", brand)],
    ...sheetFiles.map((f, i): [string, string] => [`xl/worksheets/sheet${i + 1}.xml`, f]),
    ...chartEntries
  ];
  return zipStore(files);
}

// ------------------------------------------------------------------ reading

/** A sheet read from a workbook: its name and its cells as text, by row and column (both from 0). */
export interface ReadSheet {
  name: string;
  rows: string[][];
}

/** A sheet read with its cells' types kept: numbers (and dates, as Excel serial numbers) stay numbers; empty cells are null. */
export interface TypedSheet {
  name: string;
  rows: (string | number | boolean | null)[][];
}

/** XML text back to plain text (the five escapes and numeric character references). */
function unescapeXml(s: string): string {
  return s.replace(/&(lt|gt|quot|apos|amp|#\d{1,7}|#x[0-9a-fA-F]{1,6});/g, (_m, e: string) => {
    if (e === "lt") return "<";
    if (e === "gt") return ">";
    if (e === "quot") return '"';
    if (e === "apos") return "'";
    if (e === "amp") return "&";
    const code = e.startsWith("#x") ? Number.parseInt(e.slice(2), 16) : Number.parseInt(e.slice(1), 10);
    return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });
}

/** The attributes of one XML start tag (the text between "<name" and ">"), as name → value. */
function attributes(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  // name="value" pairs, read with a loop (a regular expression here would be slow on long tags).
  let at = 0;
  for (;;) {
    const eq = tag.indexOf('="', at);
    if (eq < 0) return out;
    const close = tag.indexOf('"', eq + 2);
    if (close < 0) return out;
    const name = tag.slice(tag.lastIndexOf(" ", eq) + 1, eq).trim();
    if (name) out[name] = unescapeXml(tag.slice(eq + 2, close));
    at = close + 1;
  }
}

/** Each element called `name` in the XML: its start tag's attributes and the text inside it. */
function elements(xml: string, name: string): { attrs: Record<string, string>; inner: string }[] {
  const out: { attrs: Record<string, string>; inner: string }[] = [];
  const open = `<${name}`;
  let at = 0;
  for (;;) {
    const start = xml.indexOf(open, at);
    if (start < 0) return out;
    const after = xml[start + open.length];
    const tagEnd = xml.indexOf(">", start);
    if (tagEnd < 0) return out;
    if (after !== " " && after !== ">" && after !== "/") {
      at = start + open.length; // a longer name that starts the same (e.g. <cols for <col)
      continue;
    }
    const selfClosing = xml[tagEnd - 1] === "/";
    const attrs = attributes(xml.slice(start + open.length, selfClosing ? tagEnd - 1 : tagEnd));
    if (selfClosing) {
      out.push({ attrs, inner: "" });
      at = tagEnd + 1;
      continue;
    }
    const close = xml.indexOf(`</${name}>`, tagEnd);
    const end = close < 0 ? xml.length : close;
    out.push({ attrs, inner: xml.slice(tagEnd + 1, end) });
    at = end + name.length + 3;
  }
}

/** The text of every <t> in a piece of XML, joined (rich text is several runs of <t>). */
const textOf = (xml: string) => elements(xml, "t").map((t) => unescapeXml(t.inner)).join("");

/** A column's number from a cell reference: "A1" → 0, "AA7" → 26. */
function columnOf(cellRef: string): number {
  let n = 0;
  for (const ch of cellRef) {
    const c = ch.toUpperCase().codePointAt(0)!;
    if (c < 65 || c > 90) break;
    n = n * 26 + (c - 64);
  }
  return n - 1;
}

/** A cell's value with its type: a number when Excel stored one, true/false, else its text (as cellText). */
function cellValue(attrs: Record<string, string>, inner: string, shared: string[]): string | number | boolean | null { // NOSONAR: an Excel cell holds text, a number or yes/no
  if (attrs.t === "b") return elements(inner, "v")[0]?.inner === "1";
  if (!attrs.t || attrs.t === "n") {
    const v = elements(inner, "v").at(0)?.inner;
    if (v === undefined || v.trim() === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : unescapeXml(v);
  }
  if (attrs.t === "e") return null;
  const text = cellText(attrs, inner, shared).trim();
  return text === "" ? null : text;
}

/** A cell's text: shared strings, inline strings, true/false, or the value as written. */
function cellText(attrs: Record<string, string>, inner: string, shared: string[]): string {
  const values = elements(inner, "v");
  const v: string | undefined = values.length ? values[0]!.inner : undefined;
  if (attrs.t === "s") return shared[Number.parseInt(v ?? "", 10)] ?? "";
  if (attrs.t === "inlineStr") return textOf(inner);
  if (attrs.t === "b") return v === "1" ? "TRUE" : "FALSE";
  return v === undefined ? "" : unescapeXml(v);
}

/**
 * Reads the sheets of an Excel workbook (.xlsx) as text: each sheet's name and its cells by row and
 * column. Values only (a formula's last worked-out value); no styles. No dependencies.
 *
 * @throws Error if the file isn't a workbook.
 */
export function readXlsx(file: Buffer): ReadSheet[] {
  return readSheets(file, (attrs, inner, shared) => cellText(attrs, inner, shared).trim(), "").map((s) => ({ name: s.name, rows: s.rows as string[][] }));
}

/**
 * Reads the sheets of an Excel workbook (.xlsx) with each cell's type kept (see TypedSheet). Values
 * only; no styles. The zip is read with the same size limits as readXlsx.
 *
 * @throws Error if the file isn't a workbook.
 */
export function readXlsxTyped(file: Buffer): TypedSheet[] {
  return readSheets(file, cellValue, null);
}

/** The shared reading loop: each sheet's cells, by row and column, through `value`; gaps filled with `empty`. */
function readSheets<T>(file: Buffer, value: (attrs: Record<string, string>, inner: string, shared: string[]) => T, empty: T): { name: string; rows: T[][] }[] {
  const parts = new Map(zipFiles(file, (n) => n.startsWith("xl/") && n.endsWith(".xml") || n.endsWith(".rels")).map((f) => [f.name, f.data.toString("utf8")]));
  const workbook = parts.get("xl/workbook.xml");
  if (!workbook) throw new Error("This isn't an Excel workbook (.xlsx)");
  const targets = new Map(elements(parts.get("xl/_rels/workbook.xml.rels") ?? "", "Relationship").map((r) => [r.attrs.Id, r.attrs.Target ?? ""]));
  const shared = elements(parts.get("xl/sharedStrings.xml") ?? "", "si").map((si) => textOf(si.inner));
  return elements(workbook, "sheet").map((s) => {
    const target = targets.get(s.attrs["r:id"]) ?? "";
    const path = target.startsWith("/") ? target.slice(1) : `xl/${target}`;
    const rows: T[][] = [];
    for (const row of elements(parts.get(path) ?? "", "row")) {
      const r = Number.parseInt(row.attrs.r ?? "", 10) - 1;
      if (Number.isNaN(r) || r < 0 || r > 100_000) continue;
      const cells: T[] = (rows[r] ??= []);
      for (const c of elements(row.inner, "c")) {
        const ci = columnOf(c.attrs.r ?? "");
        if (ci >= 0 && ci < 1000) cells[ci] = value(c.attrs, c.inner, shared);
      }
    }
    return { name: s.attrs.name ?? "", rows: Array.from(rows, (r) => Array.from(r ?? [], (v) => v ?? empty)) };
  });
}
