import { test } from "node:test";
import assert from "node:assert/strict";
import { DataverseClient } from "../src/core/dataverse.js";
import { enough, envUsers, LicenceError, licenceHolders, tenantLicences } from "../src/core/licences.js";
import { DEV, fakeFetch, fakeTokens } from "./helpers.js";

const graph = (body: unknown, status = 200) => async () => ({ status, ok: status < 300, text: async () => JSON.stringify(body) });

test("the tenant's licences: bought, assigned, spare, named, Dynamics first", async () => {
  const tokens = { token: async (r: string) => { assert.equal(r, "https://graph.microsoft.com/"); return "t"; } };
  const l = await tenantLicences(tokens, graph({ value: [
    { skuId: "11111111-1111-1111-1111-111111111111", skuPartNumber: "SPE_E3", prepaidUnits: { enabled: 500, warning: 0, suspended: 0 }, consumedUnits: 480, capabilityStatus: "Enabled", appliesTo: "User" },
    { skuId: "22222222-2222-2222-2222-222222222222", skuPartNumber: "DYN365_ENTERPRISE_CUSTOMER_SERVICE", prepaidUnits: { enabled: 60, warning: 5, suspended: 0 }, consumedUnits: 58, capabilityStatus: "Enabled", appliesTo: "User" },
    { skuId: "33333333-3333-3333-3333-333333333333", skuPartNumber: "DYN365_SOMETHING_NEW", prepaidUnits: { enabled: 10 }, consumedUnits: 12, appliesTo: "User" },
    { skuId: "44444444-4444-4444-4444-444444444444", skuPartNumber: "SOME_TENANT_ADDON", prepaidUnits: { enabled: 1 }, consumedUnits: 0, appliesTo: "Company" }
  ] }) as never);
  assert.deepEqual(l.map((x) => [x.name, x.purchased, x.assigned, x.spare, x.dynamics]), [
    ["DYN365 SOMETHING NEW", 10, 12, -2, true],
    ["Dynamics 365 Customer Service Enterprise", 60, 58, 2, true],
    ["Microsoft 365 E3", 500, 480, 20, false]
  ], "per-user licences only; unknown codes readable; over-assigned shows negative spare");
  const cs = l.find((x) => x.code === "DYN365_ENTERPRISE_CUSTOMER_SERVICE")!;
  assert.equal(cs.warning, 5);
  assert.deepEqual(enough(cs, 2), { ok: true, left: 0, short: 0 });
  assert.deepEqual(enough(cs, 5), { ok: false, left: 0, short: 3 });
  await assert.rejects(tenantLicences(tokens, graph({ error: { message: "Insufficient privileges" } }, 403) as never), (e: Error) => e instanceof LicenceError && /Organization\.Read\.All.*Microsoft 365 admin centre/.test(e.message));
  const people = await licenceHolders(tokens, "22222222-2222-2222-2222-222222222222", graph({ value: [{ displayName: "Bea", userPrincipalName: "Bea@example.com", accountEnabled: false }, { displayName: "Al", userPrincipalName: "al@example.com" }] }) as never);
  assert.deepEqual(people, [{ name: "Al", login: "al@example.com", enabled: true }, { name: "Bea", login: "bea@example.com", enabled: false }]);
  await assert.rejects(licenceHolders(tokens, "x'or 1", graph({}) as never), /Not a licence ID/);
});

test("in each environment: enabled people, who uses a licence, by licence type", async () => {
  const f = fakeFetch((c) => {
    const u = decodeURIComponent(c.url);
    if (!u.includes("systemusers?fetchXml=")) return undefined;
    if (u.includes('groupby="true"')) return { body: { value: [{ n: 40, g: 0, "g@OData.Community.Display.V1.FormattedValue": "Professional" }, { n: 12, g: 1, "g@OData.Community.Display.V1.FormattedValue": "Administrative" }] } };
    if (u.includes('attribute="islicensed"')) return { body: { value: [{ n: 52 }] } };
    if (u.includes('type="or"')) return { body: { value: [{ n: 9 }] } };
    return { body: { value: [{ n: 61 }] } };
  });
  const r = await envUsers(new DataverseClient(DEV, fakeTokens, { fetchImpl: f.fn }));
  assert.deepEqual(r, { enabled: 61, licensed: 52, byType: [{ type: "Professional", count: 40 }, { type: "Administrative", count: 12 }], other: 9 });
});
