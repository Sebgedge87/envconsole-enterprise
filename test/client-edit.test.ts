/** Editing a client: name, logo, contact and test flag change the console's own record, audited. */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

describe("client edit", () => {
  let s: Awaited<ReturnType<typeof moduleServer>>;
  before(async () => { s = await moduleServer([], fakeMicrosoft([])); });
  after(() => s.close());

  it("changes name, logo and contact; a viewer can't; a bad logo is refused", async () => {
    const logo = "data:image/png;base64,iVBORw0KGgo=";
    const r = await s.call("/api/admin/clients", "alex", { method: "PATCH", body: { name: "Acme Example Ltd", logo, contact: "Sam Example" } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.name, "Acme Example Ltd");
    assert.equal(r.json.logo, logo);
    assert.equal(r.json.id, "acme");
    assert.equal((await s.call("/api/admin/clients", "vic", { method: "PATCH", body: { name: "Nope" } })).status, 403);
    assert.equal((await s.call("/api/admin/clients", "alex", { method: "PATCH", body: { logo: "data:text/html;base64,PGI+" } })).status, 400);
    const cleared = await s.call("/api/admin/clients", "alex", { method: "PATCH", body: { logo: null, contact: "" } });
    assert.equal(cleared.json.logo, undefined);
    assert.equal(cleared.json.contact, undefined);
  });
});
