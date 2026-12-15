import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * Every exported function, class and constant in src/ has a comment just above it saying what it does,
 * so a developer (or an agent) can find their way without reading the body. This test lists any that
 * don't. See docs/DEVELOPERS.md for what a good comment covers.
 */

/** Where the TypeScript sources are, from dist/legacy/test (where the tests run). */
const SRC = join(import.meta.dirname, "..", "..", "..", "legacy", "src");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : p.endsWith(".ts") ? [p] : [];
  });
}

/** The exported names in one file that have no comment directly above them (a blank line between is allowed). */
export function undocumented(text: string): string[] {
  const lines = text.split("\n");
  const out: string[] = [];
  lines.forEach((l, i) => {
    const m = /^export (?:async )?(?:function\*? |const |let |class |abstract class )([A-Za-z0-9_$]+)/.exec(l);
    if (!m) return;
    let j = i - 1;
    while (j >= 0 && lines[j]!.trim() === "") j--;
    const prev = j >= 0 ? lines[j]!.trim() : "";
    if (!(prev.endsWith("*/") || prev.startsWith("//"))) out.push(m[1]!);
  });
  return out;
}

test("every exported function, class and constant says what it does", () => {
  const missing = files(SRC).flatMap((f) => undocumented(readFileSync(f, "utf8")).map((n) => `${f.slice(SRC.length + 1)}: ${n}`));
  assert.deepEqual(missing, [], `${missing.length} exported names have no comment saying what they do:\n${missing.join("\n")}`);
});

/** Whether a file opens (after its imports) with a comment saying what the file is for. */
export function opensWithPurpose(text: string): boolean {
  const lines = text.split("\n");
  let i = 0;
  while (i < lines.length) {
    const s = lines[i]!.trim();
    if (s === "" || s.startsWith("#!")) { i++; continue; }
    if (s.startsWith("import ")) {
      while (i < lines.length && !lines[i]!.trimEnd().endsWith(";")) i++;
      i++;
      continue;
    }
    break;
  }
  const first = (lines[i] ?? "").trim();
  return first.startsWith("/*") || first.startsWith("//");
}

test("every source file opens with a comment saying what it's for", () => {
  const missing = files(SRC).filter((f) => !opensWithPurpose(readFileSync(f, "utf8"))).map((f) => f.slice(SRC.length + 1));
  assert.deepEqual(missing, [], `These files don't say what they're for:\n${missing.join("\n")}`);
});
