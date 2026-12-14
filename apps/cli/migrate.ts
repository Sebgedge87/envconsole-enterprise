/**
 * `node dist/apps/cli/migrate.js <bundle.json> [--data DIR] [--org ID] [--dry-run]`
 * Imports a current Env Console export bundle into one organisation of a local (file) store.
 */
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkBundle, importLegacy, type ImportReport } from "../../platform/migration/legacy.js";
import { FileBackend } from "../../platform/storage/filebackend.js";
import { OrgStore } from "../../platform/storage/store.js";
import { systemContext } from "../../platform/tenancy/context.js";

/** Reads the arguments, runs the import and returns the report. */
export async function migrateCommand(args: string[]): Promise<ImportReport> {
  const file = args.find((a) => !a.startsWith("--"));
  if (!file) throw new Error("Give the export bundle to import, for example: migrate pcx-export.json");
  const opt = (name: string) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const bundle = checkBundle(JSON.parse(await readFile(file, "utf8")));
  const ctx = systemContext(opt("org") ?? "local", undefined, "migrate");
  return importLegacy(new OrgStore(new FileBackend(opt("data") ?? ".data"), ctx), ctx, bundle, { dryRun: args.includes("--dry-run") });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  migrateCommand(process.argv.slice(2)).then(
    (r) => {
      console.log(`Clients: ${r.clients.filter((c) => c.created).length} new, ${r.clients.filter((c) => !c.created).length} already there.`);
      console.log(`Environments: ${r.environments.filter((e) => e.created).length} new, ${r.environments.filter((e) => !e.created).length} already there.`);
      console.log(`Records: ${r.records.copied} copied, ${r.records.alreadyThere} already there.`);
      for (const n of r.notes) console.log(`Note: ${n}`);
    },
    (e: unknown) => {
      console.error(e instanceof Error ? e.message : e);
      process.exitCode = 1;
    }
  );
}
