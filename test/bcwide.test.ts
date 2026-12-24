/** Business Central: wide permission sets other than SUPER. */
import assert from "node:assert/strict";
import { it } from "node:test";
import { wideAccessFinding } from "../modules/business-central/index.js";

const user = (n: number, sets: string[], enabled = true) => ({ userName: `user${n}@example.com`, displayName: `User ${n}`, enabled, permissions: sets.map((roleId) => ({ roleId, company: "" })) });

it("rates wide permission sets and lists who holds them", () => {
  assert.equal(wideAccessFinding([user(1, ["D365 BASIC"]), user(2, ["SUPER"])], true).rag, "green");
  const some = wideAccessFinding([user(1, ["D365 FULL ACCESS"]), user(2, ["SECURITY"]), user(3, ["d365 security"]), user(4, ["SECURITY"], false)], true);
  assert.equal(some.rag, "amber", "two enabled users can manage security");
  assert.equal(some.evidence.length, 3, "disabled users aren't counted");
  assert.match(some.evidence[0]!.group!, /D365 FULL ACCESS \(all companies\): full read and write/);
  const many = Array.from({ length: 11 }, (_, i) => user(i, ["D365 BUS FULL ACCESS"]));
  assert.equal(wideAccessFinding(many, true).rag, "red");
  assert.equal(wideAccessFinding(many, false).rag, "amber");
});
