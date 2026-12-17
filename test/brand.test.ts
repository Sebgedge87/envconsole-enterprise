/**
 * Branding on reports: Word and HTML reports get your logo, the client's logo and a "prepared for" line.
 */
import assert from "node:assert/strict";
import { it } from "node:test";
import { buildDocx } from "../legacy/src/core/docx.js";
import { brandDocx, brandHtml, brandReport } from "../platform/documents/brand.js";
import { zipFiles, zipStore } from "../platform/documents/zip.js";

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const brand = { productName: "Admin Console", colour: "#1b3a5c", logo: PNG, clientName: "Example Manufacturing", clientLogo: PNG };

const part = (out: Buffer, n: string) => zipFiles(out, (x) => x === n)[0]?.data.toString() ?? "";

it("puts your logo in the page header and the client's logo on page 1 of a Word report, once", () => {
  const doc = buildDocx([{ kind: "p", runs: ["Body text"] }], { title: "Test" });
  const out = brandDocx(doc, brand);
  const xml = part(out, "word/document.xml"), header = part(out, "word/headerBrand.xml");
  assert.match(header, /r:embed="rIdBrand1"/);
  assert.match(header, /Admin Console/);
  assert.match(part(out, "word/_rels/headerBrand.xml.rels"), /media\/brand1\.png/);
  assert.match(xml, /<w:headerReference w:type="default" r:id="rIdBrandHeader"\/>/);
  assert.match(xml, /r:embed="rIdBrand2"/);
  assert.doesNotMatch(xml, /rIdBrand1"/);
  assert.match(xml, /Prepared by Admin Console for Example Manufacturing/);
  assert.match(xml, /w:color w:val="1B3A5C"/);
  assert.match(part(out, "word/_rels/document.xml.rels"), /rIdBrandHeader[^>]*headerBrand\.xml|headerBrand\.xml[^>]*rIdBrandHeader/);
  assert.match(part(out, "[Content_Types].xml"), /\/word\/headerBrand\.xml/);
  assert.match(xml, /Body text/);
  // Branding twice changes nothing.
  assert.equal(part(brandDocx(out, brand), "word/document.xml"), xml);
});

it("adds your line to a header the document already has, and covers a different first page", () => {
  const doc = buildDocx([{ kind: "p", runs: ["Body"] }], { title: "Test" });
  const files = zipFiles(doc, () => true).map((f): [string, Buffer] => [f.name, f.data]);
  const set = (n: string, f: (s: string) => string) => { const e = files.find((x) => x[0] === n)!; e[1] = Buffer.from(f(e[1].toString())); };
  set("word/document.xml", (s) => s.replace("<w:sectPr>", '<w:sectPr><w:headerReference w:type="default" r:id="rIdH1"/>').replace("</w:sectPr>", "<w:titlePg/></w:sectPr>"));
  set("word/_rels/document.xml.rels", (s) => s.replace("</Relationships>", '<Relationship Id="rIdH1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/></Relationships>'));
  files.push(["word/header1.xml", Buffer.from('<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>Theirs</w:t></w:r></w:p></w:hdr>')]);
  const out = brandDocx(zipStore(files), brand);
  const h1 = part(out, "word/header1.xml");
  assert.match(h1, /rIdBrand1[\s\S]*Theirs/);
  assert.match(h1, /xmlns:wp=/);
  assert.match(part(out, "word/_rels/header1.xml.rels"), /rIdBrand1/);
  const xml = part(out, "word/document.xml");
  assert.match(xml, /w:type="first" r:id="rIdBrandHeader"/);
  assert.equal((xml.match(/w:type="default"/g) ?? []).length, 1);
});

it("adds the band to an HTML report, keeps text escaped, and leaves other files alone", () => {
  const html = brandHtml("<html><body><h1>Report</h1></body></html>", { ...brand, clientName: "A <b>&" });
  assert.match(html, /data-brand-band/);
  assert.match(html, /A &lt;b&gt;&amp;/);
  assert.match(html, /<img src="data:image\/png/);
  assert.equal(brandHtml(html, brand), html);
  assert.equal(brandReport("a,b", "text/csv", brand), "a,b");
  // A logo that isn't an image data: URL is left out.
  assert.doesNotMatch(brandHtml("<body></body>", { ...brand, logo: "javascript:alert(1)", clientLogo: undefined }), /<img/);
});
