import { it } from "node:test";
import assert from "node:assert/strict";
import { ConnectorError, type Reader } from "../platform/connect/contract.js";
import { readEither } from "../platform/connect/fallback.js";
import { legacyHostCalls, readCalls, recordCalls } from "../platform/connect/meter.js";
import { ConnectorHub } from "../platform/connect/hub.js";
import { MemoryBackend, OrgStore } from "../platform/storage/store.js";
import { systemContext } from "../platform/tenancy/context.js";

/** A reader that answers each GET with `answer` (or throws it), and counts the calls. */
function fake(base: string, answer: unknown): Reader & { n: number } {
  const r = {
    connector: "power-automate" as const, base, n: 0,
    async get<T>(): Promise<T> { r.n++; if (answer instanceof Error) throw answer; return answer as T; },
    async text(): Promise<string> { throw new Error("unused"); },
    async all<T>(): Promise<T[]> { throw new Error("unused"); }
  };
  return r;
}
const NEW = "https://api.powerplatform.com/";
const OLD = "https://api.bap.microsoft.com/providers/Microsoft.BusinessAppPlatform/scopes/admin/";
const envs = (raw: unknown) => { const v = (raw as { value?: unknown })?.value; return Array.isArray(v) ? v as string[] : undefined; };
const err = (status: number) => new ConnectorError(status === 403 ? "permission" : "not-found", `HTTP ${status}`, "power-automate", status);

it("reads from the Power Platform API when it answers, without calling the older API", async () => {
  const p = fake(NEW, { value: ["dev"] }), f = fake(OLD, { value: ["old"] });
  const noted: string[] = [];
  const r = await readEither({ reader: p, path: "environmentmanagement/environments", map: envs }, { reader: f, path: "environments", map: envs }, { noted: (k) => noted.push(k) });
  assert.deepEqual(r, { value: ["dev"], from: "primary" });
  assert.equal(f.n, 0);
  assert.deepEqual(noted, []);
});

it("falls back to the older API when the new read isn't offered (404) or answers in another shape, and notes it", async () => {
  for (const answer of [err(404), err(501), { something: "else" }]) {
    const p = fake(NEW, answer), f = fake(OLD, { value: ["old"] });
    const noted: string[] = [];
    const r = await readEither({ reader: p, path: "environmentmanagement/environments?api-version=1", map: envs }, { reader: f, path: "environments", map: envs }, { noted: (k) => noted.push(k) });
    assert.deepEqual(r, { value: ["old"], from: "fallback" });
    assert.deepEqual(noted, ["api.powerplatform.com GET environmentmanagement/environments"]);
  }
});

it("never hides a missing permission or an outage behind the older API", async () => {
  for (const status of [401, 403, 429, 500, 503]) {
    const p = fake(NEW, err(status)), f = fake(OLD, { value: ["old"] });
    await assert.rejects(readEither({ reader: p, path: "x", map: envs }, { reader: f, path: "y", map: envs }), (e: unknown) => e instanceof ConnectorError && e.status === status);
    assert.equal(f.n, 0, `status ${status} must not fall back`);
  }
  await assert.rejects(readEither({ reader: fake(NEW, err(404)), path: "x", map: envs }, { reader: fake(OLD, { nope: 1 }), path: "y", map: envs }), /expected shape/);
});

it("keeps fallbacks in the API call meter and sums calls to the older Power Platform APIs per function", async () => {
  const store = new OrgStore(new MemoryBackend(), systemContext("org-a", undefined, "test"));
  const hub = new ConnectorHub(systemContext("org-a", "acme", "test"), { clientId: "acme", addOns: [] } as never, undefined, {} as never, {} as never);
  hub.noteFallback("api.powerplatform.com GET environmentmanagement/environments");
  const meter = { calls: () => new Map([["api.bap.microsoft.com GET environments", 3], ["api.powerapps.com GET apps", 2], ["acme.crm11.dynamics.com GET roles", 5]]), fallbacks: () => hub.fallbacks() };
  await recordCalls(store, "acme", { module: "lifecycle", key: "GET /api/lifecycle" }, [meter]);
  await recordCalls(store, "acme", { module: "roles", key: "GET /api/roles" }, [{ calls: () => new Map([["acme.crm11.dynamics.com GET roles", 4]]) }]);
  const days = await readCalls(store, "acme", 7);
  assert.deepEqual(days[0]!.functions["GET /api/lifecycle"]!.fallbacks, { "GET environmentmanagement/environments": 1 });
  assert.equal(days[0]!.functions["GET /api/roles"]!.fallbacks, undefined);
  assert.deepEqual(legacyHostCalls(days), [{ key: "GET /api/lifecycle", module: "lifecycle", byHost: { "api.bap.microsoft.com": 3, "api.powerapps.com": 2 }, total: 5, fallbacks: 1 }]);
});
