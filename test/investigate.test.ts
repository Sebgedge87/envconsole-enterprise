/** Record investigation: reads only, keeps nothing about the record, and refuses an id that isn't a GUID. */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { INVESTIGATE_HANDLERS, INVESTIGATE_MANIFEST } from "../modules/dataverse/investigate/index.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

describe("record investigation", () => {
  let s: Awaited<ReturnType<typeof moduleServer>>;
  const ms = fakeMicrosoft([
    ["GET", /asyncoperations/, 200, { value: [] }],
    ["GET", /organizations/, 200, { value: [{ organizationid: "o1", plugintracelogsetting: 1 }] }],
    ["GET", /plugintracelogs/, 200, { value: [{ plugintracelogid: "t1", typename: "Example.Plugin", messagename: "Update", primaryentity: "account", exceptiondetails: "Boom 11111111-2222-3333-4444-555555555555", messageblock: "", createdon: new Date().toISOString(), performanceexecutionduration: 12, depth: 1, mode: 0, correlationid: "c1" }] }]
  ]);
  before(async () => { s = await moduleServer([{ manifest: INVESTIGATE_MANIFEST, handlers: INVESTIGATE_HANDLERS }], ms); });
  after(() => s.close());

  it("refuses an id that isn't a GUID", async () => {
    assert.equal((await s.call("/api/investigate/record", "alex", { method: "POST", body: { environment: "dev", recordId: "abc" } })).status, 400);
  });

  it("reads plug-in logs for the record with GETs only and keeps none of it", async () => {
    const before = JSON.stringify(await s.store.listRecords("client/acme/investigate").catch(() => []));
    const r = await s.call("/api/investigate/record", "alex", { method: "POST", body: { environment: "dev", recordId: "11111111-2222-3333-4444-555555555555", days: 7 } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.ok(ms.sent.every((x) => x.method === "GET"));
    assert.ok(Array.isArray(r.json.plugins.logs), JSON.stringify(r.json.plugins));
    assert.equal(r.json.plugins.logs[0].typeName, "Example.Plugin");
    assert.equal(JSON.stringify(await s.store.listRecords("client/acme/investigate").catch(() => [])), before);
  });
});
