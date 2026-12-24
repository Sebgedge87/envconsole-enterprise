/** Copilot Studio & AI: agents with sign-in and conversations, AI Builder credits by model. */
import assert from "node:assert/strict";
import { it } from "node:test";
import { AIUSAGE_HANDLERS, AIUSAGE_MANIFEST, agentProblems, isOpen } from "../modules/dataverse/aiusage/index.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

const F = "@OData.Community.Display.V1.FormattedValue";
const B1 = "aaaaaaaa-0000-4000-8000-000000000001", B2 = "aaaaaaaa-0000-4000-8000-000000000002", M1 = "bbbbbbbb-0000-4000-8000-000000000001";
const module = { manifest: AIUSAGE_MANIFEST, handlers: AIUSAGE_HANDLERS };

it("lists agents and AI Builder use, reading only", async () => {
  const ms = fakeMicrosoft([
    ["GET", /bots\?/, 200, { value: [
      { botid: B1, name: "HR helper", authenticationmode: 2, [`authenticationmode${F}`]: "Integrated", publishedon: "2026-11-01T10:00:00Z", [`_ownerid_value${F}`]: "Sam Example" },
      { botid: B2, name: "Public FAQ", authenticationmode: 1, [`authenticationmode${F}`]: "No authentication", publishedon: "2026-10-01T10:00:00Z" }
    ] }],
    ["GET", /conversationtranscripts\?fetchXml/, 200, { value: [{ b: B1, n: 42, last: "2026-12-23T09:00:00Z" }] }],
    ["GET", /msdyn_aimodels\?/, 200, { value: [{ msdyn_aimodelid: M1, msdyn_name: "Invoice reader", [`_msdyn_templateid_value${F}`]: "Invoice processing" }] }],
    ["GET", /msdyn_aievents\?fetchXml/, 200, { value: [{ m: M1, c: 1200.4, n: 300 }] }]
  ]);
  const s = await moduleServer([module], ms);
  try {
    const r = await s.call("/api/aiusage/report?environment=dev", "vic");
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual(r.json.agents.map((a: { name: string; conversations: number }) => [a.name, a.conversations]), [["Public FAQ", 0], ["HR helper", 42]]);
    assert.match(r.json.agents[0].problems.join(), /No sign-in/);
    assert.deepEqual(r.json.agents[1].problems, []);
    assert.deepEqual([r.json.models[0].credits, r.json.models[0].runs, r.json.totalCredits], [1200, 300, 1200]);
    const x = await s.call("/api/aiusage/report?environment=dev&format=xlsx", "vic");
    assert.equal(x.bytes.subarray(0, 2).toString(), "PK");
    assert.ok(ms.sent.every((m) => m.method === "GET"));
  } finally { s.close(); }
});

it("still answers where Copilot Studio and AI Builder aren't installed", async () => {
  const ms = fakeMicrosoft([
    ["GET", /bots\?/, 404, { error: { code: "0x80060888", message: "Resource not found for the segment 'bots'." } }],
    ["GET", /conversationtranscripts|msdyn_ai/, 404, { error: { code: "0x80060888", message: "Resource not found" } }]
  ]);
  const s = await moduleServer([module], ms);
  try {
    const r = await s.call("/api/aiusage/report?environment=dev", "vic");
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual([r.json.agents, r.json.models, r.json.conversationsCounted], [[], [], false]);
  } finally { s.close(); }
});

it("spots open and unused agents", () => {
  assert.equal(isOpen("No authentication", 1), true);
  assert.equal(isOpen("Integrated", 2), false);
  assert.deepEqual(agentProblems({ open: false, conversations: null, state: "" }), ["Never published"]);
  assert.match(agentProblems({ open: false, published: "2026-01-01", conversations: 0, state: "Provisioned" }).join(), /No conversations/);
});
