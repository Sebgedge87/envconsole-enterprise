/**
 * Data checks: the formula language, the rules, reading a flow's queries, and the routes (GET only
 * towards Microsoft; counts kept, values never; before-and-after by ids and keyed hashes).
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { DATACHECK_HANDLERS, DATACHECK_MANIFEST } from "../modules/dataverse/datacheck/index.js";
import { evaluate, parseFormula, show } from "../modules/dataverse/datacheck/formula.js";
import { flowQueries } from "../modules/dataverse/datacheck/process.js";
import { checkFromJson } from "../modules/dataverse/datacheck/rules.js";
import { readXlsx } from "../platform/documents/xlsx.js";
import { fakeMicrosoft, moduleServer, type FakeRoute } from "./modulekit.js";

const M = (n: number) => `44444444-0000-0000-0000-00000000000${n}`;
const C1 = "55555555-0000-0000-0000-000000000001";
const C2 = "55555555-0000-0000-0000-000000000002";
const day = (d: number) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
const attrs = (names: [string, string][]) => ({ value: names.map(([LogicalName, AttributeType]) => ({ LogicalName, AttributeType })) });
const FETCH = '<fetch><entity name="ex_membership"><attribute name="ex_name"/><filter><condition attribute="ex_enddate" operator="next-x-days" value="60"/></filter></entity></fetch>';
const FLOW = JSON.stringify({ properties: { definition: {
  triggers: { Recurrence: { type: "Recurrence" } },
  actions: { Scope: { type: "Scope", actions: { List_memberships: { type: "OpenApiConnection", inputs: { host: { operationId: "ListRecords" }, parameters: { entityName: "ex_memberships", fetchXml: FETCH } } } } },
    Condition: { type: "If", actions: {}, else: { actions: { List_contacts: { type: "OpenApiConnection", inputs: { host: { operationId: "ListRecords" }, parameters: { entityName: "contacts", $filter: "statecode eq 0", $select: "fullname,emailaddress1" } } } } } } }
} } });

const rows = [
  { ex_membershipid: M(1), ex_name: "Sam Example", emailaddress1: "sam@example.com", ex_enddate: day(30), ex_amount: 50, _ex_contactid_value: C1 },
  { ex_membershipid: M(2), ex_name: "Pat Example", emailaddress1: null, ex_enddate: day(-10), ex_amount: 40, _ex_contactid_value: null },
  { ex_membershipid: M(3), ex_name: "Alex <Example>", emailaddress1: "dup@example.com", ex_enddate: day(20), ex_amount: 5, _ex_contactid_value: C1 },
  { ex_membershipid: M(4), ex_name: "Jo Example", emailaddress1: "dup@example.com", ex_enddate: day(40), ex_amount: 60, _ex_contactid_value: C2 }
];

const CHECK = {
  name: "Membership renewal",
  sets: [{ id: "s1", table: "ex_membership", fetchXml: FETCH, process: { kind: "flow", id: "f1", name: "Membership renewal", step: "List memberships" } }],
  relations: [{ name: "contact", kind: "parent", lookup: "ex_contactid", table: "contact" }, { name: "renewals", kind: "children", table: "ex_renewal", lookup: "ex_membershipid", filter: "statecode eq 0" }],
  rules: [
    { id: "r1", name: "Email filled in", severity: "error", kind: "required", column: "emailaddress1" },
    { id: "r2", name: "Email valid", severity: "warning", kind: "format", column: "emailaddress1", format: "email" },
    { id: "r3", name: "Ends in the next 60 days", severity: "error", kind: "days", column: "ex_enddate", from: 0, to: 60 },
    { id: "r4", name: "One membership per email", severity: "warning", kind: "unique", columns: ["emailaddress1"] },
    { id: "r5", name: "Active contact", severity: "error", kind: "exists", relation: "contact" },
    { id: "r6", name: "No open renewal", severity: "error", kind: "count", relation: "renewals", max: 0 }
  ],
  derived: [
    { name: "newend", formula: "addYears(ex_enddate, 1)", check: "value > today()", expectIn: "ex_enddate" },
    { name: "fee", formula: "round(ex_amount * 1.05, 2)", check: "value >= 10" }
  ]
};

describe("data checks: formula and rules", () => {
  it("parses and works out formulas without running code", () => {
    const get = (c: string) => ({ a: 2, b: 3, d: "2026-01-31" } as Record<string, string | number>)[c] ?? null;
    assert.equal(evaluate(parseFormula("a + b * 2"), get), 8);
    assert.equal(evaluate(parseFormula("(a + b) * 2"), get), 10);
    assert.equal(show(evaluate(parseFormula("addMonths(d, 1)"), get)), "2026-02-28");
    assert.equal(show(evaluate(parseFormula("addYears(d, 1)"), get)), "2027-01-31");
    assert.equal(evaluate(parseFormula('if(a > 1 and not isBlank(b), "yes", "no")'), get), "yes");
    assert.equal(evaluate(parseFormula("daysBetween(d, addDays(d, 10))"), get), 10);
    assert.throws(() => parseFormula("constructor(1)"), /isn't a function/);
    assert.throws(() => parseFormula("a; b"), /doesn't understand/);
    assert.throws(() => parseFormula("a +"), /ends too soon/);
  });

  it("reads a check, refusing bad parts with readable errors", () => {
    assert.equal(checkFromJson(CHECK).rules.length, 6);
    assert.throws(() => checkFromJson({ ...CHECK, name: "" }), /name/);
    assert.throws(() => checkFromJson({ ...CHECK, rules: [{ kind: "exists", relation: "nobody" }] }), /related record/);
    assert.throws(() => checkFromJson({ ...CHECK, rules: [{ kind: "required", column: "other.x" }] }), /isn't a related record/);
    assert.throws(() => checkFromJson({ ...CHECK, derived: [{ name: "x", formula: "eval(1)" }] }), /isn't a function/);
  });

  it("finds a flow's List rows queries in any scope or branch, with tables as set names", () => {
    const f = flowQueries(FLOW);
    assert.equal(f.trigger, "On a schedule");
    assert.deepEqual(f.queries.map((q) => [q.step, q.table, !!q.fetchXml, q.odataFilter ?? ""]), [["List memberships", "ex_memberships", true, ""], ["List contacts", "contacts", false, "statecode eq 0"]]);
    assert.deepEqual(flowQueries("not json"), { queries: [] });
  });
});

describe("data checks: routes", () => {
  const routes: FakeRoute[] = [
    ["GET", /EntityDefinitions\(LogicalName='ex_membership'\)\/Attributes/, 200, attrs([["ex_membershipid", "Uniqueidentifier"], ["ex_name", "String"], ["emailaddress1", "String"], ["ex_enddate", "DateTime"], ["ex_amount", "Money"], ["ex_contactid", "Lookup"], ["statecode", "State"]])],
    ["GET", /EntityDefinitions\(LogicalName='contact'\)\/Attributes/, 200, attrs([["contactid", "Uniqueidentifier"], ["fullname", "String"], ["statecode", "State"]])],
    ["GET", /EntityDefinitions\(LogicalName='ex_renewal'\)\/Attributes/, 200, attrs([["ex_renewalid", "Uniqueidentifier"], ["ex_membershipid", "Lookup"]])],
    ["GET", /EntityDefinitions\(LogicalName='ex_membership'\)\?/, 200, { LogicalName: "ex_membership", EntitySetName: "ex_memberships", PrimaryIdAttribute: "ex_membershipid", PrimaryNameAttribute: "ex_name", DisplayName: { UserLocalizedLabel: { Label: "Membership" } } }],
    ["GET", /EntityDefinitions\(LogicalName='contact'\)\?/, 200, { LogicalName: "contact", EntitySetName: "contacts", PrimaryIdAttribute: "contactid", PrimaryNameAttribute: "fullname" }],
    ["GET", /EntityDefinitions\(LogicalName='ex_renewal'\)\?/, 200, { LogicalName: "ex_renewal", EntitySetName: "ex_renewals", PrimaryIdAttribute: "ex_renewalid" }],
    ["GET", /EntityDefinitions\?\$select=LogicalName,EntitySetName/, 200, { value: [{ LogicalName: "ex_membership", EntitySetName: "ex_memberships" }, { LogicalName: "contact", EntitySetName: "contacts" }] }],
    ["GET", /ex_memberships\?/, 200, { value: rows }],
    ["GET", /contacts\?/, 200, { value: [{ contactid: C1, statecode: 0 }, { contactid: C2, statecode: 1 }] }],
    ["GET", /ex_renewals\?/, 200, { value: [{ _ex_membershipid_value: M(4) }] }],
    ["GET", /workflows\?.*category eq 5/, 200, { value: [{ workflowid: "f1", name: "Membership renewal", statecode: 1, clientdata: FLOW }] }],
    ["GET", /workflows\?.*category eq 0/, 200, { value: [{ workflowid: "w1", name: "Welcome pack", statecode: 1, primaryentity: "ex_membership", triggeroncreate: true }] }],
    ["GET", /sdkmessageprocessingsteps\?/, 200, { value: [{ sdkmessageprocessingstepid: "p1", name: "Renewal: set fee", statecode: 0, filteringattributes: "ex_enddate,ex_amount", sdkmessageid: { name: "Update" }, sdkmessagefilterid: { primaryobjecttypecode: "ex_membership" } }] }],
    ["GET", /customapis\?/, 200, { value: [] }]
  ];
  const ms = fakeMicrosoft(routes);
  let s: Awaited<ReturnType<typeof moduleServer>>;
  before(async () => {
    s = await moduleServer([{ manifest: DATACHECK_MANIFEST, handlers: DATACHECK_HANDLERS }], ms);
  });
  after(() => s.close());
  const writes = () => ms.sent.filter((x) => x.method !== "GET");

  it("lists processes with the queries found in flows, and tables for workflows and plug-ins", async () => {
    const r = await s.call("/api/datacheck/processes?environment=dev", "vic");
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const flow = r.json.processes.find((p: { kind: string }) => p.kind === "flow");
    assert.equal(flow.queries[0].table, "ex_membership");
    assert.equal(flow.queries[1].table, "contact");
    const plugin = r.json.processes.find((p: { kind: string }) => p.kind === "plugin");
    assert.deepEqual([plugin.table, plugin.queries[0].columns], ["ex_membership", ["ex_enddate", "ex_amount"]]);
    assert.equal(r.json.processes.find((p: { kind: string }) => p.kind === "workflow").trigger, "Runs when created");
  });

  it("checks the records with GET only, counting exceptions per rule", async () => {
    const mark = ms.sent.length;
    const r = await s.call("/api/datacheck/run", "vic", { method: "POST", body: { environment: "dev", check: CHECK } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const count = Object.fromEntries(r.json.rules.map((x: { id: string; count: number }) => [x.id, x.count]));
    assert.deepEqual(count, { r1: 1, r2: 0, r3: 1, r4: 2, r5: 2, r6: 1, "d:newend": 0, "d:fee": 1 });
    assert.deepEqual(r.json.totals, { records: 4, passed: 1, withWarnings: 0, withErrors: 3, exceptions: 8 });
    const q = decodeURIComponent(ms.sent.slice(mark).find((x) => x.url.includes("ex_memberships?fetchXml="))!.url);
    assert.ok(q.includes('<condition attribute="ex_enddate" operator="next-x-days" value="60"/>'));
    assert.ok(q.includes('count="5000"'));
    const children = ms.sent.slice(mark).filter((x) => x.url.includes("ex_renewals?"));
    assert.equal(children.length, 1);
    assert.match(decodeURIComponent(children[0]!.url), /In\(PropertyName='_ex_membershipid_value'.*and \(statecode eq 0\)/);
    assert.equal(r.json.sets[0].outputs[0].values.newend, day(30).replace(/^(\d{4})/, (y) => String(Number(y) + 1)));
    assert.equal(writes().length, 0);
  });

  it("downloads an interactive HTML report with values escaped, and an Excel workbook", async () => {
    const h = await s.call("/api/datacheck/run", "vic", { method: "POST", body: { environment: "dev", check: CHECK, format: "html" } });
    assert.equal(h.status, 200);
    const html = h.bytes.toString();
    assert.ok(html.includes("Alex &lt;Example&gt;") && !html.includes("Alex <Example>"));
    assert.ok(html.includes("<script>") && !/https?:\/\//.test(html), "inline script, nothing from outside");
    const x = await s.call("/api/datacheck/run", "vic", { method: "POST", body: { environment: "dev", check: CHECK, format: "xlsx" } });
    const sheets = readXlsx(x.bytes);
    assert.deepEqual(sheets.map((sh) => sh.name), ["Summary", "Exceptions", "Expected output", "Check"]);
    assert.equal(sheets[1]!.rows.length, 1 + 8);
  });

  it("saves checks (not viewers), keeps counts only, and compares before and after by hashes", async () => {
    assert.equal((await s.call("/api/datacheck/checks", "vic", { method: "POST", body: CHECK })).status, 403);
    const saved = await s.call("/api/datacheck/checks", "con", { method: "POST", body: CHECK });
    assert.equal(saved.status, 200, JSON.stringify(saved.json));
    const id = saved.json.check.id;
    const r = await s.call("/api/datacheck/run", "vic", { method: "POST", body: { environment: "dev", id, keepBefore: true } });
    assert.equal(r.json.before.records, 4);
    const kept = ((await s.store.getState(`client/acme/datacheck/runs/${id}`)) ?? "") + ((await s.store.getState(`client/acme/datacheck/before/${id}`)) ?? "");
    for (const secret of ["sam@example.com", "dup@example.com", "Sam Example", day(30)]) assert.equal(kept.includes(secret), false, `kept ${secret}`);
    // The run renews Sam's membership only.
    const old = rows[0]!.ex_enddate;
    rows[0]!.ex_enddate = old.replace(/^(\d{4})/, (y) => String(Number(y) + 1));
    const c = await s.call("/api/datacheck/compare", "vic", { method: "POST", body: { id } });
    rows[0]!.ex_enddate = old;
    assert.equal(c.status, 200, JSON.stringify(c.json));
    assert.deepEqual([c.json.records, c.json.changed, c.json.unchanged, c.json.gone], [4, 1, 3, 0]);
    assert.deepEqual(c.json.expected, [{ name: "newend", column: "ex_enddate", met: 1, missed: 3 }]);
    const list = await s.call("/api/datacheck/checks", "vic");
    assert.equal(list.json.checks[0].last.withErrors, 3);
    assert.equal(writes().length, 0);
  });
});
