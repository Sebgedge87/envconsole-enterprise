import { test } from "node:test";
import assert from "node:assert/strict";
import { BcReadError, type BcRead } from "../src/core/bcread.js";
import { bcEnvironmentReport, bcEnvironmentsOrChosen, bcNameFromText, namedEnvironment } from "../src/core/businesscentral.js";

/** A stand-in for Business Central where the person isn't an administrator: /admin is refused. */
function noAdminRead(calls: string[]): BcRead {
  const get = async (path: string) => {
    calls.push(path);
    if (path.startsWith("/admin/")) throw new BcReadError("Business Central (403): Forbidden", 403);
    if (/\/companies$/.test(path)) return { value: [{ id: "c1", displayName: "CRONUS UK Ltd." }] };
    return { value: [] };
  };
  const read = get as unknown as BcRead;
  read.all = (async (path: string) => ((await get(path)) as { value: unknown[] }).value) as BcRead["all"];
  return read;
}

test("an environment name comes from a pasted Business Central link or the name itself", () => {
  assert.deepEqual(bcNameFromText("https://businesscentral.dynamics.com/f0b6b616-6fbd-4589-a520-c8447e07476d/UAT"), { name: "UAT", tenant: "f0b6b616-6fbd-4589-a520-c8447e07476d" });
  assert.deepEqual(bcNameFromText("https://businesscentral.dynamics.com/f0b6b616-6fbd-4589-a520-c8447e07476d/UAT?company=CRONUS&page=22"), { name: "UAT", tenant: "f0b6b616-6fbd-4589-a520-c8447e07476d" });
  assert.deepEqual(bcNameFromText("https://businesscentral.dynamics.com/example.onmicrosoft.com/Production/"), { name: "Production", tenant: "example.onmicrosoft.com" });
  assert.deepEqual(bcNameFromText("https://businesscentral.dynamics.com/?environment=Sandbox"), { name: "Sandbox" });
  assert.deepEqual(bcNameFromText(" UAT "), { name: "UAT" });
  assert.equal(bcNameFromText("https://example.com/tenant/UAT"), undefined);
  assert.equal(bcNameFromText("../admin"), undefined);
  assert.equal(bcNameFromText(""), undefined);
});

test("without the admin role the chosen environments are read by name, and the admin center isn't asked again", async () => {
  const calls: string[] = [];
  const read = noAdminRead(calls);
  const r = await bcEnvironmentsOrChosen(read, ["UAT"]);
  assert.equal(r.admin, false);
  assert.deepEqual(r.envs, [namedEnvironment("UAT")]);
  calls.length = 0;
  const rep = await bcEnvironmentReport(read, r.envs[0]!, { admin: false });
  assert.ok(calls.every((c) => c.startsWith("/v2.0/UAT/")), calls.join("\n"));
  assert.deepEqual(rep.companies, [{ id: "c1", name: "CRONUS UK Ltd." }]);
  assert.ok(!rep.errors.some((e) => /administrator role/.test(e)), rep.errors.join("\n"));
});

test("a sign-in problem still fails the listing rather than falling back", async () => {
  const read = (async () => {
    throw new BcReadError("Business Central (401): Unauthorized", 401);
  }) as unknown as BcRead;
  read.all = read as unknown as BcRead["all"];
  await assert.rejects(bcEnvironmentsOrChosen(read, ["UAT"]), /401/);
});
