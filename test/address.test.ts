/** Environment addresses: what the console keeps for each kind from what people type or paste. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { azureSubscriptionId, normaliseAddress } from "../platform/kernel/address.js";

const ID = "c7081dbd-3146-4210-8d44-a7c17cd49659";

describe("environment addresses", () => {
  it("reads an Azure subscription ID from a bare ID or a portal link", () => {
    assert.equal(azureSubscriptionId(ID.toUpperCase()), ID);
    assert.equal(azureSubscriptionId(`https://portal.azure.com/#@example.com/resource/subscriptions/${ID}/overview`), ID);
    assert.equal(azureSubscriptionId("https://portal.azure.com/"), undefined);
    assert.equal(azureSubscriptionId(`x${ID}`), undefined);
  });

  it("keeps the right part for each kind", () => {
    assert.deepEqual(normaliseAddress("dataverse", "https://example.crm11.dynamics.com/main.aspx?appid=1"), { address: "https://example.crm11.dynamics.com" });
    assert.deepEqual(normaliseAddress("sharepoint", "https://example.sharepoint.com/sites/Projects/Shared%20Documents/Forms/AllItems.aspx"), { address: "https://example.sharepoint.com/sites/Projects" });
    assert.deepEqual(normaliseAddress("sharepoint", "https://example.sharepoint.com/"), { address: "https://example.sharepoint.com" });
    assert.deepEqual(normaliseAddress("azure", ID), { address: ID });
    assert.deepEqual(normaliseAddress("business-central", " Production "), { address: "Production" });
  });

  it("explains what's needed when the address won't do", () => {
    for (const [kind, text] of [["dataverse", "example.crm11.dynamics.com"], ["dataverse", "http://example.com"], ["sharepoint", "Projects"], ["azure", "my sub"], ["business-central", " "]] as const)
      assert.ok("problem" in normaliseAddress(kind, text), `${kind} ${text}`);
  });
});
