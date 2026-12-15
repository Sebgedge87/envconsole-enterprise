/**
 * User settings: everyone's current settings read with GET only in every environment; a standard
 * planned with GET only, applied through the change route (reason, approval in production, audit),
 * kept as a record of what each person had before, and undone.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { beforeOf, describeSettings, USERSETTINGS_HANDLERS, USERSETTINGS_MANIFEST, USERSETTINGS_RUNNER } from "../modules/dataverse/usersettings/index.js";
import { fakeMicrosoft, moduleServer } from "./modulekit.js";

const SAM = "aaaaaaaa-0000-0000-0000-000000000001";
const JO = "aaaaaaaa-0000-0000-0000-000000000002";
const ORG = "bbbbbbbb-0000-0000-0000-000000000001";
const US = { localeid: 1033, dateformatstring: "M/d/yyyy", timeformatstring: "h:mm tt", decimalsymbol: ".", numberseparator: ",", negativeformatcode: 0, currencyformatcode: 0, dateseparator: "/", timeseparator: ":" };

describe("user settings", () => {
  const ms = fakeMicrosoft([
    ["GET", /systemusers\?/, 200, { value: [{ systemuserid: SAM, fullname: "Sam Example", domainname: "sam@example.com" }, { systemuserid: JO, fullname: "Jo Example", domainname: "jo@example.com" }] }],
    ["GET", /usersettingscollection\?\$select=systemuserid,issendasallowed/, 200, { value: [{ systemuserid: SAM, issendasallowed: false }, { systemuserid: JO, issendasallowed: false }] }],
    // Sam is on the organisation's defaults; Jo chose 24-hour time.
    ["GET", /usersettingscollection\?/, 200, { value: [{ systemuserid: SAM, ...US, timezonecode: 35, paginglimit: 50 }, { systemuserid: JO, ...US, timeformatstring: "HH:mm", timezonecode: 85, paginglimit: 50 }] }],
    ["GET", /organizations\?/, 200, { value: [{ organizationid: ORG, ...US, paginglimit: 50 }] }],
    ["PATCH", /./, 204, undefined],
    ["GET", /./, 200, { value: [] }]
  ] as any);
  let s: Awaited<ReturnType<typeof moduleServer>>;
  before(async () => {
    s = await moduleServer([{ manifest: USERSETTINGS_MANIFEST, handlers: USERSETTINGS_HANDLERS, runners: { "usersettings.": USERSETTINGS_RUNNER } }], ms);
  });
  after(() => s.close());
  const writes = () => ms.sent.filter((x) => x.method !== "GET");
  const body = { target: { localeid: 2057, dateformatstring: "dd/MM/yyyy", timeformatstring: "HH:mm", timezonecode: 85 }, scope: { kind: "all" } };

  it("describes settings and what a person had before", () => {
    assert.equal(describeSettings({ timezonecode: 85, paginglimit: 100, issendasallowed: true }), "Time zone (GMT+00:00) Dublin, Edinburgh, Lisbon, London, Records per page 100, Send on behalf on");
    assert.deepEqual(beforeOf({ timezonecode: 35, paginglimit: 50 }, { timezonecode: 85, localeid: 2057 }), { timezonecode: 35 });
  });

  it("shows everyone's settings in every environment with GET only", async () => {
    const r = await s.call("/api/usersettings/users", "vic");
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const dev = r.json.results.dev;
    assert.equal(dev.users.length, 2);
    assert.deepEqual(dev.users.map((u: { onDefaults: boolean }) => u.onDefaults), [true, false]);
    assert.equal(dev.users[0].id, undefined);
    assert.equal(dev.defaults.paginglimit, undefined, "the organisation has no records-per-page default");
    assert.equal((await s.call("/api/usersettings/options", "vic")).json.canChange, false);
    assert.equal(writes().length, 0);
  });

  it("plans with GET only, keeps people's own formats, needs a reason, and production waits for approval", async () => {
    const p = (await s.call("/api/usersettings/plan", "vic", { method: "POST", body: { ...body, environments: ["dev", "prod"] } })).json;
    assert.deepEqual(p.plans.map((x: { toChange: number; kept: number }) => [x.toChange, x.kept]), [[1, 1], [1, 1]]);
    assert.equal(p.plans[0].sample[0].login, "sam@example.com");
    const over = (await s.call("/api/usersettings/plan", "vic", { method: "POST", body: { ...body, overwrite: true, environments: ["dev"] } })).json;
    assert.equal(over.plans[0].toChange, 2);
    assert.equal((await s.call("/api/usersettings/plan", "vic", { method: "POST", body: { target: { paginglimit: 33 }, environments: ["dev"] } })).status, 400);
    assert.equal((await s.call("/api/usersettings/apply", "con", { method: "POST", body: { ...body, environment: "dev" } })).status, 400);
    assert.equal((await s.call("/api/usersettings/apply", "vic", { method: "POST", body: { ...body, environment: "dev", reason: "UK standard" } })).status, 403);
    assert.equal((await s.call("/api/usersettings/apply", "con", { method: "POST", body: { ...body, environment: "prod", reason: "UK standard" } })).json.status, "approval-needed");
    assert.equal(writes().length, 0);
  });

  it("applies in dev through the change route, keeps what people had, and undoes it", async () => {
    const r = (await s.call("/api/usersettings/apply", "con", { method: "POST", body: { ...body, environment: "dev", setOrgDefaults: true, reason: "UK standard" } })).json;
    assert.equal(r.status, "applied", JSON.stringify(r));
    const w = writes();
    assert.deepEqual(w.map((x) => [x.method, x.url.replace(/^.*v9\.2\//, "")]), [["PATCH", `usersettingscollection(${SAM})`], ["PATCH", `organizations(${ORG})`]]);
    assert.deepEqual(w[0]!.body, body.target);
    assert.deepEqual(w[1]!.body, { localeid: 2057, dateformatstring: "dd/MM/yyyy", timeformatstring: "HH:mm" });
    const list = (await s.call("/api/usersettings/list?environment=dev", "vic")).json.changes;
    assert.equal(list.length, 1);
    assert.equal(list[0].people, 1);
    assert.equal(list[0].defaults, true);
    assert.equal((await s.call(`/api/usersettings/record?environment=dev&id=${list[0].id}`, "vic")).bytes.subarray(0, 2).toString(), "PK");
    const u = (await s.call("/api/usersettings/undo", "con", { method: "POST", body: { environment: "dev", id: list[0].id, reason: "Wrong region" } })).json;
    assert.equal(u.status, "applied", JSON.stringify(u));
    const back = writes().slice(2);
    assert.deepEqual(back.map((x) => x.body), [{ localeid: 1033, dateformatstring: "M/d/yyyy", timeformatstring: "h:mm tt", timezonecode: 35 }, { localeid: 1033, dateformatstring: "M/d/yyyy", timeformatstring: "h:mm tt" }]);
    assert.ok((await s.call("/api/usersettings/list?environment=dev", "vic")).json.changes[0].undoneAt);
    assert.equal((await s.call("/api/usersettings/undo", "con", { method: "POST", body: { environment: "dev", id: list[0].id, reason: "Again" } })).status, 400);
  });
});
