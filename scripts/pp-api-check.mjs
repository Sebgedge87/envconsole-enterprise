/**
 * Read-only check for the move to api.powerplatform.com (HANDOFF, item 8).
 *
 * Lists what Microsoft's own Power Platform Terraform provider reads from the Power Platform API, next to
 * the console's calls to the older admin APIs (docs/api-endpoints.json), grouped by resource. A read can
 * move once the provider (or Microsoft's documentation) shows the same data on the new host.
 *
 *   npm run pp-api-check                 shallow-clones the provider into a temporary folder
 *   npm run pp-api-check -- <folder>     uses a clone you already have
 *
 * Writes nothing to the repository; output goes to the terminal.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const REPO = "https://github.com/microsoft/terraform-provider-power-platform";
const given = process.argv[2];
let dir = given;
let temp;
if (!dir) {
  temp = mkdtempSync(join(tmpdir(), "pp-provider-"));
  dir = join(temp, "provider");
  execFileSync("git", ["clone", "-q", "--depth", "1", REPO, dir], { stdio: "inherit", env: { ...process.env, GIT_LFS_SKIP_SMUDGE: "1" } });
}
try {
  const services = join(dir, "internal", "services");
  if (!existsSync(services)) throw new Error(`${dir} doesn't look like the provider (no internal/services).`);
  const commit = execFileSync("git", ["-C", dir, "log", "-1", "--format=%h %cs"]).toString().trim();

  // Paths the provider sends to its Power Platform API host.
  const pp = new Set();
  for (const svc of readdirSync(services)) {
    for (const f of readdirSync(join(services, svc)).filter((n) => /^api_.*\.go$/.test(n) && !n.endsWith("_test.go"))) {
      const src = readFileSync(join(services, svc, f), "utf8");
      // Each request names its host on the line before its path: keep only those on Urls.PowerPlatformUrl.
      for (const m of src.matchAll(/Host:\s*([^\n]+?),?\s*\n\s*Path:\s*(?:fmt\.Sprintf\()?"\/?([^"]+)"/g)) {
        // A host held in a variable counts when the file sets it from PowerPlatformUrl; older-API paths start "providers/".
        const onPp = /\.PowerPlatformUrl\b/.test(m[1]) || (/^\w+$/.test(m[1]) && /\.PowerPlatformUrl\b/.test(src) && !m[2].startsWith("providers/"));
        if (onPp && !m[2].startsWith("api/data")) pp.add(m[2].replace(/%s/g, "{id}"));
      }
    }
  }

  // The console's calls to the older admin APIs.
  const doc = JSON.parse(readFileSync(new URL("../docs/api-endpoints.json", import.meta.url), "utf8"));
  const old = [];
  for (const mod of doc.modules) for (const e of mod.services["Power Platform admin"] ?? []) old.push({ module: mod.id, ...e });

  const RESOURCES = [["Environments", /environment(?!Group)/i], ["Governance and DLP", /governance|polic|isolation/i], ["Connections", /connection/i], ["Apps", /apps\b|\/apps|appmanagement/i], ["Flows", /flow/i], ["Licensing and capacity", /licens|capacity|billing/i]];
  const resourceOf = (p) => RESOURCES.find(([, re]) => re.test(p))?.[0] ?? "Other";

  console.log(`Power Platform Terraform provider at ${commit}\n`);
  for (const [name] of [...RESOURCES, ["Other"]]) {
    const onNew = [...pp].filter((p) => resourceOf(p) === name).sort();
    const ours = old.filter((e) => resourceOf(e.path) === name);
    if (!onNew.length && !ours.length) continue;
    console.log(`== ${name}`);
    console.log(`  On api.powerplatform.com (provider): ${onNew.length ? "" : "none"}`);
    for (const p of onNew) console.log(`    ${p}`);
    console.log(`  Console (Power Platform admin calls): ${ours.length ? "" : "none"}`);
    for (const e of ours) console.log(`    ${e.method} ${e.path}  (${e.module})`);
    console.log("");
  }
} finally {
  if (temp) rmSync(temp, { recursive: true, force: true });
}
