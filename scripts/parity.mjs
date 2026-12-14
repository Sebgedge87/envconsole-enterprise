// Parse the original TypeScript as data. Never execute code from the reference repository.
import ts from "typescript";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { CORE_MODULES } from "../dist/apps/modules.js";
import { ADMIN_MANIFEST } from "../dist/platform/admin/admin.js";

const path = resolve(process.argv[2] ?? "../EnvironmentConsole", "src/core/usecases.ts");
const file = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest);
const array = file.statements.filter(ts.isVariableStatement).flatMap(s => [...s.declarationList.declarations])
  .find(d => d.name.getText(file) === "USE_CASES")?.initializer;
if (!array || !ts.isArrayLiteralExpression(array) || !array.elements.length) throw Error("Missing USE_CASES array");
function field(row, key) {
  const value = row.properties.find(p => p.name?.getText(file) === key)?.initializer;
  if (!value || !ts.isStringLiteral(value)) throw Error("Missing literal " + key);
  return value.text;
}
const cases = array.elements.map(row => ({ id: field(row, "id"), title: field(row, "feature"), area: field(row, "area") }));
const ids = new Set(cases.map(c => c.id));
if (ids.size !== cases.length) throw Error("Duplicate use case");
const owners = new Map();
for (const m of [ADMIN_MANIFEST, ...CORE_MODULES.map(m => m.manifest)]) {
  for (const id of m.useCases) {
    if (!ids.has(id)) throw Error("Unknown original use case " + id);
    owners.set(id, [...(owners.get(id) ?? []), m.id]);
  }
}
const gaps = cases.filter(c => !owners.has(c.id));
const partial = new Map([
  ["overview", "Missing alerts, reachability, changes, release and usage tiles, and failure history charts."],
  ["health", "24 of 67 checks implemented. Multi-environment runs, full evidence, scores and report exports remain."],
  ["licences", "Counts and planning available. Reclaim and downgrade analysis still outstanding."]
]);
console.log("# Original console comparison\n");
console.log(`Compared ${cases.length} original use cases with enterprise module manifests. ${gaps.length} have no declared owner. A manifest match alone does not prove functional parity.\n`);
console.log("Do not retire the original console until all gaps are closed and the owner signs off. The use-case inventory and the 54-function design review group features differently.\n");
for (const [heading, rows] of [["Unmapped use cases", gaps], ["Declared in Enterprise", cases.filter(c => owners.has(c.id))]]) {
  console.log("## " + heading + "\n\n| Area | Original feature | ID | Module or review note |\n|---|---|---|---|");
  for (const c of rows) console.log(`| ${c.area} | ${c.title} | \`${c.id}\` | ${owners.get(c.id)?.join(", ") ?? "Unmapped"} ${partial.get(c.id) ?? ""} |`);
  if (rows === gaps) console.log();
}
if (process.argv.includes("--strict") && (gaps.length || partial.size)) process.exitCode = 1;
