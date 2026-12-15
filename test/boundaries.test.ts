/**
 * Import boundaries: platform imports only platform; connectors import platform and their own
 * connector; modules import platform, connectors and their own module, never another module. A module
 * is a platform folder (modules/dataverse, modules/tenant, ...): functions of one platform may share
 * code, but never import another platform's.
 * The original console's code, brought across as it is, sits in legacy/: it imports only itself, and
 * the bridge (platform/legacy) and modules may use it.
 * Apps may import anything. Checked from the source files, so a wrong import fails the build.
 */
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

async function sources(dir: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(join(root, dir), { withFileTypes: true });
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await sources(p)));
    else if (e.name.endsWith(".ts")) out.push(p);
  }
  return out;
}

const area = (file: string) => {
  const [top, name] = file.split(sep);
  return { top: top ?? "", name: name ?? "" };
};

/** The import problems in one source file. */
export function importProblems(file: string, text: string): string[] {
  const from = area(file);
  const problems: string[] = [];
  for (const m of text.matchAll(/(?:import|export)[^"']*?from\s*["']([^"']+)["']|import\s*\(\s*["']([^"']+)["']\s*\)/g)) {
    const spec = m[1] ?? m[2] ?? "";
    if (!spec.startsWith(".")) continue;
    const target = area(relative(root, resolve(join(root, dirname(file)), spec)));
    const ok =
      from.top === "apps" ||
      (from.top === "legacy" ? target.top === "legacy" : false) ||
      (target.top === "legacy" && ((from.top === "platform" && from.name === "legacy") || from.top === "modules")) ||
      (from.top !== "legacy" && target.top === "platform") ||
      (from.top === "connectors" && target.top === "connectors" && target.name === from.name) ||
      (from.top === "modules" && (target.top === "connectors" || (target.top === "modules" && target.name === from.name)));
    if (!ok) problems.push(`${file} imports ${spec}`);
  }
  return problems;
}

it("respects import boundaries", async () => {
  const files = [...(await sources("platform")), ...(await sources("connectors")), ...(await sources("modules")), ...(await sources("legacy"))];
  assert.ok(files.length > 0);
  const problems: string[] = [];
  for (const f of files) problems.push(...importProblems(f, await readFile(join(root, f), "utf8")));
  assert.deepEqual(problems, []);
});

it("catches a module importing another module", () => {
  assert.deepEqual(importProblems(join("modules", "a", "x.ts"), 'import { y } from "../b/y.js";'), [`${join("modules", "a", "x.ts")} imports ../b/y.js`]);
  assert.deepEqual(importProblems(join("platform", "k", "x.ts"), 'import { y } from "../../connectors/d/y.js";').length, 1);
  assert.deepEqual(importProblems(join("modules", "a", "x.ts"), 'import { y } from "../../connectors/d/y.js";'), []);
  assert.deepEqual(importProblems(join("modules", "a", "b", "x.ts"), 'import { y } from "../../../legacy/src/core/y.js";'), []);
  assert.equal(importProblems(join("legacy", "src", "x.ts"), 'import { y } from "../../platform/k/y.js";').length, 1);
  assert.equal(importProblems(join("platform", "k", "x.ts"), 'import { y } from "../../legacy/src/core/y.js";').length, 1);
});
