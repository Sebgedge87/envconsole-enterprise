/** Free up storage: counts and savings with GET; deletes only through the change route, after approval. */
import assert from "node:assert/strict";
import { it } from "node:test";
import { STORAGE_HANDLERS, STORAGE_MANIFEST, STORAGE_RUNNER, checkBefore, countFetch, expectedSaving } from "../modules/dataverse/storage/index.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

const PP = "22222222-0000-4000-8000-000000000001";
const module = { manifest: STORAGE_MANIFEST, handlers: STORAGE_HANDLERS, runners: { "storage.": STORAGE_RUNNER } };
const answers = (): [string, RegExp, number, unknown][] => [
  ["GET", /RetrieveCurrentOrganization/, 200, { Detail: { EnvironmentId: PP } }],
  ["GET", /storage\/tables/, 200, { value: [{ tableName: "AsyncOperationBase", databaseSizeInMb: 400 }, { tableName: "AuditBase", logSizeInMb: 1000 }] }],
  ["GET", /RetrieveTotalRecordCount/, 200, { EntityRecordCountCollection: { Keys: ["asyncoperation", "audit", "plugintracelog"], Values: [10000, 200000, 50] } }],
  ["GET", /^.*\/audits\?fetchXml/, 400, { error: { message: "AggregateQueryRecordLimit exceeded. Cannot perform this operation." } }],
  ["GET", /asyncoperations\?fetchXml/, 200, { value: [{ n: 2500 }] }],
  ["GET", /fetchXml/, 200, { value: [{ n: 0 }] }],
  ["POST", /BulkDelete$/, 200, { JobId: "33333333-0000-4000-8000-000000000001" }],
  ["POST", /DeleteAuditData$/, 200, {}]
];

it("shows what each clean-up would free, reading only", async () => {
  const ms = fakeMicrosoft(answers());
  const s = await moduleServer([module], ms);
  try {
    const r = await s.call("/api/storage/cleanup?environment=dev&before=2026-01-01", "vic");
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const by = Object.fromEntries(r.json.cleanups.map((x: { target: string }) => [x.target, x]));
    assert.equal(by.jobs.older, 2500);
    assert.equal(by.jobs.savingMb, 100, "a quarter of the table's 400 MB");
    assert.equal(by.audit.over, true, "over 50,000 is said, not guessed");
    assert.equal(by.audit.savingMb, null);
    assert.equal(by.traces.tableMb, null, "unmeasured tables have no saving");
    assert.equal(r.json.canChange, false);
    assert.ok(ms.sent.every((m) => m.method === "GET"));
    assert.equal((await s.call("/api/storage/cleanup?environment=dev&before=2099-01-01", "vic")).status, 400, "the date must be 30 days ago or more");
  } finally { s.close(); }
});

it("deleting always waits for approval and a reason, then sends one bulk delete or DeleteAuditData per item", async () => {
  const ms = fakeMicrosoft(answers());
  const s = await moduleServer([module], ms);
  try {
    const body = { environment: "dev", before: "2026-01-01", items: [{ target: "jobs", records: 12 }, { target: "audit" }] };
    assert.equal((await s.call("/api/storage/cleanup", "vic", { method: "POST", body: { ...body, reason: "x" } })).status, 403);
    assert.equal((await s.call("/api/storage/cleanup", "con", { method: "POST", body })).status, 400, "a reason is required");
    assert.equal((await s.call("/api/storage/cleanup", "con", { method: "POST", body: { ...body, items: [{ target: "accounts" }], reason: "x" } })).status, 400);
    const asked = await s.call("/api/storage/cleanup", "con", { method: "POST", body: { ...body, reason: "Database at 95%" } });
    assert.equal(asked.json.status, "approval-needed", JSON.stringify(asked.json));
    assert.match(asked.json.approval.summary, /2,500 records/, "the count is the server's, not the 12 the browser sent");
    assert.ok(ms.sent.every((m) => m.method === "GET"), "nothing deleted before approval");
    const ok = await s.call("/api/admin/approvals/decide", "alex", { method: "POST", body: { id: asked.json.approval.id, approve: true } });
    assert.equal(ok.json.status, "applied", JSON.stringify(ok.json));
    const posts = ms.sent.filter((m) => m.method === "POST");
    assert.deepEqual(posts.map((p) => p.url.split("/").pop()), ["BulkDelete", "DeleteAuditData"]);
    const q = (posts[0]!.body as { QuerySet: { EntityName: string; Criteria: { Conditions: { AttributeName: string }[] } }[] }).QuerySet[0]!;
    assert.equal(q.EntityName, "asyncoperation");
    assert.deepEqual(q.Criteria.Conditions.map((c) => c.AttributeName), ["createdon", "statecode"], "only finished jobs");
    assert.deepEqual(posts[1]!.body, { EndDate: "2026-01-01T00:00:00Z" });
  } finally { s.close(); }
});

it("checks dates and counts strictly", () => {
  const now = new Date("2026-12-24T12:00:00Z");
  assert.equal(checkBefore("2026-11-01", now), "2026-11-01");
  assert.throws(() => checkBefore("2026-12-01", now), /30 days/);
  assert.throws(() => checkBefore("1 Jan", now), /YYYY-MM-DD/);
  assert.match(countFetch("attachments", "2026-01-01"), /objecttypecode" operator="eq" value="4202"/);
  assert.equal(expectedSaving(50, 100, 10), 5);
  assert.equal(expectedSaving(null, 100, 10), null);
});
