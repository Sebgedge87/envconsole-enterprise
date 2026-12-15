import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DataverseClient } from "../src/core/dataverse.js";
import { listAuditEntries } from "../src/core/audit.js";
import { DEV, fakeFetch, fakeTokens } from "./helpers.js";

test("the Audit page's changes for a table: finished days are read once and kept, today is read live", async () => {
  const now = new Date("2026-11-12T15:00:00Z");
  const rows = ["2026-11-12T09:00:00Z", "2026-11-11T09:00:00Z", "2026-11-10T09:00:00Z"].map((at, i) => ({
    auditid: `a${i}`, createdon: at, action: 2, objecttypecode: "account", _objectid_value: `r${i}`,
    changedata: JSON.stringify({ changedAttributes: [{ logicalName: i === 1 ? "name" : "creditlimit", oldValue: "1", newValue: "2" }] })
  }));
  const reads: string[] = [];
  const f = fakeFetch((c) => {
    const u = decodeURIComponent(c.url);
    if (!u.includes("/audits?")) return undefined;
    reads.push(u);
    const from = /createdon ge (\S+)/.exec(u)![1]!;
    const to = /createdon lt (\S+)/.exec(u)?.[1];
    return { body: { value: rows.filter((r) => r.createdon >= from && (!to || r.createdon < to)) } };
  });
  const client = new DataverseClient(DEV, fakeTokens, { fetchImpl: f.fn });
  const cacheDir = join(mkdtempSync(join(tmpdir(), "pcx-day-")), "audit");
  const since = new Date("2026-11-09T00:00:00Z");
  assert.equal((await listAuditEntries(client, "account", since, { cacheDir, now })).length, 3);
  assert.equal(reads.length, 2);
  reads.length = 0;
  const one = await listAuditEntries(client, "account", since, { cacheDir, now, column: "name" });
  assert.equal(reads.length, 1, "only today is read again");
  assert.deepEqual(one.map((e) => e.id), ["a1"], "one column's changes, from the kept days");
  // Without a folder (the hosted site), it reads straight from the environment as before.
  reads.length = 0;
  await listAuditEntries(client, "account", since, { now });
  assert.equal(reads.length, 1);
});
