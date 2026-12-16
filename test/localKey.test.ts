import { it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localKey } from "../apps/local/signin.js";

const none = {kind:"none" as const,protect:async(s:string)=>s,unprotect:async(s:string)=>s};
const windows = {kind:"dpapi" as const,protect:async(s:string)=>Buffer.from(s).toString("hex"),
  unprotect:async(s:string)=>Buffer.from(s,"hex").toString()};

it("preserves the original local key through Windows wrapping and refuses a different account",async t=>{
  const root=mkdtempSync(join(tmpdir(),"ece-key-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const file=join(root,"keys","signin.key");
  const original=await localKey(root,none);
  const raw=readFileSync(file,"utf8");
  await assert.rejects(localKey(root,{...windows,unprotect:async()=>"wrong"}),/verify/);
  assert.equal(readFileSync(file,"utf8"),raw);
  assert.deepEqual(await localKey(root,windows),original);
  const wrapped=readFileSync(file,"utf8");
  assert.match(wrapped,/^dpapi:v1:/);
  assert.ok(!wrapped.includes(raw));
  assert.deepEqual(await localKey(root,windows),original);
  await assert.rejects(localKey(root,none),/Windows account/);
  await assert.rejects(localKey(root,{...windows,unprotect:async()=>{throw new Error("different user");}}),/different user/);
  assert.equal(readFileSync(file,"utf8"),wrapped);
});

it("writes only protected keys on first Windows start and refuses corrupt files",async t=>{
  const root=mkdtempSync(join(tmpdir(),"ece-new-key-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const file=join(root,"keys","signin.key");
  const key=await localKey(root,windows);
  assert.equal(key.length,32);
  assert.match(readFileSync(file,"utf8"),/^dpapi:v1:/);
  writeFileSync(file,"invalid");
  await assert.rejects(localKey(root,windows),/Invalid local sign-in key/);
  assert.equal(readFileSync(file,"utf8"),"invalid");
});
