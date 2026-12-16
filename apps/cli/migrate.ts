/**
 * `node dist/apps/cli/migrate.js <bundle.json> [--data DIR] [--org ID] [--dry-run]`
 * Imports a current Env Console export bundle into one organisation of a file or Azure Table store.
 */
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkBundle, importLegacy, type ImportReport } from "../../platform/migration/legacy.js";
import { AzureTableBackend } from "../../platform/storage/azuretable.js";
import { azureToken } from "../../platform/legacy/bridge.js";
import { FileBackend } from "../../platform/storage/filebackend.js";
import { OrgStore } from "../../platform/storage/store.js";
import { systemContext } from "../../platform/tenancy/context.js";

/** Reads the arguments, runs the import and returns the report. */
export async function migrateCommand(args: string[]): Promise<ImportReport> {
  const options=new Map<string,string>();
  let file:string|undefined;
  for (let i=0;i<args.length;i++) {
    const arg=args[i]!;
    if (!arg.startsWith("--")) {
      if (file) throw new Error("Give one bundle file.");
      file=arg;
    } else if (arg==="--dry-run") options.set(arg,"yes");
    else {
      const value=args[++i];
      if (!["--org","--data","--account","--table"].includes(arg) || options.has(arg) || !value || value.startsWith("--"))
        throw new Error("Unknown, repeated or incomplete option: "+arg);
      options.set(arg,value);
    }
  }
  if (!file) throw new Error("Give the export bundle to import, for example: migrate pcx-export.json");
  const account=options.get("--account"), table=options.get("--table");
  if (account || table) {
    if (!account || !/^[a-z0-9]{3,24}$/.test(account) || !table || !options.has("--org") || options.has("--data"))
      throw new Error("Azure migration needs --account, --table and --org, without --data.");
  }
  const bundle=checkBundle(JSON.parse(await readFile(file,"utf8")));
  const ctx=systemContext(options.get("--org")??"local",undefined,"migrate");
  const backend=account && table?new AzureTableBackend({
    endpoint:"https://"+account+".table.core.windows.net",table,
    auth:{kind:"token",token:()=>azureToken("https://storage.azure.com/")}
  }):new FileBackend(options.get("--data")??".data");
  return importLegacy(new OrgStore(backend,ctx),ctx,bundle,{dryRun:options.has("--dry-run")});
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
