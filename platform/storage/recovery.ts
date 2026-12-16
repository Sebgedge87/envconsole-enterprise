/** Offline, authenticated partition snapshots. Restore into an empty target only. */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { verifyAudit } from "../audit/audit.js";
import { assertId, systemContext } from "../tenancy/context.js";
import { assertPath, OrgStore, type Backend } from "./store.js";

const header=Buffer.from("ECE-backup-v1\n");
type Row=[string,string];

async function audit(backend:Backend,org:string,rows:Row[]) {
  const months=new Set<string>();
  for (const [path] of rows) {
    const m=/^rec\/audit\/(\d{6})\//.exec(path);
    if(m) months.add(m[1]!);
  }
  const store=new OrgStore(backend,systemContext(org,undefined,"recovery"));
  const head=await store.getState("audit-head");
  const check=await verifyAudit(store,[...months]);
  if(!check.ok || (head?JSON.parse(head).seq:0)!==check.entries) throw new Error("Audit verification failed.");
}

/** Read one stopped organisation twice to detect concurrent changes before encrypting its snapshot. */
export async function backup(backend:Backend,org:string,key:Buffer) {
  assertId(org,"organisation");
  const keys=await backend.list(org,"");
  if(!keys.length) throw new Error("The organisation is empty.");
  const rows:Row[]=[];
  for (const path of keys) {
    assertPath(path);
    const record=await backend.get(org,path);
    if(!record) throw new Error("Record disappeared during backup.");
    rows.push([path,record.value]);
  }
  await audit(backend,org,rows);
  for(const [path,value] of rows)
    if((await backend.get(org,path))?.value!==value) throw new Error("Stop writers and retry the backup.");
  if(JSON.stringify(keys)!==JSON.stringify(await backend.list(org,""))) throw new Error("Partition changed during backup.");
  const iv=randomBytes(12);
  const cipher=createCipheriv("aes-256-gcm",key,iv);
  cipher.setAAD(header);
  const payload=Buffer.concat([cipher.update(JSON.stringify({org,at:new Date().toISOString(),rows})),cipher.final()]);
  return Buffer.concat([header,iv,cipher.getAuthTag(),payload]);
}

/** Authenticate the entire snapshot before any writes. Check the recovered values and audit chain. */
export async function restore(backend:Backend,org:string,key:Buffer,file:Buffer) {
  assertId(org,"organisation");
  const offset=header.length;
  if(!header.equals(file.subarray(0,offset))) throw new Error("Unknown backup format.");
  const decipher=createDecipheriv("aes-256-gcm",key,file.subarray(offset,offset+12));
  decipher.setAAD(header);
  decipher.setAuthTag(file.subarray(offset+12,offset+28));
  const raw=Buffer.concat([decipher.update(file.subarray(offset+28)),decipher.final()]);
  const data=JSON.parse(raw.toString()) as {org:string;at:string;rows:Row[]};
  if(data.org!==org || !data.rows.length) throw new Error("Wrong organisation or empty backup.");
  const keys=new Set<string>();
  for(const [path,value] of data.rows) {
    assertPath(path);
    if(typeof value!=="string" || keys.has(path)) throw new Error("Invalid backup row.");
    keys.add(path);
  }
  if((await backend.list(org,"")).length) throw new Error("Restore requires an empty target partition.");
  for(const [path,value] of data.rows)
    if(!await backend.put(org,path,value,null)) throw new Error("Concurrent write during restore.");
  if((await backend.list(org,"")).length!==keys.size) throw new Error("Unexpected recovered record count.");
  for(const [path,value] of data.rows)
    if((await backend.get(org,path))?.value!==value) throw new Error("Restored data differs.");
  await audit(backend,org,data.rows);
  return {at:data.at,records:keys.size};
}
