/** The effect of a proposed DLP change on cloud flows. */
import assert from "node:assert/strict";
import { it } from "node:test";
import { dlpEffect, groupOf, parseMoves, whyBroken } from "../modules/tenant/governance/index.js";

const policy = { name: "Default", defaultGroup: "nonBusiness", connectors: {
  business: [{ id: "/providers/Microsoft.PowerApps/apis/shared_commondataserviceforapps", name: "Dataverse" }, { id: "/providers/Microsoft.PowerApps/apis/shared_office365", name: "Office 365 Outlook" }],
  nonBusiness: [{ id: "/providers/Microsoft.PowerApps/apis/shared_twitter", name: "X" }],
  blocked: [{ id: "/providers/Microsoft.PowerApps/apis/shared_dropbox", name: "Dropbox" }]
} };

it("finds the group after proposed moves, and parses them", () => {
  assert.equal(groupOf(policy, "shared_office365"), "business");
  assert.equal(groupOf(policy, "sharepointonline"), "nonBusiness", "unlisted connectors take the default group");
  assert.equal(groupOf(policy, "office365", [{ connector: "shared_office365", group: "blocked" }]), "blocked");
  assert.deepEqual(parseMoves(["office365:blocked", "x:nowhere", ":business"]), [{ connector: "office365", group: "blocked" }]);
});

it("says why a flow breaks and what a change would break or fix", () => {
  assert.match(whyBroken(policy, ["dropbox"])!, /blocked connector dropbox/);
  assert.match(whyBroken(policy, ["commondataserviceforapps", "twitter"])!, /Mixes business/);
  assert.equal(whyBroken(policy, ["commondataserviceforapps", "office365"]), undefined);
  const used = [
    { flow: "Order approval", active: true, connectors: new Set(["commondataserviceforapps", "office365"]) },
    { flow: "Old backup", active: false, connectors: new Set(["dropbox"]) },
    { flow: "Posts", active: true, connectors: new Set(["twitter"]) }
  ];
  const r = dlpEffect(used, [policy], [{ connector: "office365", group: "nonBusiness" }, { connector: "dropbox", group: "business" }]);
  assert.deepEqual(r.breaks.map((b) => b.flow), ["Order approval"]);
  assert.match(r.breaks[0]!.reason, /Mixes business \(commondataserviceforapps\) and non-business \(office365\)/);
  assert.deepEqual(r.fixes.map((f) => f.flow), ["Old backup"]);
});
