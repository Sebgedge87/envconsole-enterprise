import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { customLogos, getLogo, resetLogo, setLogo } from "../src/core/branding.js";
import { brandLogoPng } from "../src/core/healthreport.js";

/** A real (tiny) PNG of the given size. */
function png(w: number, h: number): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, data: Buffer) => { const t = Buffer.concat([Buffer.from(type), data]); const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const c = Buffer.alloc(4); c.writeUInt32BE(crc(t)); return Buffer.concat([len, t, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

test("your own logo replaces the standard one in the menu and in reports, and can be put back", () => {
  const old = process.env.PCX_HOME;
  process.env.PCX_HOME = mkdtempSync(join(tmpdir(), "pcx-brand-"));
  try {
    assert.equal(getLogo("light")?.custom, false, "the FormusPro logo to start with");
    assert.throws(() => setLogo("light", Buffer.from("<svg/>")), /must be a PNG/);
    assert.throws(() => setLogo("light", Buffer.alloc(2 * 1024 * 1024)), /1 MB/);
    setLogo("light", png(200, 40));
    assert.deepEqual(customLogos(), { light: true, dark: false });
    assert.deepEqual([getLogo("light")?.custom, getLogo("light")?.widthPx], [true, 200]);
    assert.equal(getLogo("dark")?.widthPx, 200, "the dark theme uses your logo rather than FormusPro's white one");
    assert.equal(brandLogoPng()?.widthPx, 200, "reports use it too");
    setLogo("dark", png(180, 30));
    assert.equal(getLogo("dark")?.widthPx, 180);
    resetLogo("light"); resetLogo("dark");
    assert.equal(getLogo("light")?.custom, false);
  } finally {
    if (old === undefined) delete process.env.PCX_HOME; else process.env.PCX_HOME = old;
  }
});
