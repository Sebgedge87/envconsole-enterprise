import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileStore, logKeys, parseConnectionString, TableStore } from "../src/core/store.js";
import type { ActionEntry } from "../src/core/actionLog.js";

const action = (n: number): ActionEntry => ({ at: new Date(Date.UTC(2026, 10, 10, 10, n)).toISOString(), env: "UAT", action: "turn-off", kind: "flow", id: `i${n}`, name: `Flow ${n}`, source: "dashboard", ok: true, actor: "alex@example.com" });

function withHome<T>(fn: () => Promise<T>): Promise<T> {
  const old = { home: process.env.PCX_HOME, act: process.env.PCX_ACTION_LOG, acc: process.env.PCX_ACCESS_LOG };
  process.env.PCX_HOME = mkdtempSync(join(tmpdir(), "pcx-store-"));
  delete process.env.PCX_ACTION_LOG;
  delete process.env.PCX_ACCESS_LOG;
  return fn().finally(() => {
    for (const [k, v] of [["PCX_HOME", old.home], ["PCX_ACTION_LOG", old.act], ["PCX_ACCESS_LOG", old.acc]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  });
}

test("the file store keeps logs, profiles and sessions on this machine", () =>
  withHome(async () => {
    const s = new FileStore();
    await s.appendAction(action(1));
    await s.appendAction(action(2));
    assert.deepEqual((await s.readActions(10)).map((a) => a.id), ["i2", "i1"], "newest first");
    await s.putProfile("Sam@Example.com", { pcxTheme: "dark" });
    assert.deepEqual(await s.getProfile("sam@example.com"), { pcxTheme: "dark" }, "one profile per person, whatever the case");
    await s.putSession("sid-1", "sealed", Date.now() + 60_000);
    assert.equal((await s.getSession("sid-1"))?.data, "sealed");
    await s.putSession("sid-2", "old", Date.now() - 1);
    assert.equal(await s.getSession("sid-2"), undefined, "expired sessions are gone");
    await s.deleteSession("sid-1");
    assert.equal(await s.getSession("sid-1"), undefined);
    await s.putState("switch-off:https://example.crm.dynamics.com", "history");
    assert.equal(await new FileStore().getState("switch-off:https://example.crm.dynamics.com"), "history");
  }));

test("connection strings: account key, SAS, and the local emulator", () => {
  assert.deepEqual(parseConnectionString("UseDevelopmentStorage=true").endpoint, "http://127.0.0.1:10002/devstoreaccount1");
  const k = parseConnectionString("DefaultEndpointsProtocol=https;AccountName=pcxlogs;AccountKey=a2V5;EndpointSuffix=core.windows.net");
  assert.deepEqual([k.endpoint, k.account, k.key], ["https://pcxlogs.table.core.windows.net", "pcxlogs", "a2V5"]);
  const sas = parseConnectionString("TableEndpoint=https://pcxlogs.table.core.windows.net/;SharedAccessSignature=sv=2022&sig=abc");
  assert.deepEqual([sas.endpoint, sas.account, sas.sas, sas.key], ["https://pcxlogs.table.core.windows.net", "pcxlogs", "sv=2022&sig=abc", undefined]);
  assert.throws(() => parseConnectionString("AccountName=x"), /AccountKey, SharedAccessSignature or Authentication=ManagedIdentity/);
  assert.throws(() => parseConnectionString("TableEndpoint=http://example.com;AccountKey=a2V5"), /https/);
});

test("log keys put the newest entries first in the table's own order", () => {
  const older = logKeys(new Date("2026-10-31T23:59:00Z"));
  const newer = logKeys(new Date("2026-11-01T00:01:00Z"));
  const later = logKeys(new Date("2026-11-01T00:02:00Z"));
  assert.ok(`${newer.PartitionKey}|${newer.RowKey}` < `${older.PartitionKey}|${older.RowKey}`, "across months");
  assert.ok(`${later.PartitionKey}|${later.RowKey}` < `${newer.PartitionKey}|${newer.RowKey}`, "within a month");
});

/** A small stand-in for the Table service that also checks each request's signature. */
function fakeTables(key: string, account: string) {
  const tables = new Map<string, Map<string, Record<string, unknown>>>();
  const versions = new Map<string, number>();
  const fetchImpl = async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
    const u = new URL(url);
    const sig = createHmac("sha256", Buffer.from(key, "base64")).update(`${init.headers["x-ms-date"]}\n/${account}${u.pathname}`, "utf8").digest("base64");
    const res = (status: number, body?: unknown, headers: Record<string, string> = {}) => ({ status, ok: status < 300, headers: { get: (n: string) => headers[n] ?? null }, text: async () => (body === undefined ? "" : JSON.stringify(body)) });
    if (init.headers.Authorization !== `SharedKeyLite ${account}:${sig}`) return res(403, { "odata.error": { message: { value: "bad signature" } } });
    const path = u.pathname.replace(/^\/[^/]+(?=\/)/, account === "devstoreaccount1" ? "" : "$&").replace(/^\/devstoreaccount1/, "");
    if (path === "/Tables" && init.method === "POST") {
      const name = JSON.parse(init.body!).TableName as string;
      if (tables.has(name)) return res(409);
      tables.set(name, new Map());
      return res(204);
    }
    const one = /^\/(\w+)\(PartitionKey='([^']*)',RowKey='([^']*)'\)$/.exec(decodeURIComponent(path));
    const all = /^\/(\w+)(\(\))?$/.exec(path);
    const t = tables.get((one ?? all)![1]!);
    if (!t) return res(404);
    if (one) {
      const k = `${one[2]}|${one[3]}`;
      const versionKey = `${one[1]}|${k}`;
      const version = versions.get(versionKey) ?? 0;
      const etag = `W/"${version}"`;
      if (init.method === "PUT") {
        if (init.headers["If-Match"] && init.headers["If-Match"] !== etag) return res(412);
        t.set(k, JSON.parse(init.body!));
        versions.set(versionKey, version + 1);
        return res(204);
      }
      if (init.method === "DELETE") { t.delete(k); versions.delete(versionKey); return res(204); }
      return t.has(k) ? res(200, t.get(k), { etag }) : res(404);
    }
    if (init.method === "POST") {
      const e = JSON.parse(init.body!);
      const k = `${e.PartitionKey}|${e.RowKey}`;
      if (t.has(k)) return res(409);
      t.set(k, e);
      versions.set(`${all![1]}|${k}`, 1);
      return res(204);
    }
    const top = Number(u.searchParams.get("$top") ?? 1000);
    const pk = /^PartitionKey eq '([^']*)'$/.exec(u.searchParams.get("$filter") ?? "")?.[1];
    const rows = [...t.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, v]) => v).filter((v) => pk === undefined || v.PartitionKey === pk);
    return res(200, { value: rows.slice(0, top) });
  };
  return { fetchImpl, tables };
}

