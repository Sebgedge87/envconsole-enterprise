/** Local mode shows every page: a fresh install is on Professional, and a chosen plan is kept. */
import assert from "node:assert/strict";
import { it } from "node:test";
import { ensureLocalAdmin } from "../apps/local/main.js";
import { Directory } from "../platform/directory/directory.js";
import { MemoryBackend, OrgStore } from "../platform/storage/store.js";
import { systemContext } from "../platform/tenancy/context.js";

it("starts local mode on Professional, and keeps a plan someone chose", async () => {
  const backend = new MemoryBackend();
  await ensureLocalAdmin(backend);
  const ctx = systemContext("local", undefined, "test");
  const dir = new Directory(new OrgStore(backend, ctx), ctx);
  assert.equal((await dir.plan()).plan, "professional");
  await dir.setPlan({ plan: "essentials" });
  await ensureLocalAdmin(backend);
  assert.equal((await dir.plan()).plan, "essentials");
});
