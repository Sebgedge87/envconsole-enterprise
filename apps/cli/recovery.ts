/** Backup or restore an offline Azure Table partition using the operator's Azure identity. */
import { readFile, writeFile } from "node:fs/promises";
import { azureToken } from "../../platform/legacy/bridge.js";
import { AzureTableBackend } from "../../platform/storage/azuretable.js";
import { backup, restore } from "../../platform/storage/recovery.js";

const [op,account,table,org,path]=process.argv.slice(2);
if(!account || !/^[a-z0-9]{3,24}$/.test(account) || !table || !org || !path || !["backup","restore"].includes(op??""))
  throw new Error("Use recovery.js backup|restore ACCOUNT TABLE ORG FILE");
const key=Buffer.from(process.env.PCX_BACKUP_KEY??"","base64");
if(key.length!==32) throw new Error("Provide a 32-byte base64 PCX_BACKUP_KEY from separate secure storage.");
const backend=new AzureTableBackend({endpoint:"https://"+account+".table.core.windows.net",table,
  auth:{kind:"token",token:()=>azureToken("https://storage.azure.com/")}});
if(op==="backup"){
  const encrypted=await backup(backend,org,key);
  await writeFile(path,encrypted,{mode:0o600,flag:"wx",flush:true});
  console.log("Encrypted snapshot saved.");
} else console.log("Verified restore",await restore(backend,org,key,await readFile(path)));
