/**
 * Report delivery: when a delivery is due, saving and sending through the routes, the file saved to the
 * folder, and a log that holds a summary only (never the report).
 */
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { DELIVERY_HANDLERS, DELIVERY_JOBS, DELIVERY_MANIFEST, deliverDue, deliveryPath, duePeriod, type Delivery } from "../modules/shared/delivery/index.js";
import { setSelfFetch } from "../platform/jobs/selffetch.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

const at = (d: number, h: number) => new Date(2026, 11, d, h, 5); // December 2026: the 14th is a Monday.

describe("report delivery: when it's due", () => {
  it("is due once per day, week or month from its hour, and catches up later in the week or month", () => {
    assert.equal(duePeriod({ frequency: "daily", day: 1, hour: 4, on: true }, at(15, 3)), undefined);
    assert.equal(duePeriod({ frequency: "daily", day: 1, hour: 4, on: true }, at(15, 4)), "2026-12-15");
    assert.equal(duePeriod({ frequency: "daily", day: 1, hour: 4, on: false }, at(15, 9)), undefined);
    const weekly = { frequency: "weekly" as const, day: 2, hour: 6, on: true };
    assert.equal(duePeriod(weekly, at(14, 9)), undefined);
    assert.equal(duePeriod(weekly, at(15, 5)), undefined);
    assert.equal(duePeriod(weekly, at(15, 6)), "w2026-12-14");
    assert.equal(duePeriod(weekly, at(18, 1)), "w2026-12-14");
    assert.equal(duePeriod({ frequency: "monthly", day: 3, hour: 4, on: true }, at(2, 9)), undefined);
    assert.equal(duePeriod({ frequency: "monthly", day: 3, hour: 4, on: true }, at(17, 0)), "2026-12");
  });

  it("asks for the environment and last month when the report needs them", () => {
    const d = { route: "/api/monthly/report", format: "docx", environment: { query: "env", id: "e1", name: "Prod" }, monthQuery: "month" } as Delivery;
    assert.equal(deliveryPath(d, at(3, 4)), "/api/monthly/report?format=docx&env=e1&month=2026-11");
  });
});

describe("report delivery: routes and the job", () => {
  let s: Awaited<ReturnType<typeof moduleServer>>;
  let dir: string;
  const fetched: string[] = [];
  before(async () => {
    s = await moduleServer([{ manifest: DELIVERY_MANIFEST, handlers: DELIVERY_HANDLERS, jobs: DELIVERY_JOBS }], fakeMicrosoft([] as any));
    dir = await mkdtemp(join(tmpdir(), "delivery-"));
    setSelfFetch(async (path, clientId) => { fetched.push(`${clientId} ${path}`); return { data: Buffer.from("REPORT BODY"), type: "text/csv", name: "licences.csv" }; });
  });
  after(async () => { setSelfFetch(undefined); s.close(); await rm(dir, { recursive: true, force: true }); });

  it("checks what it's given, and only people who may manage it can change it", async () => {
    assert.equal((await s.call("/api/delivery/save", "alex", { method: "PUT", body: { name: "X", route: "https://evil.example.com", format: "csv", frequency: "daily", hour: 4 } })).status, 400);
    assert.equal((await s.call("/api/delivery/save", "alex", { method: "PUT", body: { name: "X", route: "/api/licences/export", format: "csv", frequency: "daily", hour: 4, folder: "relative/path" } })).status, 400);
    assert.equal((await s.call("/api/delivery/save", "vic", { method: "PUT", body: { name: "X", route: "/api/licences/export", format: "csv", frequency: "daily", hour: 4 } })).status, 403);
    assert.equal((await s.call("/api/delivery/teams", "alex", { method: "PUT", body: { webhook: "https://example.com/hook" } })).status, 400);
  });

  it("saves the file to the folder when due, once, and logs a summary without the report", async () => {
    const saved = await s.call("/api/delivery/save", "alex", { method: "PUT", body: { name: "Licences", route: "/api/licences/export", format: "csv", frequency: "daily", hour: 4, folder: dir, teams: false } });
    assert.equal(saved.status, 200, JSON.stringify(saved.json));
    const now = at(16, 7);
    const line = await deliverDue({ store: s.store, clientId: "acme", clientName: "Acme", fetchReport: async (p, c) => { fetched.push(`${c} ${p}`); return { data: Buffer.from("REPORT BODY"), type: "text/csv", name: "licences.csv" }; }, now });
    assert.equal(line, "1 report delivered");
    assert.equal(await deliverDue({ store: s.store, clientId: "acme", clientName: "Acme", fetchReport: async () => { throw new Error("should not run twice"); }, now }), "Nothing due.");
    assert.ok(fetched.includes("acme /api/licences/export?format=csv"));
    const files = await readdir(dir);
    assert.deepEqual(files, ["2026-12-16 licences.csv"]);
    assert.equal(await readFile(join(dir, files[0]!), "utf8"), "REPORT BODY");
    const list = await s.call("/api/delivery/list", "vic");
    assert.equal(list.status, 200);
    assert.equal(list.json.log.length, 1);
    assert.equal(list.json.log[0].ok, true);
    assert.equal(list.json.canManage, false);
    assert.doesNotMatch(JSON.stringify(list.json), /REPORT BODY/);
  });

  it("sends now by hand and records a failure plainly", async () => {
    const id = (await s.call("/api/delivery/list")).json.deliveries[0].id;
    const ok = await s.call("/api/delivery/send", "alex", { method: "POST", body: { id } });
    assert.equal(ok.status, 200, JSON.stringify(ok.json));
    assert.equal(ok.json.ok, true);
    setSelfFetch(async () => { throw new Error("Nothing kept yet"); });
    const bad = await s.call("/api/delivery/send", "alex", { method: "POST", body: { id } });
    assert.equal(bad.json.ok, false);
    assert.equal(bad.json.error, "Nothing kept yet");
  });
});
