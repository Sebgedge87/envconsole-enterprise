import { readXlsx } from "../platform/documents/xlsx.js";
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { CAPACITY_HANDLERS, CAPACITY_MANIFEST, capacityGrowth, type CapacityReading } from "../modules/dataverse/capacity/index.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

const PP = "aaaaaaaa-0000-0000-0000-000000000001";
const dvRoutes = [
  ["GET", /RetrieveCurrentOrganization/, 200, { Detail: { EnvironmentId: PP } }],
  ["GET", /EntityDefinitions/, 200, { value: [{ LogicalName: "contact", DisplayName: { UserLocalizedLabel: { Label: "Contact" } } }, { LogicalName: "account" }, { LogicalName: "x_y", IsIntersect: true }] }],
  ["GET", /RetrieveTotalRecordCount/, 200, { EntityRecordCountCollection: { Keys: ["contact", "account"], Values: [5000, 12] } }]
] as const;

describe("capacity", () => {
  // The account holds the admin role, so Microsoft would accept anything: the console still only reads.
  const ms = fakeMicrosoft([
    ...(dvRoutes as any),
    ["GET", new RegExp(`api\\.bap\\.microsoft\\.com/.*environments/${PP}\\?api-version=2021-04-01&\\$expand=properties\\.capacity`), 200, {
      properties: { capacity: [{ capacityType: "Database", actualConsumption: 2.5, capacityUnit: "GB", updatedOn: "2026-12-13T00:00:00Z" }, { capacityType: "File", actualConsumption: 300, capacityUnit: "MB" }, { capacityType: "Log", actualConsumption: 40, capacityUnit: "MB" }] }
    }],
    ["POST", /./, 200, {}],
    ["PATCH", /./, 200, {}],
    ["DELETE", /./, 200, {}]
  ]);
  let s: Awaited<ReturnType<typeof moduleServer>>;
  before(async () => {
    s = await moduleServer([{ manifest: CAPACITY_MANIFEST, handlers: CAPACITY_HANDLERS }], ms);
  });
  after(() => s.close());

  it("reads capacity with GET only, to the capacity endpoint only, and keeps one reading a day (criterion 17)", async () => {
    const r = await s.call("/api/capacity/report?environment=prod", "vic");
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.current.databaseMb, 2560);
    assert.equal(r.json.current.fileMb, 300);
    assert.deepEqual(r.json.tables.map((t: { table: string }) => t.table), ["contact", "account"]);
    await s.call("/api/capacity/report?environment=prod", "vic");
    assert.equal(r.json.history.length, 1);
    assert.ok(ms.sent.length > 0);
    assert.deepEqual([...new Set(ms.sent.map((x) => x.method))], ["GET"]);
    for (const x of ms.sent.filter((x) => x.url.includes("api.bap.microsoft.com"))) assert.match(x.url, /\/scopes\/admin\/environments\/[^/?]+\?api-version=2021-04-01&\$expand=properties\.capacity$/);
    const h = await s.call("/api/capacity/history?environment=prod", "vic");
    assert.equal(h.json.history.length, 1);
  });

  it("names the role to ask for when the account doesn't have it", async () => {
    const ms2 = fakeMicrosoft([...(dvRoutes as any), ["GET", /api\.bap\.microsoft\.com/, 403, { error: { message: "Forbidden" } }]]);
    const s2 = await moduleServer([{ manifest: CAPACITY_MANIFEST, handlers: CAPACITY_HANDLERS }], ms2);
    try {
      const r = await s2.call("/api/capacity/report?environment=dev");
      assert.equal(r.status, 200);
      assert.match(r.json.error, /Power Platform administrator or Dynamics 365 administrator role/);
      assert.equal(r.json.current, undefined);
    } finally {
      s2.close();
    }
  });

  it("exports the client's readings and table counts with GET only", async () => {
    const r = await s.call("/api/capacity/workbook?environment=prod", "vic");
    assert.equal(r.status, 200);
    const sheets = readXlsx(r.bytes);
    assert.deepEqual(sheets.map((x) => x.name), ["Capacity", "Readings", "Largest tables"]);
    assert.match(JSON.stringify(sheets[1]), /2560/);
    assert.match(JSON.stringify(sheets[2]), /contact/);
    assert.ok(ms.sent.every((x) => x.method === "GET"));
    assert.equal((await s.call("/api/capacity/workbook?environment=nope", "vic")).status, 404);
  });

  it("refuses an environment that isn't the client's", async () => {
    const r = await s.call("/api/capacity/report?environment=nope");
    assert.equal(r.status, 404);
  });

  it("works out growth and a projection once readings are a week apart", () => {
    const day = (n: number, db: number): CapacityReading => ({ date: new Date(Date.UTC(2026, 10, 1 + n)).toISOString().slice(0, 10), databaseMb: db, fileMb: 100, logMb: 10 });
    assert.equal(capacityGrowth([day(0, 1000), day(3, 1030)]), undefined);
    const g = capacityGrowth([day(0, 1000), day(10, 1100), day(20, 1200)])!;
    assert.equal(Math.round(g.perMonthMb.database), 300);
    assert.equal(Math.round(g.projectedMb[0]!.database), 2100);
    assert.equal(g.perMonthMb.file, 0);
  });
});
