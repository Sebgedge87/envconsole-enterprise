import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AzureTableBackend, fromProperties, MAX_VALUE_CHARS, TableError, toProperties } from "../platform/storage/azuretable.js";
import { fakeTableService } from "./faketable.js";

const make = (svc = fakeTableService()) => new AzureTableBackend({ endpoint: "https://example.table.core.windows.net/", table: "Pcx", auth: { kind: "token", token: async () => "token-1" }, fetch: svc.fetch });

describe("azure table backend", () => {
  it("splits large values over properties and joins them back", async () => {
    const big = "x".repeat(70_000) + "end";
    const props = toProperties(big);
    assert.equal(props.N, 3);
    assert.equal(fromProperties(props), big);
    assert.equal(fromProperties(toProperties("")), "");
    assert.throws(() => toProperties("x".repeat(MAX_VALUE_CHARS + 1)), TableError);
    const b = make();
    await b.ensureTable();
    await b.put("org-a", "state/branding", big);
    assert.equal((await b.get("org-a", "state/branding"))?.value, big);
  });

  it("keeps keys with slashes, quotes in partitions, and prefix lists in order across pages", async () => {
    const b = make(fakeTableService(2));
    await b.ensureTable();
    for (const k of ["rec/c/2", "rec/c/1", "rec/c/sub/3", "rec/d/1", "rec/c-x/1"]) await b.put("o'rg", k, "v");
    assert.deepEqual(await b.list("o'rg", "rec/c/"), ["rec/c/1", "rec/c/2", "rec/c/sub/3"]);
    assert.deepEqual(await b.list("other", "rec/"), []);
  });

  it("signs with the bearer token and a service version, and only sends what the API needs", async () => {
    const svc = fakeTableService();
    const b = make(svc);
    await b.ensureTable();
    await b.get("org-a", "x");
    const h = svc.seen[1]?.headers ?? {};
    assert.equal(h.authorization, "Bearer token-1");
    assert.ok(h["x-ms-version"]);
    assert.match(svc.seen[1]?.url ?? "", /^https:\/\/example\.table\.core\.windows\.net\/Pcx\(PartitionKey=/);
  });

  it("signs with Shared Key Lite for Azurite", async () => {
    const svc = fakeTableService();
    const b = new AzureTableBackend({ endpoint: "http://127.0.0.1:10002/devstoreaccount1", table: "Pcx", auth: { kind: "sharedKey", account: "devstoreaccount1", key: Buffer.from("k").toString("base64") }, fetch: svc.fetch });
    await b.ensureTable();
    assert.match(svc.seen[0]?.headers.authorization ?? "", /^SharedKeyLite devstoreaccount1:[A-Za-z0-9+/=]+$/);
  });

  it("turns service refusals into plain errors with the status", async () => {
    const b = new AzureTableBackend({ endpoint: "https://example.table.core.windows.net", table: "Pcx", auth: { kind: "token", token: async () => "" }, fetch: fakeTableService().fetch });
    await assert.rejects(b.get("o", "k"), (e: unknown) => e instanceof TableError && e.status === 403 && /AuthenticationFailed/.test(e.message));
    assert.throws(() => new AzureTableBackend({ endpoint: "https://x", table: "bad-name", auth: { kind: "token", token: async () => "" } }), TableError);
  });
});
