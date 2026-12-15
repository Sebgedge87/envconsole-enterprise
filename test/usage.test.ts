/**
 * Usage & performance: sign-ins from the audit log, page loads from Application Insights (read-only KQL
 * by GET, finished months kept), the plain "what's missing" notes, the audited Application Insights
 * setting, Excel, and Power Pages sites and their comparison. Nothing is sent but GETs.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { missingSources, USAGE_HANDLERS, USAGE_MANIFEST } from "../modules/dataverse/usage/index.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

const SAM = "dddddddd-0000-0000-0000-000000000001";
const APP = "eeeeeeee-0000-0000-0000-000000000001";
const now = new Date();
const month = (back: number) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1)).toISOString();
const kqlTable = (columns: string[], rows: unknown[][]) => ({ tables: [{ name: "PrimaryResult", columns: columns.map((name) => ({ name, type: "string" })), rows }] });
const ROLE = "aaaaaaaa-0000-0000-0000-000000000001";

describe("usage & performance", () => {
  const ms = fakeMicrosoft([
    ["GET", /organizations\?\$select=isauditenabled/, 200, { value: [{ isauditenabled: true, isuseraccessauditenabled: true }] }],
    ["GET", /systemusers\?/, 200, { value: [{ systemuserid: SAM, fullname: "Sam Example", domainname: "sam@example.com", accessmode: 0, isdisabled: false }] }],
    ["GET", /audits\?fetchXml/, 200, { value: [{ u: SAM, d: 5, n: 3, last: "2026-12-05T09:00:00Z" }] }],
    ["GET", /applicationinsights\.io.*p95Ms%20desc/, 200, kqlTable(["page", "tbl", "views", "avgMs", "p95Ms"], [["Account main form", "account", 40, 2100, 5400]])],
    ["GET", /applicationinsights\.io.*by%20app/, 200, kqlTable(["app", "views", "users", "avgMs", "p95Ms"], [["Sales Hub", 300, 12, 1500, 4000]])],
    ["GET", /applicationinsights\.io.*by%20tbl%2C%20kind/, 200, kqlTable(["tbl", "kind", "views", "users", "avgMs", "p95Ms"], [["account", "form", 120, 9, 1800, 4600]])],
    ["GET", /applicationinsights\.io.*views%20desc/, 200, kqlTable(["page", "tbl", "views", "avgMs", "p95Ms"], [["Active contacts", "contact", 210, 900, 2000]])],
    ["GET", /applicationinsights\.io.*startofmonth/, 200, kqlTable(["month", "views", "users", "avgMs", "p95Ms"], [[month(2), 800, 20, 1400, 3900], [month(1), 900, 22, 1300, 3600], [month(0), 300, 15, 1200, 3300]])],
    ["GET", /powerpagesites\?/, 200, { value: [{ powerpagesiteid: "s1", name: "Example portal", modifiedon: "2026-12-01T00:00:00Z" }] }],
    ["GET", /powerpagecomponents\(/, 200, { value: [] }],
    ["GET", /powerpagecomponents\?/, 200, { value: [
      { powerpagecomponentid: ROLE, name: "Anonymous Users", powerpagecomponenttype: 11, _powerpagesiteid_value: "s1", content: JSON.stringify({ adx_anonymoususersrole: true }) },
      { powerpagecomponentid: "p1", name: "Read all contacts", powerpagecomponenttype: 18, _powerpagesiteid_value: "s1", content: JSON.stringify({ adx_entitylogicalname: "contact", adx_scope: 756150000, adx_read: true, adx_entitypermission_webrole: [ROLE] }) }
    ] }],
    ["GET", /./, 200, { value: [] }]
  ] as any);
  let s: Awaited<ReturnType<typeof moduleServer>>;
  before(async () => {
    s = await moduleServer([{ manifest: USAGE_MANIFEST, handlers: USAGE_HANDLERS }], ms);
  });
  after(() => s.close());
  const nonGet = () => ms.sent.filter((x) => x.method !== "GET");

  it("says plainly what's missing", () => {
    assert.match(missingSources({ accessLogged: true })[0]!, /Application Insights isn't connected/);
    assert.match(missingSources({ appId: APP, pageError: "403", accessLogged: false }).join(" "), /couldn't be read \(403\).*Log access/);
    assert.deepEqual(missingSources({ appId: APP, accessLogged: true }), []);
  });

  it("shows sign-ins, and says Application Insights isn't connected yet", async () => {
    const r = await s.call("/api/usage/summary?environment=dev&months=6", "vic");
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.signIns.length, 6);
    assert.equal(r.json.signIns.at(-1).activeUsers, 1);
    assert.equal(r.json.appInsights, false);
    assert.equal(r.json.canConnect, false);
    assert.match(r.json.missing[0], /Application Insights isn't connected/);
    assert.equal((await s.call("/api/usage/summary?environment=dev&months=99", "vic")).status, 400);
  });

  it("connects Application Insights (admins only, audited) and reads page loads with GET only", async () => {
    assert.equal((await s.call("/api/usage/appinsights", "con", { method: "PUT", body: { environment: "dev", appId: APP } })).status, 403);
    assert.equal((await s.call("/api/usage/appinsights", "alex", { method: "PUT", body: { environment: "dev", appId: "nope" } })).status, 400);
    assert.equal((await s.call("/api/usage/appinsights", "alex", { method: "PUT", body: { environment: "dev", appId: APP } })).json.appInsights, true);
    const r = (await s.call("/api/usage/summary?environment=dev&months=3", "vic")).json;
    assert.deepEqual(r.missing, []);
    assert.deepEqual(r.pages.map((m: { views: number }) => m.views), [800, 900, 300]);
    const latest = r.pages.at(-1);
    assert.equal(latest.slowest[0].page, "Account main form");
    assert.equal(latest.busiest[0].table, "contact");
    assert.equal(latest.byApp[0].app, "Sales Hub");
    assert.equal(latest.byTable[0].kind, "form");
    assert.ok(ms.sent.some((x) => x.url.startsWith(`https://api.applicationinsights.io/v1/apps/${APP}/query?`)));
    const x = await s.call("/api/usage/summary?environment=dev&months=3&format=xlsx", "vic");
    assert.equal(x.bytes.subarray(0, 2).toString(), "PK");
    assert.equal(nonGet().length, 0);
  });

  it("lists Power Pages sites with findings, and compares a site", async () => {
    const r = (await s.call("/api/usage/powerpages", "vic")).json;
    const site = r.results.dev.sites[0];
    assert.equal(site.name, "Example portal");
    assert.equal(site.permissions[0].scope, "Global");
    assert.deepEqual(site.permissions[0].roles, ["Anonymous Users"]);
    assert.ok(r.results.dev.findings.length > 0);
    const c = (await s.call("/api/usage/powerpages/compare?a=dev&b=prod", "vic")).json;
    assert.equal(c.site, "Example portal");
    assert.deepEqual(c.differences, []);
    assert.equal((await s.call("/api/usage/powerpages/compare?a=dev&b=dev", "vic")).status, 400);
    assert.equal(nonGet().length, 0);
  });
});
