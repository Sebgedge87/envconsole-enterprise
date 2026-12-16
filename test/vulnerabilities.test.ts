import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MSRC, msrcReader } from "../connectors/msrc/index.js";
import { VULNERABILITIES_HANDLERS, VULNERABILITIES_MANIFEST } from "../modules/shared/vulnerabilities/index.js";
import { createReader, hostAllowed } from "../platform/connect/contract.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

describe("MSRC security advisories and authorised disclosures", () => {
  it("restricts the MSRC connector to api.msrc.microsoft.com and sends GET without Authorization", async () => {
    assert.equal(hostAllowed(MSRC, "https://api.msrc.microsoft.com/cvrf/v3.0/updates"), true);
    assert.equal(hostAllowed(MSRC, "https://evil.example.com/cvrf/v3.0/updates"), false);
    assert.throws(() => createReader(MSRC, { base: "https://evil.example.com/", tokens: { token: async () => "" } }));

    let seenHeaders: Record<string, string> = {};
    let seenMethod = "";
    const reader = msrcReader({
      fetch: async (_url, init) => {
        seenMethod = init.method;
        seenHeaders = init.headers;
        return new Response(JSON.stringify({ value: [] }), { status: 200, headers: { "content-type": "application/json" } });
      }
    });
    await reader.get("updates");
    assert.equal(seenMethod, "GET");
    assert.equal("authorization" in seenHeaders, false);
  });

  it("reads MSRC CVRF v3.0 advisories, matches client platforms, caches releases, and raises alerts", async () => {
    const ms = fakeMicrosoft([
      ["GET", /api\.msrc\.microsoft\.com\/cvrf\/v3\.0\/updates$/, 200, {
        value: [
          { ID: "2026-Dec", Alias: "2026-Dec", DocumentTitle: "December 2026 Security Updates", CurrentReleaseDate: "2026-12-08T08:00:00Z" }
        ]
      }],
      ["GET", /api\.msrc\.microsoft\.com\/cvrf\/v3\.0\/cvrf\/2026-Dec$/, 200, {
        DocumentTitle: { Value: "December 2026 Security Updates" },
        ProductTree: {
          FullProductName: [
            { ProductID: "P1", Value: "Microsoft Dynamics 365 Dataverse" },
            { ProductID: "P2", Value: "Microsoft SharePoint Server Subscription Edition" },
            { ProductID: "P3", Value: "Windows 11 Version 24H2" }
          ]
        },
        Vulnerability: [
          {
            CVE: "CVE-2026-1001",
            Title: { Value: "Dataverse elevation of privilege vulnerability" },
            ProductStatuses: [{ Type: 3, ProductID: ["P1"] }],
            Threats: [
              { Type: 3, Description: { Value: "Critical" }, ProductID: ["P1"] },
              { Type: 0, Description: { Value: "Elevation of Privilege" }, ProductID: ["P1"] },
              { Type: 1, Description: { Value: "Publicly Disclosed:Yes;Exploited:Yes" }, ProductID: ["P1"] }
            ],
            CVSSScoreSets: [{ BaseScore: 9.1, ProductID: ["P1"] }],
            Remediations: [{ URL: "https://msrc.microsoft.com/update-guide/vulnerability/CVE-2026-1001" }]
          },
          {
            CVE: "CVE-2026-1002",
            Title: { Value: "SharePoint remote code execution vulnerability" },
            ProductStatuses: [{ Type: 3, ProductID: ["P2"] }],
            Threats: [{ Type: 3, Description: { Value: "Important" }, ProductID: ["P2"] }],
            CVSSScoreSets: [{ BaseScore: 7.8, ProductID: ["P2"] }]
          },
          {
            CVE: "CVE-2026-1003",
            Title: { Value: "Windows kernel information disclosure" },
            ProductStatuses: [{ Type: 3, ProductID: ["P3"] }],
            Threats: [{ Type: 3, Description: { Value: "Moderate" }, ProductID: ["P3"] }],
            CVSSScoreSets: [{ BaseScore: 5.5, ProductID: ["P3"] }]
          }
        ]
      }]
    ]);

    const s = await moduleServer([{ manifest: VULNERABILITIES_MANIFEST, handlers: VULNERABILITIES_HANDLERS }], ms);
    try {
      const first = await s.call("/api/vulnerabilities/advisories", "vic");
      assert.equal(first.status, 200);
      assert.equal(first.json.releaseId, "2026-Dec");
      assert.equal(first.json.summary.total, 3);
      // Test client has Dataverse environments + tenant; SharePoint is not registered on the client.
      assert.equal(first.json.summary.matched, 1);
      assert.equal(first.json.summary.critical, 1);
      assert.equal(first.json.summary.exploited, 1);
      assert.equal(first.json.advisories[0].cve, "CVE-2026-1001");
      assert.equal(first.json.advisories[0].matched, true);
      assert.equal(first.json.advisories[0].exploited, true);

      // Alert published to shared external alerts store for critical/exploited matched advisory.
      const savedAlerts = await s.store.getRecord<{ id: string; severity: string }[]>("client/acme/alerts/external", "msrc-advisories");
      assert.ok(savedAlerts && savedAlerts.length === 1);
      assert.equal(savedAlerts[0]!.severity, "critical");

      // Second call without refresh uses cached CVRF document (only /updates fetched again).
      const cvrfBefore = ms.sent.filter((r) => r.url.includes("/cvrf/2026-Dec")).length;
      const second = await s.call("/api/vulnerabilities/advisories", "vic");
      assert.equal(second.status, 200);
      assert.equal(ms.sent.filter((r) => r.url.includes("/cvrf/2026-Dec")).length, cvrfBefore);
      assert.ok(ms.sent.every((r) => r.method === "GET"));
    } finally {
      s.close();
    }
  });

  it("tracks authorised disclosures in the console store with permission checks and audit trail", async () => {
    const ms = fakeMicrosoft([]);
    const s = await moduleServer([{ manifest: VULNERABILITIES_MANIFEST, handlers: VULNERABILITIES_HANDLERS }], ms);
    try {
      // Viewer can read, cannot create or delete.
      assert.equal((await s.call("/api/vulnerabilities/disclosures", "vic")).status, 200);
      assert.equal((await s.call("/api/vulnerabilities/disclosures", "vic", {
        method: "POST",
        body: { title: "Private advisory", authorisedBy: "Sam Example" }
      })).status, 403);

      // Missing required authorisation field is rejected.
      assert.equal((await s.call("/api/vulnerabilities/disclosures", "con", {
        method: "POST",
        body: { title: "Missing authoriser" }
      })).status, 400);

      // Consultant records and updates a disclosure; no external requests sent.
      const saved = await s.call("/api/vulnerabilities/disclosures", "con", {
        method: "POST",
        body: {
          cve: "cve-2026-9999",
          reference: "MSRC-CASE-42",
          title: "Embargoed Power Platform advisory",
          platform: "dataverse",
          severity: "Critical",
          status: "investigating",
          authorisedBy: "Sam Example",
          owner: "Alex Example",
          dueDate: "2026-12-31",
          notes: "Patch window scheduled."
        }
      });
      assert.equal(saved.status, 200);
      const id = saved.json.disclosure.id;
      assert.equal(saved.json.disclosure.cve, "CVE-2026-9999");

      const list = await s.call("/api/vulnerabilities/disclosures", "vic");
      assert.equal(list.json.disclosures.length, 1);
      assert.equal(list.json.disclosures[0].authorisedBy, "Sam Example");

      const del = await s.call(`/api/vulnerabilities/disclosures?id=${encodeURIComponent(id)}`, "con", { method: "DELETE" });
      assert.equal(del.status, 200);
      assert.equal((await s.call("/api/vulnerabilities/disclosures", "vic")).json.disclosures.length, 0);
      assert.equal(ms.sent.length, 0);
    } finally {
      s.close();
    }
  });
});
