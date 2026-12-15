// Loaded before every test file (npm test): keeps tests away from your real ~/.pcx folder,
// so running them never adds to your activity log, sign-in, cache or settings.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

if (!process.env.PCX_TEST_HOME) {
  process.env.PCX_TEST_HOME = mkdtempSync(join(tmpdir(), "pcx-test-"));
  process.env.PCX_HOME = process.env.PCX_TEST_HOME;
}
// Client data is encrypted (src/core/secure.ts); tests use a fixed key instead of Windows data protection.
process.env.PCX_DATA_KEY ??= Buffer.alloc(32, 7).toString("base64");
