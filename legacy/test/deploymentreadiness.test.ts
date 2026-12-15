import { test } from "node:test";
import assert from "node:assert/strict";
import { DataverseClient } from "../src/core/dataverse.js";
import { deploymentReadiness } from "../src/core/deploymentreadiness.js";
import { fakeFetch, fakeTokens, PROD } from "./helpers.js";

/**
 * These tests exercise the real readiness reader with a mocked Dataverse HTTP
 * client, not hard-coded report objects. They prove which tables are read,
 * that the operation is read-only, and that incomplete inspections aren't green.
 */
test("deployment readiness blocks missing connections and warns for missing variables", async () => {
  const f = fakeFetch((call) => {
    if (call.url.includes("/connectionreferences?")) return { body: { value: [
      { connectionreferenceid: "id-1", connectionreferencelogicalname: "new_connector", connectionreferencedisplayname: "Connector", connectionid: null },
      { connectionreferenceid: "id-2", connectionreferencelogicalname: "new_working", connectionid: "connection-123" }
    ] } };
    if (call.url.includes("/environmentvariabledefinitions?")) return { body: { value: [
      { environmentvariabledefinitionid: "id-3", schemaname: "new_ApiEndpoint", type: 100000000, defaultvalue: null },
      { environmentvariabledefinitionid: "id-4", schemaname: "new_Region", type: 100000000, defaultvalue: "UK" }
    ] } };
    if (call.url.includes("/solutions?")) return { body: { value: [] } };
    return undefined;
  });
  const client = new DataverseClient(PROD, fakeTokens, { fetchImpl: f.fn });
  const report = await deploymentReadiness(client);
  assert.equal(report.status, "blocked");
  assert.equal(report.counts.blocked, 1);
  assert.equal(report.counts.warnings, 1);
  assert.ok(report.findings.some((x) => x.category === "connections" && x.name === "new_connector"));
  assert.ok(report.findings.some((x) => x.category === "variables" && x.name === "new_ApiEndpoint"));
  assert.ok(f.calls.every((x) => x.method === "GET"), "preflight must never write to Dataverse");
});

test("failed preflight inspections produce warnings, never a false ready result", async () => {
  const f = fakeFetch((call) => {
    if (call.url.includes("/connectionreferences?")) return { status: 403, body: { error: { message: "Insufficient privileges" } } };
    if (call.url.includes("/environmentvariabledefinitions?") || call.url.includes("/solutions?")) return { body: { value: [] } };
    return undefined;
  });
  const report = await deploymentReadiness(new DataverseClient(PROD, fakeTokens, { fetchImpl: f.fn }));
  assert.equal(report.status, "warnings");
  assert.ok(report.findings.some((x) => x.category === "inspection" && x.detail.includes("Insufficient privileges")));
});
