import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

// The design principles in docs/design/01-design-direction.md ("Carried over from the current console"),
// checked in the web shell's source so a new page can't quietly go back to the old patterns.
const dir = join(process.cwd(), "apps/web/src");
const files = readdirSync(dir).filter((f) => f.endsWith(".tsx"));
const source = (f: string) => readFileSync(join(dir, f), "utf8");

describe("web shell: design principles flow through every page", () => {
  it("uses no native browser drop-downs (Choice instead)", () => {
    const bad = files.filter((f) => /<Select[\s>]|<select[\s>]/.test(source(f)));
    assert.deepEqual(bad, []);
  });

  it("shows lists of records in DataTable, not a bare Fluent table (the role builder's level grid aside)", () => {
    const bad: string[] = [];
    for (const f of files) {
      const uses = source(f).match(/<Table [^>]*aria-label=["{][^"}]*["}]/g) ?? [];
      for (const u of uses) if (!/Levels by table and action|Connector states/.test(u)) bad.push(`${f}: ${u}`);
    }
    assert.deepEqual(bad, []);
  });

  it("picks environments with the shared buttons, not a page's own picker", () => {
    const bad = files.filter((f) => f !== "kit.tsx" && /function useEnvironment/.test(source(f)));
    assert.deepEqual(bad, []);
  });
});

it("links every console page to an existing section in the shipped guide", () => {
  const guide = readFileSync("docs/USER-GUIDE.md", "utf8");
  const topics = new Set([...guide.matchAll(/^## (.+)$/gm)].map(([, title]) =>
    title!.toLowerCase().replace(/['’]/g, "").split(/[^a-z0-9]+/).filter(Boolean).join("-")));
  const links = new Map([...source("help.tsx").matchAll(/"(#\/[^"]*)": "([^"]+)"/g)].map((m) => [m[1], m[2]]));
  const pages = [...(source("pages.tsx") + source("modules.tsx")).matchAll(/"(#\/[^"]+)": \{ component:/g)];
  for (const route of ["#/", "#/overview", "#/me", ...pages.map((m) => m[1])])
    assert.ok(topics.has(links.get(route) ?? ""), route);
});
