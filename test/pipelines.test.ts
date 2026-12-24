/** Deployment pipelines: reads with GET; only validated runs can be deployed, always through approval. */
import assert from "node:assert/strict";
import { it } from "node:test";
import { PIPELINES_HANDLERS, PIPELINES_MANIFEST, PIPELINES_RUNNER, isDeployable, orderStages } from "../modules/dataverse/pipelines/index.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

const P = "aaaaaaaa-0000-4000-8000-000000000001", S1 = "bbbbbbbb-0000-4000-8000-000000000001", S2 = "bbbbbbbb-0000-4000-8000-000000000002";
const R1 = "cccccccc-0000-4000-8000-000000000001", R2 = "cccccccc-0000-4000-8000-000000000002";
const F = "@OData.Community.Display.V1.FormattedValue";
const answers = (): [string, RegExp, number, unknown][] => [
  ["GET", /deploymentpipelines\?/, 200, { value: [{ deploymentpipelineid: P, name: "Sales app" }] }],
  ["GET", /deploymentstages\?/, 200, { value: [
    { deploymentstageid: S2, name: "Production", _deploymentpipelineid_value: P, _previousdeploymentstageid_value: S1, [`_targetdeploymentenvironmentid_value${F}`]: "PROD" },
    { deploymentstageid: S1, name: "Test", _deploymentpipelineid_value: P, [`_targetdeploymentenvironmentid_value${F}`]: "UAT" }
  ] }],
  ["GET", /deploymentstageruns\?/, 200, { value: [
    { deploymentstagerunid: R1, artifactname: "SalesCore", artifactversion: "1.4.0.0", statuscode: 200000009, [`statuscode${F}`]: "Validation succeeded", _deploymentstageid_value: S2 },
    { deploymentstagerunid: R2, artifactname: "SalesCore", artifactversion: "1.3.0.0", statuscode: 200000002, [`statuscode${F}`]: "Succeeded", _deploymentstageid_value: S1 }
  ] }],
  ["POST", /DeployPackageAsync$/, 200, {}]
];
const module = { manifest: PIPELINES_MANIFEST, handlers: PIPELINES_HANDLERS, runners: { "pipelines.": PIPELINES_RUNNER } };

it("lists pipelines in stage order and their runs, reading only", async () => {
  const ms = fakeMicrosoft(answers());
  const s = await moduleServer([module], ms);
  try {
    const r = await s.call("/api/pipelines/list?environment=dev", "vic");
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual(r.json.pipelines[0].stages.map((x: { name: string }) => x.name), ["Test", "Production"]);
    assert.deepEqual(r.json.runs.map((x: { deployable: boolean }) => x.deployable), [true, false]);
    assert.equal(r.json.runs[0].target, "PROD");
    assert.ok(ms.sent.every((m) => m.method === "GET"));
  } finally { s.close(); }
});

it("deploys only a validated run, after approval, through DeployPackageAsync", async () => {
  const ms = fakeMicrosoft(answers());
  const s = await moduleServer([module], ms);
  try {
    assert.equal((await s.call("/api/pipelines/deploy", "vic", { method: "POST", body: { environment: "dev", run: R1, reason: "x" } })).status, 403);
    assert.equal((await s.call("/api/pipelines/deploy", "con", { method: "POST", body: { environment: "dev", run: R2, reason: "x" } })).status, 400, "a run that already succeeded can't be deployed");
    assert.equal((await s.call("/api/pipelines/deploy", "con", { method: "POST", body: { environment: "dev", run: R1 } })).status, 400, "a reason is required");
    const asked = await s.call("/api/pipelines/deploy", "con", { method: "POST", body: { environment: "dev", run: R1, reason: "Release 1.4 signed off" } });
    assert.equal(asked.json.status, "approval-needed", JSON.stringify(asked.json));
    assert.ok(ms.sent.every((m) => m.method === "GET"), "nothing sent before approval");
    const ok = await s.call("/api/admin/approvals/decide", "alex", { method: "POST", body: { id: asked.json.approval.id, approve: true } });
    assert.equal(ok.json.status, "applied", JSON.stringify(ok.json));
    const post = ms.sent.find((m) => m.method === "POST")!;
    assert.match(post.url, /DeployPackageAsync$/);
    assert.deepEqual(post.body, { StageRunId: R1 });
  } finally { s.close(); }
});

it("orders stages and spots deployable runs", () => {
  assert.deepEqual(orderStages([{ id: "b", previous: "a" }, { id: "c", previous: "b" }, { id: "a" }]).map((x) => x.id), ["a", "b", "c"]);
  assert.equal(isDeployable("Validation succeeded"), true);
  assert.equal(isDeployable("Pending approval"), false);
});
