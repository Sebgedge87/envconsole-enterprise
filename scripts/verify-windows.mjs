// Exercise the real DPAPI adapter using disposable data and two separate Node processes.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes, createHash } from "node:crypto";
assert.equal(process.platform,"win32","Requires native Windows");
const dir=mkdtempSync(join(tmpdir(),"enterprise-dpapi-"));
try {
  mkdirSync(join(dir,"keys"));
  const file=join(dir,"keys","signin.key");
  const key=randomBytes(32);
  writeFileSync(file,key.toString("base64"));
  const run=()=>execFileSync(process.execPath,["--input-type=module","-e",`
    import { localKey } from "./dist/apps/local/signin.js";
    import { createHash } from "node:crypto";
    const key=await localKey(process.argv[1]);
    console.log(createHash("sha256").update(key).digest("hex"));
  `,dir],{encoding:"utf8"}).trim();
  const expected=createHash("sha256").update(key).digest("hex");
  assert.equal(run(),expected);
  const protectedKey=readFileSync(file,"utf8");
  assert.match(protectedKey,/^dpapi:v1:/);
  assert.ok(!protectedKey.includes(key.toString("base64")));
  assert.equal(run(),expected);
  assert.equal(readFileSync(file,"utf8"),protectedKey);
  console.log("DPAPI migration and restart verified");
} finally { rmSync(dir,{recursive:true,force:true}); }