test("Azure Table Storage: the tables are made once, requests are signed, logs read newest first", async () => {
  const conn = parseConnectionString("UseDevelopmentStorage=true");
  const fake = fakeTables(conn.key!, conn.account);
  const s = new TableStore(conn, fake.fetchImpl as never);
  for (const n of [1, 2, 3]) await s.appendAction(action(n));
  assert.deepEqual([...fake.tables.keys()].sort(), ["PcxAccess", "PcxActions", "PcxProfiles", "PcxRecords", "PcxSessions"]);
  assert.deepEqual((await s.readActions(2)).map((a) => a.id), ["i3", "i2"]);
  await s.appendAccess({ at: new Date().toISOString(), user: "val@example.com", event: "sign-in", role: "Viewer" });
  assert.equal((await s.readAccess(10))[0]!.user, "val@example.com");
  await s.putProfile("Val@Example.com", { pcxProject: "Schools" });
  assert.deepEqual(await s.getProfile("val@example.com"), { pcxProject: "Schools" });
  await s.putSession("sid", "sealed-data", Date.now() + 60_000);
  assert.equal((await s.getSession("sid"))?.data, "sealed-data");
  await s.deleteSession("sid");
  assert.equal(await s.getSession("sid"), undefined);
  // Records: by collection, one row each, listed in ID order and only from their own collection.
  await s.putRecord("switchoff|org.crm11.dynamics.com", "0002", { n: 2 });
  await s.putRecord("switchoff|org.crm11.dynamics.com", "0001", { n: 1 });
  await s.putRecord("switchoff|other.crm11.dynamics.com", "0001", { n: 9 });
  assert.deepEqual((await s.listRecords<{ n: number }>("switchoff|org.crm11.dynamics.com")).map((r) => [r.id, r.data.n]), [["0001", 1], ["0002", 2]]);
  assert.deepEqual(await s.getRecord("switchoff|other.crm11.dynamics.com", "0001"), { n: 9 });
  await assert.rejects(s.putRecord("x", "../escape", {}), /Bad record id/);
  const state = "items:" + "x".repeat(100_000);
  await s.putState("switch-off:https://example.crm.dynamics.com", state);
  const another = new TableStore(conn, fake.fetchImpl as never);
  assert.equal(await another.getState("switch-off:https://example.crm.dynamics.com"), state, "large snapshots are chunked and shared across server instances");
  await s.putState("switch-off:https://example.crm.dynamics.com", "updated");
  assert.equal(await another.getState("switch-off:https://example.crm.dynamics.com"), "updated");
  // Two hosted processes read the same version, then both update it.
  // ETag compare-and-swap must preserve both changes rather than losing one.
  const counterKey = "concurrent-test";
  await Promise.all([
    s.mutateState(counterKey, (old) => String(Number(old ?? "0") + 1)),
    another.mutateState(counterKey, (old) => String(Number(old ?? "0") + 1))
  ]);
  assert.equal(await s.getState(counterKey), "2");
  const wrong = new TableStore({ ...conn, key: Buffer.from("wrong").toString("base64") }, fake.fetchImpl as never);
  await assert.rejects(wrong.readActions(1), /bad signature/);
});
